/**
 * The computer's post-quantum backend: ML-KEM-768 and ML-DSA-65 through Bun's
 * WebCrypto, backed by BoringSSL (docs/feat/pq-native-computer.md, slice P1 of
 * docs/eval/pq-auth.md). Reached only through the subpath
 * `@tentacle/transport/pq-bun`, which needs `crypto.subtle`: never the phone
 * (Hermes has none; the phone passes its native backend instead, `pq-native.ts`).
 *
 * Three rules this file keeps: the ML-KEM decapsulation key never becomes JS
 * bytes (it stays a non-extractable `CryptoKey`, handed around as an opaque
 * `KemKeyHandle`); every length is checked before the native call; and a
 * message names the check that failed, never key material.
 */
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SEED_BYTES,
  KEM_SHARED_SECRET_BYTES,
  type KemKeyHandle,
  MLDSA_CONTEXT_MAX_BYTES,
  MLDSA_PUBLIC_KEY_BYTES,
  MLDSA_SEED_BYTES,
  MLDSA_SIGNATURE_BYTES,
  PqError,
  type PqNative,
} from "./pq-native.ts";

/**
 * The Post-Quantum members of `SubtleCrypto` that this repo's DOM typings do not
 * carry (Bun's own are not in `lib.dom`): `encapsulateBits`/`decapsulateBits`
 * and the `getPublicKey` extension (BoringSSL's `public_from_private`, which is
 * how a SEED's public half is obtained — `importKey("raw-seed")` has none).
 */
interface PqSubtle {
  generateKey(
    algorithm: { readonly name: string },
    extractable: boolean,
    usages: readonly string[],
  ): Promise<CryptoKeyPair>;
  importKey(
    format: "raw-seed" | "raw-public",
    keyData: BufferSource,
    algorithm: { readonly name: string },
    extractable: boolean,
    usages: readonly string[],
  ): Promise<CryptoKey>;
  exportKey(format: "raw-seed" | "raw-public", key: CryptoKey): Promise<ArrayBuffer>;
  getPublicKey(key: CryptoKey, usages: readonly string[]): Promise<CryptoKey>;
  encapsulateBits(
    algorithm: { readonly name: string },
    key: CryptoKey,
  ): Promise<{ readonly ciphertext: ArrayBuffer; readonly sharedKey: ArrayBuffer }>;
  decapsulateBits(
    algorithm: { readonly name: string },
    key: CryptoKey,
    ciphertext: BufferSource,
  ): Promise<ArrayBuffer>;
  sign(
    algorithm: { readonly name: string; readonly context: Uint8Array },
    key: CryptoKey,
    data: BufferSource,
  ): Promise<ArrayBuffer>;
  verify(
    algorithm: { readonly name: string; readonly context: Uint8Array },
    key: CryptoKey,
    signature: BufferSource,
    data: BufferSource,
  ): Promise<boolean>;
}

const subtle = crypto.subtle as unknown as PqSubtle;

const KEM = { name: "ML-KEM-768" } as const;
const SIGN = { name: "ML-DSA-65" } as const;

function check(field: string, value: Uint8Array, length: number): void {
  if (!(value instanceof Uint8Array) || value.length !== length) {
    throw new PqError(`${field} must be a Uint8Array of ${length} bytes`);
  }
}

function checkContext(context: Uint8Array): void {
  if (!(context instanceof Uint8Array) || context.length > MLDSA_CONTEXT_MAX_BYTES) {
    throw new PqError(`context must be a Uint8Array of at most ${MLDSA_CONTEXT_MAX_BYTES} bytes`);
  }
}

async function truncate(bytes: ArrayBuffer, field: string, length: number): Promise<Uint8Array> {
  const out = new Uint8Array(bytes);
  check(field, out, length);
  return out;
}

/** A decapsulation key as the seam hands it around: the `CryptoKey`, nothing else. */
interface NativeHandle extends KemKeyHandle {
  readonly key: CryptoKey;
}

const handle = (key: CryptoKey): NativeHandle => ({ key }) as NativeHandle;

export const bunPq: PqNative = {
  backend: "bun-boringssl",

  /**
   * A fresh ephemeral keypair. Deleting the keypair is enough (FIPS 203 §7.1):
   * the private key is not extractable, so no JS copy of it can exist.
   */
  async kemKeygen() {
    const pair = await subtle.generateKey(KEM, false, ["encapsulateBits", "decapsulateBits"]);
    const ek = await truncate(
      await subtle.exportKey("raw-public", pair.publicKey),
      "ek",
      KEM_PUBLIC_KEY_BYTES,
    );
    return { ek, dk: handle(pair.privateKey) };
  },

  /**
   * Encapsulate to a peer's `ek`. Bun refuses an `ek` that fails the FIPS 203
   * §7.2 modulus check (`DataError`) instead of computing on it, which is what
   * this reports — the length is checked here, first.
   */
  async kemEncaps(ek: Uint8Array) {
    check("ek", ek, KEM_PUBLIC_KEY_BYTES);
    let key: CryptoKey;
    try {
      key = await subtle.importKey("raw-public", ek, KEM, false, ["encapsulateBits"]);
    } catch {
      throw new PqError("ek failed the FIPS 203 encapsulation-key check");
    }
    const sent = await subtle.encapsulateBits(KEM, key);
    return {
      ct: await truncate(sent.ciphertext, "ct", KEM_CIPHERTEXT_BYTES),
      ss: await truncate(sent.sharedKey, "ss", KEM_SHARED_SECRET_BYTES),
    };
  },

  /**
   * A well-formed but wrong ciphertext does not throw: FIPS 203's implicit
   * rejection returns a derived secret, which the caller's AEAD tag detects.
   */
  async kemDecaps(dk: KemKeyHandle, ct: Uint8Array) {
    check("ct", ct, KEM_CIPHERTEXT_BYTES);
    const native = dk as NativeHandle;
    const ss = await subtle.decapsulateBits(KEM, native.key, ct);
    return truncate(ss, "ss", KEM_SHARED_SECRET_BYTES);
  },

  async sigKeygen() {
    // Extractable here only to read the SEED back: FIPS 204's keygen is a
    // function of xi, so the seed IS the key, and `sigSign` re-imports it.
    const pair = await subtle.generateKey(SIGN, true, ["sign", "verify"]);
    const seed = await truncate(
      await subtle.exportKey("raw-seed", pair.privateKey),
      "seed",
      MLDSA_SEED_BYTES,
    );
    const pk = await truncate(
      await subtle.exportKey("raw-public", pair.publicKey),
      "pk",
      MLDSA_PUBLIC_KEY_BYTES,
    );
    return { pk, seed };
  },

  async sigPublicKey(seed: Uint8Array) {
    check("seed", seed, MLDSA_SEED_BYTES);
    const key = await subtle.importKey("raw-seed", seed, SIGN, false, ["sign"]);
    const pk = await subtle.getPublicKey(key, ["verify"]);
    return truncate(await subtle.exportKey("raw-public", pk), "pk", MLDSA_PUBLIC_KEY_BYTES);
  },

  async sigSign(seed: Uint8Array, message: Uint8Array, context: Uint8Array) {
    check("seed", seed, MLDSA_SEED_BYTES);
    checkContext(context);
    const key = await subtle.importKey("raw-seed", seed, SIGN, false, ["sign"]);
    const signature = await subtle.sign({ ...SIGN, context }, key, message);
    return truncate(signature, "signature", MLDSA_SIGNATURE_BYTES);
  },

  /**
   * A malformed key, signature or context answers `false`: verify is a
   * predicate, and a caller that has to tell "wrong" from "broken" checks the
   * lengths itself (P2's identity stores do).
   */
  async sigVerify(pk: Uint8Array, message: Uint8Array, signature: Uint8Array, context: Uint8Array) {
    if (pk.length !== MLDSA_PUBLIC_KEY_BYTES) return false;
    if (signature.length !== MLDSA_SIGNATURE_BYTES) return false;
    if (context.length > MLDSA_CONTEXT_MAX_BYTES) return false;
    try {
      const key = await subtle.importKey("raw-public", pk, SIGN, false, ["verify"]);
      return await subtle.verify({ ...SIGN, context }, key, signature, message);
    } catch {
      return false;
    }
  },
};

export {
  KEM_CIPHERTEXT_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SEED_BYTES,
  KEM_SHARED_SECRET_BYTES,
  MLDSA_CONTEXT_MAX_BYTES,
  MLDSA_PUBLIC_KEY_BYTES,
  MLDSA_SEED_BYTES,
  MLDSA_SIGNATURE_BYTES,
  PqError,
};
export type { KemKeyHandle, PqNative };
