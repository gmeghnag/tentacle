/**
 * The ML-KEM-768 wrapper at its own boundary (docs/feat/pq-kem-primitive.md,
 * Tests 1): sizes, determinism, refusals, implicit rejection, no randomness.
 */
import { describe, expect, test } from "bun:test";
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_MESSAGE_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SECRET_KEY_BYTES,
  KEM_SEED_BYTES,
  KEM_SHARED_SECRET_BYTES,
  KemError,
  kemDecapsulate,
  kemEncapsulate,
  kemKeygen,
} from "../src/kem.ts";

/** Deterministic test bytes (mulberry32): never `Math.random`. */
function prng(seed: number): (length: number) => Uint8Array {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  return (length) => Uint8Array.from({ length }, () => next() & 0xff);
}

const draw = prng(1);
const SEED = draw(KEM_SEED_BYTES);
const MESSAGE = draw(KEM_MESSAGE_BYTES);
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

function fixture() {
  const keys = kemKeygen(SEED);
  return { keys, sent: kemEncapsulate(keys.publicKey, MESSAGE) };
}

/** `publicKey` with its 12-bit coefficient number `index` set to `value`. */
function withCoefficient(publicKey: Uint8Array, index: number, value: number): Uint8Array {
  const out = publicKey.slice();
  const at = Math.floor(index / 2) * 3;
  const mid = out[at + 1] ?? 0;
  if (index % 2 === 0) {
    out[at] = value & 0xff;
    out[at + 1] = (mid & 0xf0) | (value >> 8);
  } else {
    out[at + 1] = (mid & 0x0f) | ((value & 0x0f) << 4);
    out[at + 2] = value >> 4;
  }
  return out;
}

describe("sizes and determinism", () => {
  test("the constants are ML-KEM-768's and the outputs have them", () => {
    expect([
      KEM_SEED_BYTES,
      KEM_MESSAGE_BYTES,
      KEM_PUBLIC_KEY_BYTES,
      KEM_SECRET_KEY_BYTES,
      KEM_CIPHERTEXT_BYTES,
      KEM_SHARED_SECRET_BYTES,
    ]).toEqual([64, 32, 1184, 2400, 1088, 32]);
    const { keys, sent } = fixture();
    expect(keys.publicKey.length).toBe(1184);
    expect(keys.secretKey.length).toBe(2400);
    expect(sent.cipherText.length).toBe(1088);
    expect(sent.sharedSecret.length).toBe(32);
    expect(kemDecapsulate(sent.cipherText, keys.secretKey).length).toBe(32);
  });

  test("keygen is a function of the seed", () => {
    expect(hex(kemKeygen(SEED).publicKey)).toBe(hex(kemKeygen(SEED).publicKey));
    expect(hex(kemKeygen(SEED).secretKey)).toBe(hex(kemKeygen(SEED).secretKey));
    const other = SEED.slice();
    other[0] = (other[0] ?? 0) ^ 1;
    expect(hex(kemKeygen(other).publicKey)).not.toBe(hex(kemKeygen(SEED).publicKey));
  });

  test("encaps then decaps agrees, over 20 seeded inputs", () => {
    const next = prng(20);
    for (let i = 0; i < 20; i++) {
      const keys = kemKeygen(next(KEM_SEED_BYTES));
      const sent = kemEncapsulate(keys.publicKey, next(KEM_MESSAGE_BYTES));
      expect(hex(kemDecapsulate(sent.cipherText, keys.secretKey))).toBe(hex(sent.sharedSecret));
    }
  });
});

describe("refusals", () => {
  const { keys, sent } = fixture();
  const cases: [string, number, (bad: Uint8Array) => unknown][] = [
    ["seed", KEM_SEED_BYTES, (bad) => kemKeygen(bad)],
    ["publicKey", KEM_PUBLIC_KEY_BYTES, (bad) => kemEncapsulate(bad, MESSAGE)],
    ["message", KEM_MESSAGE_BYTES, (bad) => kemEncapsulate(keys.publicKey, bad)],
    ["cipherText", KEM_CIPHERTEXT_BYTES, (bad) => kemDecapsulate(bad, keys.secretKey)],
    ["secretKey", KEM_SECRET_KEY_BYTES, (bad) => kemDecapsulate(sent.cipherText, bad)],
  ];

  function refusal(run: () => unknown): unknown {
    try {
      run();
    } catch (error) {
      return error;
    }
    return undefined;
  }

  for (const [field, length, run] of cases) {
    test(`${field}: any length but ${length} is a KemError naming it`, () => {
      for (const wrong of [0, length - 1, length + 1]) {
        const error = refusal(() => run(new Uint8Array(wrong)));
        expect(error).toBeInstanceOf(KemError);
        expect((error as Error).message).toBe(`${field} must be a Uint8Array of ${length} bytes`);
      }
    });

    test(`${field}: a non-Uint8Array is a KemError naming it`, () => {
      const wrong: unknown[] = [undefined, null, "x".repeat(length), new Array(length).fill(0)];
      wrong.push(new ArrayBuffer(length), new Uint16Array(length));
      for (const value of wrong) {
        const error = refusal(() => run(value as Uint8Array));
        expect(error).toBeInstanceOf(KemError);
        expect((error as Error).message).toBe(`${field} must be a Uint8Array of ${length} bytes`);
      }
    });
  }

  // FIPS 203 §7.2: every coefficient of `ek` is < q = 3329.
  for (const [index, value] of [
    [0, 4095],
    [0, 3329],
    [767, 3329],
  ] as const) {
    test(`publicKey with coefficient ${index} = ${value} is refused`, () => {
      const bad = withCoefficient(keys.publicKey, index, value);
      const error = refusal(() => kemEncapsulate(bad, MESSAGE));
      expect(error).toBeInstanceOf(KemError);
      expect((error as Error).message).toBe(
        "publicKey failed the FIPS 203 encapsulation-key check",
      );
    });
  }

  test("publicKey with a coefficient of q - 1 is accepted", () => {
    for (const index of [0, 767]) {
      const edge = withCoefficient(keys.publicKey, index, 3328);
      expect(kemEncapsulate(edge, MESSAGE).cipherText.length).toBe(KEM_CIPHERTEXT_BYTES);
    }
  });

  test("secretKey with a corrupted key hash is a KemError (FIPS 203 §7.3)", () => {
    const bad = keys.secretKey.slice();
    const at = KEM_SECRET_KEY_BYTES - 64;
    bad[at] = (bad[at] ?? 0) ^ 1;
    const error = refusal(() => kemDecapsulate(sent.cipherText, bad));
    expect(error).toBeInstanceOf(KemError);
    expect((error as Error).message).toBe("secretKey failed the FIPS 203 decapsulation-key check");
  });
});

describe("implicit rejection", () => {
  test("a corrupted ciphertext gives another secret, deterministically, without a throw", () => {
    const { keys, sent } = fixture();
    for (const at of [0, KEM_CIPHERTEXT_BYTES - 1]) {
      const bad = sent.cipherText.slice();
      bad[at] = (bad[at] ?? 0) ^ 1;
      const secret = kemDecapsulate(bad, keys.secretKey);
      expect(secret.length).toBe(KEM_SHARED_SECRET_BYTES);
      expect(hex(secret)).not.toBe(hex(sent.sharedSecret));
      expect(hex(kemDecapsulate(bad, keys.secretKey))).toBe(hex(secret));
    }
  });

  test("another keypair's secret key gives another secret, deterministically", () => {
    const { sent } = fixture();
    const other = kemKeygen(prng(7)(KEM_SEED_BYTES));
    const secret = kemDecapsulate(sent.cipherText, other.secretKey);
    expect(hex(secret)).not.toBe(hex(sent.sharedSecret));
    expect(hex(kemDecapsulate(sent.cipherText, other.secretKey))).toBe(hex(secret));
  });
});

describe("purity", () => {
  test("zeroing a returned buffer changes no later result nor a sibling buffer", () => {
    const first = fixture();
    const expected = [
      first.keys.publicKey,
      first.keys.secretKey,
      first.sent.cipherText,
      first.sent.sharedSecret,
    ].map(hex);
    const secretKey = first.keys.secretKey.slice();
    first.keys.publicKey.fill(0);
    expect(hex(first.keys.secretKey)).toBe(hex(secretKey));
    first.keys.secretKey.fill(0);
    first.sent.cipherText.fill(0);
    first.sent.sharedSecret.fill(0);
    const again = fixture();
    expect(
      [
        again.keys.publicKey,
        again.keys.secretKey,
        again.sent.cipherText,
        again.sent.sharedSecret,
      ].map(hex),
    ).toEqual(expected);
  });

  test("all three operations run with no `getRandomValues` (Hermes has none)", () => {
    const original = crypto.getRandomValues;
    let calls = 0;
    crypto.getRandomValues = () => {
      calls++;
      throw new Error("no randomness here");
    };
    try {
      const { keys, sent } = fixture();
      expect(hex(kemDecapsulate(sent.cipherText, keys.secretKey))).toBe(hex(sent.sharedSecret));
      expect(calls).toBe(0);
    } finally {
      crypto.getRandomValues = original;
    }
  });
});
