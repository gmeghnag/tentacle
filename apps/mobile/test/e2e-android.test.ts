/**
 * docs/feat/pq-native-android.md A13: the e2e harness's Android device layer —
 * the flags, the emulator choice, the reverse ports and the one Android flow
 * (never part of the iOS `FLOWS`). The I/O itself runs in `bun run test:android`.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ANDROID_APP_ID,
  ANDROID_LOG_FILES,
  defaultApkPath,
  pickSerial,
  reverseArgs,
} from "../e2e/android-device.ts";
import { ANDROID_PQ_FLOW } from "../e2e/kem-backend.ts";
import { FLOWS, REPO, androidFlows, parseArgs } from "../e2e/run.ts";

const DEVICES = "List of devices attached\nemulator-5554\tdevice\nemulator-5556\toffline\n\n";

describe("e2e android device layer", () => {
  test("--platform android [--apk] parses; --apk alone, --ios or a bad platform refuse", () => {
    expect(parseArgs(["--platform", "android"]).platform).toBe("android");
    expect(parseArgs(["--platform", "android", "--apk", "a.apk"]).apk).toBe("a.apk");
    expect(parseArgs(["--platform", "ios"]).platform).toBeUndefined();
    expect(parseArgs([]).platform).toBeUndefined();
    expect(() => parseArgs(["--apk", "a.apk"])).toThrow("--apk needs --platform android");
    expect(() => parseArgs(["--platform", "android", "--ios", "18"])).toThrow("--ios");
    expect(() => parseArgs(["--platform", "web"])).toThrow("--platform needs a value");
    expect(() => parseArgs(["--platform", "android", "--apk"])).toThrow("--apk needs a value");
  });

  test("the Android flow is its own, outside the iOS list, and its yaml exists", () => {
    expect(androidFlows(undefined)).toEqual([ANDROID_PQ_FLOW]);
    expect(androidFlows("android-pq")).toEqual([ANDROID_PQ_FLOW]);
    expect(() => androidFlows("01-shell")).toThrow("runs only android-pq");
    expect(FLOWS).not.toContain(ANDROID_PQ_FLOW);
    expect(
      existsSync(join(REPO, "apps", "mobile", "e2e", "flows", `${ANDROID_PQ_FLOW}.yaml`)),
    ).toBe(true);
  });

  test("the emulator: the only ready one, or the given one; none / several / unknown refuse", () => {
    expect(pickSerial(DEVICES, undefined)).toEqual({ serial: "emulator-5554" });
    expect(pickSerial(DEVICES, "emulator-5554")).toEqual({ serial: "emulator-5554" });
    const offline = pickSerial(DEVICES, "emulator-5556");
    expect("error" in offline && offline.error).toContain("not a ready adb device");
    const none = pickSerial("List of devices attached\n\n", undefined);
    expect("error" in none && none.error).toContain("no Android emulator");
    const two = pickSerial(`${DEVICES}emulator-5558\tdevice\n`, undefined);
    expect("error" in two && two.error).toContain("--udid");
  });

  test("every harness port is reversed, and the log is the app's own files", () => {
    expect(reverseArgs("emulator-5554", [4100, 4200])).toEqual([
      ["-s", "emulator-5554", "reverse", "tcp:4100", "tcp:4100"],
      ["-s", "emulator-5554", "reverse", "tcp:4200", "tcp:4200"],
    ]);
    expect(ANDROID_APP_ID).toBe("so.tentacle.app");
    expect(ANDROID_LOG_FILES[1]).toBe("/data/data/so.tentacle.app/files/tentacle-log.txt");
    expect(defaultApkPath("/r")).toBe(
      "/r/apps/mobile/android/app/build/outputs/apk/release/app-release.apk",
    );
  });
});
