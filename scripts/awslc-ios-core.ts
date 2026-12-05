// The pure half of `scripts/awslc-ios.ts` (docs/feat/pq-ios-awslc.md): the
// aws-lc pin, the hash and stamp decisions, the `nm` checks. No I/O, so every
// refusal is unit-tested (`scripts/test/awslc-ios.test.ts`).
//
// O3: the pin is the tag, its commit AND the GitHub-generated archive's hash.
// Such archives are not byte-stable by contract: on a mismatch, re-verify the
// tree against the commit and re-pin in a reviewed diff. Never auto-accept.

export const AWSLC_PIN = {
  tag: "v5.15.0",
  commit: "4378134b6206a0a0fa62f31367d0729ca0780e4c",
  url: "https://github.com/aws/aws-lc/archive/refs/tags/v5.15.0.tar.gz",
  sha256: "66e7132566cf2356b16ae79a9b57ea7a75ad6d65a41408753b08569c7db02921",
  /** The archive's top-level folder. */
  dir: "aws-lc-5.15.0",
} as const;

/** The symbol prefix (`-DBORINGSSL_PREFIX`), so a later BoringSSL/OpenSSL never clashes. */
export const AWSLC_PREFIX = "TENTACLE_AWSLC";
/** The shim's own globals (`tpq_awslc.c`). */
export const SHIM_PREFIX = "tpq_";
/** The xcframework, its Swift module and its static library. */
export const XCFRAMEWORK = "TentacleAwsLc.xcframework";
export const LIBRARY = "libtpqawslc.a";
export const MODULE = "TentacleAwsLc";

/** The AArch64 entry points that prove the ML-KEM / ML-DSA assembly is linked in. */
export const ASM_SYMBOLS = [
  `_${AWSLC_PREFIX}_mlkem_ntt_aarch64_asm`,
  `_${AWSLC_PREFIX}_mldsa_ntt_aarch64_asm`,
];

export type SliceName = "ios" | "sim" | "mac";

export interface Slice {
  name: SliceName;
  sdk: "iphoneos" | "iphonesimulator" | "macosx";
  /** clang `-target` for the shim. */
  target: string;
  cmake: string[];
}

/** iOS device + simulator at the app's floor (18.0, owner D3); macOS for `swift test` only (O5). */
export const SLICES: readonly Slice[] = [
  {
    name: "ios",
    sdk: "iphoneos",
    target: "arm64-apple-ios18.0",
    cmake: [
      "-DCMAKE_SYSTEM_NAME=iOS",
      "-DCMAKE_OSX_SYSROOT=iphoneos",
      "-DCMAKE_OSX_DEPLOYMENT_TARGET=18.0",
    ],
  },
  {
    name: "sim",
    sdk: "iphonesimulator",
    target: "arm64-apple-ios18.0-simulator",
    cmake: [
      "-DCMAKE_SYSTEM_NAME=iOS",
      "-DCMAKE_OSX_SYSROOT=iphonesimulator",
      "-DCMAKE_OSX_DEPLOYMENT_TARGET=18.0",
    ],
  },
  {
    name: "mac",
    sdk: "macosx",
    target: "arm64-apple-macos14.0",
    cmake: ["-DCMAKE_OSX_SYSROOT=macosx", "-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0"],
  },
];

/** The cmake flags common to both passes of every slice. */
export const CMAKE_COMMON = [
  "-GNinja",
  "-DCMAKE_BUILD_TYPE=Release",
  "-DCMAKE_OSX_ARCHITECTURES=arm64",
  "-DBUILD_TESTING=OFF",
  "-DBUILD_TOOL=OFF",
  "-DBUILD_LIBSSL=OFF",
];

/** `null` when the archive matches the pin, else the refusal (both hashes + the commit). */
export function archiveRefusal(actualSha256: string): string | null {
  if (actualSha256.toLowerCase() === AWSLC_PIN.sha256) return null;
  return [
    `aws-lc ${AWSLC_PIN.tag}: archive hash mismatch — refusing to build.`,
    `  expected ${AWSLC_PIN.sha256}`,
    `  actual   ${actualSha256}`,
    `  Verify the tree against commit ${AWSLC_PIN.commit} by hand, then re-pin in scripts/awslc-ios-core.ts (a reviewed diff).`,
  ].join("\n");
}

export interface Stamp {
  pin: string;
  shim: string;
  /** The build scripts' hash: a change to `SLICES`/`CMAKE_COMMON`/the driver rebuilds. */
  build: string;
}

/** The files that decide HOW aws-lc is built (repo-relative); all of them feed `build`. */
export const BUILD_SCRIPTS = ["scripts/awslc-ios-core.ts", "scripts/awslc-ios.ts"] as const;

/** The stamp written next to the xcframework: what it was built from. */
export function stampFor(shimSha256: string, buildSha256: string): Stamp {
  return { pin: AWSLC_PIN.sha256, shim: shimSha256, build: buildSha256 };
}

/** Rebuild unless a stamp exists AND matches exactly (pin, shim and build scripts). */
export function needsRebuild(existing: string | null, wanted: Stamp): boolean {
  if (existing === null) return true;
  try {
    const parsed = JSON.parse(existing) as Partial<Stamp>;
    return (
      parsed.pin !== wanted.pin || parsed.shim !== wanted.shim || parsed.build !== wanted.build
    );
  } catch {
    return true;
  }
}

/** `nm -gUj` output → the sorted symbol list for `-DBORINGSSL_PREFIX_SYMBOLS` (no leading `_`). */
export function prefixSymbolList(nmOutput: string): string[] {
  const names = new Set<string>();
  for (const line of nmOutput.split("\n")) {
    const name = line.trim();
    if (name.startsWith("_") && !name.endsWith(":")) names.add(name.slice(1));
  }
  return [...names].sort();
}

/**
 * The post-build check of one slice's `nm -gUj` output: every global is
 * prefixed (aws-lc's or the shim's) and the assembly entry points are defined.
 * Returns the problems; empty means the slice passes.
 */
export function symbolProblems(slice: string, nmOutput: string): string[] {
  const globals = new Set<string>();
  for (const line of nmOutput.split("\n")) {
    const name = line.trim();
    if (name.startsWith("_") && !name.endsWith(":")) globals.add(name);
  }
  const problems: string[] = [];
  const unprefixed = [...globals].filter(
    (name) => !name.startsWith(`_${AWSLC_PREFIX}_`) && !name.startsWith(`_${SHIM_PREFIX}`),
  );
  if (unprefixed.length > 0) {
    problems.push(
      `${slice}: ${unprefixed.length} unprefixed global symbol(s), e.g. ${unprefixed.slice(0, 5).join(", ")}`,
    );
  }
  for (const asm of ASM_SYMBOLS) {
    if (!globals.has(asm)) problems.push(`${slice}: ${asm} is not defined (assembly off?)`);
  }
  return problems;
}

/** O7: the tracked notices file = a header, then aws-lc's LICENSE verbatim. */
export function noticesHeader(): string {
  return [
    "THIRD-PARTY NOTICES — tentacle-pq (the tentacle iPhone app)",
    "",
    `This app links aws-lc ${AWSLC_PIN.tag} (commit ${AWSLC_PIN.commit}), https://github.com/aws/aws-lc,`,
    "built from source (libcrypto only, symbols prefixed) for ML-KEM-768 and ML-DSA-65.",
    "Its LICENSE follows verbatim.",
    "",
    "--------------------------------------------------------------------------------",
    "",
    "",
  ].join("\n");
}

/** `null` when the tracked notices equal the header + the archive's LICENSE, else the refusal. */
export function noticesRefusal(tracked: string, archiveLicense: string): string | null {
  if (tracked === noticesHeader() + archiveLicense) return null;
  return "apps/mobile/modules/tentacle-pq/ios/THIRD-PARTY-NOTICES.txt differs from the header + aws-lc's LICENSE at the pin (rewrite it with: bun scripts/awslc-ios.ts --write-notices)";
}
