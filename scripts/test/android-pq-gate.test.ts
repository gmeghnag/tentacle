/**
 * docs/feat/pq-native-android.md Tests 5: the pure decisions of
 * `bun run test:android` (gate G0-AND).
 */
import { describe, expect, test } from "bun:test";
import {
  e2eStep,
  emulatorAbiProblem,
  gateSteps,
  missingLibraryProblems,
  missingTools,
  pqLibrarySizes,
  sizeReport,
} from "../android-pq-gate-core.ts";

const LISTING = `Archive:  app-release.apk
  Length      Date    Time    Name
---------  ---------- -----   ----
   812345  01-01-1981 01:01   lib/arm64-v8a/libtentaclepq.so
   901234  01-01-1981 01:01   lib/x86_64/libtentaclepq.so
   111111  01-01-1981 01:01   lib/armeabi-v7a/libreactnative.so
---------                     -------
  1824690                     3 files
`;

describe("android-pq gate core", () => {
  test("Design 5 order: aws-lc, prebuild, instrumented suite, Release APK; e2e last", () => {
    expect(gateSteps().map((s) => s.name)).toEqual([
      "aws-lc for Android",
      "expo prebuild (android)",
      "instrumented vectors + cross-check (emulator)",
      "Release APK",
    ]);
    expect(gateSteps()[2]?.cmd).toContain(":tentacle-pq:connectedDebugAndroidTest");
    expect(e2eStep("a.apk").cmd).toEqual([
      "bun",
      "apps/mobile/e2e/run.ts",
      "--platform",
      "android",
      "--apk",
      "a.apk",
    ]);
  });

  test("each missing tool and a missing SDK are named (exit 2), present ones are not", () => {
    const none = missingTools(() => null, {});
    expect(none.map((m) => m.split(":")[0])).toEqual([
      "adb",
      "java",
      "maestro",
      "unzip",
      "ANDROID_HOME",
    ]);
    expect(missingTools(() => "/bin/x", { ANDROID_HOME: "/sdk" })).toEqual([]);
    expect(
      missingTools((t) => (t === "maestro" ? null : "/bin/x"), { ANDROID_SDK_ROOT: "/s" }),
    ).toEqual(["maestro: curl -Ls https://get.maestro.mobile.dev | bash"]);
  });

  test("the emulator must be arm64-v8a (A3)", () => {
    expect(emulatorAbiProblem("arm64-v8a\n")).toBeNull();
    expect(emulatorAbiProblem("x86_64")).toContain("x86_64");
    expect(emulatorAbiProblem("")).toContain("no readable ABI");
  });

  test("the APK listing: both ABIs' library sizes; a missing ABI is a problem", () => {
    const sizes = pqLibrarySizes(LISTING);
    expect(sizes).toEqual({ "arm64-v8a": 812345, x86_64: 901234 });
    expect(missingLibraryProblems(sizes)).toEqual([]);
    const armOnly = pqLibrarySizes(
      LISTING.replace("lib/x86_64/libtentaclepq.so", "lib/x86_64/other.so"),
    );
    expect(missingLibraryProblems(armOnly)).toEqual([
      "the Release APK has no lib/x86_64/libtentaclepq.so",
    ]);
    expect(missingLibraryProblems(pqLibrarySizes(""))).toHaveLength(2);
  });

  test("the size report names each library and the APK (A14, no budget)", () => {
    expect(sizeReport({ "arm64-v8a": 2048 }, 3 * 1024 * 1024)).toBe(
      "lib/arm64-v8a/libtentaclepq.so 2.0 KiB · lib/x86_64/libtentaclepq.so missing · APK 3.00 MiB",
    );
  });
});
