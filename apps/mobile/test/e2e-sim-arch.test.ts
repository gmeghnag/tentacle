/**
 * The e2e build compiles the simulator app for the host arch only
 * (docs/fix/e2e-sim-arm64.md). A fake `spawn` pins the wiring of
 * `buildAndInstall`; no real xcodebuild. The effect on the compiled archs is
 * proven by the real build, not here.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { type BuildSpawn, REPO, buildAndInstall } from "../e2e/run.ts";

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
