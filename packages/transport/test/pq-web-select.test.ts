/**
 * `selectWebPq` (docs/feat/web-pq-wasm.md Design 3, OD4): native WebCrypto
 * first; the WebAssembly fallback only when native refuses, for ANY reason;
 * both refusals reported; never a throw.
 */
import { describe, expect, test } from "bun:test";
import type { WasmPqDetection } from "../src/pq-wasm.ts";
import { selectWebPq } from "../src/pq-web-select.ts";
import type { WebPq, WebPqDetection, WebPqRefusal } from "../src/pq-webcrypto.ts";

const fakePq = (backend: WebPq["backend"]): WebPq => ({ backend }) as unknown as WebPq;
const NATIVE = fakePq("webcrypto");
const WASM = fakePq("aws-lc-wasm");

function spy<T>(result: () => Promise<T>) {
  const calls: number[] = [];
  const fn = () => {
    calls.push(1);
    return result();
  };
  return { fn, calls };
}

describe("selectWebPq", () => {
  test("native ok → native, and the wasm thunk is NEVER called", async () => {
    const wasm = spy<WasmPqDetection>(async () => ({ ok: true, pq: WASM }));
    const r = await selectWebPq({
      native: async () => ({ ok: true, pq: NATIVE }),
      wasm: wasm.fn,
    });
    expect(r).toEqual({ ok: true, pq: NATIVE });
    expect(wasm.calls.length).toBe(0);
  });

  const reasons: WebPqRefusal[] = [
    "no-webcrypto",
    "no-ml-kem",
    "no-ml-dsa",
    "context-ignored",
    "key-extractable",
  ];
  test.each(reasons)("native refused (%s) → the wasm backend", async (reason) => {
    const wasm = spy<WasmPqDetection>(async () => ({ ok: true, pq: WASM }));
    const r = await selectWebPq({
      native: async (): Promise<WebPqDetection> => ({ ok: false, reason }),
      wasm: wasm.fn,
    });
    expect(r).toEqual({ ok: true, pq: WASM });
    expect(wasm.calls.length).toBe(1);
  });

  test("both refuse → both reasons", async () => {
    const r = await selectWebPq({
      native: async () => ({ ok: false, reason: "no-ml-kem" }),
      wasm: async () => ({ ok: false, reason: "wasm-blocked" }),
    });
    expect(r).toEqual({ ok: false, native: "no-ml-kem", wasm: "wasm-blocked" });
  });

  test("a throwing thunk is a refusal, never a throw", async () => {
    const boom = (): never => {
      throw new Error("sync");
    };
    expect(
      await selectWebPq({ native: boom, wasm: () => Promise.reject(new Error("async")) }),
    ).toEqual({ ok: false, native: "no-webcrypto", wasm: "wasm-failed" });
    expect(await selectWebPq({ native: boom, wasm: async () => ({ ok: true, pq: WASM }) })).toEqual(
      { ok: true, pq: WASM },
    );
  });
});
