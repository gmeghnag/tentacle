#!/usr/bin/env bun
// Builds `TentacleAwsLc.xcframework` (docs/feat/pq-ios-awslc.md): aws-lc's
// libcrypto at the pin, symbols prefixed `TENTACLE_AWSLC_`, plus the
// `tpq_awslc` shim, for iOS device + simulator arm64 (deployment 18.0) and
// macOS arm64 (`swift test` only). Output, never committed:
// `apps/mobile/modules/tentacle-pq/ios/vendor/`. Idempotent: a matching stamp
// means no rebuild. The decisions live in `awslc-ios-core.ts` (unit-tested).
//
//   bun scripts/awslc-ios.ts                  # ensure (build if stale)
//   bun scripts/awslc-ios.ts --write-notices  # rewrite THIRD-PARTY-NOTICES.txt from the pin's LICENSE
//
// Needs Xcode, cmake, ninja, Go (aws-lc's prefixing refuses without Go) and perl.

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
import { join, resolve } from "node:path";
import {
  AWSLC_PIN,
  AWSLC_PREFIX,
  BUILD_SCRIPTS,
  CMAKE_COMMON,
  LIBRARY,
  MODULE,
  SLICES,
  type Slice,
  XCFRAMEWORK,
  archiveRefusal,
  needsRebuild,
  noticesHeader,
  noticesRefusal,
  prefixSymbolList,
  stampFor,
  symbolProblems,
} from "./awslc-ios-core.ts";

const ROOT = resolve(import.meta.dir, "..");
const CACHE = join(ROOT, ".tentacle/cache/aws-lc");
const MODULE_DIR = join(ROOT, "apps/mobile/modules/tentacle-pq");
const SHIM_DIR = join(MODULE_DIR, "awslc");
const VENDOR = join(MODULE_DIR, "ios/vendor");
const NOTICES = join(MODULE_DIR, "ios/THIRD-PARTY-NOTICES.txt");
const STAMP = join(VENDOR, "awslc.stamp.json");

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function fail(message: string): never {
  process.stderr.write(`awslc-ios: ${message}\n`);
  process.exit(1);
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

function shimHash(): string {
  const c = readFileSync(join(SHIM_DIR, "tpq_awslc.c"), "utf8");
  const h = readFileSync(join(SHIM_DIR, "tpq_awslc.h"), "utf8");
  return sha256(`${c}\0${h}`);
}

/** The build scripts themselves (`BUILD_SCRIPTS`): a flag/slice/driver change rebuilds. */
function buildHash(): string {
  return sha256(BUILD_SCRIPTS.map((path) => readFileSync(join(ROOT, path), "utf8")).join("\0"));
}

/** Download (into a fresh dir), verify against the pin, unpack. Returns the source dir. */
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

function checkNotices(license: string): void {
  const tracked = existsSync(NOTICES) ? readFileSync(NOTICES, "utf8") : "";
  const refusal = noticesRefusal(tracked, license);
  if (refusal !== null) fail(refusal);
}

function buildSlice(slice: Slice, src: string, out: string): string {
  const plain = join(CACHE, `build-${slice.name}-plain`);
  const pfx = join(CACHE, `build-${slice.name}-pfx`);
  // 1. unprefixed, for this slice's own symbol list
  run(["cmake", "-S", src, "-B", plain, ...CMAKE_COMMON, ...slice.cmake]);
  run(["ninja", "-C", plain, "crypto"]);
  const symbols = prefixSymbolList(run(["nm", "-gUj", join(plain, "crypto/libcrypto.a")]));
  const list = join(CACHE, `symbols-${slice.name}.txt`);
  writeFileSync(list, `${symbols.join("\n")}\n`);
  // 2. prefixed
  run([
    "cmake",
    "-S",
    src,
    "-B",
    pfx,
    ...CMAKE_COMMON,
    ...slice.cmake,
    `-DBORINGSSL_PREFIX=${AWSLC_PREFIX}`,
    `-DBORINGSSL_PREFIX_SYMBOLS=${list}`,
  ]);
  run(["ninja", "-C", pfx, "crypto"]);
  // 3. the shim, compiled against the prefixed headers, merged into one .a
  const sdk = run(["xcrun", "--sdk", slice.sdk, "--show-sdk-path"]).trim();
  const obj = join(pfx, "tpq_awslc.o");
  run([
    "xcrun",
    "--sdk",
    slice.sdk,
    "clang",
    "-c",
    "-O2",
    "-Wall",
    "-Werror",
    "-target",
    slice.target,
    "-isysroot",
    sdk,
    `-DBORINGSSL_PREFIX=${AWSLC_PREFIX}`,
    `-I${join(pfx, "symbol_prefix_include")}`,
    `-I${join(src, "include")}`,
    join(SHIM_DIR, "tpq_awslc.c"),
    "-o",
    obj,
  ]);
  const dir = join(out, slice.name);
  mkdirSync(join(dir, "include"), { recursive: true });
  const lib = join(dir, LIBRARY);
  run(["xcrun", "libtool", "-static", "-o", lib, join(pfx, "crypto/libcrypto.a"), obj]);
  cpSync(join(SHIM_DIR, "tpq_awslc.h"), join(dir, "include/tpq_awslc.h"));
  writeFileSync(
    join(dir, "include/module.modulemap"),
    `module ${MODULE} {\n  header "tpq_awslc.h"\n  export *\n}\n`,
  );
  // 4. post-build checks: arm64, every global prefixed, assembly linked in
  const archs = run(["lipo", "-archs", lib]).trim();
  if (archs !== "arm64") fail(`${slice.name}: ${LIBRARY} is "${archs}", expected arm64`);
  const problems = symbolProblems(slice.name, run(["nm", "-gUj", lib]));
  if (problems.length > 0) fail(problems.join("\n"));
  return dir;
}

function main(): void {
  const writeNotices = process.argv.includes("--write-notices");
  const wanted = stampFor(shimHash(), buildHash());
  const existing = existsSync(STAMP) ? readFileSync(STAMP, "utf8") : null;
  const licenseCopy = join(VENDOR, "LICENSE.aws-lc");
  if (
    !writeNotices &&
    existsSync(join(VENDOR, XCFRAMEWORK)) &&
    existsSync(licenseCopy) &&
    !needsRebuild(existing, wanted)
  ) {
    checkNotices(readFileSync(licenseCopy, "utf8"));
    process.stdout.write(`awslc-ios: ${XCFRAMEWORK} is up to date (aws-lc ${AWSLC_PIN.tag})\n`);
    return;
  }
  if (Bun.which("go") === null)
    fail("Go is required (aws-lc's symbol prefixing runs a Go tool): brew install go");
  for (const tool of ["cmake", "ninja", "perl", "xcodebuild"]) {
    if (Bun.which(tool) === null) fail(`${tool} is required`);
  }
  const src = ensureSource();
  const license = readFileSync(join(src, "LICENSE"), "utf8");
  if (writeNotices) {
    writeFileSync(NOTICES, noticesHeader() + license);
    process.stdout.write(`awslc-ios: wrote ${NOTICES.slice(ROOT.length + 1)}\n`);
    return;
  }
  checkNotices(license);
  const out = join(CACHE, "out");
  rmSync(out, { recursive: true, force: true });
  const dirs = SLICES.map((slice) => {
    process.stdout.write(`awslc-ios: building ${slice.name} …\n`);
    return buildSlice(slice, src, out);
  });
  const xcf = join(out, XCFRAMEWORK);
  run([
    "xcodebuild",
    "-create-xcframework",
    ...dirs.flatMap((dir) => ["-library", join(dir, LIBRARY), "-headers", join(dir, "include")]),
    "-output",
    xcf,
  ]);
  // Swap in atomically-enough: stamp last, so a crash leaves a stale (rebuilt) state.
  mkdirSync(VENDOR, { recursive: true });
  rmSync(STAMP, { force: true });
  rmSync(join(VENDOR, XCFRAMEWORK), { recursive: true, force: true });
  cpSync(xcf, join(VENDOR, XCFRAMEWORK), { recursive: true });
  writeFileSync(licenseCopy, license);
  writeFileSync(STAMP, `${JSON.stringify(wanted)}\n`);
  process.stdout.write(
    `awslc-ios: built ${XCFRAMEWORK} (aws-lc ${AWSLC_PIN.tag}, ${SLICES.length} slices)\n`,
  );
}

main();
