/**
 * The pairing compare code (docs/feat/device-pairing.md 9a, Design "Compare
 * code (SAS)"; v2: docs/feat/pq-identity.md O5).
 *
 * The property: the code BINDS BOTH HYBRID IDENTITIES — each end's X25519 key
 * AND its ML-DSA fingerprint. A SAS that drops any of the four (the mutation
 * this suite names) would let an attacker substitute that half unseen — so
 * the fixed vectors below are computed independently (`node:crypto`, SHA-256
 * of the same bytes) and changing any input must move the code. Six digits,
 * zero-padded, always. The app imports this same function.
 */
import { describe, expect, test } from "bun:test";
import {
  PAIRING_SAS_DIGITS,
  PAIRING_SAS_PREFIX,
  formatPairingSas,
  pairingSas,
} from "../src/pairing-sas.ts";

const f = (n: number): Uint8Array => new Uint8Array(32).fill(n);
const a = f(1);
const b = f(2);
const c = f(3);
const qa = f(0xa1);
const qb = f(0xb2);

describe("pairingSas v2", () => {
  // Vectors computed with node:crypto over
  // SHA-256("tentacle-pair-sas/2" || Cx || fp(C) || Dx || fp(D))[0..4] as a
  // big-endian uint32, mod 10^6 — an implementation this test does not share.
  test("matches independently computed vectors", () => {
    expect(PAIRING_SAS_PREFIX).toBe("tentacle-pair-sas/2");
    expect(pairingSas(a, qa, b, qb)).toBe("907498");
    expect(pairingSas(a, qa, c, qb)).toBe("992532");
  });

  test("swapping the roles changes the code", () => {
    expect(pairingSas(b, qb, a, qa)).toBe("867011");
  });

  test("each fingerprint is bound: swapping or replacing one moves the code", () => {
    expect(pairingSas(a, qb, b, qa)).toBe("566027");
    expect(pairingSas(a, qa, b, qa)).toBe("639748");
    expect(pairingSas(a, qa, b, qa)).not.toBe(pairingSas(a, qa, b, qb));
  });

  test("always six digits, zero-padded", () => {
    for (const n of [0, 1, 2, 7, 200, 254]) {
      const sas = pairingSas(f(n), f(n + 1), f(n), f(n + 1));
      expect(sas).toHaveLength(PAIRING_SAS_DIGITS);
      expect(sas).toMatch(/^\d{6}$/);
    }
  });

  test("a wrong length anywhere is a caller bug, not a silent hash", () => {
    expect(() => pairingSas(new Uint8Array(16), qa, b, qb)).toThrow("32 bytes");
    expect(() => pairingSas(a, new Uint8Array(0), b, qb)).toThrow("32 bytes");
    expect(() => pairingSas(a, qa, b, new Uint8Array(1952))).toThrow("32 bytes");
  });

  test("formatting groups the digits", () => {
    expect(formatPairingSas("907498")).toBe("907 498");
  });
});
