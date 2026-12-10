/** The harness preflight parser (docs/feat/mobile-app-shell.md "Tests"). */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// The daemon's own config schema (the mobile app does not depend on the package).
import { FileConfigSchema } from "../../../packages/config/src/schema.ts";
import {
  type PreflightInput,
  availableIosMajors,
  missingText,
  parseRuntimes,
  preflight,
} from "../e2e/preflight.ts";
import { FLOWS, firstDevice, harnessConfigText, parseArgs, selectedFlows } from "../e2e/run.ts";

/** Today's machine: Maestro + Xcode + CocoaPods present, only the iOS 26 runtime. */
const TODAY = JSON.stringify({
  runtimes: [
    {
      identifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
      name: "iOS 26.5",
      version: "26.5",
      isAvailable: true,
    },
    {
      identifier: "com.apple.CoreSimulator.SimRuntime.watchOS-26-0",
      name: "watchOS 26.0",
      version: "26.0",
      isAvailable: true,
    },
  ],
});

const BOTH = JSON.stringify({
  runtimes: [
    {
      identifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
      name: "iOS 26.5",
      version: "26.5",
      isAvailable: true,
    },
    {
      identifier: "com.apple.CoreSimulator.SimRuntime.iOS-18-6",
      name: "iOS 18.6",
      version: "18.6",
      isAvailable: true,
    },
  ],
});

const COMPLETE: PreflightInput = {
  platform: "darwin",
  runtimes: parseRuntimes(BOTH),
  xcode: "Xcode 27.1",
  cocoapods: "1.17.0",
  maestro: "2.12.1",
};

describe("parseRuntimes", () => {
  test("keeps iOS identity + version, marks availability, drops junk", () => {
    const runtimes = parseRuntimes(TODAY);
    expect(runtimes.map((r) => r.identifier)).toEqual([
      "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
      "com.apple.CoreSimulator.SimRuntime.watchOS-26-0",
    ]);
    expect(runtimes[0]?.version).toBe("26.5");
    expect(runtimes[0]?.available).toBe(true);
  });

  test("unreadable JSON → [] (the caller reports a missing runtime, never a crash)", () => {
    expect(parseRuntimes("not json")).toEqual([]);
    expect(parseRuntimes("{}")).toEqual([]);
    expect(parseRuntimes('{"runtimes":"nope"}')).toEqual([]);
  });

  test("an unavailable runtime does not count", () => {
    const json = JSON.stringify({
      runtimes: [
        {
          identifier: "com.apple.CoreSimulator.SimRuntime.iOS-18-6",
          name: "iOS 18.6",
          version: "18.6",
          isAvailable: false,
        },
      ],
    });
    expect(availableIosMajors(parseRuntimes(json))).toEqual([]);
  });
});

describe("availableIosMajors", () => {
  test("both from today's listing plus 18; only the required majors", () => {
    expect(availableIosMajors(parseRuntimes(TODAY))).toEqual([26]);
    expect(availableIosMajors(parseRuntimes(BOTH))).toEqual([18, 26]);
  });
});

describe("preflight", () => {
  test("a complete machine has nothing missing", () => {
    expect(preflight(COMPLETE)).toEqual([]);
    expect(missingText([])).toContain("e2e:mobile");
  });

  test("only 26.5 (today's machine) → names the iOS 18 runtime and its install command", () => {
    const missing = preflight({ ...COMPLETE, runtimes: parseRuntimes(TODAY) });
    expect(missing).toHaveLength(1);
    expect(missing[0]?.tool).toContain("iOS 18");
    expect(missing[0]?.install).toContain("xcodebuild -downloadPlatform iOS");
  });

  test("no iOS runtime at all → both are named", () => {
    const missing = preflight({ ...COMPLETE, runtimes: [] });
    expect(missing.map((m) => m.tool)).toEqual([
      "the iOS 18.x simulator runtime",
      "the iOS 26.x simulator runtime",
    ]);
  });

  test("--ios 26 narrows the requirement to that one runtime", () => {
    const missing = preflight({ ...COMPLETE, runtimes: parseRuntimes(TODAY) }, 26);
    expect(missing).toEqual([]);
    const only18 = preflight({ ...COMPLETE, runtimes: parseRuntimes(TODAY) }, 18);
    expect(only18).toHaveLength(1);
    expect(only18[0]?.tool).toContain("iOS 18");
  });

  test("Maestro absent → named with its install command (never a silent skip)", () => {
    const missing = preflight({ ...COMPLETE, maestro: undefined });
    expect(missing.map((m) => m.tool)).toEqual(["Maestro"]);
    expect(missing[0]?.install).toContain("mobile-dev-inc/tap/maestro");
    expect(missingText(missing)).toContain("Maestro is missing");
  });

  test("not macOS → says so first, and still lists the rest", () => {
    const missing = preflight({ ...COMPLETE, platform: "linux" });
    expect(missing[0]?.tool).toContain("macOS");
    expect(missing).toHaveLength(1);
  });

  test("Xcode and CocoaPods are named too", () => {
    const missing = preflight({ ...COMPLETE, xcode: undefined, cocoapods: undefined });
    expect(missing.map((m) => m.tool)).toEqual(["Xcode", "CocoaPods"]);
  });
});

describe("parseArgs (--ios)", () => {
  test("no flag → both majors; a named major → just it; anything else throws", () => {
    expect(parseArgs([])).toEqual({});
    expect(parseArgs(["--ios", "26"])).toEqual({ only: 26 });
    expect(parseArgs(["--ios", "18"])).toEqual({ only: 18 });
    expect(() => parseArgs(["--ios", "17"])).toThrow();
    expect(() => parseArgs(["--ios"])).toThrow();
    // `--udid`: a dedicated simulator (E2E_SIM_UDID's flag form).
    expect(parseArgs(["--ios", "26", "--udid", "AF01"])).toEqual({ only: 26, udid: "AF01" });
    expect(parseArgs(["--udid", "AF01"])).toEqual({ udid: "AF01" });
    expect(() => parseArgs(["--udid"])).toThrow();
    expect(() => parseArgs(["--udid", "--ios", "26"])).toThrow();
  });
});

describe("parseArgs (--only)", () => {
  test("--only names the flows; it composes with --ios in either order", () => {
    expect(parseArgs(["--only", "24-ui-shots,18-photos"])).toEqual({
      flows: "24-ui-shots,18-photos",
    });
    expect(parseArgs(["--ios", "26", "--only", "18-photos"])).toEqual({
      only: 26,
      flows: "18-photos",
    });
    expect(parseArgs(["--only", "18-photos", "--ios", "18"])).toEqual({
      only: 18,
      flows: "18-photos",
    });
  });

  test("--only with no value, or with another flag as its value, throws", () => {
    expect(() => parseArgs(["--only"])).toThrow("--only needs");
    expect(() => parseArgs(["--only", "--ios", "26"])).toThrow("--only needs");
  });

  test("--hold keeps the run up, the env-free form of E2E_HOLD=1", () => {
    expect(parseArgs(["--ios", "26", "--udid", "0B43D716", "--hold"])).toEqual({
      only: 26,
      udid: "0B43D716",
      hold: true,
    });
    expect(parseArgs(["--ios", "26"])).toEqual({ only: 26 });
    // One flag picks the simulator: `--device` (a branch-local duplicate) is gone.
    expect(parseArgs(["--device", "0B43D716"])).toEqual({});
  });

  test("main loops over the SELECTED flow names (a shadowing string iterated its chars)", () => {
    const run = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    const named =
      /const (\w+) = (?:android \? androidFlows\(args\.flows\) : )?selectedFlows\(args\.flows\);/.exec(
        run,
      )?.[1];
    expect(named).toBeDefined();
    expect(run).toContain(`for (const flow of ${named})`);
    // Exactly one binding of that name in the file: no inner scope shadows it.
    expect(run.split(`const ${named} =`).length).toBe(2);
  });

  test("the flag wins over E2E_ONLY_FLOWS; the env still works alone", () => {
    expect(selectedFlows("18-photos", "24-ui-shots")).toEqual(["18-photos"]);
    expect(selectedFlows(undefined, "24-ui-shots")).toEqual(["24-ui-shots"]);
    expect(selectedFlows(undefined, undefined)).toEqual(FLOWS);
    expect(() => selectedFlows("no-such-flow", undefined)).toThrow("no-such-flow");
  });
});

describe("the prebuilt path (docs/feat/e2e-remote-host.md)", () => {
  test("prebuilt drops ONLY CocoaPods", () => {
    const bare: PreflightInput = { platform: "linux", runtimes: [] };
    const full = preflight(bare, 26).map((item) => item.tool);
    expect(full).toContain("CocoaPods");
    expect(preflight(bare, 26, { prebuilt: true }).map((item) => item.tool)).toEqual(
      full.filter((tool) => tool !== "CocoaPods"),
    );
  });

  test("--prebuilt needs --app, unless it only preflights", () => {
    expect(() => parseArgs(["--prebuilt"])).toThrow("--prebuilt needs --app");
    expect(parseArgs(["--prebuilt", "--app", "/x.app"])).toEqual({
      app: "/x.app",
      prebuilt: true,
    });
    expect(parseArgs(["--preflight-only", "--prebuilt"])).toEqual({
      preflightOnly: true,
      prebuilt: true,
    });
  });
});

/** The harness config's `model` OBJECT (the string alias shorthand is not used). */
function harnessModel() {
  const parsed = FileConfigSchema.safeParse(JSON.parse(harnessConfigText()));
  expect(parsed.success).toBe(true);
  const model = parsed.success ? parsed.data.model : undefined;
  if (typeof model !== "object" || model === null) {
    throw new Error("harnessConfigText must set the object form of `model`");
  }
  return model;
}

describe("harnessConfigText (the serve's config.jsonc)", () => {
  test("images are ON: the mock model is OpenAI-shaped, whose default is no vision", () => {
    // Without it the daemon refuses every photo (`images_off`) and flow 18's
    // chips end `refused` (slice 6 walk, iOS 26).
    expect(harnessModel().images).toBe(true);
  });

  test("titles are OFF: the mock model answers a script, and flows read the title", () => {
    // The default is ON (docs/feat/auto-title-default.md OD6): a harness that did
    // not pin it would spend a model call per session on the mock, and a flow that
    // reads the title would read the mock's answer to the title prompt.
    expect(harnessModel().autoTitle).toBe(false);
  });

  test("main writes it into the serve's config dir BEFORE serve starts", () => {
    const run = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    const written = run.indexOf("harnessConfigText()");
    expect(written).toBeGreaterThan(-1);
    expect(written).toBeLessThan(run.indexOf("let serving = startServe();"));
  });
});

// Review round 1 MEDIUM: D2.1 says the parallel PARENT runs preflight before the
// build; it did not, so a missing Maestro/runtime surfaced after a 10–15 min
// Release build (or as both children's exit 2) instead of within a second.
describe("preflight on BOTH paths (D2.1)", () => {
  test("the parent runs missingPrerequisites BEFORE it builds anything", () => {
    const parallel = readFileSync(join(import.meta.dir, "..", "e2e", "parallel.ts"), "utf8");
    const checked = parallel.indexOf("missingPrerequisites(");
    expect(checked).toBeGreaterThan(-1);
    // Before the Swift suite, the boot and the one build: a missing tool must
    // cost a second, and every one of those three costs minutes.
    expect(checked).toBeLessThan(parallel.indexOf("runSwiftTests()"));
    expect(checked).toBeLessThan(parallel.indexOf("resolveApp("));
    expect(checked).toBeLessThan(parallel.indexOf("await boot("));
  });

  test("the parent's check exits 2 with the named report, like the single path", () => {
    const parallel = readFileSync(join(import.meta.dir, "..", "e2e", "parallel.ts"), "utf8");
    const at = parallel.indexOf("missingPrerequisites(");
    const after = parallel.slice(at, at + 400);
    expect(after).toContain("missingText(missing)");
    expect(after).toContain("return 2;");
  });

  test("both paths ask the ONE helper — a copy would drift", () => {
    const run = readFileSync(join(import.meta.dir, "..", "e2e", "run.ts"), "utf8");
    const parallel = readFileSync(join(import.meta.dir, "..", "e2e", "parallel.ts"), "utf8");
    expect(run).toContain("export async function missingPrerequisites(");
    // The single path calls it; it does not call `preflight` itself any more.
    const main = run.slice(run.indexOf("async function main()"));
    expect(main).toContain("await missingPrerequisites(");
    expect(main).not.toContain("preflight(\n");
    expect(parallel).toContain("await missingPrerequisites(");
  });
});

describe("firstDevice", () => {
  test("picks an available device of the wanted major, ignoring other runtimes", () => {
    const json = JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [{ udid: "iphone-26", isAvailable: true }],
        "com.apple.CoreSimulator.SimRuntime.iOS-18-6": [{ udid: "iphone-18", isAvailable: true }],
        "com.apple.CoreSimulator.SimRuntime.watchOS-26-0": [{ udid: "watch", isAvailable: true }],
      },
    });
    expect(firstDevice(json, 26)).toBe("iphone-26");
    expect(firstDevice(json, 18)).toBe("iphone-18");
    expect(firstDevice(json, 26)).not.toBe("watch");
    expect(firstDevice("not json", 26)).toBeUndefined();
  });

  test("an unavailable device is skipped", () => {
    const json = JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [
          { udid: "gone", isAvailable: false },
          { udid: "usable", isAvailable: true },
        ],
      },
    });
    expect(firstDevice(json, 26)).toBe("usable");
  });

  test("a preferred udid (E2E_SIM_UDID) wins only inside the wanted major and when available", () => {
    const json = JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [
          { udid: "booted", isAvailable: true },
          { udid: "own", isAvailable: true },
          { udid: "broken", isAvailable: false },
        ],
        "com.apple.CoreSimulator.SimRuntime.iOS-18-6": [{ udid: "iphone-18", isAvailable: true }],
      },
    });
    expect(firstDevice(json, 26, "own")).toBe("own");
    expect(firstDevice(json, 18, "own")).toBe("iphone-18");
    expect(firstDevice(json, 26, "broken")).toBe("booted");
    expect(firstDevice(json, 26, "missing")).toBe("booted");
  });
});

describe("firstDevice against the real simctl shapes", () => {
  test("`-j runtimes` has no `devices` key, so it yields nothing (the bug this pins)", () => {
    expect(firstDevice(TODAY, 26)).toBeUndefined();
  });

  test("`-j devices` gives the simulator", () => {
    const json = JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [
          {
            dataPath: "/Users/x/Library/Developer/CoreSimulator/Devices/ABC/data",
            udid: "0FA4B51F-A0E3-421B-BE66-CE29EF45213D",
            isAvailable: true,
            state: "Booted",
          },
        ],
      },
    });
    expect(firstDevice(json, 26)).toBe("0FA4B51F-A0E3-421B-BE66-CE29EF45213D");
  });
});

describe("remote-only (docs/feat/m1-app-build.md)", () => {
  test("the host is locked and checked before its prepare, the prepare before the split", () => {
    const parallel = readFileSync(join(import.meta.dir, "..", "e2e", "parallel.ts"), "utf8");
    const opened = parallel.indexOf("openRemote(");
    const prepared = parallel.indexOf("prepareRemote(");
    expect(opened).toBeGreaterThan(-1);
    expect(prepared).toBeGreaterThan(opened);
    expect(parallel.indexOf("splitShards(")).toBeGreaterThan(prepared);
  });

  test("--prepare: one udid, an absolute dir, and no child/build-skipping flag", () => {
    expect(parseArgs(["--prepare", "/r/7/prepare", "--udid", "A"])).toEqual({
      prepare: "/r/7/prepare",
      udid: "A",
    });
    expect(() => parseArgs(["--prepare", "/r/p"])).toThrow("exactly one --udid");
    expect(() => parseArgs(["--prepare", "/r/p", "--udid", "A,B"])).toThrow("exactly one --udid");
    expect(() => parseArgs(["--prepare", "r/p", "--udid", "A"])).toThrow("absolute");
    expect(() => parseArgs(["--prepare", "--udid", "A"])).toThrow("--prepare needs");
    for (const flag of [
      ["--shard-of", "/p/1"],
      ["--app", "/x.app"],
      ["--prebuilt", "--app", "/x.app"],
      ["--preflight-only"],
    ]) {
      expect(() => parseArgs(["--prepare", "/r/p", "--udid", "A", ...flag])).toThrow(
        "--prepare takes no",
      );
    }
  });

  test("--remote-only is iOS only, and never a child's flag", () => {
    expect(parseArgs(["--remote-only", "--only", "01-shell"])).toEqual({
      flows: "01-shell",
      remoteOnly: true,
    });
    expect(() => parseArgs(["--remote-only", "--platform", "android"])).toThrow("android");
    expect(() => parseArgs(["--remote-only", "--preflight-only"])).toThrow("--remote-only");
    expect(() => parseArgs(["--remote-only", "--prepare", "/r/p", "--udid", "A"])).toThrow(
      "--remote-only",
    );
  });
});
