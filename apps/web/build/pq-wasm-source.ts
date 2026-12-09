/**
 * `virtual:pq-wasm` (docs/feat/web-pq-wasm.md Design 4, OD3), pure: the
 * committed aws-lc module's bytes as a base64 string literal INSIDE the entry
 * bundle, so the entry's SRI hash covers them and `buildDigest` fingerprints
 * them. No `fetch` (the CSP's `connect-src` is only the relay), no `data:` URL,
 * no lazy chunk (that would escape SRI). Decoded on call, a fresh copy each time.
 */
export const PQ_WASM_VIRTUAL_ID = "virtual:pq-wasm";

export function pqWasmSource(bytes: Uint8Array): string {
  const b64 = Buffer.from(bytes).toString("base64");
  return [
    `const B64 = ${JSON.stringify(b64)};`,
    "export function pqWasmBytes() {",
    "  const s = atob(B64);",
    "  const out = new Uint8Array(s.length);",
    "  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);",
    "  return out;",
    "}",
    "",
  ].join("\n");
}
