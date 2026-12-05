/**
 * The hybrid identity's wire pieces (docs/feat/pq-identity.md, O1/O2): each end
 * of an E2E v4 handshake carries its ML-DSA-65 public key and a signature over
 * the transcript hash `h` right before its payload, inside the encrypted
 * payload. A peer is pinned by the FINGERPRINT of that key (32 B), never by the
 * key itself, so a QR, a registry entry and a `connect` record stay small.
 *
 * Pure: no I/O, no randomness, no ML-DSA implementation (signing and verifying
 * are injected into `noise-channel.ts`).
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { NoiseError } from "./noise.ts";
import { MLDSA_PUBLIC_KEY_BYTES, MLDSA_SIGNATURE_BYTES } from "./pq-native.ts";

/** Domain separator of the fingerprint: one hash, one purpose. */
export const PQ_ID_PREFIX = "tentacle-pq-id/1";
/** A fingerprint is a SHA-256. */
export const PQ_ID_BYTES = 32;
/** FIPS 204 `ctx` of the initiator's (the device's) signature. */
export const CTX_INITIATOR = "tentacle-e2e/4 initiator";
/** FIPS 204 `ctx` of the responder's (the computer's) signature. */
export const CTX_RESPONDER = "tentacle-e2e/4 responder";

/** Message 1's payload: pk ‖ signature. */
export const INITIATOR_PAYLOAD_BYTES = MLDSA_PUBLIC_KEY_BYTES + MLDSA_SIGNATURE_BYTES;
/** Message 2's payload: status ‖ pk ‖ signature. */
export const RESPONDER_PAYLOAD_BYTES = 1 + MLDSA_PUBLIC_KEY_BYTES + MLDSA_SIGNATURE_BYTES;

const encoder = new TextEncoder();
const idPrefix = encoder.encode(PQ_ID_PREFIX);
export const CTX_INITIATOR_BYTES = encoder.encode(CTX_INITIATOR);
export const CTX_RESPONDER_BYTES = encoder.encode(CTX_RESPONDER);

/** `fp(pk) = SHA-256("tentacle-pq-id/1" ‖ pk)`; a wrong length is a caller bug. */
export function pqIdOf(publicKey: Uint8Array): Uint8Array {
  if (publicKey.length !== MLDSA_PUBLIC_KEY_BYTES) {
    throw new Error(`pqIdOf: an ML-DSA-65 public key is ${MLDSA_PUBLIC_KEY_BYTES} bytes`);
  }
  const input = new Uint8Array(idPrefix.length + publicKey.length);
  input.set(idPrefix, 0);
  input.set(publicKey, idPrefix.length);
  return sha256(input);
}

/** Constant-shape comparison of two fingerprints (public values: no timing secret). */
export function samePqId(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== PQ_ID_BYTES || b.length !== PQ_ID_BYTES) return false;
  let diff = 0;
  for (let i = 0; i < PQ_ID_BYTES; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

function checkParts(publicKey: Uint8Array, signature: Uint8Array): void {
  if (publicKey.length !== MLDSA_PUBLIC_KEY_BYTES || signature.length !== MLDSA_SIGNATURE_BYTES) {
    throw new NoiseError("handshake-failed", "identity: wrong key or signature length");
  }
}

export interface SignedIdentity {
  readonly publicKey: Uint8Array;
  readonly signature: Uint8Array;
}

export function encodeInitiatorPayload(id: SignedIdentity): Uint8Array {
  checkParts(id.publicKey, id.signature);
  const out = new Uint8Array(INITIATOR_PAYLOAD_BYTES);
  out.set(id.publicKey, 0);
  out.set(id.signature, MLDSA_PUBLIC_KEY_BYTES);
  return out;
}

export function parseInitiatorPayload(payload: Uint8Array): SignedIdentity {
  if (payload.length !== INITIATOR_PAYLOAD_BYTES) {
    throw new NoiseError("handshake-failed", "identity: message 1's payload has the wrong length");
  }
  return {
    publicKey: Uint8Array.from(payload.subarray(0, MLDSA_PUBLIC_KEY_BYTES)),
    signature: Uint8Array.from(payload.subarray(MLDSA_PUBLIC_KEY_BYTES)),
  };
}

export function encodeResponderPayload(status: number, id: SignedIdentity): Uint8Array {
  checkParts(id.publicKey, id.signature);
  const out = new Uint8Array(RESPONDER_PAYLOAD_BYTES);
  out[0] = status;
  out.set(id.publicKey, 1);
  out.set(id.signature, 1 + MLDSA_PUBLIC_KEY_BYTES);
  return out;
}

export function parseResponderPayload(
  payload: Uint8Array,
): SignedIdentity & { readonly status: number } {
  if (payload.length !== RESPONDER_PAYLOAD_BYTES) {
    throw new NoiseError("handshake-failed", "identity: message 2's payload has the wrong length");
  }
  return {
    status: payload[0] ?? -1,
    publicKey: Uint8Array.from(payload.subarray(1, 1 + MLDSA_PUBLIC_KEY_BYTES)),
    signature: Uint8Array.from(payload.subarray(1 + MLDSA_PUBLIC_KEY_BYTES)),
  };
}
