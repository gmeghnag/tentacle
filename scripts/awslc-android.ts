#!/usr/bin/env bun
// Builds aws-lc's libcrypto for Android (docs/feat/pq-native-android.md): the
// SAME pin as iOS (A1), symbols prefixed `TENTACLE_AWSLC_`, for arm64-v8a and
// x86_64 (A3), with the app's own NDK at its minSdk (A4). The shim
// (`modules/tentacle-pq/awslc/tpq_awslc.c`) is NOT built here: the module's
// CMakeLists.txt compiles it against the headers this writes. Output, never
// committed: `apps/mobile/modules/tentacle-pq/android/vendor/<abi>/`
// (`libcrypto.a`, `include/`, `symbol_prefix_include/`). Idempotent: a matching
// stamp means no rebuild. The decisions live in `awslc-android-core.ts`.
//
//   bun scripts/awslc-android.ts
//
// Needs the Android NDK at the app's ndkVersion, cmake, ninja, Go and perl.
// A missing prerequisite exits 2 and names how to install it.

import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  ANDROID_ABIS,
  ANDROID_BUILD_SCRIPTS,
  type AndroidAbi,
  androidCmakeArgs,
  appToolchain,
  elfSymbolList,
  elfSymbolProblems,
  missingPrerequisites,
  ndkRefusal,
} from "./awslc-android-core.ts";
import {
  AWSLC_PIN,
  AWSLC_PREFIX,
  archiveRefusal,
  needsRebuild,
  noticesRefusal,
  stampFor,
} from "./awslc-ios-core.ts";

const ROOT = resolve(import.meta.dir, "..");
const CACHE = join(ROOT, ".tentacle/cache/aws-lc");
const MOBILE = join(ROOT, "apps/mobile");
const MODULE_DIR = join(MOBILE, "modules/tentacle-pq");
const SHIM_DIR = join(MODULE_DIR, "awslc");
const VENDOR = join(MODULE_DIR, "android/vendor");
const NOTICES = join(MODULE_DIR, "ios/THIRD-PARTY-NOTICES.txt");
const STAMP = join(VENDOR, "awslc.stamp.json");

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function fail(message: string, code = 1): never {
  process.stderr.write(`awslc-android: ${message}\n`);
  process.exit(code);
}

/** Runs a command; on failure prints its output's tail and exits. Returns stdout. */
function run(cmd: string[], cwd = ROOT): string {
  const out = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (out.exitCode !== 0) {
    const text = `${out.stdout.toString()}\n${out.stderr.toString()}`
      .trim()
      .split("\n")
      .slice(-30)
      .join("\n");
    fail(`${cmd.slice(0, 3).join(" ")} … exited ${out.exitCode}\n${text}`);
  }
  return out.stdout.toString();
}

/** The app's NDK + minSdk, from the react-native the app resolves (A4). */
function toolchain(): { ndkVersion: string; minSdk: number } {
  const rnPkg = Bun.resolveSync("react-native/package.json", MOBILE);
  const toml = readFileSync(join(dirname(rnPkg), "gradle/libs.versions.toml"), "utf8");
  const propsPath = join(MOBILE, "android/gradle.properties");
  const props = existsSync(propsPath) ? readFileSync(propsPath, "utf8") : "";
  const tc = appToolchain(toml, props);
  if (typeof tc === "string") fail(tc);
  return tc;
}

/** `$ANDROID_NDK_HOME` (must be the app's), else `<sdk>/ndk/<ndkVersion>`. */
function ndkDir(ndkVersion: string): string {
  const explicit = process.env.ANDROID_NDK_HOME;
  const sdk =
    process.env.ANDROID_HOME ??
    process.env.ANDROID_SDK_ROOT ??
    join(homedir(), "Library/Android/sdk");
  const dir = explicit ?? join(sdk, "ndk", ndkVersion);
  const props = join(dir, "source.properties");
  const refusal = ndkRefusal(
    ndkVersion,
    existsSync(props) ? readFileSync(props, "utf8") : null,
    explicit !== undefined ? "$ANDROID_NDK_HOME" : "<sdk>/ndk",
  );
  if (refusal !== null) fail(refusal, 2);
  return dir;
}

function llvmNm(ndk: string): string {
  const host = process.platform === "darwin" ? "darwin-x86_64" : "linux-x86_64";
  return join(ndk, "toolchains/llvm/prebuilt", host, "bin/llvm-nm");
}

function shimHash(): string {
  const c = readFileSync(join(SHIM_DIR, "tpq_awslc.c"), "utf8");
  const h = readFileSync(join(SHIM_DIR, "tpq_awslc.h"), "utf8");
  return sha256(`${c}\0${h}`);
}

/** The build scripts + the NDK + minSdk: any of them changing rebuilds. */
function buildHash(ndkVersion: string, minSdk: number): string {
  const scripts = ANDROID_BUILD_SCRIPTS.map((path) => readFileSync(join(ROOT, path), "utf8"));
  return sha256([...scripts, ndkVersion, String(minSdk)].join("\0"));
}

/** The iOS driver's download path, same cache and same hash refusal. Returns the source dir. */
function ensureSource(): string {
  mkdirSync(CACHE, { recursive: true });
  const archive = join(CACHE, `aws-lc-${AWSLC_PIN.tag}.tar.gz`);
  if (!existsSync(archive)) {
    const fresh = mkdtempSync(join(CACHE, "dl-"));
    const part = join(fresh, "archive.tar.gz");
    run(["curl", "-fsSL", "--retry", "3", "-o", part, AWSLC_PIN.url]);
    const refusal = archiveRefusal(sha256(new Uint8Array(readFileSync(part))));
    if (refusal !== null) {
      rmSync(fresh, { recursive: true, force: true });
      fail(refusal);
    }
    renameSync(part, archive);
    rmSync(fresh, { recursive: true, force: true });
  }
  const refusal = archiveRefusal(sha256(new Uint8Array(readFileSync(archive))));
  if (refusal !== null) fail(refusal);
  const src = join(CACHE, `src-${AWSLC_PIN.sha256.slice(0, 12)}`);
  if (!existsSync(join(src, AWSLC_PIN.dir, "CMakeLists.txt"))) {
    rmSync(src, { recursive: true, force: true });
    mkdirSync(src, { recursive: true });
    run(["tar", "-xzf", archive, "-C", src]);
  }
  return join(src, AWSLC_PIN.dir);
}

function buildAbi(abi: AndroidAbi, src: string, ndk: string, minSdk: number, out: string): void {
  const args = androidCmakeArgs(abi, ndk, minSdk);
  const nm = llvmNm(ndk);
  const plain = join(CACHE, `build-android-${abi}-plain`);
  const pfx = join(CACHE, `build-android-${abi}-pfx`);
  // 1. unprefixed, for this ABI's own symbol list
  run(["cmake", "-S", src, "-B", plain, ...args]);
  run(["ninja", "-C", plain, "crypto"]);
  const symbols = elfSymbolList(
    run([nm, "-g", "--defined-only", "-j", join(plain, "crypto/libcrypto.a")]),
  );
  const list = join(CACHE, `symbols-android-${abi}.txt`);
  writeFileSync(list, `${symbols.join("\n")}\n`);
  // 2. prefixed
  run([
    "cmake",
    "-S",
    src,
    "-B",
    pfx,
    ...args,
    `-DBORINGSSL_PREFIX=${AWSLC_PREFIX}`,
    `-DBORINGSSL_PREFIX_SYMBOLS=${list}`,
  ]);
  run(["ninja", "-C", pfx, "crypto"]);
  const lib = join(pfx, "crypto/libcrypto.a");
  // 3. post-build checks: every global prefixed, assembly linked in (arm64)
  const problems = elfSymbolProblems(abi, run([nm, "-g", "--defined-only", "-j", lib]));
  if (problems.length > 0) fail(problems.join("\n"));
  const dir = join(out, abi);
  mkdirSync(dir, { recursive: true });
  cpSync(lib, join(dir, "libcrypto.a"));
  cpSync(join(src, "include"), join(dir, "include"), { recursive: true });
  cpSync(join(pfx, "symbol_prefix_include"), join(dir, "symbol_prefix_include"), {
    recursive: true,
  });
}

function main(): void {
  const { ndkVersion, minSdk } = toolchain();
  const missing = missingPrerequisites((tool) => Bun.which(tool));
  if (missing.length > 0) fail(`missing prerequisite(s):\n  ${missing.join("\n  ")}`, 2);
  const ndk = ndkDir(ndkVersion);
  const wanted = stampFor(shimHash(), buildHash(ndkVersion, minSdk));
  const existing = existsSync(STAMP) ? readFileSync(STAMP, "utf8") : null;
  const licenseCopy = join(VENDOR, "LICENSE.aws-lc");
  const complete = ANDROID_ABIS.every((abi) => existsSync(join(VENDOR, abi, "libcrypto.a")));
  if (complete && existsSync(licenseCopy) && !needsRebuild(existing, wanted)) {
    const refusal = noticesRefusal(
      readFileSync(NOTICES, "utf8"),
      readFileSync(licenseCopy, "utf8"),
    );
    if (refusal !== null) fail(refusal);
    process.stdout.write(`awslc-android: vendor is up to date (aws-lc ${AWSLC_PIN.tag})\n`);
    return;
  }
  const src = ensureSource();
  const license = readFileSync(join(src, "LICENSE"), "utf8");
  const refusal = noticesRefusal(existsSync(NOTICES) ? readFileSync(NOTICES, "utf8") : "", license);
  if (refusal !== null) fail(refusal);
  const out = join(CACHE, "out-android");
  rmSync(out, { recursive: true, force: true });
  for (const abi of ANDROID_ABIS) {
    process.stdout.write(
      `awslc-android: building ${abi} (NDK ${ndkVersion}, android-${minSdk}) …\n`,
    );
    buildAbi(abi, src, ndk, minSdk, out);
  }
  // Stamp last, so a crash leaves a stale (rebuilt) state.
  mkdirSync(VENDOR, { recursive: true });
  rmSync(STAMP, { force: true });
  for (const abi of ANDROID_ABIS) {
    rmSync(join(VENDOR, abi), { recursive: true, force: true });
    cpSync(join(out, abi), join(VENDOR, abi), { recursive: true });
  }
  writeFileSync(licenseCopy, license);
  writeFileSync(STAMP, `${JSON.stringify(wanted)}\n`);
  process.stdout.write(
    `awslc-android: built ${ANDROID_ABIS.join(" + ")} (aws-lc ${AWSLC_PIN.tag}, NDK ${ndkVersion})\n`,
  );
}

main();
