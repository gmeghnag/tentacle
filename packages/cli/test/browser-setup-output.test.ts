// docs/fix/browser-setup-output.md: `tentacle browser setup` points ONLY to the
// Chrome Web Store (owner 2026-12-26); the internal paths live in `status`.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BrowserInstallEnv,
  browserCommand,
  extensionDir,
  installBrowser,
  manifestPath,
  wrapperPath,
} from "../src/browser-install.ts";

const STORE_URL = "https://chromewebstore.google.com/detail/aebggkkfniebcmpflpbfhbognboocjji";
const READY = [
  "browser: ready",
  "next: install the extension from the Chrome Web Store:",
  `  ${STORE_URL}`,
  "then check: tentacle browser status",
];

let root: string;
let base: BrowserInstallEnv;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tbso-"));
  base = {
    configDir: join(root, "cfg"),
    home: join(root, "home"),
    self: ["/opt/bin/tentacle"],
    managedPolicyPath: join(root, "no-policy.plist"),
    extensionAssets: { "manifest.json": "{}" },
    env: {},
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const linux = (): BrowserInstallEnv => {
  mkdirSync(join(root, "home", ".config", "google-chrome"), { recursive: true });
  mkdirSync(join(root, "home", ".config", "chromium"), { recursive: true });
  return { ...base, platform: "linux" };
};
const win = (): BrowserInstallEnv => {
  mkdirSync(join(root, "local", "Google", "Chrome", "User Data"), { recursive: true });
  return {
    ...base,
    platform: "win32",
    env: { LOCALAPPDATA: join(root, "local") },
    registry: { run: () => ({ code: 0, stdout: "", stderr: "" }) },
  };
};

describe("setup output: the Web Store only", () => {
  for (const [name, mk] of [
    ["macOS", () => ({ ...base, platform: "darwin" }) as BrowserInstallEnv],
    ["Linux", linux],
    ["Windows", win],
  ] as const) {
    test(`${name}: exactly four lines, no paths, no unpacked route`, () => {
      expect(installBrowser(mk())).toEqual(READY);
    });
  }

  test("still writes the unpacked extension folder (developers, offline), without advertising it", () => {
    const env = { ...base, platform: "darwin" } as BrowserInstallEnv;
    expect(installBrowser(env).join("\n")).not.toContain(extensionDir(env.configDir));
    expect(existsSync(join(extensionDir(env.configDir), "manifest.json"))).toBe(true);
  });

  test("`setup` through the command prints the same four lines", async () => {
    const out: string[] = [];
    const env = { ...base, platform: "darwin" } as BrowserInstallEnv;
    expect(await browserCommand(["setup"], env, { out: (t) => out.push(t), err: () => {} })).toBe(
      0,
    );
    expect(out.join("")).toBe(`${READY.join("\n")}\n`);
  });

  test("already set up: consistent with the new output (no paths, store link only while not linked)", async () => {
    const env = { ...base, platform: "darwin" } as BrowserInstallEnv;
    await browserCommand(["setup"], env, { out: () => {}, err: () => {} });
    const out: string[] = [];
    await browserCommand(["setup"], env, { out: (t) => out.push(t), err: () => {} });
    const text = out.join("");
    expect(text).toContain("browser: already set up");
    expect(text).toContain(STORE_URL);
    expect(text).toContain("then check: tentacle browser status");
    expect(text).not.toContain(wrapperPath(env.configDir));
    expect(text).not.toContain(manifestPath(env.home));
  });
});

describe("status keeps the internal paths", () => {
  test("macOS: wrapper, manifest and the unpacked folder", async () => {
    const env = { ...base, platform: "darwin" } as BrowserInstallEnv;
    await browserCommand(["setup"], env, { out: () => {}, err: () => {} });
    const out: string[] = [];
    await browserCommand(["status"], env, { out: (t) => out.push(t), err: () => {} });
    const text = out.join("");
    expect(text).toContain(`host wrapper: ${wrapperPath(env.configDir, "darwin")}`);
    expect(text).toContain(`host manifest: ${manifestPath(env.home)}`);
    expect(text).toContain(`extension (unpacked): ${extensionDir(env.configDir)}`);
  });

  test("Linux: one manifest per present browser, named", async () => {
    const env = linux();
    await browserCommand(["setup"], env, { out: () => {}, err: () => {} });
    const out: string[] = [];
    await browserCommand(["status"], env, { out: (t) => out.push(t), err: () => {} });
    const text = out.join("");
    expect(text).toContain("host manifest (Google Chrome): ");
    expect(text).toContain("host manifest (Chromium): ");
    expect(text).not.toContain("Brave");
    expect(text).toContain("start your browser by hand");
  });

  test("Windows: the registry key too", async () => {
    const env = win();
    await browserCommand(["setup"], env, { out: () => {}, err: () => {} });
    const out: string[] = [];
    await browserCommand(["status"], env, { out: (t) => out.push(t), err: () => {} });
    expect(out.join("")).toContain("registry (Google Chrome): HKCU\\Software\\Google\\Chrome");
  });
});
