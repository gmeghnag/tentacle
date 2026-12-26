/**
 * `tentacle browser setup|status|remove` (docs/feat/browser-inspect.md §1).
 * Chrome's host manifest `path` takes no arguments (F2), so install writes a
 * 2-line wrapper `<configDir>/browser/host` that runs `<tentacle>
 * __browser-host`, and the manifest at the per-user path F1 names, naming ONLY
 * our extension origins (no wildcards): the key-pinned dev id and, once known,
 * the Chrome Web Store id (`browserExtensionIds`,
 * docs/feat/browser-extension-store.md).
 *
 * The manifest path is per-platform (`browserTargets`): on macOS one browser
 * reads `~/Library/Application Support/Google/Chrome/…`; on Linux each of the
 * Chromium-family browsers listed in `LINUX_BROWSERS` reads
 * `<config home>/<browser>/NativeMessagingHosts/…`
 * (docs/fix/browser-install-linux.md, docs/fix/browser-setup-linux-browsers.md).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  BROWSER_EXTENSION_STORE_ID,
  BROWSER_HOST_NAME,
  BROWSER_HOST_SUBCOMMAND,
  browserExtensionIds,
} from "@tentacle/browser";
import { EXTENSION_ASSETS } from "./browser-extension-assets.ts";
import { browserDir, probeHub } from "./browser-host.ts";
import {
  WIN_BROWSERS,
  cmdWrapper,
  parseRegQueryDefault,
  regAddArgs,
  regDeleteArgs,
  regQueryArgs,
  regValueMatches,
  registryKey,
  winLocalAppData,
} from "./browser-install-win.ts";
import { EXIT } from "./exit-code.ts";
import {
  BROWSER_BY_HAND,
  type BrowserFacts,
  type BrowserHostState,
  browserRow,
  nextLine,
  rowExit,
  runRemove,
} from "./setup-status-view.ts";

export interface BrowserInstallEnv {
  readonly configDir: string;
  readonly home: string;
  /** The command that runs THIS tentacle (`selfCommand()`): absolute paths. */
  readonly self: readonly string[];
  /** The extension ids the host serves (tests inject); default `browserExtensionIds()`. */
  readonly extensionIds?: readonly string[];
  /**
   * The unpacked extension's files (tests inject); default: the table EMBEDDED
   * in this build (`EXTENSION_ASSETS`), so install works from the compiled
   * binary too (B5).
   */
  readonly extensionAssets?: Readonly<Record<string, string | Uint8Array>>;
  /** The org-managed-Chrome policy file (tests inject). */
  readonly managedPolicyPath?: string;
  /** The platform the manifest paths follow (tests inject); default `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /** The variables naming Linux's config home (tests inject); default `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Windows' registry (tests inject); default `reg.exe`. Sync, like `browserHostState`. */
  readonly registry?: Registry;
}

/** `reg.exe` as a seam: an args array in, exit code + output out. No shell. */
export interface Registry {
  run(args: readonly string[]): { code: number; stdout: string; stderr?: string };
}

/** The real `reg.exe` from %SystemRoot%\System32: no shell, no PATH lookup. */
function systemRegistry(env: Readonly<Record<string, string | undefined>>): Registry {
  const root = env.SystemRoot ?? env.windir ?? "C:\\Windows";
  const file = join(root, "System32", "reg.exe");
  return {
    run(args) {
      try {
        const stdout = execFileSync(file, [...args], {
          // OEM codepage, not utf8: latin1 keeps one char per byte (lossless);
          // `regValueMatches` compares codepage-insensitively.
          encoding: "latin1",
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        });
        return { code: 0, stdout, stderr: "" };
      } catch (e) {
        const x = e as {
          status?: number | null;
          stdout?: string;
          stderr?: string;
          message?: string;
        };
        const stderr = (x.stderr ?? x.message ?? "").trim();
        return { code: x.status ?? 1, stdout: x.stdout ?? "", stderr };
      }
    },
  };
}

function registryOf(env: Pick<BrowserInstallEnv, "registry" | "env">): Registry {
  return env.registry ?? systemRegistry(env.env ?? process.env);
}

/** A registry key shown in `remove`'s plan like a path. */
const REG_PREFIX = "HKCU\\";

/** `install` cannot register this host where any browser would read it (exit 1, nothing written). */
export class BrowserInstallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserInstallError";
  }
}

const MANAGED_POLICY = "/Library/Managed Preferences/com.google.Chrome.plist";

/** Where one browser reads this host's manifest. */
export interface BrowserTarget {
  readonly name: string;
  /** The browser's user data directory (its `NativeMessagingHosts/` lives in it). */
  readonly dir: string;
  readonly manifest: string;
  /** The browser is installed AND has run once: its own directory exists. */
  readonly present: boolean;
  /** Windows only: the registry key whose default value names `manifest`. */
  readonly registryKey?: string;
}

/**
 * Linux's Chromium-family browsers that read `<user data dir>/NativeMessagingHosts/`
 * (fix/browser-setup-linux-browsers). `dir` is relative to the config home;
 * `xdgOnly` marks a browser that ignores `$CHROME_CONFIG_HOME`.
 */
const LINUX_BROWSERS: readonly {
  readonly name: string;
  readonly dir: string;
  readonly xdgOnly?: true;
}[] = [
  { name: "Google Chrome", dir: "google-chrome" },
  { name: "Chromium", dir: "chromium" },
  { name: "Google Chrome Beta", dir: "google-chrome-beta" },
  // The dev channel's package and directory are «unstable» (Chromium docs).
  { name: "Google Chrome Dev", dir: "google-chrome-unstable" },
  // Brave lives under BraveSoftware whatever $CHROME_CONFIG_HOME says: it reads
  // $XDG_CONFIG_HOME only (brave-core chromium_src/chrome/common/chrome_paths_linux.cc).
  { name: "Brave", dir: "BraveSoftware/Brave-Browser", xdgOnly: true },
  { name: "Microsoft Edge", dir: "microsoft-edge" },
  { name: "Microsoft Edge Beta", dir: "microsoft-edge-beta" },
  { name: "Microsoft Edge Dev", dir: "microsoft-edge-dev" },
];

function macChromeDir(home: string): string {
  return join(home, "Library", "Application Support", "Google", "Chrome");
}

export function manifestPath(home: string): string {
  return join(macChromeDir(home), "NativeMessagingHosts", `${BROWSER_HOST_NAME}.json`);
}

/** Linux's XDG home — every Chromium-family browser honours it — else `~/.config`. */
function xdgConfigHome(env: Pick<BrowserInstallEnv, "home" | "env">): string {
  const xdg = (env.env ?? process.env).XDG_CONFIG_HOME;
  return xdg !== undefined && xdg !== "" && isAbsolute(xdg) ? xdg : join(env.home, ".config");
}

/**
 * Linux's config home for the Chrome family: `$CHROME_CONFIG_HOME`, else the XDG
 * home — both replace `~/.config` wholesale, so a relative or empty value is not
 * one and is ignored (`~/.config` then). Chromium: docs/user_data_dir.md, «Linux».
 *
 * The default IS `process.env`: production callers pass no `env` (main.ts,
 * serve.ts, worker.ts), so reading only `env.env` would ignore both variables.
 */
function linuxConfigHome(env: Pick<BrowserInstallEnv, "home" | "env">): string {
  const cch = (env.env ?? process.env).CHROME_CONFIG_HOME;
  return cch !== undefined && cch !== "" && isAbsolute(cch) ? cch : xdgConfigHome(env);
}

/**
 * Every browser that reads this host, and where. ONE source of truth: install,
 * uninstall, `nativeHostInstalled` and `status` all go through it, so no two of
 * them can disagree about the path. A platform with no candidate registers
 * nothing (exit 1) rather than writing a path no browser reads.
 */
export function browserTargets(
  env: Pick<BrowserInstallEnv, "home" | "platform" | "env" | "configDir">,
): BrowserTarget[] {
  const platform = env.platform ?? process.platform;
  if (platform === "win32") {
    // Windows: Chrome reads a registry key, so ONE manifest anywhere serves every browser.
    const local = winLocalAppData(env.home, env.env ?? process.env);
    const manifest = join(browserDir(env.configDir), `${BROWSER_HOST_NAME}.json`);
    return WIN_BROWSERS.map((b) => {
      const dir = join(local, ...b.userData);
      return {
        name: b.name,
        dir,
        manifest,
        present: existsSync(dir),
        registryKey: registryKey(b.vendor, BROWSER_HOST_NAME),
      };
    });
  }
  if (platform === "darwin") {
    // macOS: one browser, written unconditionally — Chrome creates its own
    // profile directory, so a presence check would only break existing installs.
    const manifest = manifestPath(env.home);
    return [{ name: "Google Chrome", dir: macChromeDir(env.home), manifest, present: true }];
  }
  if (platform !== "linux") return [];
  const configHome = linuxConfigHome(env);
  const xdgHome = xdgConfigHome(env);
  return LINUX_BROWSERS.map((b) => {
    const dir = join(b.xdgOnly === true ? xdgHome : configHome, b.dir);
    return {
      name: b.name,
      dir,
      manifest: join(dir, "NativeMessagingHosts", `${BROWSER_HOST_NAME}.json`),
      // We never create a browser's profile root: its existence is what says
      // the browser is installed and has run once.
      present: existsSync(dir),
    };
  });
}

/**
 * `no <browser> found (looked for <dir>, <dir>)`. Windows serves Google Chrome
 * and Chromium, so its old head still holds; on Linux the list is the whole
 * Chromium family and the head is generic. (macOS has no `registryKey` either,
 * but its single target is always present, so it never reaches this.)
 */
function noBrowserFound(targets: readonly BrowserTarget[]): string {
  const dirs = targets.map((t) => t.dir).join(", ");
  const head = targets.some((t) => t.registryKey !== undefined)
    ? "no Google Chrome or Chromium found"
    : "no supported browser found";
  return `${head} (looked for ${dirs})`;
}

function noBrowserMessage(targets: readonly BrowserTarget[]): string {
  if (targets.length === 0) return "tentacle browser setup supports macOS, Linux and Windows only";
  const tail = targets.some((t) => t.registryKey !== undefined)
    ? ""
    : " (Snap and Flatpak browsers are not supported)";
  return `${noBrowserFound(targets)} — start the browser once, then run \`tentacle browser setup\` again${tail}`;
}

export function extensionDir(configDir: string): string {
  return join(browserDir(configDir), "extension");
}

export function wrapperPath(configDir: string, platform?: NodeJS.Platform): string {
  return join(
    browserDir(configDir),
    (platform ?? process.platform) === "win32" ? "host.cmd" : "host",
  );
}

/** Single-quote for sh. */
function q(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

/** Chrome starts the host with no tentacle env: the wrapper pins the config dir. */
export function wrapperScript(self: readonly string[], configDir: string): string {
  return `#!/bin/sh\nexport TENTACLE_CONFIG_DIR=${q(configDir)}\nexec ${self.map(q).join(" ")} ${BROWSER_HOST_SUBCOMMAND} "$@"\n`;
}

/** `chrome-extension://<id>/` per id, in order: the host manifest's `allowed_origins`. */
export function extensionOrigins(ids: readonly string[]): string[] {
  return ids.map((id) => `chrome-extension://${id}/`);
}

export function manifestJson(wrapper: string, extensionIds: readonly string[]): string {
  return `${JSON.stringify(
    {
      name: BROWSER_HOST_NAME,
      description: "tentacle browser host",
      path: wrapper,
      type: "stdio",
      allowed_origins: extensionOrigins(extensionIds),
    },
    null,
    2,
  )}\n`;
}

export function installBrowser(env: BrowserInstallEnv): string[] {
  const ids = env.extensionIds ?? browserExtensionIds();
  const targets = browserTargets(env);
  const present = targets.filter((t) => t.present);
  // Resolve the browsers BEFORE any write: with none, nothing is written at all
  // (no wrapper, no extension, no manifest) — an install that cannot work must
  // not look like one that did.
  if (present.length === 0) throw new BrowserInstallError(noBrowserMessage(targets));
  const platform = env.platform ?? process.platform;
  const win = platform === "win32";
  const wrapper = wrapperPath(env.configDir, platform);
  let script: string;
  try {
    // Built BEFORE any write: a path that cannot be quoted refuses the whole install.
    script = win ? cmdWrapper(env.self, env.configDir) : wrapperScript(env.self, env.configDir);
  } catch (e) {
    throw new BrowserInstallError(e instanceof Error ? e.message : String(e));
  }
  mkdirSync(browserDir(env.configDir), { recursive: true, mode: 0o700 });
  writeFileSync(wrapper, script);
  if (!win) chmodSync(wrapper, 0o755);
  const written = new Set<string>();
  const registry = win ? registryOf(env) : undefined;
  for (const t of targets) {
    if (!t.present) continue;
    if (!written.has(t.manifest)) {
      mkdirSync(join(t.manifest, ".."), { recursive: true });
      writeFileSync(t.manifest, manifestJson(wrapper, ids));
      written.add(t.manifest);
    }
    if (registry !== undefined && t.registryKey !== undefined) {
      const r = registry.run(regAddArgs(t.registryKey, t.manifest));
      if (r.code !== 0) {
        throw new BrowserInstallError(
          `could not register ${t.name} (${t.registryKey}): ${(r.stderr ?? r.stdout).trim() || `reg exited ${r.code}`}`,
        );
      }
    }
  }
  const assets = env.extensionAssets ?? EXTENSION_ASSETS;
  const dest = extensionDir(env.configDir);
  rmSync(dest, { recursive: true, force: true });
  for (const [rel, content] of Object.entries(assets)) {
    const file = join(dest, rel);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, content);
  }
  return setupLines();
}

/**
 * What a fresh `setup` prints (owner 2026-12-26): the store is the ONLY route
 * advertised. The wrapper/manifest/registry/folder paths are in `status`
 * (`browserPathLines`); the unpacked folder is still written, never advertised.
 */
function setupLines(): string[] {
  return ["browser: ready", ...installNextLines(), "then check: tentacle browser status"];
}

function installNextLines(): string[] {
  return [
    "next: install the extension from the Chrome Web Store:",
    `  https://chromewebstore.google.com/detail/${BROWSER_EXTENSION_STORE_ID}`,
  ];
}

/** Delete one entry of `browserRemovePaths`: a registry pseudo-path via `reg delete`, else a file. */
export function removeBrowserEntry(env: BrowserInstallEnv, p: string): void {
  if ((env.platform ?? process.platform) === "win32" && p.startsWith(REG_PREFIX)) {
    const r = registryOf(env).run(regDeleteArgs(p));
    if (r.code !== 0) {
      throw new BrowserInstallError(
        `could not remove ${p}: ${(r.stderr ?? r.stdout).trim() || `reg exited ${r.code}`}`,
      );
    }
    return;
  }
  rmSync(p, { force: true, recursive: true });
}

export function uninstallBrowser(env: BrowserInstallEnv): string[] {
  const removed = browserRemovePaths(env);
  for (const p of removed) removeBrowserEntry(env, p);
  return removed;
}

/**
 * The native host is installed and current: the manifest names THIS wrapper and
 * exactly our extension origins (a manifest written before the store id was
 * known is stale: reinstall adds it), and the wrapper exists. Pure over the files; the
 * `status` command and `browser/status` (B5b) share it.
 */
export function nativeHostInstalled(
  env: Pick<
    BrowserInstallEnv,
    "configDir" | "home" | "extensionIds" | "platform" | "env" | "registry"
  >,
): boolean {
  return browserHostState(env) === "installed";
}

/**
 * The ONE decision about the native host's files (`nativeHostInstalled`,
 * `status`, `tentacle status` all read it): no platform support · no browser
 * that would read it · nothing written · something written but not current
 * (a wrapper without a manifest, a manifest from an older build, a browser
 * added after install) · installed and current.
 */
export function browserHostState(
  env: Pick<
    BrowserInstallEnv,
    "configDir" | "home" | "extensionIds" | "platform" | "env" | "registry"
  >,
): BrowserHostState {
  const targets = browserTargets(env);
  if (targets.length === 0) return "unsupported";
  const present = targets.filter((t) => t.present);
  // No browser would read it (Linux, none installed): not installed, whatever
  // manifest happens to sit on disk (e.g. one an older build wrote for macOS).
  if (present.length === 0) return "no_browser";
  const wrapper = wrapperPath(env.configDir, env.platform);
  const wrapperExists = existsSync(wrapper);
  if (!wrapperExists && !present.some((t) => existsSync(t.manifest))) return "absent";
  if (!wrapperExists) return "stale";
  const want = extensionOrigins(env.extensionIds ?? browserExtensionIds());
  // EVERY present browser: one added after the install shows stale, not «installed».
  return present.every((t) => manifestCurrent(t.manifest, wrapper, want) && registryCurrent(env, t))
    ? "installed"
    : "stale";
}

/**
 * Windows: the browser's key names THIS manifest (Windows paths compare
 * case-insensitively). Elsewhere a target has no key: always current.
 */
function registryCurrent(
  env: Pick<BrowserInstallEnv, "registry" | "env">,
  t: BrowserTarget,
): boolean {
  if (t.registryKey === undefined) return true;
  const r = registryOf(env).run(regQueryArgs(t.registryKey));
  if (r.code !== 0) return false;
  const got = parseRegQueryDefault(r.stdout);
  return got !== null && regValueMatches(got, t.manifest);
}

/** Every embedded extension file is on disk, byte-equal (an upgrade makes it differ). */
export function extensionCurrent(
  env: Pick<BrowserInstallEnv, "configDir" | "extensionAssets">,
): boolean {
  const dest = extensionDir(env.configDir);
  for (const [rel, content] of Object.entries(env.extensionAssets ?? EXTENSION_ASSETS)) {
    try {
      const want = typeof content === "string" ? new TextEncoder().encode(content) : content;
      const got = new Uint8Array(readFileSync(join(dest, rel)));
      if (got.length !== want.length || got.some((b, i) => b !== want[i])) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** The facts `browserRow` decides on: the host's files + whether the extension is linked. */
export async function browserFacts(env: BrowserInstallEnv): Promise<BrowserFacts> {
  const host = browserHostState(env);
  const linked =
    host === "installed" ? await probeHub(env.configDir, env.platform ?? process.platform) : false;
  return { host, linked };
}

/** This manifest names THIS wrapper and exactly our origins, in order. */
function manifestCurrent(manifest: string, wrapper: string, want: readonly string[]): boolean {
  if (!existsSync(manifest)) return false;
  try {
    const m = JSON.parse(readFileSync(manifest, "utf8")) as {
      path?: string;
      allowed_origins?: string[];
    };
    return (
      m.path === wrapper &&
      Array.isArray(m.allowed_origins) &&
      m.allowed_origins.length === want.length &&
      want.every((o, i) => m.allowed_origins?.[i] === o)
    );
  } catch {
    return false;
  }
}

/** Chrome is managed by an organization (a policy may block the extension or the debugger). */
export function chromeManaged(
  env: Pick<BrowserInstallEnv, "managedPolicyPath" | "platform">,
): boolean {
  // That plist is macOS's; an org policy on Linux lives elsewhere and is not modelled.
  if ((env.platform ?? process.platform) !== "darwin") return false;
  return existsSync(env.managedPolicyPath ?? MANAGED_POLICY);
}

/**
 * The files `setup` wrote, for `status` (setup no longer prints them): the host
 * wrapper, each PRESENT browser's manifest (named off macOS), Windows' registry
 * keys, and the unpacked extension folder (a developer's / offline route).
 */
export function browserPathLines(env: BrowserInstallEnv): string[] {
  const platform = env.platform ?? process.platform;
  const targets = browserTargets(env).filter((t) => t.present);
  const lines = [`host wrapper: ${wrapperPath(env.configDir, platform)}`];
  const seen = new Set<string>();
  for (const t of targets) {
    if (seen.has(t.manifest)) continue;
    seen.add(t.manifest);
    lines.push(
      platform === "linux"
        ? `host manifest (${t.name}): ${t.manifest}`
        : `host manifest: ${t.manifest}`,
    );
  }
  for (const t of targets) {
    if (t.registryKey !== undefined) lines.push(`registry (${t.name}): ${t.registryKey}`);
  }
  lines.push(`extension (unpacked): ${extensionDir(env.configDir)}`);
  return lines;
}

/** `status`: the state lines, then the paths. */
export async function statusBrowser(env: BrowserInstallEnv): Promise<string[]> {
  return [...(await browserStateLines(env)), ...browserPathLines(env)];
}

async function browserStateLines(env: BrowserInstallEnv): Promise<string[]> {
  const platform = env.platform ?? process.platform;
  const lines: string[] = [];
  const targets = browserTargets(env);
  const noBrowser = targets.length > 0 && !targets.some((t) => t.present);
  lines.push(
    nativeHostInstalled(env)
      ? "native host: installed"
      : noBrowser
        ? // Naming an install that would fail only wastes the user's time.
          `native host: not installed — ${noBrowserFound(targets)}`
        : "native host: not installed (or stale) — run `tentacle browser setup`",
  );
  const linked = await probeHub(env.configDir, platform);
  const link = linked
    ? "chrome link: connected (extension running)"
    : "chrome link: not running (Chrome closed, or the tentacle extension is not enabled)";
  // Nothing starts a browser off macOS (browser-link.ts), so say who must.
  lines.push(
    (platform === "linux" || platform === "win32") && !linked
      ? `${link} — ${platform === "linux" ? "start your browser by hand" : "start Chrome by hand"}`
      : link,
  );
  if (chromeManaged(env)) {
    lines.push(
      "note: this Chrome is managed by an organization — a policy may block developer-mode extensions or the debugger API",
    );
  }
  return lines;
}

/** What `remove` would delete: every candidate that exists (the old `uninstall` set). */
export function browserRemovePaths(env: BrowserInstallEnv): string[] {
  const targets = browserTargets(env);
  const registry = (env.platform ?? process.platform) === "win32" ? registryOf(env) : undefined;
  const keys = targets.flatMap((t) => {
    const key = t.registryKey;
    // Only a key that exists is listed (and later deleted): absent = nothing to do.
    return registry !== undefined && key !== undefined && registry.run(regQueryArgs(key)).code === 0
      ? [key]
      : [];
  });
  const files = [
    // Every candidate, present or not: a leftover browser dir may hold a stale one.
    // (Windows targets share ONE manifest: listed once.)
    ...new Set(targets.map((t) => t.manifest)),
    wrapperPath(env.configDir, env.platform),
    extensionDir(env.configDir),
  ].filter((p) => existsSync(p));
  return [...keys, ...files];
}

export async function browserCommand(
  positional: readonly string[],
  env: BrowserInstallEnv,
  io: {
    readonly out: (t: string) => void;
    readonly err: (t: string) => void;
    /** `--yes` as the parser saw it. */
    readonly yes?: boolean;
    /** A terminal to confirm `remove` on; none → refuse. */
    readonly ask?: (question: string) => Promise<string>;
  },
): Promise<number> {
  const sub = positional[0];
  if (sub === "setup") {
    try {
      // Idempotent: the host is current AND the extension files match this build.
      if (browserHostState(env) === "installed" && extensionCurrent(env)) {
        io.out("browser: already set up\n");
        const state = await browserStateLines(env);
        for (const l of state) io.out(`${l}\n`);
        // Not linked yet: the extension is still to install — the same pointer as a fresh setup.
        if (state.some((l) => l.startsWith("chrome link: not running"))) {
          for (const l of [...installNextLines(), "then check: tentacle browser status"]) {
            io.out(`${l}\n`);
          }
        }
        return 0;
      }
      for (const l of installBrowser(env)) io.out(`${l}\n`);
      return 0;
    } catch (e) {
      // Only «no browser to register with» is a normal failure; anything else
      // (a permission error, a full disk) is a crash we must not swallow.
      if (!(e instanceof BrowserInstallError)) throw e;
      io.err(`${e.message}\n`);
      return 1;
    }
  }
  if (sub === "remove") {
    try {
      return await runRemove(
        "browser",
        { paths: browserRemovePaths(env), byHand: BROWSER_BY_HAND },
        {
          out: io.out,
          err: io.err,
          remove: (p) => removeBrowserEntry(env, p),
          ...(io.yes === true ? { yes: true } : {}),
          ...(io.ask === undefined ? {} : { ask: io.ask }),
        },
      );
    } catch (e) {
      // A refused `reg delete` is a normal failure: say it, exit 1.
      if (!(e instanceof BrowserInstallError)) throw e;
      io.err(`${e.message}\n`);
      return 1;
    }
  }
  if (sub === "status") {
    for (const l of await statusBrowser(env)) io.out(`${l}\n`);
    const row = browserRow(await browserFacts(env));
    const next = nextLine(row);
    if (next !== undefined) io.out(`${next}\n`);
    return rowExit(row);
  }
  io.err(`usage: ${BROWSER_USAGE}\n`);
  return EXIT.usage;
}

/** The usage line (`flags.ts` `USAGE.browser` is the same string). */
export const BROWSER_USAGE = "tentacle browser setup [--yes] | status | remove [--yes]";
