/**
 * The pure decisions of `bun run test:android` (gate G0-AND,
 * docs/feat/pq-native-android.md Design 5): the steps in order, the host
 * prerequisites, the emulator ABI, and the Release APK report. The driver
 * (`android-pq-gate.ts`) only runs commands; every rule here is unit-tested.
 */
import { ANDROID_ABIS, type AndroidAbi } from "./awslc-android-core.ts";

export interface GateStep {
  readonly name: string;
  readonly cmd: readonly string[];
  /** Relative to the repo root. */
  readonly cwd: string;
}

/** The library the module ships, per ABI, inside the APK. */
export const PQ_LIBRARY = "libtentaclepq.so";

/** Design 5, in order: aws-lc, prebuild, the instrumented suite, the Release APK. */
export function gateSteps(): readonly GateStep[] {
  const android = "apps/mobile/android";
  return [
    { name: "aws-lc for Android", cmd: ["bun", "scripts/awslc-android.ts"], cwd: "." },
    {
      name: "expo prebuild (android)",
      cmd: ["./node_modules/.bin/expo", "prebuild", "--platform", "android", "--no-install"],
      cwd: "apps/mobile",
    },
    {
      name: "instrumented vectors + cross-check (emulator)",
      cmd: ["./gradlew", ":tentacle-pq:connectedDebugAndroidTest", "--console=plain"],
      cwd: android,
    },
    { name: "Release APK", cmd: ["./gradlew", "assembleRelease", "--console=plain"], cwd: android },
  ];
}

/** The e2e step (after the APK checks): the v4 pairing + relaunch reconnect. */
export function e2eStep(apk: string): GateStep {
  return {
    name: "e2e v4 pairing + reconnect (android-pq)",
    cmd: ["bun", "apps/mobile/e2e/run.ts", "--platform", "android", "--apk", apk],
    cwd: ".",
  };
}

export interface HostTool {
  readonly tool: string;
  readonly install: string;
}

/** What the host needs beyond `awslc-android.ts`'s own list (it checks that one). */
export const GATE_TOOLS: readonly HostTool[] = [
  { tool: "adb", install: "sdkmanager platform-tools (and put <sdk>/platform-tools on PATH)" },
  { tool: "java", install: "a JDK 17 on PATH (and JAVA_HOME)" },
  { tool: "maestro", install: "curl -Ls https://get.maestro.mobile.dev | bash" },
  { tool: "unzip", install: "unzip (system)" },
];

/** Each missing tool, named with its install line (exit 2, never a skip). */
export function missingTools(
  which: (tool: string) => string | null,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const missing = GATE_TOOLS.filter((t) => which(t.tool) === null).map(
    (t) => `${t.tool}: ${t.install}`,
  );
  if (env.ANDROID_HOME === undefined && env.ANDROID_SDK_ROOT === undefined) {
    missing.push("ANDROID_HOME: the Android SDK directory (cmdline-tools, platform-tools, ndk)");
  }
  return missing;
}

/** A3: the emulator must run the device ABI (`getprop ro.product.cpu.abi`). */
export function emulatorAbiProblem(abiProp: string): string | null {
  const abi = abiProp.trim();
  return abi === "arm64-v8a"
    ? null
    : `the emulator runs ${abi === "" ? "no readable ABI" : abi}; the gate needs an arm64-v8a image (A3)`;
}

/** `unzip -l <apk>` → the size of `lib/<abi>/libtentaclepq.so` per ABI (absent ⇒ missing). */
export function pqLibrarySizes(unzipListing: string): Partial<Record<AndroidAbi, number>> {
  const sizes: Partial<Record<AndroidAbi, number>> = {};
  for (const line of unzipListing.split("\n")) {
    const cols = line.trim().split(/\s+/);
    const name = cols[cols.length - 1] ?? "";
    for (const abi of ANDROID_ABIS) {
      if (name === `lib/${abi}/${PQ_LIBRARY}`) {
        const size = Number(cols[0]);
        if (Number.isFinite(size)) sizes[abi] = size;
      }
    }
  }
  return sizes;
}

/** Every built ABI must be in the APK (A3): a missing one is a gate failure. */
export function missingLibraryProblems(sizes: Partial<Record<AndroidAbi, number>>): string[] {
  return ANDROID_ABIS.filter((abi) => sizes[abi] === undefined).map(
    (abi) => `the Release APK has no lib/${abi}/${PQ_LIBRARY}`,
  );
}

/** The A14 size lines for the report (no budget: the eval sets none). */
export function sizeReport(sizes: Partial<Record<AndroidAbi, number>>, apkBytes: number): string {
  const kib = (n: number) => `${(n / 1024).toFixed(1)} KiB`;
  const libs = ANDROID_ABIS.map(
    (abi) => `lib/${abi}/${PQ_LIBRARY} ${sizes[abi] === undefined ? "missing" : kib(sizes[abi])}`,
  );
  return [...libs, `APK ${(apkBytes / 1024 / 1024).toFixed(2)} MiB`].join(" · ");
}
