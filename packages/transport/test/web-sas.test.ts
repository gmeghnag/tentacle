/**
 * The browser compare code (docs/feat/web-grant-pairing.md §2): fixed vectors
 * pin the byte order (S4's browser must agree byte for byte), an independent
 * SHA-256 over the documented input agrees, the prefix separates it from the
 * pairing code, and every argument must be 32 bytes.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { WEB_SAS_PREFIX, pairingSas, webSas } from "../src/noise-channel.ts";

const f = (n: number) => new Uint8Array(32).fill(n);

describe("webSas", () => {
  test("fixed vectors", () => {
    expect(webSas(f(1), f(2), f(3), f(4))).toBe("729597");
    expect(webSas(f(0), f(0), f(0), f(0))).toBe("018499");
  });

  test("agrees with SHA-256(prefix ‖ Cx ‖ fp(C) ‖ Bx ‖ fp(Bq)) read big-endian", () => {
    const digest = createHash("sha256")
      .update(WEB_SAS_PREFIX)
      .update(f(1))
      .update(f(2))
      .update(f(3))
      .update(f(4))
      .digest();
    const expected = String(digest.readUInt32BE(0) % 1_000_000).padStart(6, "0");
    expect(webSas(f(1), f(2), f(3), f(4))).toBe(expected);
    // Order matters: the computer first.
    expect(webSas(f(3), f(4), f(1), f(2))).not.toBe(expected);
  });

  test("domain separation from the pairing code", () => {
    expect(webSas(f(1), f(2), f(3), f(4))).not.toBe(pairingSas(f(1), f(2), f(3), f(4)));
  });

  test("every argument must be 32 bytes", () => {
    expect(() => webSas(new Uint8Array(31), f(2), f(3), f(4))).toThrow();
    expect(() => webSas(f(1), f(2), f(3), new Uint8Array(33))).toThrow();
  });
});
