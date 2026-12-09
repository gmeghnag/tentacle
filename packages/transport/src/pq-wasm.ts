/**
 * The browser's post-quantum FALLBACK: ML-KEM-768 and ML-DSA-65 from aws-lc
 * compiled to WebAssembly (`../wasm/tentacle-pq.wasm`, built by
 * `scripts/awslc-wasm.ts`; docs/feat/web-pq-wasm.md, slice S8 of
 * docs/eval/web-client.md). A page reaches it only through
 * `pq-web-select.ts`, and only where its own WebCrypto refuses. Reached through
 * the subpath `@tentacle/transport/pq-wasm`; it imports nothing that needs Bun
 * or Node, and importing it touches no global: the caller passes WebAssembly,
 * the module's bytes and the randomness source (`crypto.getRandomValues`).
 *
 * The same contract as `pq-bun.ts` / `pq-webcrypto.ts`: the same length checks
 * and `PqError` messages. Accepted v1 trade-off (stated in the doc, not
 * widened): the ML-DSA seed and the ML-KEM `dk` live in this tab's memory, so
 * page script could read them, as it could the tab's X25519 key. They are
 * memory-only, never stored; every heap copy is zeroed before it is freed.
 */
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SHARED_SECRET_BYTES,
  type KemKeyHandle,
  MLDSA_CONTEXT_MAX_BYTES,
  MLDSA_PUBLIC_KEY_BYTES,
  MLDSA_SEED_BYTES,
  MLDSA_SIGNATURE_BYTES,
  PqError,
} from "./pq-native.ts";
import { PQ_WASM_KAT } from "./pq-wasm-kat.ts";
import type { WebPq, WebPqIdentity } from "./pq-webcrypto.ts";

export { PQ_WASM_KAT };

/**
 * EXACTLY what the module imports (`scripts/awslc-wasm.ts` fails the build on
 * any other, and so does `detectWasmPq` at run time). Only `random_get` does
 * real work; the rest are libc's start-up, clock and error paths, stubbed below.
 */
export const PQ_WASM_IMPORTS = [
  "wasi_snapshot_preview1.clock_time_get",
  "wasi_snapshot_preview1.fd_close",
  "wasi_snapshot_preview1.fd_prestat_dir_name",
  "wasi_snapshot_preview1.fd_prestat_get",
  "wasi_snapshot_preview1.fd_seek",
  "wasi_snapshot_preview1.fd_write",
  "wasi_snapshot_preview1.proc_exit",
  "wasi_snapshot_preview1.random_get",
] as const;

export type WasmPqRefusal =
  | "no-wasm"
  | "wasm-blocked"
  | "wasm-imports"
  | "wasm-failed"
  | "wasm-kat";

export interface WasmPqDeps {
  readonly WebAssembly: typeof WebAssembly | undefined;
  /** The committed module's bytes. */
  readonly bytes: () => Uint8Array;
  /** Fills `out` with secure randomness (`crypto.getRandomValues`); `out.length` ≤ 65536. */
  readonly random: (out: Uint8Array) => void;
}

export type WasmPqDetection =
  | { readonly ok: true; readonly pq: WebPq }
  | { readonly ok: false; readonly reason: WasmPqRefusal };

/** The module's exports (`scripts/awslc-wasm-core.ts` `EXPORTS`); pointers are i32. */
export interface PqWasmExports {
  malloc(size: number): number;
  free(ptr: number): void;
  tpq_mlkem768_keygen(ek: number): number;
  tpq_mlkem768_from_seed(seed: number, ek: number): number;
  tpq_mlkem768_from_dk(dk: number): number;
  tpq_mlkem768_dk(key: number, dk: number): number;
  tpq_mlkem768_decaps(key: number, ct: number, ss: number): number;
  tpq_mlkem768_free(key: number): void;
  tpq_mlkem768_encaps(ek: number, ct: number, ss: number): number;
  tpq_mldsa65_generate(pk: number, seed: number): number;
  tpq_mldsa65_pk_from_seed(seed: number, pk: number): number;
  tpq_mldsa65_sign(
    seed: number,
    msg: number,
    msgLen: number,
    ctx: number,
    ctxLen: number,
    sig: number,
  ): number;
  tpq_mldsa65_verify(
    pk: number,
    msg: number,
    msgLen: number,
    ctx: number,
    ctxLen: number,
    sig: number,
  ): number;
}

/** An instantiated module: its memory and its exports (also the tests' seam). */
export interface PqWasmRaw {
  readonly memory: WebAssembly.Memory;
  readonly exports: PqWasmExports;
}

const EXPORT_NAMES: readonly (keyof PqWasmExports)[] = [
  "malloc",
  "free",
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
];

const ERRNO_BADF = 8;
const ERRNO_NOSYS = 52;
const RANDOM_CHUNK = 65536;

/**
 * The WASI imports: `random_get` from `random` (chunked to WebCrypto's 65536
 * limit; never `Math.random`), and no file, clock or environment — those fail
 * with an errno, and `proc_exit` (libc's `abort`) traps.
 */
export function wasiImports(memory: () => WebAssembly.Memory, random: (out: Uint8Array) => void) {
  const fail = (errno: number) => () => errno;
  return {
    wasi_snapshot_preview1: {
      random_get(ptr: number, len: number): number {
        const buf = new Uint8Array(memory().buffer, ptr >>> 0, len >>> 0);
        for (let at = 0; at < buf.length; at += RANDOM_CHUNK) {
          random(buf.subarray(at, Math.min(at + RANDOM_CHUNK, buf.length)));
        }
        return 0;
      },
      clock_time_get: fail(ERRNO_NOSYS),
      fd_close: fail(ERRNO_BADF),
      fd_prestat_dir_name: fail(ERRNO_BADF),
      fd_prestat_get: fail(ERRNO_BADF),
      fd_seek: fail(ERRNO_BADF),
      fd_write: fail(ERRNO_BADF),
      proc_exit(code: number): never {
        throw new PqError(`the wasm module aborted (exit ${code})`);
      },
    },
  };
}

type Loaded =
  | { readonly ok: true; readonly raw: PqWasmRaw }
  | { readonly ok: false; readonly reason: WasmPqRefusal };

/** Compile (CSP-checked), check the imports, instantiate, initialise. Never throws. */
async function load(deps: WasmPqDeps): Promise<Loaded> {
  const W = deps.WebAssembly;
  if (
    W === undefined ||
    W === null ||
    typeof W !== "object" ||
    typeof W.compile !== "function" ||
    typeof W.instantiate !== "function"
  ) {
    return { ok: false, reason: "no-wasm" };
  }
  let bytes: Uint8Array;
  try {
    bytes = deps.bytes();
  } catch {
    return { ok: false, reason: "wasm-failed" };
  }
  let module: WebAssembly.Module;
  try {
    // A page whose CSP lacks 'wasm-unsafe-eval' refuses here (CompileError/EvalError).
    module = await W.compile(bytes as unknown as Parameters<typeof W.compile>[0]);
  } catch {
    return { ok: false, reason: "wasm-blocked" };
  }
  let names: string[];
  try {
    names = W.Module.imports(module).map((i) => `${i.module}.${i.name}`);
  } catch {
    return { ok: false, reason: "wasm-failed" };
  }
  const wanted: readonly string[] = PQ_WASM_IMPORTS;
  if (names.length !== wanted.length || !names.every((n) => wanted.includes(n))) {
    return { ok: false, reason: "wasm-imports" };
  }
  let memory: WebAssembly.Memory | undefined;
  const imports = wasiImports(() => {
    if (memory === undefined) throw new PqError("the wasm module is not initialised");
    return memory;
  }, deps.random);
  try {
    const instance = await W.instantiate(module, imports);
    const x = instance.exports as Record<string, unknown>;
    if (!(x.memory instanceof W.Memory)) return { ok: false, reason: "wasm-failed" };
    if (!EXPORT_NAMES.every((name) => typeof x[name] === "function")) {
      return { ok: false, reason: "wasm-failed" };
    }
    memory = x.memory;
    if (typeof x._initialize === "function") (x._initialize as () => void)();
    return { ok: true, raw: { memory, exports: x as unknown as PqWasmExports } };
  } catch {
    return { ok: false, reason: "wasm-failed" };
  }
}

/** The raw module (tests: the ACVP rows the backend does not expose). Throws on a refusal. */
export async function instantiatePqWasm(deps: WasmPqDeps): Promise<PqWasmRaw> {
  const loaded = await load(deps);
  if (!loaded.ok) throw new Error(`tentacle-pq.wasm refused: ${loaded.reason}`);
  return loaded.raw;
}

function check(field: string, value: Uint8Array, length: number): void {
  if (!(value instanceof Uint8Array) || value.length !== length) {
    throw new PqError(`${field} must be a Uint8Array of ${length} bytes`);
  }
}

function checkContext(context: Uint8Array): void {
  if (!(context instanceof Uint8Array) || context.length > MLDSA_CONTEXT_MAX_BYTES) {
    throw new PqError(`context must be a Uint8Array of at most ${MLDSA_CONTEXT_MAX_BYTES} bytes`);
  }
}

/** A decapsulation key: a native `tpq_kem_key*` of ONE module, used once. */
interface WasmHandle extends KemKeyHandle {
  readonly cell: { key: number; readonly owner: PqWasmExports };
}

interface Heap {
  alloc(n: number): number;
  put(bytes: Uint8Array): number;
  read(ptr: number, n: number): Uint8Array;
}

export function wasmPq(raw: PqWasmRaw): WebPq {
  const x = raw.exports;
  const mem = (): Uint8Array => new Uint8Array(raw.memory.buffer);

  /**
   * Runs `fn` with a scoped heap: every buffer it allocates is zeroed, then
   * freed, in a `finally`. A trap inside the module becomes a `PqError`.
   * Synchronous on purpose: no other call can interleave on the heap.
   */
  function scoped<T>(what: string, fn: (heap: Heap) => T): T {
    const owned: Array<readonly [number, number]> = [];
    const heap: Heap = {
      alloc(n) {
        const ptr = x.malloc(Math.max(n, 1)) >>> 0;
        if (ptr === 0) throw new PqError(`${what}: the wasm heap is exhausted`);
        owned.push([ptr, n]);
        return ptr;
      },
      put(bytes) {
        const ptr = heap.alloc(bytes.length);
        mem().set(bytes, ptr);
        return ptr;
      },
      read: (ptr, n) => mem().slice(ptr, ptr + n),
    };
    try {
      return fn(heap);
    } catch (error) {
      if (error instanceof PqError) throw error;
      throw new PqError(`${what}: the wasm module trapped`);
    } finally {
      const view = mem();
      for (const [ptr, n] of owned) {
        view.fill(0, ptr, ptr + n);
        x.free(ptr);
      }
    }
  }

  const freeKey = (cell: WasmHandle["cell"]): void => {
    const key = cell.key;
    cell.key = 0;
    if (key !== 0) x.tpq_mlkem768_free(key);
  };
  // A keypair never decapsulated (a handshake that died first) is freed when collected.
  const registry =
    typeof FinalizationRegistry === "function"
      ? new FinalizationRegistry<WasmHandle["cell"]>((cell) => {
          try {
            freeKey(cell);
          } catch {
            // a trapped module: nothing left to free
          }
        })
      : undefined;

  return {
    backend: "aws-lc-wasm",

    async kemKeygen() {
      return scoped("ml-kem keygen", (heap) => {
        const ek = heap.alloc(KEM_PUBLIC_KEY_BYTES);
        const key = x.tpq_mlkem768_keygen(ek) >>> 0;
        if (key === 0) throw new PqError("ml-kem key generation failed");
        const cell = { key, owner: x };
        const dk = { cell } as WasmHandle;
        registry?.register(dk, cell, dk);
        return { ek: heap.read(ek, KEM_PUBLIC_KEY_BYTES), dk };
      });
    },

    /** aws-lc refuses an `ek` failing the FIPS 203 §7.2 modulus check; the length is checked first. */
    async kemEncaps(ek: Uint8Array) {
      check("ek", ek, KEM_PUBLIC_KEY_BYTES);
      return scoped("ml-kem encaps", (heap) => {
        const ct = heap.alloc(KEM_CIPHERTEXT_BYTES);
        const ss = heap.alloc(KEM_SHARED_SECRET_BYTES);
        if (x.tpq_mlkem768_encaps(heap.put(ek), ct, ss) !== 1) {
          throw new PqError("ek failed the FIPS 203 encapsulation-key check");
        }
        return {
          ct: heap.read(ct, KEM_CIPHERTEXT_BYTES),
          ss: heap.read(ss, KEM_SHARED_SECRET_BYTES),
        };
      });
    },

    /** Once per keypair (the channel decapsulates once); a wrong but well-formed `ct` answers a derived secret. */
    async kemDecaps(dk: KemKeyHandle, ct: Uint8Array) {
      check("ct", ct, KEM_CIPHERTEXT_BYTES);
      const cell = (dk as Partial<WasmHandle> | null)?.cell;
      if (cell === undefined || cell.owner !== x) {
        throw new PqError("dk is not a decapsulation key of this backend");
      }
      if (cell.key === 0) throw new PqError("dk was already used: a keypair decapsulates once");
      registry?.unregister(dk);
      const key = cell.key;
      try {
        return scoped("ml-kem decaps", (heap) => {
          const ss = heap.alloc(KEM_SHARED_SECRET_BYTES);
          if (x.tpq_mlkem768_decaps(key, heap.put(ct), ss) !== 1) {
            throw new PqError("ml-kem decapsulation failed");
          }
          return heap.read(ss, KEM_SHARED_SECRET_BYTES);
        });
      } finally {
        freeKey(cell);
      }
    },

    /** A predicate: a malformed key, signature or context, or a trap, answers `false`. */
    async sigVerify(
      pk: Uint8Array,
      message: Uint8Array,
      signature: Uint8Array,
      context: Uint8Array,
    ) {
      if (!(pk instanceof Uint8Array) || pk.length !== MLDSA_PUBLIC_KEY_BYTES) return false;
      if (!(signature instanceof Uint8Array) || signature.length !== MLDSA_SIGNATURE_BYTES) {
        return false;
      }
      if (!(context instanceof Uint8Array) || context.length > MLDSA_CONTEXT_MAX_BYTES)
        return false;
      if (!(message instanceof Uint8Array)) return false;
      try {
        return scoped(
          "ml-dsa verify",
          (heap) =>
            x.tpq_mldsa65_verify(
              heap.put(pk),
              heap.put(message),
              message.length,
              heap.put(context),
              context.length,
              heap.put(signature),
            ) === 1,
        );
      } catch {
        return false;
      }
    },

    /** The 32-byte seed is held by `sign`'s closure only: never a property, never returned. */
    async generateIdentity(): Promise<WebPqIdentity> {
      const made = scoped("ml-dsa keygen", (heap) => {
        const pk = heap.alloc(MLDSA_PUBLIC_KEY_BYTES);
        const seedPtr = heap.alloc(MLDSA_SEED_BYTES);
        if (x.tpq_mldsa65_generate(pk, seedPtr) !== 1) {
          throw new PqError("ml-dsa key generation failed");
        }
        return {
          publicKey: heap.read(pk, MLDSA_PUBLIC_KEY_BYTES),
          seed: heap.read(seedPtr, MLDSA_SEED_BYTES),
        };
      });
      const seed = made.seed;
      return {
        publicKey: made.publicKey,
        async sign(message: Uint8Array, context: Uint8Array) {
          checkContext(context);
          if (!(message instanceof Uint8Array)) throw new PqError("message must be a Uint8Array");
          return scoped("ml-dsa sign", (heap) => {
            const sig = heap.alloc(MLDSA_SIGNATURE_BYTES);
            const ok = x.tpq_mldsa65_sign(
              heap.put(seed),
              heap.put(message),
              message.length,
              heap.put(context),
              context.length,
              sig,
            );
            if (ok !== 1) throw new PqError("ml-dsa signing failed");
            return heap.read(sig, MLDSA_SIGNATURE_BYTES);
          });
        },
      };
    },
  };
}

const b64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/** Two draws from `random` that are equal: a stuck source (the module would key from it). */
function randomStuck(random: (out: Uint8Array) => void): boolean {
  const a = new Uint8Array(32);
  const b = new Uint8Array(32);
  random(a);
  random(b);
  return same(a, b);
}

async function trial(deps: WasmPqDeps): Promise<WasmPqDetection> {
  const loaded = await load(deps);
  if (!loaded.ok) return loaded;
  if (randomStuck(deps.random)) return { ok: false, reason: "wasm-failed" };
  const pq = wasmPq(loaded.raw);

  // (1) KEM: two fresh keypairs, one round trip (the other key is spent, so freed).
  const one = await pq.kemKeygen();
  const two = await pq.kemKeygen();
  const sent = await pq.kemEncaps(one.ek);
  const ss = await pq.kemDecaps(one.dk, sent.ct);
  await pq.kemDecaps(two.dk, sent.ct);
  if (same(one.ek, two.ek) || !same(ss, sent.ss)) return { ok: false, reason: "wasm-failed" };

  // (2) ML-DSA: a fresh identity verifies under its context, and NOT under another.
  const identity = await pq.generateIdentity();
  const message = new TextEncoder().encode("tentacle web pq detect");
  const context = new TextEncoder().encode("tentacle-e2e/4 initiator");
  const signature = await identity.sign(message, context);
  if (!(await pq.sigVerify(identity.publicKey, message, signature, context))) {
    return { ok: false, reason: "wasm-failed" };
  }
  const other = new TextEncoder().encode("tentacle-e2e/4 responder");
  if (await pq.sigVerify(identity.publicKey, message, signature, other)) {
    return { ok: false, reason: "wasm-failed" };
  }

  // (3) The known answer: Bun's signature verifies; with one bit flipped it does not.
  const kat = {
    pk: b64(PQ_WASM_KAT.pk),
    msg: b64(PQ_WASM_KAT.msg),
    ctx: new TextEncoder().encode(PQ_WASM_KAT.ctx),
    sig: b64(PQ_WASM_KAT.sig),
  };
  const flipped = Uint8Array.from(kat.sig);
  flipped[100] = (flipped[100] ?? 0) ^ 1;
  if (
    !(await pq.sigVerify(kat.pk, kat.msg, kat.sig, kat.ctx)) ||
    (await pq.sigVerify(kat.pk, kat.msg, flipped, kat.ctx))
  ) {
    return { ok: false, reason: "wasm-kat" };
  }
  return { ok: true, pq };
}

/**
 * A trial run, then a known answer: compile (a CSP refusal is `wasm-blocked`),
 * the exact import list, one ML-KEM round trip with fresh keys, a context-bound
 * ML-DSA identity, and Bun's own signature. The backend is handed out only when
 * all pass; it never throws.
 */
export async function detectWasmPq(deps: WasmPqDeps): Promise<WasmPqDetection> {
  try {
    return await trial(deps);
  } catch {
    return { ok: false, reason: "wasm-failed" };
  }
}
