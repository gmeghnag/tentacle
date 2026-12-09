/**
 * Which post-quantum backend a page uses (docs/feat/web-pq-wasm.md, Design 3):
 * the browser's own WebCrypto first (`detectWebCryptoPq`); aws-lc in
 * WebAssembly (`detectWasmPq`) ONLY when native refused, for any reason (OD4:
 * a broken native implementation is replaced by an independent one). A browser
 * with native support never compiles WebAssembly. Pure, never throws. Reached
 * through the subpath `@tentacle/transport/pq-web-select`.
 */
import type { WasmPqDetection, WasmPqRefusal } from "./pq-wasm.ts";
import type { WebPq, WebPqDetection, WebPqRefusal } from "./pq-webcrypto.ts";

export type WebPqSelection =
  | { readonly ok: true; readonly pq: WebPq }
  | { readonly ok: false; readonly native: WebPqRefusal; readonly wasm: WasmPqRefusal };

/** Runs a detect thunk; a throw (sync or async) is the given refusal. */
async function attempt<D>(thunk: () => Promise<D>, refused: D): Promise<D> {
  try {
    return await thunk();
  } catch {
    return refused;
  }
}

export async function selectWebPq(paths: {
  readonly native: () => Promise<WebPqDetection>;
  readonly wasm: () => Promise<WasmPqDetection>;
}): Promise<WebPqSelection> {
  const native = await attempt<WebPqDetection>(paths.native, {
    ok: false,
    reason: "no-webcrypto",
  });
  if (native.ok) return { ok: true, pq: native.pq };
  const wasm = await attempt<WasmPqDetection>(paths.wasm, { ok: false, reason: "wasm-failed" });
  if (wasm.ok) return { ok: true, pq: wasm.pq };
  return { ok: false, native: native.reason, wasm: wasm.reason };
}
