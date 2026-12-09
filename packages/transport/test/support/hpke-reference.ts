import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
} from "node:crypto";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";

/**
 * An INDEPENDENT HPKE (RFC 9180) single-shot sealer, for tests only
 * (docs/feat/push-psk.md, S1). It shares no code with `src/push-seal.ts`:
 * X25519, SHA-256 and HMAC come from `node:crypto` (OpenSSL), the AEAD from
 * noble. Agreement between the two is therefore evidence, not a tautology.
 *
 * Both modes the RFC's own appendix covers are implemented, because the
 * published vectors are what pins this file:
 *
 *  - `mode: 2` (**Auth**, A.2.3) — the shipped v1 seal, kept only so the
 *    reference still reproduces a vector nobody disputes;
 *  - `mode: 3` (**AuthPSK**, A.2.4) — what the product now uses: the same
 *    Auth encaps plus a 32-byte secret mixed into the key schedule, so a
 *    recorded push stays private if EITHER X25519 OR the secret's delivery
 *    channel (the hybrid handshake) holds.
 *
 *  - `mode: 1` (**PSK**) — the web mailbox seal (docs/feat/web-relay-mailbox.md):
 *    the single-DH `Encap` (no sender key) with the same PSK key schedule. Its
 *    Encap is the one line that differs from the two pinned modes; the key
 *    schedule it shares is pinned by A.2.4.
 *
 * `src/` has no Auth mode any more (a fallback would be a downgrade path), so
 * this file is also the only way a test can build an old-style blob and prove
 * the product refuses it.
 */
const DHLEN = 32;
const HASHLEN = 32;
/** `302e020100300506032b656e04220420` ‖ 32-byte key: PKCS#8 X25519. */
const PKCS8_PREFIX = Uint8Array.from(Buffer.from("302e020100300506032b656e04220420", "hex"));
/** `302a300506032b656e032100` ‖ 32-byte key: SPKI X25519. */
const SPKI_PREFIX = Uint8Array.from(Buffer.from("302a300506032b656e032100", "hex"));
const EMPTY = new Uint8Array(0);
const HPKE_V1 = new TextEncoder().encode("HPKE-v1");

/** RFC 9180 mode identifiers this reference implements. */
export const REF_MODE_PSK = 1;
export const REF_MODE_AUTH = 2;
export const REF_MODE_AUTH_PSK = 3;

/** DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / ChaCha20-Poly1305 — the only suite here. */
export const REF_KEM_ID = 0x0020;
export const REF_KDF_ID = 0x0001;
export const REF_AEAD_ID = 0x0003;

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function i2osp2(n: number): Uint8Array {
  return Uint8Array.of((n >> 8) & 0xff, n & 0xff);
}

const sha256 = (input: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(input).digest());

const hmac = (key: Uint8Array, data: Uint8Array): Uint8Array =>
  new Uint8Array(createHmac("sha256", key).update(data).digest());

function privateKeyObject(privateKey: Uint8Array): ReturnType<typeof createPrivateKey> {
  return createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, new Uint8Array(privateKey)]),
    format: "der",
    type: "pkcs8",
  });
}

/** The public key OpenSSL derives from a 32-byte X25519 private key. */
export function refPublicKey(privateKey: Uint8Array): Uint8Array {
  const der = createPublicKey(privateKeyObject(privateKey)).export({
    format: "der",
    type: "spki",
  });
  return new Uint8Array(der.subarray(der.length - DHLEN));
}

/** X25519 as OpenSSL does it. */
export function refDh(privateKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
  return new Uint8Array(
    diffieHellman({
      privateKey: privateKeyObject(privateKey),
      publicKey: createPublicKey({
        key: Buffer.concat([SPKI_PREFIX, new Uint8Array(publicKey)]),
        format: "der",
        type: "spki",
      }),
    }),
  );
}

const KEM_SUITE_ID = concat(new TextEncoder().encode("KEM"), i2osp2(REF_KEM_ID));
const HPKE_SUITE_ID = concat(
  new TextEncoder().encode("HPKE"),
  i2osp2(REF_KEM_ID),
  i2osp2(REF_KDF_ID),
  i2osp2(REF_AEAD_ID),
);

/** §4 `LabeledExtract(salt, label, ikm)` = HMAC(salt, "HPKE-v1" ‖ suite_id ‖ label ‖ ikm). */
function le(suiteId: Uint8Array, salt: Uint8Array, label: string, ikm: Uint8Array): Uint8Array {
  return hmac(salt, concat(HPKE_V1, suiteId, new TextEncoder().encode(label), ikm));
}

/** §4 `LabeledExpand(prk, label, info, L)` — HKDF-Expand over ONE labeled block. */
function lx(
  suiteId: Uint8Array,
  prk: Uint8Array,
  label: string,
  info: Uint8Array,
  length: number,
): Uint8Array {
  const labeled = concat(i2osp2(length), HPKE_V1, suiteId, new TextEncoder().encode(label), info);
  const out = new Uint8Array(length);
  let previous: Uint8Array = EMPTY;
  let at = 0;
  for (let counter = 1; at < length; counter++) {
    previous = hmac(prk, concat(previous, labeled, Uint8Array.of(counter)));
    out.set(previous.subarray(0, Math.min(HASHLEN, length - at)), at);
    at += previous.length;
  }
  return out;
}

/** Every input of one single-shot seal, all injected, so a vector is exact. */
export interface ReferenceSealInput {
  /** 1 (PSK), 2 (Auth) or 3 (AuthPSK). */
  readonly mode: number;
  readonly info: Uint8Array;
  /** Mode 3: the 32-byte secret. Mode 2: empty. */
  readonly psk: Uint8Array;
  /** Mode 3: the non-empty identifier the secret is bound to. Mode 2: empty. */
  readonly pskId: Uint8Array;
  readonly ephemeralPrivateKey: Uint8Array;
  readonly recipientPublicKey: Uint8Array;
  /** Modes 2 and 3 only (Auth): mode 1 has no sender key. */
  readonly senderPrivateKey?: Uint8Array;
  readonly plaintext: Uint8Array;
  readonly aad: Uint8Array;
}

/** What §5.1 produces, up to and including the sequence-0 ciphertext. */
export interface ReferenceSealOutput {
  readonly enc: Uint8Array;
  readonly sharedSecret: Uint8Array;
  readonly keyScheduleContext: Uint8Array;
  readonly secret: Uint8Array;
  readonly key: Uint8Array;
  readonly baseNonce: Uint8Array;
  readonly ciphertext: Uint8Array;
}

/**
 * Arbitrary-precision digest and derivation, so the whole §5.1 key schedule
 * and the sequence-0 `Seal`, with the intermediates exposed for a vector to
 * compare against the RFC's published block.
 */
export function hpkeReferenceSeal(input: ReferenceSealInput): ReferenceSealOutput {
  const enc = refPublicKey(input.ephemeralPrivateKey);
  let dh: Uint8Array;
  let kemContext: Uint8Array;
  if (input.mode === REF_MODE_PSK) {
    // Encap (§4.1): DH(skE, pkR), kem_context = enc ‖ pkR — no sender key.
    dh = refDh(input.ephemeralPrivateKey, input.recipientPublicKey);
    kemContext = concat(enc, input.recipientPublicKey);
  } else {
    // AuthEncap: DH(skE, pkR) ‖ DH(skS, pkR). Mode 2 and 3 share it; only the
    // key schedule below differs (mode 3 adds the secret).
    const senderPrivateKey = input.senderPrivateKey ?? EMPTY;
    dh = concat(
      refDh(input.ephemeralPrivateKey, input.recipientPublicKey),
      refDh(senderPrivateKey, input.recipientPublicKey),
    );
    kemContext = concat(enc, input.recipientPublicKey, refPublicKey(senderPrivateKey));
  }
  const eaePrk = le(KEM_SUITE_ID, EMPTY, "eae_prk", dh);
  const sharedSecret = lx(KEM_SUITE_ID, eaePrk, "shared_secret", kemContext, HASHLEN);
  // §5.1 key schedule: `mode ‖ psk_id_hash ‖ info_hash`, then `secret`.
  const keyScheduleContext = concat(
    Uint8Array.of(input.mode),
    le(HPKE_SUITE_ID, EMPTY, "psk_id_hash", input.pskId),
    le(HPKE_SUITE_ID, EMPTY, "info_hash", input.info),
  );
  const secret = le(HPKE_SUITE_ID, sharedSecret, "secret", input.psk);
  const key = lx(HPKE_SUITE_ID, secret, "key", keyScheduleContext, 32);
  const baseNonce = lx(HPKE_SUITE_ID, secret, "base_nonce", keyScheduleContext, 12);
  const ciphertext = chacha20poly1305(key, baseNonce, input.aad).encrypt(input.plaintext);
  return { enc, sharedSecret, keyScheduleContext, secret, key, baseNonce, ciphertext };
}

/** `b64url(SHA-256(prefix ‖ pk))[0..length]` — the key id, spelled out again here. */
export function refKeyId(publicKey: Uint8Array, prefix: string, length: number): string {
  const input = concat(new TextEncoder().encode(prefix), publicKey);
  return Buffer.from(sha256(input)).toString("base64url").slice(0, length);
}

export { sha256 as refSha256 };
