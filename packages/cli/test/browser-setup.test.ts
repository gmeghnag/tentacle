import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  browserCommand,
  browserHostState,
  extensionDir,
  installBrowser,
  manifestPath,
  wrapperPath,
} from "../src/browser-install.ts";

/** `tentacle browser setup|status|remove` (docs/feat/tentacle-doctor.md). */
let root: string;
let env: Parameters<typeof installBrowser>[0];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tbs-"));
  env = {
    configDir: join(root, "cfg"),
    home: join(root, "home"),
    self: ["/opt/bin/tentacle"],
    managedPolicyPath: join(root, "no-policy.plist"),
    platform: "darwin",
    env: {},
    extensionAssets: { "manifest.json": "{}", "a/b.js": "one" },
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function io(over: { yes?: boolean; ask?: (q: string) => Promise<string> } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t), ...over },
  };
}

describe("browser setup is idempotent", () => {
  test("setup installs; the second setup says `already set up` and writes nothing", async () => {
    const first = io();
    expect(await browserCommand(["setup"], env, first.io)).toBe(0);
    expect(first.out.join("")).toContain("browser: ready");
    const before = [
      statSync(wrapperPath(env.configDir)).mtimeMs,
      statSync(manifestPath(env.home)).mtimeMs,
      statSync(join(extensionDir(env.configDir), "manifest.json")).mtimeMs,
    ];
    await Bun.sleep(15); // only to make an mtime change visible if a write happened
    const second = io();
    expect(await browserCommand(["setup"], env, second.io)).toBe(0);
    expect(second.out.join("")).toContain("browser: already set up");
    const after = [
      statSync(wrapperPath(env.configDir)).mtimeMs,
      statSync(manifestPath(env.home)).mtimeMs,
      statSync(join(extensionDir(env.configDir), "manifest.json")).mtimeMs,
    ];
    expect(after).toEqual(before);
  });

  test("a changed extension asset (an upgrade) is refreshed by setup", async () => {
    await browserCommand(["setup"], env, io().io);
    const upgraded = { ...env, extensionAssets: { "manifest.json": "{}", "a/b.js": "two" } };
    const r = io();
    expect(await browserCommand(["setup"], upgraded, r.io)).toBe(0);
    expect(r.out.join("")).not.toContain("already set up");
    expect(await Bun.file(join(extensionDir(env.configDir), "a", "b.js")).text()).toBe("two");
  });
});

describe("browserHostState", () => {
  const linux = (): typeof env => ({
    ...env,
    platform: "linux",
    env: { XDG_CONFIG_HOME: join(root, "xdg") },
  });
  test("each state", () => {
    expect(browserHostState({ ...env, platform: "freebsd" })).toBe("unsupported");
    expect(browserHostState(linux())).toBe("no_browser");
    expect(browserHostState(env)).toBe("absent");
    installBrowser(env);
    expect(browserHostState(env)).toBe("installed");
    writeFileSync(manifestPath(env.home), "{ not json");
    expect(browserHostState(env)).toBe("stale");
    rmSync(manifestPath(env.home));
    expect(browserHostState(env)).toBe("stale"); // wrapper without a manifest
  });
});

describe("browser remove", () => {
  test("--yes deletes the old `uninstall` set and names the by-hand step", async () => {
    installBrowser(env);
    const r = io({ yes: true });
    expect(await browserCommand(["remove"], env, r.io)).toBe(0);
    expect(existsSync(manifestPath(env.home))).toBe(false);
    expect(existsSync(wrapperPath(env.configDir))).toBe(false);
    expect(existsSync(extensionDir(env.configDir))).toBe(false);
    expect(r.out.join("")).toContain("chrome://extensions");
  });

  test("no terminal and no --yes: refused, nothing deleted", async () => {
    installBrowser(env);
    const r = io();
    expect(await browserCommand(["remove"], env, r.io)).toBe(2);
    expect(existsSync(manifestPath(env.home))).toBe(true);
    expect(r.err.join("")).toContain("needs a terminal");
  });

  test("ask n keeps, ask y deletes", async () => {
    installBrowser(env);
    expect(await browserCommand(["remove"], env, io({ ask: async () => "n" }).io)).toBe(130);
    expect(existsSync(wrapperPath(env.configDir))).toBe(true);
    expect(await browserCommand(["remove"], env, io({ ask: async () => "y" }).io)).toBe(0);
    expect(existsSync(wrapperPath(env.configDir))).toBe(false);
  });

  test("nothing installed: no prompt", async () => {
    mkdirSync(env.home, { recursive: true });
    const r = io({
      ask: async () => {
        throw new Error("asked");
      },
    });
    expect(await browserCommand(["remove"], env, r.io)).toBe(0);
    expect(r.out.join("")).toContain("nothing tentacle installed");
  });
});

describe("browser status exit + old verbs", () => {
  test("status: not installed → exit 1 with `next:`; installed → exit 0", async () => {
    const a = io();
    expect(await browserCommand(["status"], env, a.io)).toBe(1);
    expect(a.out.join("")).toContain("next: tentacle browser setup");
    installBrowser(env);
    expect(await browserCommand(["status"], env, io().io)).toBe(0);
  });

  test("install / uninstall are gone: usage naming setup, exit 1", async () => {
    for (const verb of ["install", "uninstall"]) {
      const r = io();
      expect(await browserCommand([verb], env, r.io)).toBe(2);
      expect(r.err.join("")).toContain("tentacle browser setup [--yes] | status | remove [--yes]");
    }
  });
});
