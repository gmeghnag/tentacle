/**
 * The e2e build compiles the simulator app for the host arch only
 * (docs/fix/e2e-sim-arm64.md). A fake `spawn` pins the wiring of
 * `buildAndInstall`; no real xcodebuild. The effect on the compiled archs is
 * proven by the real build, not here.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { type BuildSpawn, REPO, buildAndInstall, xcodeBuildAndInstall } from "../e2e/run.ts";

const RUN_DIR = join(REPO, ".tentacle", "tmp", "e2e-sim-arm64");
const UDID = "00000000-0000-0000-0000-000000000000";
const KEY = "XCODE_XCCONFIG_FILE";

type Call = { argv: string[]; env: Record<string, string> };

/** Records every spawn; each child exits with the next code (default 0). */
function recorder(...codes: number[]): { calls: Call[]; spawn: BuildSpawn } {
  const calls: Call[] = [];
  const spawn: BuildSpawn = (argv, options) => {
    calls.push({ argv, env: { ...options.env } });
    return { exited: Promise.resolve(codes[calls.length - 1] ?? 0) };
  };
  return { calls, spawn };
}

async function runIosCall(): Promise<Call> {
  const { calls, spawn } = recorder();
  expect(await buildAndInstall(UDID, RUN_DIR, 26, spawn)).toBe(0);
  const call = calls.find((c) => c.argv.includes("run:ios"));
  if (!call) {
    throw new Error("run:ios was not spawned");
  }
  return call;
}

let inherited: string | undefined;

beforeEach(() => {
  inherited = process.env[KEY];
  delete process.env[KEY];
});

afterEach(() => {
  if (inherited === undefined) {
    delete process.env[KEY];
  } else {
    process.env[KEY] = inherited;
  }
});

describe("e2e simulator build arch", () => {
  test("run:ios gets XCODE_XCCONFIG_FILE, an absolute path to an existing file", async () => {
    const file = (await runIosCall()).env[KEY] ?? "";
    expect(isAbsolute(file)).toBe(true);
    expect(existsSync(file)).toBe(true);
  });

  test("the xcconfig holds only the simulator-conditional active-arch setting", async () => {
    const file = (await runIosCall()).env[KEY] ?? "";
    const settings = readFileSync(file, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("//"));
    expect(settings).toEqual(["ONLY_ACTIVE_ARCH[sdk=iphonesimulator*] = YES"]);
  });

  test("the build stays Release on the given device", async () => {
    const { argv } = await runIosCall();
    expect(argv[argv.indexOf("--configuration") + 1]).toBe("Release");
    expect(argv[argv.indexOf("--device") + 1]).toBe(UDID);
  });

  test("prebuild's env is not given the xcconfig", async () => {
    const { calls, spawn } = recorder();
    await buildAndInstall(UDID, RUN_DIR, 26, spawn);
    expect(calls[0]?.argv).toContain("prebuild");
    expect(calls[0]?.env[KEY]).toBeUndefined();
  });

  test("a failed prebuild returns its code and never spawns run:ios", async () => {
    const { calls, spawn } = recorder(7);
    expect(await buildAndInstall(UDID, RUN_DIR, 26, spawn)).toBe(7);
    expect(calls).toHaveLength(1);
  });

  test("an inherited XCODE_XCCONFIG_FILE is replaced, with one log line", async () => {
    process.env[KEY] = "/nonexistent/other.xcconfig";
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const file = (await runIosCall()).env[KEY] ?? "";
      expect(file).not.toBe("/nonexistent/other.xcconfig");
      expect(existsSync(file)).toBe(true);
      expect(log).toHaveBeenCalledTimes(1);
      expect(String(log.mock.calls[0]?.[0])).toContain("/nonexistent/other.xcconfig");
    } finally {
      log.mockRestore();
    }
  });

  test("no log line when nothing was inherited", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await runIosCall();
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

/**
 * The remote prepare build (docs/feat/m1-app-build.md, Review HIGH 1): `expo
 * run:ios` asks System Events through `osascript` after a good build, which has
 * no TCC grant over ssh. So the prepare child builds with `xcodebuild` and
 * installs with `simctl install`: nothing it spawns may be `run:ios` or osascript.
 */
describe("e2e remote build: xcodebuild + simctl install, never expo run:ios", () => {
  const IOS_DIR = join(RUN_DIR, "xcode-ios");
  const PRODUCTS = join(IOS_DIR, "build", "Build", "Products", "Release-iphonesimulator");

  /** Like `recorder`, but a successful xcodebuild leaves a built app behind. */
  function xcodeRecorder(...codes: number[]): { calls: Call[]; spawn: BuildSpawn } {
    const calls: Call[] = [];
    const spawn: BuildSpawn = (argv, options) => {
      calls.push({ argv, env: { ...options.env } });
      const code = codes[calls.length - 1] ?? 0;
      if (argv[0] === "xcodebuild" && code === 0) {
        mkdirSync(join(PRODUCTS, "tentacle.app"), { recursive: true });
        writeFileSync(join(PRODUCTS, "tentacle.app", "Info.plist"), "");
      }
      return { exited: Promise.resolve(code) };
    };
    return { calls, spawn };
  }

  beforeEach(() => {
    rmSync(IOS_DIR, { recursive: true, force: true });
    mkdirSync(join(IOS_DIR, "tentacle.xcworkspace"), { recursive: true });
    mkdirSync(join(IOS_DIR, "tentacle.xcodeproj"), { recursive: true });
  });

  afterEach(() => {
    rmSync(IOS_DIR, { recursive: true, force: true });
  });

  const banned = (calls: Call[]): string[][] =>
    calls
      .map((c) => c.argv)
      .filter((argv) => argv.some((a) => a === "run:ios" || a.includes("osascript")));

  test("prebuild, pods, xcodebuild for the device, then simctl install of the built app", async () => {
    const { calls, spawn } = xcodeRecorder();
    const result = await xcodeBuildAndInstall(UDID, RUN_DIR, 26, spawn, IOS_DIR);
    expect(banned(calls)).toEqual([]);
    const app = join(PRODUCTS, "tentacle.app");
    expect(result).toEqual({ code: 0, appPath: app });
    expect(calls.map((c) => c.argv[0]?.split("/").pop())).toEqual([
      "expo",
      "pod",
      "xcodebuild",
      "xcrun",
    ]);
    const xcode = calls[2]?.argv ?? [];
    expect(xcode[xcode.indexOf("-workspace") + 1]).toBe(join(IOS_DIR, "tentacle.xcworkspace"));
    expect(xcode[xcode.indexOf("-scheme") + 1]).toBe("tentacle");
    expect(xcode[xcode.indexOf("-configuration") + 1]).toBe("Release");
    expect(xcode[xcode.indexOf("-sdk") + 1]).toBe("iphonesimulator");
    expect(xcode[xcode.indexOf("-destination") + 1]).toBe(`id=${UDID}`);
    expect(existsSync(calls[2]?.env[KEY] ?? "")).toBe(true);
    expect(calls[3]?.argv).toEqual(["xcrun", "simctl", "install", UDID, app]);
  });

  test("a failed xcodebuild returns its code and installs nothing", async () => {
    const { calls, spawn } = xcodeRecorder(0, 0, 65);
    const result = await xcodeBuildAndInstall(UDID, RUN_DIR, 26, spawn, IOS_DIR);
    expect(result).toEqual({ code: 65, appPath: undefined });
    expect(calls).toHaveLength(3);
    expect(banned(calls)).toEqual([]);
  });

  test("a failed install returns its code", async () => {
    const { spawn } = xcodeRecorder(0, 0, 0, 3);
    const result = await xcodeBuildAndInstall(UDID, RUN_DIR, 26, spawn, IOS_DIR);
    expect(result.code).toBe(3);
  });

  test("a build that leaves no single .app is 1, never a guess", async () => {
    const calls: Call[] = [];
    const spawn: BuildSpawn = (argv, options) => {
      calls.push({ argv, env: { ...options.env } });
      return { exited: Promise.resolve(0) };
    };
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await xcodeBuildAndInstall(UDID, RUN_DIR, 26, spawn, IOS_DIR);
      expect(result).toEqual({ code: 1, appPath: undefined });
      expect(calls.some((c) => c.argv.includes("simctl"))).toBe(false);
    } finally {
      error.mockRestore();
    }
  });

  test("the prepare child (remote-only) builds via xcodebuild; the local path keeps expo", () => {
    const run = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    const prepare = run.slice(
      run.indexOf("async function prepareHost("),
      run.indexOf("app-path: ${resolved.appPath}"),
    );
    expect(prepare).toContain('via: "xcodebuild"');
    const resolve = run.slice(run.indexOf("export async function resolveApp("));
    expect(resolve.slice(0, resolve.indexOf("\n}\n"))).toContain('options.via === "xcodebuild"');
  });
});
