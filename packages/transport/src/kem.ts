/**
 * ML-KEM-768 (FIPS 203) through `@noble/post-quantum` — the ONLY module that
 * imports it, and the phone's temporary backend (docs/feat/pq-kem-primitive.md,
 * docs/eval/pq-auth.md D1: Hermes has no WebCrypto, so the computer no longer
 * comes here — see `pq-bun.ts`). Pure and synchronous, like `noise.ts`: no I/O
 * and no randomness of its own — the seed and the encapsulation message are
 * injected.
 */
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_MESSAGE_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SECRET_KEY_BYTES,
  KEM_SEED_BYTES,
  KEM_SHARED_SECRET_BYTES,
  KemError,
  type KemKeyHandle,
  type PqKem,
} from "./pq-native.ts";

export {
  KEM_CIPHERTEXT_BYTES,
  KEM_MESSAGE_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SECRET_KEY_BYTES,
  KEM_SEED_BYTES,
  KEM_SHARED_SECRET_BYTES,
  KemError,
};

function check(field: string, value: Uint8Array, length: number): void {
  if (!(value instanceof Uint8Array) || value.length !== length) {
    throw new KemError(`${field} must be a Uint8Array of ${length} bytes`);
  }
}

export function kemKeygen(seed: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array } {
  check("seed", seed, KEM_SEED_BYTES);
  const keys = ml_kem768.keygen(seed);
  return { publicKey: keys.publicKey.slice(), secretKey: keys.secretKey.slice() };
}

export function kemEncapsulate(
  publicKey: Uint8Array,
  message: Uint8Array,
): { cipherText: Uint8Array; sharedSecret: Uint8Array } {
  check("publicKey", publicKey, KEM_PUBLIC_KEY_BYTES);
  check("message", message, KEM_MESSAGE_BYTES);
  let sent: { cipherText: Uint8Array; sharedSecret: Uint8Array };
  try {
    sent = ml_kem768.encapsulate(publicKey, message);
  } catch {
    // With both lengths checked, what noble still refuses is a coefficient >= q.
    throw new KemError("publicKey failed the FIPS 203 encapsulation-key check");
  }
  return { cipherText: sent.cipherText.slice(), sharedSecret: sent.sharedSecret.slice() };
}

/**
 * A well-formed but wrong ciphertext (or another keypair's key) does not throw:
 * implicit rejection returns an unrelated secret, which the caller's AEAD tag
 * detects.
 */
export function kemDecapsulate(cipherText: Uint8Array, secretKey: Uint8Array): Uint8Array {
  check("cipherText", cipherText, KEM_CIPHERTEXT_BYTES);
  check("secretKey", secretKey, KEM_SECRET_KEY_BYTES);
  try {
    return ml_kem768.decapsulate(cipherText, secretKey).slice();
  } catch {
    throw new KemError("secretKey failed the FIPS 203 decapsulation-key check");
  }
}

/** The noble adapter's handle: the seed-derived secret key, opaque to every caller. */
interface NobleHandle extends KemKeyHandle {
  readonly secretKey: Uint8Array;
}

/**
 * ML-KEM-768 as the seam's `PqKem`, for the phone (Hermes has no WebCrypto, and
 * iOS's own backend is P2). Both of noble's random inputs are drawn from the
 * INJECTED source — no silent fallback, as `random` in `noise-channel.ts`.
 */
export function nobleKem(random: (length: number) => Uint8Array): PqKem {
  const draw = (what: string, length: number): Uint8Array => {
    if (typeof random !== "function") throw new KemError("ml-kem: no randomness source");
    const bytes = random(length);
    if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
      throw new KemError(`ml-kem: randomness source did not return ${length} bytes for ${what}`);
    }
    return bytes;
  };
  return {
    backend: "noble",
    async kemKeygen() {
      const keys = kemKeygen(draw("the seed", KEM_SEED_BYTES));
      const dk: NobleHandle = { secretKey: keys.secretKey } as NobleHandle;
      return { ek: keys.publicKey, dk };
    },
    async kemEncaps(ek: Uint8Array) {
      const sent = kemEncapsulate(ek, draw("the message", KEM_MESSAGE_BYTES));
      return { ct: sent.cipherText, ss: sent.sharedSecret };
    },
    async kemDecaps(dk: KemKeyHandle, ct: Uint8Array) {
      return kemDecapsulate(ct, (dk as NobleHandle).secretKey);
    },
  };
}
