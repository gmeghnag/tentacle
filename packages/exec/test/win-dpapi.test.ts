import { describe, expect, test } from "bun:test";
import { DpapiError, defaultSecretDeps, lazyDpapi, openSecret, sealSecret } from "../src/index.ts";

/**
 * Real DPAPI through bun:ffi (docs/feat/windows-secrets.md, Tests "Native").
 * Runs on win32 only; elsewhere the fakes in secret-seal.test.ts carry the logic.
 */
describe.skipIf(process.platform !== "win32")("DPAPI on win32 (native)", () => {
  test("protect then unprotect round-trips and the blob differs from the input", () => {
    const d = lazyDpapi();
    const data = new TextEncoder().encode("a-secret-of-32-bytes-or-more-0123456789");
    const blob = d.protect(data);
    expect(blob.length).toBeGreaterThan(data.length);
    expect(Array.from(d.unprotect(blob))).toEqual(Array.from(data));
  });

  test("a corrupted blob is a DpapiError, never a crash", () => {
    const d = lazyDpapi();
    const blob = d.protect(new TextEncoder().encode("x".repeat(40)));
    const bad = blob.slice();
    for (let i = 8; i < bad.length - 8; i++) {
      bad[i] = (bad[i] ?? 0) ^ 0xff;
    }
    expect(() => d.unprotect(bad)).toThrow(DpapiError);
    expect(() => d.unprotect(new Uint8Array([1, 2, 3]))).toThrow(DpapiError);
  });

  test("sealSecret and openSecret through the real binding", () => {
    const deps = defaultSecretDeps();
    const sealed = sealSecret("k".repeat(40), deps);
    expect(sealed.sealed).toBe(true);
    const opened = openSecret(sealed.content, deps);
    expect(opened).toEqual({ ok: true, text: "k".repeat(40), sealed: true });
    const tampered = openSecret(`${sealed.content.slice(0, -8)}AAAAAAA=`, deps);
    expect(tampered.ok).toBe(false);
  });
});
