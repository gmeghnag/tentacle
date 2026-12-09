/**
 * `scripts/awslc-wasm-core.ts` and the committed module it describes
 * (docs/feat/web-pq-wasm.md Design 1, OD2): the toolchain refusal, the flags,
 * the exact import list, the size budget and a stamp that recomputes, so a
 * shim/script/pin change without a rebuild is red.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AWSLC_PIN } from "../awslc-ios-core.ts";
import {
  BUILD_SCRIPTS,
  EXPORTS,
  IMPORT_ALLOWLIST,
  NOTICE_FILE,
  SHIM_FILES,
  STAMP_FILE,
  TOOLCHAIN_ENV,
  type Toolchain,
  WASM_BUDGET_BYTES,
  WASM_FILE,
  type WasmStamp,
  cmakeFlags,
  compileFlags,
  contentsSha256,
  importProblems,
  linkFlags,
  resolveToolchain,
  sha256Hex,
  stampProblems,
  wasmNoticeHeader,
} from "../awslc-wasm-core.ts";

const ROOT = resolve(import.meta.dir, "../..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const wasm = new Uint8Array(readFileSync(join(ROOT, WASM_FILE)));

const TOOLS: Toolchain = {
  clang: "/x/clang",
  ld: "/x/wasm-ld",
  ar: "/x/ar",
  ranlib: "/x/ranlib",
  sysroot: "/x/sysroot",
  resourceDir: "/x/rt",
};

describe("the toolchain comes from env, Homebrew by default, and a missing one is named", () => {
  test("every path present → ok; an env var overrides its default", () => {
    const r = resolveToolchain({ TPQ_WASM_CLANG: "/mine/clang" }, () => true);
    expect(r.ok && r.tools.clang).toBe("/mine/clang");
    expect(r.ok && r.tools.ld).toBe(TOOLCHAIN_ENV.ld.fallback);
  });

  test("a missing tool → a refusal naming its variable and the install line", () => {
    const r = resolveToolchain({}, (path) => path !== TOOLCHAIN_ENV.sysroot.fallback);
    expect(r.ok).toBe(false);
    const message = r.ok ? "" : r.message;
    expect(message).toContain("TPQ_WASM_SYSROOT=");
    expect(message).toContain("brew install llvm lld wasi-libc wasi-runtimes");
    expect(message).not.toContain("TPQ_WASM_CLANG=");
  });
});

describe("the flags", () => {
  test("libcrypto only, no assembly, WASI = Generic + wasm32", () => {
    const f = cmakeFlags(TOOLS, ["-Oz"]);
    for (const flag of [
      "-DOPENSSL_NO_ASM=1",
      "-DBUILD_TESTING=OFF",
      "-DBUILD_TOOL=OFF",
      "-DBUILD_LIBSSL=OFF",
      "-DCMAKE_SYSTEM_NAME=Generic",
      "-DCMAKE_SYSTEM_PROCESSOR=wasm32",
      "-DENABLE_SOURCE_MODIFICATION=OFF",
    ]) {
      expect(f).toContain(flag);
    }
  });

  test("build paths are mapped away (reproducible, no local path in the module)", () => {
    const f = compileFlags(TOOLS, [["/abs/src", "aws-lc"]]);
    expect(f).toContain("-ffile-prefix-map=/abs/src=aws-lc");
    expect(f).toContain("--target=wasm32-wasip1");
  });

  test("the link exports exactly the shim + malloc/free, with the stack first", () => {
    const f = linkFlags(TOOLS);
    const exported = f.filter((x) => x.startsWith("-Wl,--export=")).map((x) => x.slice(13));
    expect(exported).toEqual([...EXPORTS]);
    expect(f).toContain("-Wl,--stack-first");
    expect(f).toContain("-mexec-model=reactor");
  });
});

describe("importProblems", () => {
  const as = (names: readonly string[]) =>
    names.map((n) => {
      const [module = "", name = ""] = n.split(".");
      return { module, name };
    });
  test("the allowlist itself → none; an extra and a missing one are both named", () => {
    expect(importProblems(as(IMPORT_ALLOWLIST))).toEqual([]);
    expect(importProblems(as([...IMPORT_ALLOWLIST.slice(1), "env.evil"]))).toEqual([
      "extra env.evil",
      `missing ${IMPORT_ALLOWLIST[0]}`,
    ]);
  });
});

describe("the committed module", () => {
  test("imports exactly the allowlist", () => {
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(wasm));
    expect(imports.map((i) => `${i.module}.${i.name}`).sort()).toEqual(
      [...IMPORT_ALLOWLIST].sort(),
    );
    expect(importProblems(imports)).toEqual([]);
  });

  test(`is within the ${WASM_BUDGET_BYTES}-byte budget`, () => {
    expect(wasm.length).toBeGreaterThan(0);
    expect(wasm.length).toBeLessThanOrEqual(WASM_BUDGET_BYTES);
  });

  test("the stamp recomputes: pin, shim, build scripts and the module's own hash", () => {
    const committed = JSON.parse(read(STAMP_FILE)) as WasmStamp;
    const recomputed = {
      awslc: AWSLC_PIN.sha256,
      shim: contentsSha256(SHIM_FILES.map(read)),
      script: contentsSha256(BUILD_SCRIPTS.map(read)),
      wasm: sha256Hex(wasm),
    };
    expect(stampProblems(committed, recomputed)).toEqual([]);
    expect(committed.toolchain.length).toBeGreaterThan(0);
  });

  test("stampProblems names each stale field", () => {
    const s: WasmStamp = { awslc: "a", toolchain: "t", shim: "s", script: "c", wasm: "w" };
    expect(stampProblems(s, { awslc: "a", shim: "S", script: "c", wasm: "W" })).toEqual([
      "shim",
      "wasm",
    ]);
  });

  test("NOTICE = the header + aws-lc's LICENSE, and the module carries no local path", () => {
    const notice = read(NOTICE_FILE);
    expect(notice.startsWith(wasmNoticeHeader())).toBe(true);
    expect(notice.length).toBeGreaterThan(wasmNoticeHeader().length + 1000);
    const text = new TextDecoder("latin1").decode(wasm);
    expect(text.includes("/Users/") || text.includes("/home/") || text.includes("/opt/")).toBe(
      false,
    );
  });
});
