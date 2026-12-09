// The pure half of `scripts/awslc-wasm.ts` (docs/feat/web-pq-wasm.md): the
// toolchain defaults, the flags, the import allowlist and the stamp. No I/O,
// so every decision is unit-tested (`scripts/test/awslc-wasm-core.test.ts`).
// The aws-lc pin is the iOS one (`AWSLC_PIN`): one pin for every aws-lc end.

import { createHash } from "node:crypto";
import { PQ_WASM_IMPORTS } from "../packages/transport/src/pq-wasm.ts";
import { AWSLC_PIN } from "./awslc-ios-core.ts";

/** The committed artefacts, repo-relative. */
export const WASM_DIR = "packages/transport/wasm";
export const WASM_FILE = `${WASM_DIR}/tentacle-pq.wasm`;
export const STAMP_FILE = `${WASM_DIR}/tentacle-pq.stamp.json`;
export const NOTICE_FILE = `${WASM_DIR}/NOTICE.txt`;
/** The shim (shared with the phone) and the files that decide HOW the module is built. */
export const SHIM_FILES = [
  "apps/mobile/modules/tentacle-pq/awslc/tpq_awslc.c",
  "apps/mobile/modules/tentacle-pq/awslc/tpq_awslc.h",
] as const;
export const BUILD_SCRIPTS = ["scripts/awslc-wasm-core.ts", "scripts/awslc-wasm.ts"] as const;

/** The raw module must stay under this (it is inlined, base64, in the page's entry). */
export const WASM_BUDGET_BYTES = 512 * 1024;

export interface Toolchain {
  clang: string;
  ld: string;
  ar: string;
  ranlib: string;
  sysroot: string;
  resourceDir: string;
}

/** Each tool from its env var, else the Homebrew default (llvm + lld + wasi-libc + wasi-runtimes). */
export const TOOLCHAIN_ENV: Record<keyof Toolchain, { env: string; fallback: string }> = {
  clang: { env: "TPQ_WASM_CLANG", fallback: "/opt/homebrew/opt/llvm/bin/clang" },
  ld: { env: "TPQ_WASM_LD", fallback: "/opt/homebrew/opt/lld/bin/wasm-ld" },
  ar: { env: "TPQ_WASM_AR", fallback: "/opt/homebrew/opt/llvm/bin/llvm-ar" },
  ranlib: { env: "TPQ_WASM_RANLIB", fallback: "/opt/homebrew/opt/llvm/bin/llvm-ranlib" },
  sysroot: {
    env: "TPQ_WASM_SYSROOT",
    fallback: "/opt/homebrew/opt/wasi-libc/share/wasi-sysroot",
  },
  resourceDir: {
    env: "TPQ_WASM_RESOURCE_DIR",
    fallback: "/opt/homebrew/opt/wasi-runtimes/share/wasi-runtimes",
  },
};

/** Resolves the toolchain from `env`; `exists` decides which paths are missing. */
export function resolveToolchain(
  env: Record<string, string | undefined>,
  exists: (path: string) => boolean,
): { ok: true; tools: Toolchain } | { ok: false; message: string } {
  const tools = {} as Toolchain;
  const missing: string[] = [];
  for (const key of Object.keys(TOOLCHAIN_ENV) as (keyof Toolchain)[]) {
    const { env: name, fallback } = TOOLCHAIN_ENV[key];
    const path = env[name] || fallback;
    tools[key] = path;
    if (!exists(path)) missing.push(`  ${name}=${path} (not found)`);
  }
  if (missing.length === 0) return { ok: true, tools };
  return {
    ok: false,
    message: [
      "no wasm32-wasip1 toolchain: install it (brew install llvm lld wasi-libc wasi-runtimes)",
      "or point these variables at an equivalent (e.g. a wasi-sdk):",
      ...missing,
    ].join("\n"),
  };
}

export const TARGET = "wasm32-wasip1";

/** The clang flags of every compile (aws-lc and the shim); `maps` strips the build paths. */
export function compileFlags(tools: Toolchain, maps: readonly [string, string][]): string[] {
  return [
    `--target=${TARGET}`,
    `--sysroot=${tools.sysroot}`,
    `-resource-dir=${tools.resourceDir}`,
    "-Oz",
    // aws-lc's own size switch: drops the big precomputed EC tables (unused here).
    "-DOPENSSL_SMALL",
    ...maps.map(([from, to]) => `-ffile-prefix-map=${from}=${to}`),
  ];
}

/** aws-lc's cmake flags: libcrypto only, no assembly, no tests/tools (WASI = Generic + wasm32). */
export function cmakeFlags(tools: Toolchain, cflags: readonly string[]): string[] {
  const flags = cflags.join(" ");
  return [
    "-GNinja",
    "-DCMAKE_BUILD_TYPE=Release",
    "-DCMAKE_SYSTEM_NAME=Generic",
    "-DCMAKE_SYSTEM_PROCESSOR=wasm32",
    `-DCMAKE_C_COMPILER=${tools.clang}`,
    `-DCMAKE_CXX_COMPILER=${tools.clang}++`,
    `-DCMAKE_AR=${tools.ar}`,
    `-DCMAKE_RANLIB=${tools.ranlib}`,
    `-DCMAKE_C_FLAGS=${flags}`,
    `-DCMAKE_CXX_FLAGS=${flags}`,
    // Release's default `-O3` would come after (and override) the `-Oz` above.
    "-DCMAKE_C_FLAGS_RELEASE=-DNDEBUG",
    "-DCMAKE_CXX_FLAGS_RELEASE=-DNDEBUG",
    // LTO, through cmake (a raw `-flto` would break its type-size probes).
    "-DCMAKE_POLICY_DEFAULT_CMP0069=NEW",
    "-DCMAKE_INTERPROCEDURAL_OPTIMIZATION=ON",
    "-DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY",
    "-DOPENSSL_NO_ASM=1",
    "-DBUILD_TESTING=OFF",
    "-DBUILD_TOOL=OFF",
    "-DBUILD_LIBSSL=OFF",
    "-DDISABLE_GO=ON",
    "-DDISABLE_PERL=ON",
    "-DDISABLE_CPU_JITTER_ENTROPY=ON",
    "-DENABLE_SOURCE_MODIFICATION=OFF",
  ];
}

/** The module's exports: the shim, the allocator and (implicitly) `memory`. */
export const EXPORTS = [
  "tpq_mlkem768_keygen",
  "tpq_mlkem768_from_seed",
  "tpq_mlkem768_from_dk",
  "tpq_mlkem768_dk",
  "tpq_mlkem768_decaps",
  "tpq_mlkem768_free",
  "tpq_mlkem768_encaps",
  "tpq_mldsa65_generate",
  "tpq_mldsa65_pk_from_seed",
  "tpq_mldsa65_sign",
  "tpq_mldsa65_verify",
  "malloc",
  "free",
] as const;

export const STACK_BYTES = 1024 * 1024;

/** The link flags: a WASI reactor (`_initialize`), no entry, only `EXPORTS`, stripped. */
export function linkFlags(tools: Toolchain): string[] {
  return [
    "-mexec-model=reactor",
    "-flto",
    `-fuse-ld=${tools.ld}`,
    "-Wl,--gc-sections",
    // ML-DSA signing keeps large polynomial vectors on the stack: wasm-ld's
    // default 64 KiB overflows (G1: an out-of-bounds trap in sign). The stack
    // goes FIRST, so an overflow traps at address 0 instead of corrupting data.
    `-Wl,-z,stack-size=${STACK_BYTES}`,
    "-Wl,--stack-first",
    "-Wl,--strip-all",
    ...EXPORTS.map((name) => `-Wl,--export=${name}`),
  ];
}

/**
 * Everything the module may import (`module.name`), exactly what G1's build
 * showed. ONE list: the loader's (`pq-wasm.ts`), which refuses the same at run
 * time and stubs all but `random_get` (= `crypto.getRandomValues`).
 */
export const IMPORT_ALLOWLIST: readonly string[] = PQ_WASM_IMPORTS;

/** The differences from the allowlist: an extra import, or a missing one (empty = accepted). */
export function importProblems(imports: readonly { module: string; name: string }[]): string[] {
  const names = imports.map((i) => `${i.module}.${i.name}`);
  return [
    ...names.filter((name) => !IMPORT_ALLOWLIST.includes(name)).map((n) => `extra ${n}`),
    ...IMPORT_ALLOWLIST.filter((name) => !names.includes(name)).map((n) => `missing ${n}`),
  ];
}

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The stamp's hash of a file set (`SHIM_FILES`, `BUILD_SCRIPTS`): their texts, NUL-joined. */
export function contentsSha256(texts: readonly string[]): string {
  return sha256Hex(texts.join("\0"));
}

export interface WasmStamp {
  awslc: string;
  toolchain: string;
  shim: string;
  script: string;
  wasm: string;
}

/** What the committed module was built from. `toolchain` is informational (not recomputed). */
export function wasmStamp(parts: {
  toolchain: string;
  shimSha256: string;
  scriptSha256: string;
  wasmSha256: string;
}): WasmStamp {
  return {
    awslc: AWSLC_PIN.sha256,
    toolchain: parts.toolchain,
    shim: parts.shimSha256,
    script: parts.scriptSha256,
    wasm: parts.wasmSha256,
  };
}

/** The stamp's fields that do not match what the tree recomputes (toolchain excluded). */
export function stampProblems(committed: WasmStamp, recomputed: Omit<WasmStamp, "toolchain">) {
  const keys = ["awslc", "shim", "script", "wasm"] as const;
  return keys.filter((key) => committed[key] !== recomputed[key]);
}

/** The tracked NOTICE = a header, then aws-lc's LICENSE verbatim. */
export function wasmNoticeHeader(): string {
  return [
    "THIRD-PARTY NOTICES — tentacle-pq.wasm (the tentacle web client)",
    "",
    `This module is aws-lc ${AWSLC_PIN.tag} (commit ${AWSLC_PIN.commit}), https://github.com/aws/aws-lc,`,
    "built from source (libcrypto only, no assembly) for wasm32-wasip1, for ML-KEM-768 and ML-DSA-65.",
    "Its LICENSE follows verbatim.",
    "",
    "--------------------------------------------------------------------------------",
    "",
    "",
  ].join("\n");
}
