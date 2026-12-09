#!/usr/bin/env bun
// Builds `packages/transport/wasm/tentacle-pq.wasm` (docs/feat/web-pq-wasm.md):
// aws-lc's libcrypto at the pin (no assembly) + the `tpq_awslc` shim, for
// wasm32-wasip1, as a WASI reactor with only the shim + malloc/free exported.
// The module is COMMITTED (OD2): the page build never runs a C toolchain.
// Every build happens in a fresh directory, so `--verify` is a real rebuild.
// The decisions live in `awslc-wasm-core.ts` (unit-tested).
//
//   bun scripts/awslc-wasm.ts           # build, write the .wasm + stamp + NOTICE
//   bun scripts/awslc-wasm.ts --verify  # rebuild; fail unless byte-identical to the committed one
//
// Needs cmake, ninja and a wasm32-wasip1 clang toolchain (TPQ_WASM_* env vars,
// Homebrew llvm/lld/wasi-libc/wasi-runtimes by default).

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { AWSLC_PIN, archiveRefusal } from "./awslc-ios-core.ts";
import {
  BUILD_SCRIPTS,
  NOTICE_FILE,
  SHIM_FILES,
  STAMP_FILE,
  type Toolchain,
  WASM_BUDGET_BYTES,
  WASM_FILE,
  cmakeFlags,
  compileFlags,
  contentsSha256,
  importProblems,
  linkFlags,
  resolveToolchain,
  sha256Hex,
  wasmNoticeHeader,
  wasmStamp,
} from "./awslc-wasm-core.ts";

const ROOT = resolve(import.meta.dir, "..");
const CACHE = join(ROOT, ".tentacle/cache/aws-lc");
const WORK = join(ROOT, ".tentacle/cache/aws-lc-wasm");

const sha256 = sha256Hex;

function fail(message: string): never {
  process.stderr.write(`awslc-wasm: ${message}\n`);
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

/** Informational: the clang version line + the Homebrew keg versions, when the path shows them. */
function toolchainId(tools: Toolchain): string {
  const clang = run([tools.clang, "--version"]).split("\n")[0]?.trim() ?? "?";
  const kegs = [tools.ld, tools.sysroot, tools.resourceDir].map((path) => {
    const m = /\/Cellar\/([^/]+)\/([^/]+)\//.exec(realpathSync(path));
    return m ? `${m[1]} ${m[2]}` : "custom";
  });
  return [clang, ...kegs].join("; ");
}

/** One full build in a fresh directory. Returns the module's bytes. */
function build(tools: Toolchain, src: string): Uint8Array {
  mkdirSync(WORK, { recursive: true });
  const dir = mkdtempSync(join(WORK, "build-"));
  try {
    const shimDir = join(ROOT, dirname(SHIM_FILES[0]));
    const cflags = compileFlags(tools, [
      [src, "aws-lc"],
      [dir, "build"],
      [shimDir, "shim"],
      [tools.sysroot, "sysroot"],
      [tools.resourceDir, "rt"],
    ]);
    const lib = join(dir, "lib");
    run(["cmake", "-S", src, "-B", lib, ...cmakeFlags(tools, cflags)]);
    run(["ninja", "-C", lib, "crypto"]);
    const shimObj = join(dir, "tpq_awslc.o");
    run([
      tools.clang,
      ...cflags,
      "-I",
      join(src, "include"),
      "-c",
      join(ROOT, SHIM_FILES[0]),
      "-o",
      shimObj,
    ]);
    const out = join(dir, "tentacle-pq.wasm");
    run([
      tools.clang,
      ...cflags,
      ...linkFlags(tools),
      "-o",
      out,
      shimObj,
      join(lib, "crypto/libcrypto.a"),
    ]);
    return new Uint8Array(readFileSync(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function checkModule(bytes: Uint8Array): void {
  const imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes));
  process.stdout.write(
    `imports: ${imports.map((i) => `${i.module}.${i.name}`).join(", ") || "(none)"}\n`,
  );
  const problems = importProblems(imports);
  if (problems.length > 0) fail(`imports differ from the allowlist: ${problems.join(", ")}`);
  if (bytes.length > WASM_BUDGET_BYTES) {
    fail(`module is ${bytes.length} bytes, over the ${WASM_BUDGET_BYTES}-byte budget`);
  }
}

function hashFiles(paths: readonly string[]): string {
  return contentsSha256(paths.map((path) => readFileSync(join(ROOT, path), "utf8")));
}

const resolved = resolveToolchain(process.env, existsSync);
if (!resolved.ok) fail(resolved.message);
const tools = resolved.tools;
const src = ensureSource();
const bytes = build(tools, src);
checkModule(bytes);
process.stdout.write(`built: ${bytes.length} bytes, sha256 ${sha256(bytes)}\n`);

if (process.argv.includes("--verify")) {
  const committed = existsSync(join(ROOT, WASM_FILE))
    ? new Uint8Array(readFileSync(join(ROOT, WASM_FILE)))
    : new Uint8Array(0);
  if (sha256(committed) !== sha256(bytes)) {
    fail(`${WASM_FILE} differs from a fresh rebuild (committed sha256 ${sha256(committed)})`);
  }
  process.stdout.write(`verify: ${WASM_FILE} is byte-identical to a fresh rebuild\n`);
} else {
  mkdirSync(join(ROOT, dirname(WASM_FILE)), { recursive: true });
  writeFileSync(join(ROOT, WASM_FILE), bytes);
  const stamp = wasmStamp({
    toolchain: toolchainId(tools),
    shimSha256: hashFiles(SHIM_FILES),
    scriptSha256: hashFiles(BUILD_SCRIPTS),
    wasmSha256: sha256(bytes),
  });
  writeFileSync(join(ROOT, STAMP_FILE), `${JSON.stringify(stamp, null, 2)}\n`);
  const license = readFileSync(join(src, "LICENSE"), "utf8");
  writeFileSync(join(ROOT, NOTICE_FILE), wasmNoticeHeader() + license);
  process.stdout.write(`wrote ${WASM_FILE}, ${STAMP_FILE}, ${NOTICE_FILE}\n`);
}
