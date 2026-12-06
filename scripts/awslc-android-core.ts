// The pure half of `scripts/awslc-android.ts` (docs/feat/pq-native-android.md):
// the Android ABIs, the NDK / minSdk decision, the ELF `nm` checks and the
// release-APK checks the gate runs. No I/O, so every refusal is unit-tested
// (`scripts/test/awslc-android.test.ts`). The pin, its hash refusal, the
// stamp rule and the notices rule are the iOS ones, imported (A1: one pin).

import { AWSLC_PREFIX, SHIM_PREFIX } from "./awslc-ios-core.ts";

export type AndroidAbi = "arm64-v8a" | "x86_64";

/** A3: the device ABI (and the Apple-silicon emulator's) + x86_64, checked statically. */
export const ANDROID_ABIS: readonly AndroidAbi[] = ["arm64-v8a", "x86_64"];

/** The AArch64 entry points that prove the ML-KEM / ML-DSA assembly is linked in (ELF: no `_`). */
export const ANDROID_ASM_SYMBOLS: Readonly<Record<AndroidAbi, readonly string[]>> = {
  "arm64-v8a": [`${AWSLC_PREFIX}_mlkem_ntt_aarch64_asm`, `${AWSLC_PREFIX}_mldsa_ntt_aarch64_asm`],
  x86_64: [],
};

/** The files that decide HOW aws-lc is built for Android; all of them feed the stamp's `build`. */
export const ANDROID_BUILD_SCRIPTS = [
  "scripts/awslc-ios-core.ts",
  "scripts/awslc-android-core.ts",
  "scripts/awslc-android.ts",
] as const;

export interface AppToolchain {
  ndkVersion: string;
  minSdk: number;
}

function tomlVersion(toml: string, key: string): string | null {
  const match = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, "m").exec(toml);
  return match?.[1] ?? null;
}

/**
 * A4: the app's own NDK and minSdk. Expo's root-project plugin takes both from
 * react-native's `gradle/libs.versions.toml` (the `expoLibs` catalog), and a
 * `android.minSdkVersion` in the app's `gradle.properties` overrides minSdk.
 */
export function appToolchain(
  rnVersionsToml: string,
  gradleProperties: string,
): AppToolchain | string {
  const ndkVersion = tomlVersion(rnVersionsToml, "ndkVersion");
  const catalogMin = tomlVersion(rnVersionsToml, "minSdk");
  if (ndkVersion === null || catalogMin === null) {
    return "react-native/gradle/libs.versions.toml names no ndkVersion / minSdk";
  }
  const override = /^\s*android\.minSdkVersion\s*=\s*(\d+)\s*$/m.exec(gradleProperties)?.[1];
  const minSdk = Number.parseInt(override ?? catalogMin, 10);
  if (!Number.isInteger(minSdk) || minSdk < 21)
    return `minSdk ${minSdk} is below 21 (aws-lc's floor)`;
  return { ndkVersion, minSdk };
}

/** An NDK's `source.properties` → its `Pkg.Revision`, or null. */
export function ndkRevision(sourceProperties: string): string | null {
  return /^\s*Pkg\.Revision\s*=\s*(\S+)\s*$/m.exec(sourceProperties)?.[1] ?? null;
}

/** `null` when the host NDK is the app's, else the refusal with both versions (one NDK, A4). */
export function ndkRefusal(
  wanted: string,
  hostSourceProperties: string | null,
  where: string,
): string | null {
  const host = hostSourceProperties === null ? null : ndkRevision(hostSourceProperties);
  if (host === wanted) return null;
  return [
    `the app's NDK is ${wanted}, the NDK at ${where} is ${host ?? "absent"} — refusing a mixed-NDK build.`,
    `  install it: sdkmanager "ndk;${wanted}" (or unset ANDROID_NDK_HOME)`,
  ].join("\n");
}

/** The cmake flags of one ABI (both passes). */
export function androidCmakeArgs(abi: AndroidAbi, ndkDir: string, minSdk: number): string[] {
  return [
    "-GNinja",
    `-DCMAKE_TOOLCHAIN_FILE=${ndkDir}/build/cmake/android.toolchain.cmake`,
    `-DANDROID_ABI=${abi}`,
    `-DANDROID_PLATFORM=android-${minSdk}`,
    "-DCMAKE_BUILD_TYPE=Release",
    "-DBUILD_TESTING=OFF",
    "-DBUILD_TOOL=OFF",
    "-DBUILD_LIBSSL=OFF",
  ];
}

/**
 * `llvm-nm -g --defined-only -j <archive>` → the sorted global names. ELF names
 * carry no leading `_` (Mach-O's `prefixSymbolList` would drop them all); the
 * archive prints `member.o:` headers and blank lines, which are skipped.
 */
export function elfSymbolList(nmOutput: string): string[] {
  const names = new Set<string>();
  for (const line of nmOutput.split("\n")) {
    const name = line.trim();
    if (name !== "" && !name.endsWith(":")) names.add(name);
  }
  return [...names].sort();
}

/** One ABI's post-build check: every global prefixed, the assembly entry points defined. */
export function elfSymbolProblems(abi: AndroidAbi, nmOutput: string): string[] {
  const globals = new Set(elfSymbolList(nmOutput));
  const problems: string[] = [];
  const unprefixed = [...globals].filter(
    (name) => !name.startsWith(`${AWSLC_PREFIX}_`) && !name.startsWith(SHIM_PREFIX),
  );
  if (unprefixed.length > 0) {
    problems.push(
      `${abi}: ${unprefixed.length} unprefixed global symbol(s), e.g. ${unprefixed.slice(0, 5).join(", ")}`,
    );
  }
  for (const asm of ANDROID_ASM_SYMBOLS[abi]) {
    if (!globals.has(asm)) problems.push(`${abi}: ${asm} is not defined (assembly off?)`);
  }
  return problems;
}

export interface Prerequisite {
  tool: string;
  install: string;
}

/** What the build needs on PATH, and how to get it (exit 2 names the missing one). */
export const ANDROID_PREREQUISITES: readonly Prerequisite[] = [
  { tool: "cmake", install: "brew install cmake" },
  { tool: "ninja", install: "brew install ninja" },
  { tool: "go", install: "brew install go (aws-lc's symbol prefixing runs a Go tool)" },
  { tool: "perl", install: "install perl (macOS ships it)" },
];

/** The missing prerequisites, as `<tool>: <install>` lines; empty = all present. */
export function missingPrerequisites(
  which: (tool: string) => string | null,
  wanted: readonly Prerequisite[] = ANDROID_PREREQUISITES,
): string[] {
  return wanted.filter((p) => which(p.tool) === null).map((p) => `${p.tool}: ${p.install}`);
}

// ── Release APK checks (the gate, Design 5 step 5) ────────────────────────────

/** 16 KB pages: `readelf -lW` → a problem per LOAD segment whose Align is not 0x4000 or more. */
export function loadAlignProblems(label: string, readelfOutput: string): string[] {
  const problems: string[] = [];
  let loads = 0;
  for (const line of readelfOutput.split("\n")) {
    const cols = line.trim().split(/\s+/);
    if (cols[0] !== "LOAD") continue;
    loads += 1;
    const align = Number.parseInt(cols[cols.length - 1] ?? "", 16);
    if (!Number.isFinite(align) || align < 0x4000) {
      problems.push(`${label}: LOAD segment aligned ${cols[cols.length - 1]}, expected 0x4000`);
    }
  }
  if (loads === 0) problems.push(`${label}: no LOAD segment found (not an ELF .so?)`);
  return problems;
}

/** A5: `llvm-nm -D --defined-only -j` → any dynamic export other than `JNI_OnLoad` / `Java_*`. */
export function exportProblems(label: string, nmDynamicOutput: string): string[] {
  const extra = elfSymbolList(nmDynamicOutput).filter(
    (name) => name !== "JNI_OnLoad" && !name.startsWith("Java_"),
  );
  return extra.length === 0
    ? []
    : [`${label}: ${extra.length} export(s) beyond JNI, e.g. ${extra.slice(0, 5).join(", ")}`];
}

/** O4 parity: the test-only seed route must not reach Release (any symbol or string naming it). */
export function fromSeedProblems(label: string, symbolsAndStrings: string): string[] {
  return /from_?seed|FromSeed/i.test(symbolsAndStrings)
    ? [`${label}: the test-only from_seed route is present in a Release build`]
    : [];
}
