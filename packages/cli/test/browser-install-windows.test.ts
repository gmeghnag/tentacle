// Windows rows of `tentacle browser setup|status|remove` (docs/feat/windows-browser-native.md):
// a registry key per browser + a `.cmd` host, over a fake `reg.exe`.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BROWSER_HOST_NAME, browserExtensionIds } from "@tentacle/browser";
import { cmdWrapper } from "../src/browser-install-win.ts";
import {
  type BrowserInstallEnv,
  browserCommand,
  browserHostState,
  browserRemovePaths,
  installBrowser,
  wrapperPath,
} from "../src/browser-install.ts";

interface RegResult {
  code: number;
  stdout: string;
  stderr: string;
}

function fakeRegistry() {
  const keys = new Map<string, string>();
  const calls: (readonly string[])[] = [];
  const state = { failAdd: "", failDelete: false };
  return {
    keys,
    calls,
    state,
    run(args: readonly string[]): RegResult {
      calls.push(args);
      const key = args[1] ?? "";
      if (args[0] === "add") {
        if (state.failAdd !== "" && key.includes(state.failAdd)) {
          return { code: 1, stdout: "", stderr: "ERROR: Access is denied." };
        }
        keys.set(key, args[6] ?? "");
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "delete") {
        if (state.failDelete) return { code: 1, stdout: "", stderr: "denied by policy" };
        return keys.delete(key)
          ? { code: 0, stdout: "", stderr: "" }
          : { code: 1, stdout: "", stderr: "not found" };
      }
      const v = keys.get(key);
      return v === undefined
        ? { code: 1, stdout: "", stderr: "not found" }
        : { code: 0, stdout: `\r\n${key}\r\n    (Default)    REG_SZ    ${v}\r\n`, stderr: "" };
    },
  };
}

const CHROME_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${BROWSER_HOST_NAME}`;
const CHROMIUM_KEY = `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${BROWSER_HOST_NAME}`;

let root: string;
let reg: ReturnType<typeof fakeRegistry>;
let env: BrowserInstallEnv;
let manifest: string;

const mkChrome = () =>
  mkdirSync(join(root, "local", "Google", "Chrome", "User Data"), { recursive: true });
const mkChromium = () =>
  mkdirSync(join(root, "local", "Chromium", "User Data"), { recursive: true });
const quiet = { out: () => undefined, err: () => undefined };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tbiw-"));
  reg = fakeRegistry();
  env = {
    configDir: join(root, "cfg"),
    home: join(root, "home"),
    self: ["C:\\t\\tentacle.exe"],
    platform: "win32",
    env: { LOCALAPPDATA: join(root, "local") },
    registry: reg,
  };
  manifest = join(env.configDir, "browser", `${BROWSER_HOST_NAME}.json`);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("windows: registry key + .cmd host", () => {
  test("install: host.cmd + ONE manifest naming it, one reg add per present browser", () => {
    mkChrome();
    const out = installBrowser(env).join("\n");
    const cmd = wrapperPath(env.configDir, "win32");
    expect(cmd.endsWith("host.cmd")).toBe(true);
    expect(readFileSync(cmd, "utf8")).toBe(cmdWrapper(env.self, env.configDir));
    const m = JSON.parse(readFileSync(manifest, "utf8"));
    expect(m.path).toBe(cmd);
    expect(m.allowed_origins).toEqual(
      browserExtensionIds().map((id) => `chrome-extension://${id}/`),
    );
    expect(reg.calls.filter((c) => c[0] === "add")).toEqual([
      ["add", CHROME_KEY, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"],
    ]);
    expect(reg.keys.has(CHROMIUM_KEY)).toBe(false);
    expect(out).toContain("registry (Google Chrome)");
    expect(out).toContain("start Chrome");
    expect(out).not.toContain("on Linux");
  });

  test("install: both browsers present → two keys, same manifest", () => {
    mkChrome();
    mkChromium();
    installBrowser(env);
    expect([...reg.keys.keys()].sort()).toEqual([CHROME_KEY, CHROMIUM_KEY].sort());
    expect(reg.keys.get(CHROMIUM_KEY)).toBe(manifest);
  });

  test("install: no browser → exit 1 naming the dirs, zero reg calls, no file", async () => {
    const err: string[] = [];
    expect(
      await browserCommand(["setup"], env, { out: () => undefined, err: (t) => err.push(t) }),
    ).toBe(1);
    expect(err.join("")).toContain("no Google Chrome or Chromium found");
    expect(err.join("")).toContain("User Data");
    expect(reg.calls).toEqual([]);
    expect(existsSync(env.configDir)).toBe(false);
  });

  test("install: a path with a percent is refused before any write", async () => {
    mkChrome();
    const err: string[] = [];
    const bad = { ...env, self: ["C:\\50%\\t.exe"] };
    expect(
      await browserCommand(["setup"], bad, { out: () => undefined, err: (t) => err.push(t) }),
    ).toBe(1);
    expect(reg.calls).toEqual([]);
    expect(existsSync(env.configDir)).toBe(false);
  });

  test("install: reg add fails → exit 1 with reg's stderr, stale, rerun converges", async () => {
    mkChrome();
    reg.state.failAdd = "Google";
    const err: string[] = [];
    const io = { out: () => undefined, err: (t: string) => err.push(t) };
    expect(await browserCommand(["setup"], env, io)).toBe(1);
    expect(err.join("")).toContain("could not register");
    expect(err.join("")).toContain("Access is denied");
    expect(browserHostState(env)).toBe("stale");
    reg.state.failAdd = "";
    expect(await browserCommand(["setup"], env, io)).toBe(0);
    expect(browserHostState(env)).toBe("installed");
  });

  test("install is idempotent: the second setup adds nothing", async () => {
    mkChrome();
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), err: () => undefined };
    expect(await browserCommand(["setup"], env, io)).toBe(0);
    const adds = reg.calls.filter((c) => c[0] === "add").length;
    expect(await browserCommand(["setup"], env, io)).toBe(0);
    expect(out.join("")).toContain("already set up");
    expect(reg.calls.filter((c) => c[0] === "add").length).toBe(adds);
  });

  test("state: installed / other case / key elsewhere / key missing", () => {
    mkChrome();
    installBrowser(env);
    expect(browserHostState(env)).toBe("installed");
    reg.keys.set(CHROME_KEY, manifest.toUpperCase());
    expect(browserHostState(env)).toBe("installed");
    reg.keys.set(CHROME_KEY, "C:\\elsewhere\\m.json");
    expect(browserHostState(env)).toBe("stale");
    reg.keys.delete(CHROME_KEY);
    expect(browserHostState(env)).toBe("stale");
  });

  test("remove: lists the key + files; --yes deletes both; a second remove has nothing", async () => {
    mkChrome();
    installBrowser(env);
    expect(browserRemovePaths(env)).toContain(CHROME_KEY);
    expect(browserRemovePaths(env)).not.toContain(CHROMIUM_KEY);
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), err: () => undefined, yes: true };
    expect(await browserCommand(["remove"], env, io)).toBe(0);
    expect(out.join("")).toContain(CHROME_KEY);
    expect(reg.keys.size).toBe(0);
    expect(existsSync(manifest)).toBe(false);
    expect(existsSync(wrapperPath(env.configDir, "win32"))).toBe(false);
    const deletes = reg.calls.filter((c) => c[0] === "delete").length;
    out.length = 0;
    expect(await browserCommand(["remove"], env, io)).toBe(0);
    expect(out.join("")).toContain("nothing tentacle installed to remove");
    expect(reg.calls.filter((c) => c[0] === "delete").length).toBe(deletes);
  });

  test("remove: a failing reg delete is reported (exit 1), not swallowed", async () => {
    mkChrome();
    installBrowser(env);
    reg.state.failDelete = true;
    const err: string[] = [];
    const io = { out: () => undefined, err: (t: string) => err.push(t), yes: true };
    expect(await browserCommand(["remove"], env, io)).toBe(1);
    expect(err.join("")).toContain("denied by policy");
  });

  test("remove: never touches a key of another host name", async () => {
    mkChrome();
    installBrowser(env);
    const other = "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\other.host";
    reg.keys.set(other, "C:\\o.json");
    await browserCommand(["remove"], env, { ...quiet, yes: true });
    expect(reg.keys.get(other)).toBe("C:\\o.json");
  });
});
