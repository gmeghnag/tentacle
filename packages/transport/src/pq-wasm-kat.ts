/**
 * The known answer `detectWasmPq` checks (docs/feat/web-pq-wasm.md OD6): ONE
 * ML-DSA-65 signature Bun's BoringSSL produced, copied from
 * `test/vectors/pq-crosscheck-v1.json` (`pq-wasm.test.ts` pins the copy). A
 * miscompiled module that agrees only with itself fails it. Base64; public data.
 */
export const PQ_WASM_KAT = {
  pk:
    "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" +
    "JvG3dYkPyJ8=",
  msg: "dGVudGFjbGUtcHEtY3Jvc3NjaGVjay8x",
  ctx: "tentacle-e2e/4",
  sig:
    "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",
} as const;
