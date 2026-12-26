import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  BROWSER_EXTENSION_ID,
  BROWSER_HOST_NAME,
  BROWSER_HOST_SUBCOMMAND,
  browserExtensionIds,
} from "@tentacle/browser";
import { expectPosixMode } from "../../../scripts/test/support/posix-only.ts";
import { EXTENSION_ASSETS } from "../src/browser-extension-assets.ts";
import {
  browserCommand,
  installBrowser,
  manifestPath,
  statusBrowser,
  uninstallBrowser,
  wrapperPath,
  wrapperScript,
} from "../src/browser-install.ts";
import { main } from "../src/main.ts";

let root: string;
let env: Parameters<typeof installBrowser>[0];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tbi-"));
  env = {
    configDir: join(root, "cfg"),
    home: join(root, "home"),
    self: ["/opt/my bin/bun", "/src/main.ts"],
    managedPolicyPath: join(root, "no-policy.plist"),
    // Pinned: the suite must not follow the host's platform (Linux CI, macOS here).
    platform: "darwin",
    env: {},
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("browser install copies the extension", () => {
  test("unpacked extension lands in <configDir>/browser/extension; uninstall removes it", () => {
    const lines = installBrowser(env);
    const dest = join(env.configDir, "browser", "extension");
    expect(existsSync(join(dest, "manifest.json"))).toBe(true);
    expect(existsSync(join(dest, "src", "background.js"))).toBe(true);
    expect(existsSync(join(dest, "package.json"))).toBe(false);
    expect(lines.join("\n")).not.toContain("Load unpacked"); // the store is the only route advertised
    uninstallBrowser(env);
    expect(existsSync(dest)).toBe(false);
  });

  test("B5: the EMBEDDED table holds every extension file, byte-equal — install needs no checkout", () => {
    const app = join(import.meta.dir, "..", "..", "..", "apps", "browser-extension");
    const onDisk = [
      "manifest.json",
      ...["src", "icons"].flatMap((dir) => readdirSync(join(app, dir)).map((f) => `${dir}/${f}`)),
    ].sort();
    expect(Object.keys(EXTENSION_ASSETS).sort()).toEqual(onDisk);
    for (const rel of onDisk) {
      const asset = EXTENSION_ASSETS[rel] ?? "";
      // As base64, so a mismatch is compared byte for byte (PNGs are binary).
      expect(Buffer.from(asset).toString("base64")).toBe(
        readFileSync(join(app, rel)).toString("base64"),
      );
    }
    // Install writes the table, whatever is (not) next to this build.
    installBrowser({ ...env, extensionAssets: { "manifest.json": "{}", "src/a.js": "x" } });
    const dest = join(env.configDir, "browser", "extension");
    expect(readFileSync(join(dest, "src", "a.js"), "utf8")).toBe("x");
    expect(existsSync(wrapperPath(env.configDir))).toBe(true);
  });
});

// Chrome refuses to load an extension whose manifest names a file that is not there.
describe("browser install writes the icons", () => {
  const app = join(import.meta.dir, "..", "..", "..", "apps", "browser-extension");

  test("every icon the INSTALLED manifest names is written, byte-exact PNG", () => {
    installBrowser(env);
    const dest = join(env.configDir, "browser", "extension");
    const manifest = JSON.parse(readFileSync(join(dest, "manifest.json"), "utf8")) as {
      icons?: Record<string, string>;
      action?: { default_icon?: Record<string, string> };
    };
    const named = [
      ...Object.values(manifest.icons ?? {}),
      ...Object.values(manifest.action?.default_icon ?? {}),
    ];
    expect(Object.keys(manifest.icons ?? {})).toEqual(["16", "32", "48", "128"]);
    for (const rel of named) {
      const file = join(dest, rel);
      expect(existsSync(file)).toBe(true);
      if (existsSync(file)) {
        const bytes = readFileSync(file);
        expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
        expect(bytes.toString("base64")).toBe(readFileSync(join(app, rel)).toString("base64"));
      }
    }
  });
});

describe("tentacle browser install / status / uninstall", () => {
  test("the manifest names ONLY the pinned origin and the absolute wrapper, no wildcard", () => {
    installBrowser(env);
    const m = JSON.parse(readFileSync(manifestPath(env.home), "utf8"));
    expect(m).toEqual({
      name: BROWSER_HOST_NAME,
      description: "tentacle browser host",
      path: wrapperPath(env.configDir),
      type: "stdio",
      allowed_origins: browserExtensionIds().map((id) => `chrome-extension://${id}/`),
    });
    expect(m.allowed_origins[0]).toBe(`chrome-extension://${BROWSER_EXTENSION_ID}/`);
    // Absolute, not POSIX-spelled: a drive-letter path is absolute too.
    expect(isAbsolute(m.path)).toBe(true);
    expect(JSON.stringify(m)).not.toContain("*");
  });

  test("store id known → the manifest allows BOTH the dev and the store copy, nothing else", () => {
    const STORE = "abcdefghijklmnopabcdefghijklmnop";
    const both = { ...env, extensionIds: browserExtensionIds(STORE) };
    installBrowser(both);
    const m = JSON.parse(readFileSync(manifestPath(env.home), "utf8"));
    expect(m.allowed_origins).toEqual([
      `chrome-extension://${BROWSER_EXTENSION_ID}/`,
      `chrome-extension://${STORE}/`,
    ]);
    expect(JSON.stringify(m)).not.toContain("*");
  });

  test("setup points at the Web Store only, whatever ids the host serves", () => {
    const STORE = "abcdefghijklmnopabcdefghijklmnop";
    for (const ids of [[BROWSER_EXTENSION_ID], browserExtensionIds(STORE)]) {
      const out = installBrowser({ ...env, extensionIds: ids }).join("\n");
      expect(out).toContain(
        "https://chromewebstore.google.com/detail/aebggkkfniebcmpflpbfhbognboocjji",
      );
      expect(out).not.toContain("only one");
    }
  });

  test("status: a manifest written before the store id was known is stale (reinstall adds it)", async () => {
    const STORE = "abcdefghijklmnopabcdefghijklmnop";
    installBrowser({ ...env, extensionIds: [BROWSER_EXTENSION_ID] });
    const both = { ...env, extensionIds: browserExtensionIds(STORE) };
    expect((await statusBrowser(both))[0]).toContain("stale");
    installBrowser(both);
    expect((await statusBrowser(both))[0]).toBe("native host: installed");
    // An extra origin we did not write is stale too (only ours, exactly).
    const m = JSON.parse(readFileSync(manifestPath(env.home), "utf8"));
    m.allowed_origins.push("chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/");
    writeFileSync(manifestPath(env.home), JSON.stringify(m));
    expect((await statusBrowser(both))[0]).toContain("stale");
    // Same count, wrong second origin: stale too.
    m.allowed_origins = [
      m.allowed_origins[0],
      "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/",
    ];
    writeFileSync(manifestPath(env.home), JSON.stringify(m));
    expect((await statusBrowser(both))[0]).toContain("stale");
  });

  test("the wrapper is executable, quotes the command, pins the config dir, forwards argv", () => {
    installBrowser(env);
    const w = wrapperPath(env.configDir);
    // NTFS has no POSIX bits, so the executable bit is a POSIX-side assertion.
    expectPosixMode(() => statSync(w).mode & 0o777, 0o755);
    const text = readFileSync(w, "utf8");
    expect(text).toBe(wrapperScript(env.self, env.configDir));
    expect(text).toContain("'/opt/my bin/bun' '/src/main.ts' __browser-host \"$@\"");
    expect(text).toContain(`export TENTACLE_CONFIG_DIR='${env.configDir}'`);
  });

  test("status: not installed → hint; installed → ok; stale origin → reinstall hint; managed note", async () => {
    expect((await statusBrowser(env))[0]).toContain("not installed");
    installBrowser(env);
    expect((await statusBrowser(env))[0]).toBe("native host: installed");
    // A manifest naming another extension id is stale.
    writeFileSync(
      manifestPath(env.home),
      JSON.stringify({
        path: wrapperPath(env.configDir),
        allowed_origins: ["chrome-extension://zzz/"],
      }),
    );
    expect((await statusBrowser(env))[0]).toContain("stale");
    writeFileSync(env.managedPolicyPath ?? "", "x");
    expect((await statusBrowser(env)).join("\n")).toContain("managed by an organization");
  });

  test("uninstall removes both files and is a no-op the second time", () => {
    installBrowser(env);
    expect(uninstallBrowser(env)).toHaveLength(3);
    expect(existsSync(manifestPath(env.home))).toBe(false);
    expect(existsSync(wrapperPath(env.configDir))).toBe(false);
    expect(uninstallBrowser(env)).toEqual([]);
  });

  test("the command: unknown subcommand → usage, exit 1", async () => {
    const err: string[] = [];
    expect(
      await browserCommand(["frobnicate"], env, { out: () => {}, err: (t) => err.push(t) }),
    ).toBe(2);
    expect(err.join("")).toContain("usage: tentacle browser");
  });
});

// Chrome runs the wrapper → THIS binary with the hidden word: the dispatch must
// exist for the SAME constant the wrapper writes, before any config is loaded.
describe("cli main: the hidden browser-host subcommand", () => {
  test("dispatched before config: no/wrong origin → exit 1, nothing scaffolded", async () => {
    const freshConfigDir = join(root, "fresh");
    const saved = process.env.TENTACLE_CONFIG_DIR;
    process.env.TENTACLE_CONFIG_DIR = freshConfigDir;
    const launch = process.cwd();
    process.chdir(root);
    try {
      const err: string[] = [];
      const io = { out: () => {}, err: (t: string) => err.push(t) };
      expect(await main(["bun", "cli", BROWSER_HOST_SUBCOMMAND], io)).toBe(1);
      expect(err.join("")).toContain("unexpected caller origin");
      expect(existsSync(join(freshConfigDir, "config.jsonc"))).toBe(false);
    } finally {
      process.chdir(launch);
      const key = "TENTACLE_CONFIG_DIR";
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    }
  });
});

// Linux (docs/fix/browser-install-linux.md): the per-user host manifests live
// under the browser's user data directory — <config home>/<browser> — config
// home being ~/.config by default. Every Chromium-family browser that reads that
// layout is served (fix/browser-setup-linux-browsers). Paths are spelled out
// literally here: this file pins the contract, it does not echo it.
const BROWSER_DIR_NAMES = {
  "google-chrome": "Google Chrome",
  chromium: "Chromium",
  "google-chrome-beta": "Google Chrome Beta",
  "google-chrome-unstable": "Google Chrome Dev",
  "BraveSoftware/Brave-Browser": "Brave",
  "microsoft-edge": "Microsoft Edge",
  "microsoft-edge-beta": "Microsoft Edge Beta",
  "microsoft-edge-dev": "Microsoft Edge Dev",
} as const;
const LINUX_BROWSERS = [
  "google-chrome",
  "chromium",
  "google-chrome-beta",
  "google-chrome-unstable",
  "BraveSoftware/Brave-Browser",
  "microsoft-edge",
  "microsoft-edge-beta",
  "microsoft-edge-dev",
] as const;

function linux(extra: Record<string, unknown> = {}) {
  return { ...env, platform: "linux" as const, env: {}, ...extra };
}

/** `<config home>/<browser>` — the browser's user data directory. */
function browserDirOf(configHome: string, browser: string): string {
  return join(configHome, browser);
}

function manifestOf(configHome: string, browser: string): string {
  return join(configHome, browser, "NativeMessagingHosts", `${BROWSER_HOST_NAME}.json`);
}

function makeBrowserDirs(configHome: string, browsers: readonly string[]): void {
  for (const b of browsers) mkdirSync(browserDirOf(configHome, b), { recursive: true });
}

function manifestBody(): unknown {
  return {
    name: BROWSER_HOST_NAME,
    description: "tentacle browser host",
    path: wrapperPath(env.configDir),
    type: "stdio",
    allowed_origins: browserExtensionIds().map((id) => `chrome-extension://${id}/`),
  };
}

describe("tentacle browser install on Linux (docs/fix/browser-install-linux.md)", () => {
  test("every browser present → one manifest each, nothing under Library", async () => {
    const cfg = join(env.home, ".config");
    makeBrowserDirs(cfg, LINUX_BROWSERS);
    installBrowser(linux());
    const out = (await statusBrowser(linux())).join("\n");
    expect(out.match(/host manifest \(/gu) ?? []).toHaveLength(LINUX_BROWSERS.length);
    for (const b of LINUX_BROWSERS) {
      const p = manifestOf(cfg, b);
      expect(existsSync(p)).toBe(true);
      expect(JSON.parse(readFileSync(p, "utf8"))).toEqual(manifestBody());
      expect(out).toContain(`host manifest (${BROWSER_DIR_NAMES[b]}): ${p}`);
    }
    expect(out).not.toContain("skipped");
    expect(existsSync(join(env.home, "Library"))).toBe(false);
  });

  // Each browser ALONE powers a working install — that is the fix: a home with
  // only Brave (or Edge, or Chrome Beta) must not throw.
  test("each browser alone → its manifest; every other dir is NOT created and not listed", async () => {
    for (const present of LINUX_BROWSERS) {
      const home = join(root, `only-${present.replaceAll("/", "-")}`);
      const cfg = join(home, ".config");
      makeBrowserDirs(cfg, [present]);
      installBrowser(linux({ home }));
      const out = (await statusBrowser(linux({ home }))).join("\n");
      expect(existsSync(manifestOf(cfg, present))).toBe(true);
      expect(JSON.parse(readFileSync(manifestOf(cfg, present), "utf8"))).toEqual(manifestBody());
      expect(out).toContain(
        `host manifest (${BROWSER_DIR_NAMES[present]}): ${manifestOf(cfg, present)}`,
      );
      expect(out.match(/host manifest \(/gu) ?? []).toHaveLength(1);
      for (const absent of LINUX_BROWSERS.filter((b) => b !== present)) {
        expect(existsSync(browserDirOf(cfg, absent))).toBe(false);
        expect(out).not.toContain(`host manifest (${BROWSER_DIR_NAMES[absent]})`);
      }
      expect(existsSync(join(home, "Library"))).toBe(false);
    }
  });

  test("no browser at all → exit 1, all eight dirs named, nothing written at all", async () => {
    const err: string[] = [];
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), err: (t: string) => err.push(t) };
    expect(await browserCommand(["setup"], linux(), io)).toBe(1);
    const e = err.join("");
    const cfg = join(env.home, ".config");
    // The old head («no Google Chrome or Chromium found») is false for a list
    // that is the whole Chromium family (decision 3).
    expect(e).toContain("no supported browser found");
    expect(e).not.toContain("no Google Chrome or Chromium found");
    for (const b of LINUX_BROWSERS) expect(e).toContain(browserDirOf(cfg, b));
    expect(e).toContain("Snap and Flatpak");
    expect(e).toContain("start the browser once");
    expect(out.join("")).toBe("");
    expect(existsSync(env.configDir)).toBe(false);
    expect(existsSync(wrapperPath(env.configDir))).toBe(false);
    expect(existsSync(join(env.configDir, "browser", "extension"))).toBe(false);
    expect(existsSync(cfg)).toBe(false);
    expect(existsSync(join(env.home, "Library"))).toBe(false);
  });

  test("config home: XDG honoured, CHROME_CONFIG_HOME wins, relative/empty ignored", async () => {
    const xdg = join(root, "xdg");
    makeBrowserDirs(xdg, ["google-chrome"]);
    const viaXdg = linux({ env: { XDG_CONFIG_HOME: xdg } });
    installBrowser(viaXdg);
    expect(existsSync(manifestOf(xdg, "google-chrome"))).toBe(true);
    expect(existsSync(join(env.home, ".config"))).toBe(false);
    expect((await statusBrowser(viaXdg))[0]).toBe("native host: installed");

    // CHROME_CONFIG_HOME is Chrome/Chromium's own and takes precedence.
    const cch = join(root, "cch");
    makeBrowserDirs(cch, ["chromium"]);
    installBrowser(linux({ env: { CHROME_CONFIG_HOME: cch, XDG_CONFIG_HOME: xdg } }));
    expect(existsSync(manifestOf(cch, "chromium"))).toBe(true);
    expect(existsSync(manifestOf(xdg, "chromium"))).toBe(false);

    // A relative or empty variable is not a config home: fall back to ~/.config.
    const cases = [{ XDG_CONFIG_HOME: "rel/cfg" }, { XDG_CONFIG_HOME: "", CHROME_CONFIG_HOME: "" }];
    for (const [i, vars] of cases.entries()) {
      const home = join(root, `rel-${i}`);
      const cfg = join(home, ".config");
      makeBrowserDirs(cfg, ["google-chrome"]);
      installBrowser(linux({ home, env: vars }));
      expect(existsSync(manifestOf(cfg, "google-chrome"))).toBe(true);
    }
    expect(existsSync(join(root, "rel"))).toBe(false);
  });

  // The production call sites pass no `env` at all (main.ts, serve.ts,
  // worker.ts), so the seam's DEFAULT is the contract: `process.env` — an
  // injected `{}` in every other test cannot stand in for it (Review round 1).
  const prodShape = () => {
    const { configDir, home, self, managedPolicyPath } = env;
    return { configDir, home, self, managedPolicyPath, platform: "linux" as const };
  };
  function withProcessVars<T>(vars: Record<string, string | undefined>, run: () => T): T {
    const keys = ["XDG_CONFIG_HOME", "CHROME_CONFIG_HOME"];
    const saved = keys.map((k) => process.env[k]);
    for (const k of keys) {
      const v = vars[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      return run();
    } finally {
      for (const [i, k] of keys.entries()) {
        const v = saved[i];
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }

  test("no injected env → the CONFIG HOME comes from process.env, install and status agree", async () => {
    const xdg = join(root, "xdg-proc");
    makeBrowserDirs(xdg, ["google-chrome"]);
    const prod = prodShape();
    withProcessVars({ XDG_CONFIG_HOME: xdg }, () => installBrowser(prod));
    expect(existsSync(manifestOf(xdg, "google-chrome"))).toBe(true);
    expect(existsSync(join(env.home, ".config"))).toBe(false);
    const status = await withProcessVars({ XDG_CONFIG_HOME: xdg }, () => statusBrowser(prod));
    expect(status[0]).toBe("native host: installed");
  });

  test("no injected env: a leftover ~/.config/google-chrome never beats $XDG_CONFIG_HOME", () => {
    const xdg = join(root, "xdg-proc2");
    makeBrowserDirs(xdg, ["google-chrome"]);
    const legacy = join(env.home, ".config");
    makeBrowserDirs(legacy, ["google-chrome"]);
    withProcessVars({ XDG_CONFIG_HOME: xdg }, () => installBrowser(prodShape()));
    expect(existsSync(manifestOf(xdg, "google-chrome"))).toBe(true);
    expect(existsSync(manifestOf(legacy, "google-chrome"))).toBe(false);
  });

  test("status: installed with both; stale when one is lost; stale when a browser appears later", async () => {
    const cfg = join(env.home, ".config");
    makeBrowserDirs(cfg, LINUX_BROWSERS);
    installBrowser(linux());
    expect((await statusBrowser(linux()))[0]).toBe("native host: installed");
    // Decision 5: «installed» needs EVERY present browser — a lost manifest is
    // stale, never a false «installed».
    for (const b of LINUX_BROWSERS) {
      const p = manifestOf(cfg, b);
      const saved = readFileSync(p, "utf8");
      rmSync(p);
      expect((await statusBrowser(linux()))[0]).toContain("stale");
      writeFileSync(p, saved);
    }
    // A browser installed later shows stale until reinstalled.
    const late = join(root, "late");
    const lateCfg = join(late, ".config");
    makeBrowserDirs(lateCfg, ["chromium"]);
    installBrowser(linux({ home: late }));
    expect((await statusBrowser(linux({ home: late })))[0]).toBe("native host: installed");
    makeBrowserDirs(lateCfg, ["google-chrome"]);
    expect((await statusBrowser(linux({ home: late })))[0]).toContain("stale");
    installBrowser(linux({ home: late }));
    expect((await statusBrowser(linux({ home: late })))[0]).toBe("native host: installed");
  });

  test("status: a valid macOS-path manifest is NOT installed on Linux, and says why", async () => {
    installBrowser(env); // writes ~/Library/Application Support/Google/Chrome/...
    expect(existsSync(manifestPath(env.home))).toBe(true);
    const [first, second] = await statusBrowser(linux());
    expect(first).toContain("native host: not installed");
    expect(first).toContain("no supported browser found");
    expect(first).not.toContain("no Google Chrome or Chromium found");
    expect(first).toContain(browserDirOf(join(env.home, ".config"), "google-chrome"));
    // It must not send the user to an install that would fail.
    expect(first).not.toContain("run `tentacle browser setup`");
    expect(second).toContain("not running");
    expect(second).toContain("by hand");
  });

  test("uninstall removes every browser's manifest, the wrapper and the extension; dirs stay", () => {
    const cfg = join(env.home, ".config");
    makeBrowserDirs(cfg, LINUX_BROWSERS);
    installBrowser(linux());
    const removed = uninstallBrowser(linux());
    // Eight manifests + the wrapper + the extension.
    expect(removed).toHaveLength(LINUX_BROWSERS.length + 2);
    for (const b of LINUX_BROWSERS) {
      expect(removed).toContain(manifestOf(cfg, b));
      expect(existsSync(manifestOf(cfg, b))).toBe(false);
      // The browser's own directory is the browser's, not ours.
      expect(existsSync(browserDirOf(cfg, b))).toBe(true);
    }
    expect(removed).toContain(wrapperPath(env.configDir));
    expect(removed).toContain(join(env.configDir, "browser", "extension"));
    expect(uninstallBrowser(linux())).toEqual([]);
  });

  test("Brave alone: setup → installed; uninstall removes the Brave manifest", async () => {
    const cfg = join(env.home, ".config");
    const brave = "BraveSoftware/Brave-Browser";
    makeBrowserDirs(cfg, [brave]);
    installBrowser(linux());
    expect(existsSync(manifestOf(cfg, brave))).toBe(true);
    expect((await statusBrowser(linux()))[0]).toBe("native host: installed");
    const removed = uninstallBrowser(linux());
    expect(removed).toContain(manifestOf(cfg, brave));
    expect(existsSync(manifestOf(cfg, brave))).toBe(false);
    // The browser's own directory is the browser's, not ours.
    expect(existsSync(browserDirOf(cfg, brave))).toBe(true);
    expect((await statusBrowser(linux()))[0]).toContain("not installed");
  });

  // CHROME_CONFIG_HOME is Chrome's own: Brave reads $XDG_CONFIG_HOME only
  // (brave-core chromium_src/chrome/common/chrome_paths_linux.cc), so it must be
  // found under the XDG home whatever the Chrome family's variable says.
  test("CHROME_CONFIG_HOME moves the Chrome family's home, never Brave's", async () => {
    const cch = join(root, "cch-brave");
    const xdg = join(root, "xdg-brave");
    const brave = "BraveSoftware/Brave-Browser";
    makeBrowserDirs(xdg, [brave]);
    const vars = linux({ env: { CHROME_CONFIG_HOME: cch, XDG_CONFIG_HOME: xdg } });
    installBrowser(vars);
    const out = (await statusBrowser(vars)).join("\n");
    expect(existsSync(manifestOf(xdg, brave))).toBe(true);
    expect(out).toContain(`host manifest (Brave): ${manifestOf(xdg, brave)}`);
    // Chrome is looked for under CHROME_CONFIG_HOME (which holds nothing here).
    expect(out).not.toContain("host manifest (Google Chrome)");
    expect(existsSync(browserDirOf(cch, "google-chrome"))).toBe(false);
  });

  test("a managed-Chrome policy is a macOS note only: no «managed» line on Linux", async () => {
    writeFileSync(env.managedPolicyPath ?? "", "x");
    expect((await statusBrowser(env)).join("\n")).toContain("managed by an organization");
    expect((await statusBrowser(linux())).join("\n")).not.toContain("managed by an organization");
  });

  test("«start it by hand» is said on Linux (install + not-running status), never on macOS", async () => {
    makeBrowserDirs(join(env.home, ".config"), LINUX_BROWSERS);
    // Setup no longer says it (it ends with `then check: … status`, which does).
    expect(installBrowser(linux()).join("\n")).not.toContain("by hand");
    expect((await statusBrowser(linux()))[1]).toContain("start your browser by hand");
    expect(installBrowser(env).join("\n")).not.toContain("by hand");
    expect((await statusBrowser(env))[1]).not.toContain("by hand");
  });

  test("darwin unchanged: an empty home still installs (no presence check)", async () => {
    const home = join(root, "ghost-home");
    expect(installBrowser({ ...env, home })[0]).toBe("browser: ready");
    const out = (await statusBrowser({ ...env, home })).join("\n");
    expect(out).toContain("host manifest: ");
    expect(out).not.toContain("by hand");
    expect(
      existsSync(
        join(home, "Library", "Application Support", "Google", "Chrome", "NativeMessagingHosts"),
      ),
    ).toBe(true);
  });

  test("an unsupported platform → exit 1 with one clear message, nothing written", async () => {
    const err: string[] = [];
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), err: (t: string) => err.push(t) };
    expect(await browserCommand(["setup"], { ...env, platform: "freebsd" }, io)).toBe(1);
    expect(err.join("")).toContain("supports macOS, Linux and Windows only");
    expect(out.join("")).toBe("");
    expect(existsSync(env.configDir)).toBe(false);
  });
});
