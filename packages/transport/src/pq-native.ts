/**
 * The post-quantum seam: the ML-KEM-768 and ML-DSA-65 types and sizes every end
 * shares, and nothing else (docs/feat/pq-native-computer.md). No implementation:
 * this module is safe to reach from any end, including Hermes. A backend is
 * passed in, never defaulted — `pq-bun.ts` (the computer's BoringSSL), the
 * iPhone's CryptoKit (iOS 26+) and aws-lc compiled into the app (iOS 18–25 and
 * Android), both through `apps/mobile/src/pq-cryptokit.ts`
 * (docs/feat/pq-ios-cryptokit.md, docs/feat/pq-native-android.md), and the
 * browser's own WebCrypto, `pq-webcrypto.ts` (docs/feat/web-pq-webcrypto.md),
 * or, where the browser has none, aws-lc compiled to WebAssembly, `pq-wasm.ts`
 * (docs/feat/web-pq-wasm.md).
 *
 * Every operation is async: WebCrypto and the native bridges are.
 */

/** d ‖ z (FIPS 203 key generation): the seed a keypair is derived from. */
export const KEM_SEED_BYTES = 64;
/** m, FIPS 203's encapsulation randomness. Every backend draws its own inside `kemEncaps`. */
export const KEM_MESSAGE_BYTES = 32;
export const KEM_PUBLIC_KEY_BYTES = 1184;
export const KEM_SECRET_KEY_BYTES = 2400;
export const KEM_CIPHERTEXT_BYTES = 1088;
export const KEM_SHARED_SECRET_BYTES = 32;

/** ML-DSA-65's seed (FIPS 204 xi). */
export const MLDSA_SEED_BYTES = 32;
export const MLDSA_PUBLIC_KEY_BYTES = 1952;
export const MLDSA_SIGNATURE_BYTES = 3309;
/** FIPS 204 caps the domain-separation context at 255 bytes. */
export const MLDSA_CONTEXT_MAX_BYTES = 255;

/** The message names the check that failed; it never carries key material. */
export class KemError extends Error {
  override name = "KemError";
}

/** The same rule for the native backend, kept distinct so a log line says which end refused. */
export class PqError extends Error {
  override name = "PqError";
}

declare const KEM_KEY_HANDLE: unique symbol;
/**
 * A decapsulation key, OPAQUE on purpose: nothing here may serialize it, hash it
 * or look inside. The native backend keeps it as a non-extractable `CryptoKey`,
 * so the secret never becomes JS bytes; the phone's native backends keep it in a
 * native handle table.
 */
export type KemKeyHandle = { readonly [KEM_KEY_HANDLE]: true };

/** ML-KEM-768, FIPS 203. */
export interface PqKem {
  /**
   * Which implementation answered — for a log line, never for a decision.
   * `none` = the phone's refusing stand-in (`unavailableKem`, every call rejects).
   */
  readonly backend: "bun-boringssl" | "cryptokit" | "aws-lc" | "webcrypto" | "aws-lc-wasm" | "none";
  /** A fresh ephemeral keypair, from the backend's own randomness. */
  kemKeygen(): Promise<{ readonly ek: Uint8Array; readonly dk: KemKeyHandle }>;
  kemEncaps(ek: Uint8Array): Promise<{ readonly ct: Uint8Array; readonly ss: Uint8Array }>;
  kemDecaps(dk: KemKeyHandle, ct: Uint8Array): Promise<Uint8Array>;
}

/**
 * ML-DSA-65, FIPS 204. Seed-based in P1 (what Bun's WebCrypto and the ACVP
 * tables expose); a secure-enclave key handle is P2's shape, introduced there
 * (decision O3). No runtime caller yet.
 */
export interface PqSign {
  sigKeygen(): Promise<{ readonly pk: Uint8Array; readonly seed: Uint8Array }>;
  sigPublicKey(seed: Uint8Array): Promise<Uint8Array>;
  sigSign(seed: Uint8Array, message: Uint8Array, context: Uint8Array): Promise<Uint8Array>;
  sigVerify(
    pk: Uint8Array,
    message: Uint8Array,
    signature: Uint8Array,
    context: Uint8Array,
  ): Promise<boolean>;
}

export type PqNative = PqKem & PqSign;

/**
 * A backend's rejection, as the channel reports it: `handshake-failed` is the
 * only kind a failed KEM step has, and a `KemError`/`PqError` message is kept
 * because it names the check (the FIPS 203 encapsulation-key check) and never
 * carries key material.
 */
export function kemFailureMessage(error: unknown, step: string): string {
  if (error instanceof KemError || error instanceof PqError)
    return `ml-kem ${step}: ${error.message}`;
  return `ml-kem ${step} failed`;
}
