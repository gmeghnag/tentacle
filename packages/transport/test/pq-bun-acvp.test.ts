/**
 * `pq-bun.ts` (Bun WebCrypto, BoringSSL) against what it must equal: the NIST
 * ACVP tables (each FIPS 203/204 answer, published) and, for implicit
 * rejection, FIPS 203's own formula `J(z ‖ c)` computed here with SHAKE256.
 * The phone's backends read Bun's outputs in their own suites
 * (`pq-crosscheck.test.ts`).
 *
 * WebCrypto keygens ML-KEM from randomness (O1), so the ACVP keyGen rows — which
 * publish `d ‖ z` and the `ek` it must give — are driven through the seed the
 * NIST vectors name, imported here for the test only; `bunPq` itself never
 * handles a seed for ML-KEM. That is also the second leg of the load-bearing
 * assumption of docs/feat/pq-native-computer.md: Bun derives the SAME `ek` from
 * the seed. (Bun refuses an ACVP 2400-byte `dk` without its seed, so the
 * decapsulation rows run on the phone's backends, not here.)
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SHARED_SECRET_BYTES,
  MLDSA_CONTEXT_MAX_BYTES,
  MLDSA_PUBLIC_KEY_BYTES,
  MLDSA_SEED_BYTES,
  MLDSA_SIGNATURE_BYTES,
  PqError,
  bunPq,
} from "../src/pq-bun.ts";
import mldsaVectors from "./vectors/mldsa65-acvp.json";
import kemVectors from "./vectors/mlkem768-acvp.json";

const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, "hex"));
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex").toUpperCase();
const context = new TextEncoder().encode("tentacle-e2e/4");

/**
 * The seed route, for the ACVP keyGen rows only: `importKey("raw-seed")` and
 * `getPublicKey` are Bun's and are not in this repo's DOM typings. `bunPq`
 * deliberately does not expose it (O1: the secret never becomes JS bytes).
 */
interface SeedRoute {
  importKey(
    format: "raw-seed" | "raw-public",
    keyData: BufferSource,
    algorithm: { readonly name: string },
    extractable: boolean,
    usages: readonly string[],
  ): Promise<CryptoKey>;
  getPublicKey(key: CryptoKey, usages: readonly string[]): Promise<CryptoKey>;
  exportKey(format: "raw-public", key: CryptoKey): Promise<ArrayBuffer>;
  encapsulateBits(
    algorithm: { readonly name: string },
    key: CryptoKey,
  ): Promise<{ readonly ciphertext: ArrayBuffer; readonly sharedKey: ArrayBuffer }>;
  decapsulateBits(
    algorithm: { readonly name: string },
    key: CryptoKey,
    ciphertext: BufferSource,
  ): Promise<ArrayBuffer>;
}
const subtle = crypto.subtle as unknown as SeedRoute;
const KEM = { name: "ML-KEM-768" } as const;

const seedOf = (row: { readonly d: string; readonly z: string }): Uint8Array => {
  const seed = new Uint8Array(64);
  seed.set(bytes(row.d), 0);
  seed.set(bytes(row.z), 32);
  return seed;
};

async function bunSeedKey(seed: Uint8Array): Promise<{ ek: Uint8Array; key: CryptoKey }> {
  const key = await subtle.importKey("raw-seed", seed, KEM, false, ["decapsulateBits"]);
  const publicKey = await subtle.getPublicKey(key, ["encapsulateBits"]);
  return { ek: new Uint8Array(await subtle.exportKey("raw-public", publicKey)), key };
}

describe("ACVP ML-KEM-768 through Bun's BoringSSL", () => {
  test("the committed vector counts", () => {
    expect(kemVectors.keyGen.length).toBe(25);
    expect(kemVectors.encapsulation.length).toBe(25);
    expect(kemVectors.decapsulation.length).toBe(10);
  });

  test("keyGen: d ‖ z gives the published ek", async () => {
    for (const row of kemVectors.keyGen) {
      const seed = seedOf(row);
      const { ek } = await bunSeedKey(seed);
      expect(ek.length).toBe(KEM_PUBLIC_KEY_BYTES);
      expect(hex(ek)).toBe(row.ek);
    }
  });

  test("an encapsulation to a published ek decapsulates, with d ‖ z, to the same secret", async () => {
    const row = kemVectors.keyGen[0];
    if (!row) throw new Error("no vector");
    const { key } = await bunSeedKey(seedOf(row));
    const sent = await bunPq.kemEncaps(bytes(row.ek));
    const ss = new Uint8Array(await subtle.decapsulateBits(KEM, key, sent.ct));
    expect(ss.length).toBe(KEM_SHARED_SECRET_BYTES);
    expect(hex(ss)).toBe(hex(sent.ss));
  });

  test("decapsulation of ANOTHER key's ciphertext is FIPS 203's J(z ‖ c) (implicit rejection)", async () => {
    const row = kemVectors.keyGen[1];
    const foreign = kemVectors.encapsulation[1];
    if (!row || !foreign) throw new Error("no vector");
    const seed = seedOf(row);
    const { key } = await bunSeedKey(seed);
    // FIPS 203 returns J(z ‖ c), not an error: the AEAD tag is what detects it.
    const expected = new Uint8Array(
      createHash("shake256", { outputLength: 32 })
        .update(bytes(row.z))
        .update(bytes(foreign.c))
        .digest(),
    );
    const ss = new Uint8Array(await subtle.decapsulateBits(KEM, key, bytes(foreign.c)));
    expect(hex(ss)).toBe(hex(expected));
    expect(hex(ss)).not.toBe(foreign.k);
  });
});

describe("the `bunPq` backend the computer runs", () => {
  test("a keygen → encaps → decaps round trip, through the opaque handle", async () => {
    const { ek, dk } = await bunPq.kemKeygen();
    expect(ek.length).toBe(KEM_PUBLIC_KEY_BYTES);
    const sent = await bunPq.kemEncaps(ek);
    expect(sent.ct.length).toBe(KEM_CIPHERTEXT_BYTES);
    expect(sent.ss.length).toBe(KEM_SHARED_SECRET_BYTES);
    expect(hex(await bunPq.kemDecaps(dk, sent.ct))).toBe(hex(sent.ss));
  });

  test("the keys are fresh every time", async () => {
    const one = await bunPq.kemKeygen();
    const two = await bunPq.kemKeygen();
    expect(hex(one.ek)).not.toBe(hex(two.ek));
  });

  test("an ek failing the FIPS 203 check is refused with a typed error, never computed on", async () => {
    const { ek } = await bunPq.kemKeygen();
    const bad = Uint8Array.from(ek);
    // The last coefficient of the last vector, pushed to 0xfff ≥ q.
    bad.set([0xff, 0xff, 0xff], ek.length - 35);
    await expect(bunPq.kemEncaps(bad)).rejects.toThrow(PqError);
    await expect(bunPq.kemEncaps(ek.subarray(1))).rejects.toThrow(PqError);
    await expect(bunPq.kemEncaps(new Uint8Array(KEM_PUBLIC_KEY_BYTES + 1))).rejects.toThrow(
      PqError,
    );
  });

  test("a wrong length is checked before any native call", async () => {
    const { dk } = await bunPq.kemKeygen();
    await expect(bunPq.kemDecaps(dk, new Uint8Array(KEM_CIPHERTEXT_BYTES - 1))).rejects.toThrow(
      PqError,
    );
    await expect(bunPq.sigSign(new Uint8Array(31), new Uint8Array(1), context)).rejects.toThrow(
      PqError,
    );
    await expect(
      bunPq.sigSign(new Uint8Array(MLDSA_SEED_BYTES), new Uint8Array(1), new Uint8Array(300)),
    ).rejects.toThrow(PqError);
  });

  test("a well-formed but WRONG ciphertext yields a different secret, not an error", async () => {
    const { dk } = await bunPq.kemKeygen();
    const sent = await bunPq.kemEncaps((await bunPq.kemKeygen()).ek);
    expect(hex(await bunPq.kemDecaps(dk, sent.ct))).not.toBe(hex(sent.ss));
  });
});

describe("ACVP ML-DSA-65 through Bun's BoringSSL", () => {
  test("the committed vector counts", () => {
    expect(mldsaVectors.keyGen.length).toBe(25);
    expect(mldsaVectors.sigVer.length).toBe(15);
    expect(mldsaVectors.sigVer.filter((v) => v.testPassed).length).toBe(3);
    expect(mldsaVectors.sigVer.filter((v) => !v.testPassed).length).toBe(12);
  });

  test("keyGen: the seed gives the published public key", async () => {
    for (const row of mldsaVectors.keyGen) {
      const pk = await bunPq.sigPublicKey(bytes(row.seed));
      expect(pk.length).toBe(MLDSA_PUBLIC_KEY_BYTES);
      expect(hex(pk)).toBe(row.pk);
    }
  });

  test("sigVer: every published verdict matches, with its own context", async () => {
    for (const row of mldsaVectors.sigVer) {
      const verdict = await bunPq.sigVerify(
        bytes(row.pk),
        bytes(row.message),
        bytes(row.signature),
        bytes(row.context),
      );
      expect(verdict).toBe(row.testPassed);
    }
  });

  test("the comparison is not vacuous: one flipped byte, or the wrong context, fails", async () => {
    const row = mldsaVectors.sigVer.find((v) => v.testPassed);
    if (!row) throw new Error("no passing sigVer vector");
    const good = await bunPq.sigVerify(
      bytes(row.pk),
      bytes(row.message),
      bytes(row.signature),
      bytes(row.context),
    );
    expect(good).toBe(true);
    const torn = bytes(row.signature);
    torn[0] = (torn[0] ?? 0) ^ 1;
    expect(await bunPq.sigVerify(bytes(row.pk), bytes(row.message), torn, bytes(row.context))).toBe(
      false,
    );
    expect(
      await bunPq.sigVerify(
        bytes(row.pk),
        bytes(row.message),
        bytes(row.signature),
        new TextEncoder().encode("tentacle-e2e/4 responder"),
      ),
    ).toBe(false);
  });

  test("sign/verify binds the context, and the seed IS the key", async () => {
    const keys = await bunPq.sigKeygen();
    const message = new TextEncoder().encode("handshake");
    expect(keys.seed.length).toBe(MLDSA_SEED_BYTES);
    expect(hex(await bunPq.sigPublicKey(keys.seed))).toBe(hex(keys.pk));
    const signature = await bunPq.sigSign(keys.seed, message, context);
    expect(signature.length).toBe(MLDSA_SIGNATURE_BYTES);
    expect(await bunPq.sigVerify(keys.pk, message, signature, context)).toBe(true);
    expect(
      await bunPq.sigVerify(
        keys.pk,
        message,
        signature,
        new TextEncoder().encode("tentacle-e2e/4 responder"),
      ),
    ).toBe(false);
    expect(await bunPq.sigVerify(keys.pk, new Uint8Array([1]), signature, context)).toBe(false);
  });

  test("verify is a predicate: malformed input answers false, it never throws", async () => {
    const keys = await bunPq.sigKeygen();
    const context2 = new Uint8Array(MLDSA_CONTEXT_MAX_BYTES + 1);
    for (const call of [
      bunPq.sigVerify(
        new Uint8Array(MLDSA_PUBLIC_KEY_BYTES - 1),
        new Uint8Array(1),
        keys.pk,
        context,
      ),
      bunPq.sigVerify(
        keys.pk,
        new Uint8Array(1),
        new Uint8Array(MLDSA_SIGNATURE_BYTES - 1),
        context,
      ),
      bunPq.sigVerify(keys.pk, new Uint8Array(1), new Uint8Array(MLDSA_SIGNATURE_BYTES), context2),
      // A public key that is the right length but not a point: an import failure.
      bunPq.sigVerify(
        new Uint8Array(MLDSA_PUBLIC_KEY_BYTES).fill(0xff),
        new Uint8Array(1),
        new Uint8Array(MLDSA_SIGNATURE_BYTES),
        context,
      ),
    ]) {
      expect(await call).toBe(false);
    }
  });
});
