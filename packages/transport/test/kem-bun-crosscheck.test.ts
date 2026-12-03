/**
 * `kem.ts` against Bun's native WebCrypto ML-KEM-768, an independent
 * implementation (docs/feat/pq-kem-primitive.md, Tests 3). Tests only.
 */
import { describe, expect, test } from "bun:test";
import { kemDecapsulate, kemEncapsulate, kemKeygen } from "../src/kem.ts";

const ALGORITHM = { name: "ML-KEM-768" };

// The ML-KEM methods are not in the DOM typings this repo compiles against.
// biome-ignore lint/suspicious/noExplicitAny: untyped WebCrypto extension
const subtle = crypto.subtle as any;

const hex = (bytes: ArrayBuffer | Uint8Array): string =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("hex");

/** Distinct, fixed 64-byte seeds. */
const SEEDS = Array.from({ length: 10 }, (_, n) =>
  Uint8Array.from({ length: 64 }, (_, i) => (n * 67 + i * 31 + 5) & 0xff),
);

async function nativePrivateKey(seed: Uint8Array): Promise<unknown> {
  try {
    return await subtle.importKey("raw-seed", seed, ALGORITHM, true, ["decapsulateBits"]);
  } catch (cause) {
    // A missing algorithm is a broken environment (Bun >= 1.4.3), never a skip.
    throw new Error("NativeMlKemUnavailable: crypto.subtle cannot import ML-KEM-768", { cause });
  }
}

async function nativePublicKey(publicKey: Uint8Array): Promise<unknown> {
  return await subtle.importKey("raw-public", publicKey, ALGORITHM, true, ["encapsulateBits"]);
}

describe("kem.ts agrees with Bun's native ML-KEM-768", () => {
  test("the same seed gives the same public key", async () => {
    for (const seed of SEEDS) {
      const privateKey = await nativePrivateKey(seed);
      const publicKey = await subtle.getPublicKey(privateKey, ["encapsulateBits"]);
      const raw: ArrayBuffer = await subtle.exportKey("raw-public", publicKey);
      expect(hex(kemKeygen(seed).publicKey)).toBe(hex(raw));
    }
  });

  test("we encapsulate, Bun decapsulates", async () => {
    for (const [n, seed] of SEEDS.entries()) {
      const sent = kemEncapsulate(kemKeygen(seed).publicKey, new Uint8Array(32).fill(n + 1));
      const privateKey = await nativePrivateKey(seed);
      const secret: ArrayBuffer = await subtle.decapsulateBits(
        ALGORITHM,
        privateKey,
        sent.cipherText,
      );
      expect(hex(secret)).toBe(hex(sent.sharedSecret));
    }
  });

  test("Bun encapsulates, we decapsulate", async () => {
    for (const seed of SEEDS) {
      const keys = kemKeygen(seed);
      const publicKey = await nativePublicKey(keys.publicKey);
      const sent: { sharedKey: ArrayBuffer; ciphertext: ArrayBuffer } =
        await subtle.encapsulateBits(ALGORITHM, publicKey);
      const ours = kemDecapsulate(new Uint8Array(sent.ciphertext), keys.secretKey);
      expect(hex(ours)).toBe(hex(sent.sharedKey));
    }
  });
});
