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
 * reads `~/Library/Application Support/Google/Chrome/…`; on Linux Google Chrome
 * and Chromium each read `<config home>/<browser>/NativeMessagingHosts/…`
 * (docs/fix/browser-install-linux.md).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { BROWSER_HOST_NAME, BROWSER_HOST_SUBCOMMAND, browserExtensionIds } from "@tentacle/browser";
import { EXTENSION_ASSETS } from "./browser-extension-assets.ts";
import { browserDir, probeHub } from "./browser-host.ts";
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
}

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
}

const LINUX_BROWSERS = [
  { name: "Google Chrome", dir: "google-chrome" },
  { name: "Chromium", dir: "chromium" },
] as const;

function macChromeDir(home: string): string {
  return join(home, "Library", "Application Support", "Google", "Chrome");
}

export function manifestPath(home: string): string {
  return join(macChromeDir(home), "NativeMessagingHosts", `${BROWSER_HOST_NAME}.json`);
}

/**
 * Linux's config home: `$CHROME_CONFIG_HOME`, else `$XDG_CONFIG_HOME` — both
 * replace `~/.config` wholesale, so a relative or empty value is not one and is
 * ignored (`~/.config` then). Chromium: docs/user_data_dir.md, «Linux».
 *
 * The default IS `process.env`: production callers pass no `env` (main.ts,
 * serve.ts, worker.ts), so reading only `env.env` would ignore both variables.
 */
function linuxConfigHome(env: Pick<BrowserInstallEnv, "home" | "env">): string {
  const vars = env.env ?? process.env;
  for (const v of [vars.CHROME_CONFIG_HOME, vars.XDG_CONFIG_HOME]) {
    if (v !== undefined && v !== "" && isAbsolute(v)) return v;
  }
  return join(env.home, ".config");
}

/**
 * Every browser that reads this host, and where. ONE source of truth: install,
 * uninstall, `nativeHostInstalled` and `status` all go through it, so no two of
 * them can disagree about the path. A platform with no candidate registers
 * nothing (exit 1) rather than writing a path no browser reads.
 */
export function browserTargets(
  env: Pick<BrowserInstallEnv, "home" | "platform" | "env">,
): BrowserTarget[] {
  const platform = env.platform ?? process.platform;
  if (platform === "darwin") {
    // macOS: one browser, written unconditionally — Chrome creates its own
    // profile directory, so a presence check would only break existing installs.
    const manifest = manifestPath(env.home);
    return [{ name: "Google Chrome", dir: macChromeDir(env.home), manifest, present: true }];
  }
  if (platform !== "linux") return [];
  const configHome = linuxConfigHome(env);
  return LINUX_BROWSERS.map((b) => {
    const dir = join(configHome, b.dir);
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

/** `no Google Chrome or Chromium found (looked for <dir>, <dir>)`. */
function noBrowserFound(targets: readonly BrowserTarget[]): string {
  const dirs = targets.map((t) => t.dir).join(", ");
  return `no Google Chrome or Chromium found (looked for ${dirs})`;
}

function noBrowserMessage(targets: readonly BrowserTarget[]): string {
  if (targets.length === 0) return "tentacle browser setup supports macOS and Linux only";
  return `${noBrowserFound(targets)} — start the browser once, then run \`tentacle browser setup\` again (Snap and Flatpak browsers are not supported)`;
}

export function extensionDir(configDir: string): string {
  return join(browserDir(configDir), "extension");
}

export function wrapperPath(configDir: string): string {
  return join(browserDir(configDir), "host");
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
  const wrapper = wrapperPath(env.configDir);
  mkdirSync(browserDir(env.configDir), { recursive: true, mode: 0o700 });
  writeFileSync(wrapper, wrapperScript(env.self, env.configDir));
  chmodSync(wrapper, 0o755);
  const out = [`host wrapper: ${wrapper}`];
  // macOS has one browser and keeps its old output; Linux names each one.
  const named = (env.platform ?? process.platform) !== "darwin";
  for (const t of targets) {
    if (!t.present) {
      out.push(`${t.name}: not found (no ${t.dir}) — skipped`);
      continue;
    }
    mkdirSync(join(t.manifest, ".."), { recursive: true });
    writeFileSync(t.manifest, manifestJson(wrapper, ids));
    out.push(named ? `host manifest (${t.name}): ${t.manifest}` : `host manifest: ${t.manifest}`);
  }
  // No background launch off macOS (browser-link.ts): say it, don't imply it.
  if (named) {
    out.push("on Linux tentacle does not start the browser: start Chrome or Chromium by hand");
  }
  const assets = env.extensionAssets ?? EXTENSION_ASSETS;
  const dest = extensionDir(env.configDir);
  rmSync(dest, { recursive: true, force: true });
  for (const [rel, content] of Object.entries(assets)) {
    const file = join(dest, rel);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, content);
  }
  out.push(
    `extension: ${dest}`,
    "next: chrome://extensions → Developer mode → Load unpacked → choose that folder",
    // The id is pinned by the manifest's key: a copy loaded from another
    // folder is the SAME extension, and keeps working with this host.
    "(already loaded from another folder? it keeps working: same key, same id)",
  );
  const store = ids[1];
  if (store !== undefined) {
    // Two copies (unpacked + store) are two extensions: both dial the host and
    // only one holds the hub, so the other's popup says «not linked».
    out.push(
      `or install it from the Chrome Web Store: https://chromewebstore.google.com/detail/${store}`,
      "(keep only one of the two copies enabled)",
    );
  }
  return out;
}

export function uninstallBrowser(env: BrowserInstallEnv): string[] {
  const removed: string[] = [];
  for (const p of [
    // Every candidate, present or not: a leftover browser dir may hold a stale one.
    ...browserTargets(env).map((t) => t.manifest),
    wrapperPath(env.configDir),
    extensionDir(env.configDir),
  ]) {
    if (existsSync(p)) {
      rmSync(p, { force: true, recursive: true });
      removed.push(p);
    }
  }
  return removed;
}

/**
 * The native host is installed and current: the manifest names THIS wrapper and
 * exactly our extension origins (a manifest written before the store id was
 * known is stale: reinstall adds it), and the wrapper exists. Pure over the files; the
 * `status` command and `browser/status` (B5b) share it.
 */
export function nativeHostInstalled(
  env: Pick<BrowserInstallEnv, "configDir" | "home" | "extensionIds" | "platform" | "env">,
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
  env: Pick<BrowserInstallEnv, "configDir" | "home" | "extensionIds" | "platform" | "env">,
): BrowserHostState {
  const targets = browserTargets(env);
  if (targets.length === 0) return "unsupported";
  const present = targets.filter((t) => t.present);
  // No browser would read it (Linux, none installed): not installed, whatever
  // manifest happens to sit on disk (e.g. one an older build wrote for macOS).
  if (present.length === 0) return "no_browser";
  const wrapper = wrapperPath(env.configDir);
  const wrapperExists = existsSync(wrapper);
  if (!wrapperExists && !present.some((t) => existsSync(t.manifest))) return "absent";
  if (!wrapperExists) return "stale";
  const want = extensionOrigins(env.extensionIds ?? browserExtensionIds());
  // EVERY present browser: one added after the install shows stale, not «installed».
  return present.every((t) => manifestCurrent(t.manifest, wrapper, want)) ? "installed" : "stale";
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

export async function statusBrowser(env: BrowserInstallEnv): Promise<string[]> {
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
  lines.push(platform === "linux" && !linked ? `${link} — start Chrome or Chromium by hand` : link);
  if (chromeManaged(env)) {
    lines.push(
      "note: this Chrome is managed by an organization — a policy may block developer-mode extensions or the debugger API",
    );
  }
  return lines;
}

/** What `remove` would delete: every candidate that exists (the old `uninstall` set). */
export function browserRemovePaths(env: BrowserInstallEnv): string[] {
  return [
    // Every candidate, present or not: a leftover browser dir may hold a stale one.
    ...browserTargets(env).map((t) => t.manifest),
    wrapperPath(env.configDir),
    extensionDir(env.configDir),
  ].filter((p) => existsSync(p));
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
        for (const l of await statusBrowser(env)) io.out(`${l}\n`);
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
    return runRemove(
      "browser",
      { paths: browserRemovePaths(env), byHand: BROWSER_BY_HAND },
      {
        out: io.out,
        err: io.err,
        remove: (p) => rmSync(p, { force: true, recursive: true }),
        ...(io.yes === true ? { yes: true } : {}),
        ...(io.ask === undefined ? {} : { ask: io.ask }),
      },
    );
  }
  if (sub === "status") {
    for (const l of await statusBrowser(env)) io.out(`${l}\n`);
    const row = browserRow(await browserFacts(env));
    const next = nextLine(row);
    if (next !== undefined) io.out(`${next}\n`);
    return rowExit(row);
  }
  io.err(`usage: ${BROWSER_USAGE}\n`);
  return 1;
}

/** The usage line (`flags.ts` `USAGE.browser` is the same string). */
export const BROWSER_USAGE = "tentacle browser setup [--yes] | status | remove [--yes]";
