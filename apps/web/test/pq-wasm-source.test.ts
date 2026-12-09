/**
 * `virtual:pq-wasm` (docs/feat/web-pq-wasm.md Design 4, OD3): the module's
 * bytes ride INSIDE the SRI'd entry as a string literal — decoded back exactly,
 * with no fetch and no data: URL (the CSP's connect-src is only the relay).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pqWasmSource } from "../build/pq-wasm-source.ts";

const WASM = join(import.meta.dir, "../../../packages/transport/wasm/tentacle-pq.wasm");

describe("pqWasmSource", () => {
  test("pqWasmBytes() decodes to the committed module, byte for byte, a fresh copy per call", async () => {
    const bytes = new Uint8Array(readFileSync(WASM));
    const source = pqWasmSource(bytes);
    const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
    const mod = (await import(url)) as { pqWasmBytes: () => Uint8Array };
    const a = mod.pqWasmBytes();
    const hexOf = (u: Uint8Array) => Buffer.from(u).toString("hex");
    expect(hexOf(a)).toBe(hexOf(bytes));
    const b = mod.pqWasmBytes();
    a[0] = 0xff;
    expect(b[0]).toBe(0x00);
  });

  test("no network and no URL load: no fetch, no data:, no import()", () => {
    const source = pqWasmSource(Uint8Array.from([0, 97, 115, 109]));
    expect(
      /\bfetch\b|data:|import\(|WebAssembly\.(instantiateStreaming|compileStreaming)/.test(source),
    ).toBe(false);
  });
});
