/**
 * `support/fixed-kem.ts` (docs/feat/pq-native-android.md Tests 6): the fixture
 * KEM self-verifies against Bun's native ML-KEM-768 at load, refuses a fixture
 * Bun does not reproduce, and refuses any input it does not hold.
 */
import { describe, expect, test } from "bun:test";
import {
  KEM_MESSAGE_BYTES,
  KEM_SEED_BYTES,
  KemError,
  kemDecapsulate,
  kemEncapsulate,
  kemKeygen,
  verifyFixture,
} from "./support/fixed-kem.ts";
import fixture from "./vectors/mlkem768-fixed-v1.json";

const fill = (n: number, byte: number): Uint8Array => new Uint8Array(n).fill(byte);
const flip = (h: string): string => `${h[0] === "0" ? "1" : "0"}${h.slice(1)}`;

describe("mlkem768-fixed-v1", () => {
  test("it loads, and every row round-trips through the fixture's own API", () => {
    expect(fixture.keygen.length).toBeGreaterThan(0);
    const keys = kemKeygen(fill(KEM_SEED_BYTES, 7));
    const sent = kemEncapsulate(keys.publicKey, fill(KEM_MESSAGE_BYTES, 6));
    expect(kemDecapsulate(sent.cipherText, keys.secretKey)).toEqual(sent.sharedSecret);
  });

  test("Bun reproduces the committed fixture", async () => {
    await verifyFixture(fixture);
  });

  test("a corrupted ss, ct-row secret or ek is refused by the self-check", async () => {
    const [enc, dec, gen] = [fixture.encaps[0], fixture.decaps[0], fixture.keygen[0]];
    if (!enc || !dec || !gen) throw new Error("empty fixture");
    await expect(
      verifyFixture({ ...fixture, encaps: [{ ...enc, ss: flip(enc.ss) }] }),
    ).rejects.toThrow("ss mismatch");
    await expect(
      verifyFixture({ ...fixture, decaps: [{ ...dec, ss: flip(dec.ss) }] }),
    ).rejects.toThrow("ss mismatch");
    await expect(
      verifyFixture({ ...fixture, keygen: [{ ...gen, ek: flip(gen.ek) }], encaps: [], decaps: [] }),
    ).rejects.toThrow("ek mismatch");
  });

  test("an input it does not hold throws, never a random answer", () => {
    expect(() => kemKeygen(fill(KEM_SEED_BYTES, 0x99))).toThrow("seed not in mlkem768-fixed-v1");
    const { publicKey, secretKey } = kemKeygen(fill(KEM_SEED_BYTES, 7));
    expect(() => kemEncapsulate(publicKey, fill(KEM_MESSAGE_BYTES, 0x99))).toThrow(
      "(ek, m) not in mlkem768-fixed-v1",
    );
    const ct = kemEncapsulate(publicKey, fill(KEM_MESSAGE_BYTES, 6)).cipherText.slice();
    ct[0] = (ct[0] ?? 0) ^ 1;
    expect(() => kemDecapsulate(ct, secretKey)).toThrow("(seed, ct) not in mlkem768-fixed-v1");
  });

  test("a wrong length or an unreduced ek is a KemError", () => {
    expect(() => kemKeygen(fill(63, 7))).toThrow(KemError);
    const bad = kemKeygen(fill(KEM_SEED_BYTES, 7)).publicKey.slice();
    bad.set([0xff, 0xff, 0xff], 0);
    expect(() => kemEncapsulate(bad, fill(KEM_MESSAGE_BYTES, 6))).toThrow(KemError);
  });
});
