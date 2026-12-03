/**
 * ML-KEM-768 (FIPS 203), for the hybrid key exchange
 * (docs/feat/pq-kem-primitive.md). Pure and synchronous, like `noise.ts`: no I/O
 * and no randomness of its own — the caller injects the seed and the
 * encapsulation message (Hermes has no WebCrypto).
 */
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

/** d ‖ z (FIPS 203 key generation). */
export const KEM_SEED_BYTES = 64;
/** m, the encapsulation randomness. */
export const KEM_MESSAGE_BYTES = 32;
export const KEM_PUBLIC_KEY_BYTES = 1184;
export const KEM_SECRET_KEY_BYTES = 2400;
export const KEM_CIPHERTEXT_BYTES = 1088;
export const KEM_SHARED_SECRET_BYTES = 32;

/** The message names the check that failed; it never carries key material. */
export class KemError extends Error {
  override name = "KemError";
}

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
