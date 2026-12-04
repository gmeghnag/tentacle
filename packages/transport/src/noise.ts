/**
 * Noise, spec revision 34 (noiseprotocol.org/noise.html), for exactly one
 * protocol: `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256` — IK with a hybrid
 * X25519 + ML-KEM-768 key exchange in the HFS shape (tokens `e1`/`ekem1`,
 * docs/feat/e2e-pq-kex.md). Pure and synchronous: no I/O, no timers, no
 * randomness of its own — every key and every KEM input is injected, which is
 * what lets a fixed transcript drive it byte for byte (docs/feat/e2e-channel.md).
 * The only module that touches `@noble/*` for the channel; the ML-KEM primitive
 * itself lives in `kem.ts`.
 */
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_MESSAGE_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SEED_BYTES,
  KemError,
  kemDecapsulate,
  kemEncapsulate,
  kemKeygen,
} from "./kem.ts";

export const PROTOCOL_NAME = "Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256";
export const DHLEN = 32;
export const HASHLEN = 32;
export const TAGLEN = 16;
/** The largest Noise message (spec §3). */
export const MAX_NOISE_MESSAGE = 65_535;
/** Message 2's authenticated payload: one status byte (allow or deny). */
export const STATUS_PAYLOAD_BYTES = 1;
/**
 * Message 1's exact length: e ‖ EncryptAndHash(ek) ‖ EncryptAndHash(s) ‖ an
 * EncryptAndHash of the EMPTY payload. Fixed, so it is checked exactly (a
 * shorter or longer message is refused before any DH).
 */
export const IKHFS_MESSAGE_1_BYTES =
  DHLEN + (KEM_PUBLIC_KEY_BYTES + TAGLEN) + (DHLEN + TAGLEN) + TAGLEN;
/** Message 2's exact length: e ‖ EncryptAndHash(ct) ‖ EncryptAndHash(status). */
export const IKHFS_MESSAGE_2_BYTES =
  DHLEN + (KEM_CIPHERTEXT_BYTES + TAGLEN) + (STATUS_PAYLOAD_BYTES + TAGLEN);

/**
 * Why a secure channel failed. `denied` is authenticated (only the holder of
 * the responder's static key can say it); every other kind is not.
 */
export type NoiseErrorKind =
  | "denied"
  | "timeout"
  | "closed"
  | "handshake-failed"
  | "bad-frame"
  | "version-mismatch";

export class NoiseError extends Error {
  readonly kind: NoiseErrorKind;
  /** On `version-mismatch`: the e2e channel version the peer named (unauthenticated). */
  readonly remoteVersion?: number;
  constructor(kind: NoiseErrorKind, message: string, remoteVersion?: number) {
    super(message);
    this.name = "NoiseError";
    this.kind = kind;
    if (remoteVersion !== undefined) this.remoteVersion = remoteVersion;
  }
}

const EMPTY = new Uint8Array(0);
const encoder = new TextEncoder();

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function need(bytes: Uint8Array, length: number, what: string): void {
  if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
    throw new NoiseError("handshake-failed", `${what} must be ${length} bytes`);
  }
}

/** X25519 public key of a 32-byte private key. */
export function publicKeyOf(privateKey: Uint8Array): Uint8Array {
  need(privateKey, DHLEN, "a private key");
  return x25519.getPublicKey(privateKey);
}

/**
 * DH(priv, pub). An all-zero output (a low-order public key) is refused here
 * rather than trusted to the library's default.
 */
function dh(privateKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(privateKey, publicKey);
  } catch {
    throw new NoiseError("handshake-failed", "invalid DH public key");
  }
  let acc = 0;
  for (const b of shared) acc |= b;
  if (acc === 0) throw new NoiseError("handshake-failed", "low-order DH public key");
  return shared;
}

/** HKDF(ck, ikm) → 2 outputs (spec §4.3), HMAC-SHA256. */
function hkdf2(ck: Uint8Array, ikm: Uint8Array): [Uint8Array, Uint8Array] {
  const temp = hmac(sha256, ck, ikm);
  const out1 = hmac(sha256, temp, Uint8Array.of(1));
  const out2 = hmac(sha256, temp, concat(out1, Uint8Array.of(2)));
  return [out1, out2];
}

/**
 * One direction's AEAD key and its implicit counter (spec §5.1). The counter
 * is a `number`, stopped at `Number.MAX_SAFE_INTEGER` — far below the spec's
 * 2^64-1 — and is taken BEFORE the ciphertext exists, so no path can reuse it.
 */
export class CipherState {
  private k: Uint8Array | null = null;
  private n: number;
  constructor(key?: Uint8Array, nonce = 0) {
    if (key) this.initializeKey(key);
    this.n = nonce;
  }

  initializeKey(key: Uint8Array): void {
    need(key, 32, "a cipher key");
    this.k = key;
    this.n = 0;
  }

  hasKey(): boolean {
    return this.k !== null;
  }

  get nonce(): number {
    return this.n;
  }

  /** 32 zero bits then the 64-bit little-endian counter (ChaChaPoly, spec §12.3). */
  private nextNonce(): Uint8Array {
    if (this.n >= Number.MAX_SAFE_INTEGER) {
      throw new NoiseError("closed", "nonce limit reached");
    }
    const n = this.n;
    this.n = n + 1;
    const out = new Uint8Array(12);
    const view = new DataView(out.buffer);
    view.setUint32(4, n >>> 0, true);
    view.setUint32(8, Math.floor(n / 2 ** 32), true);
    return out;
  }

  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    if (!this.k) return plaintext;
    return chacha20poly1305(this.k, this.nextNonce(), ad).encrypt(plaintext);
  }

  /** Throws on a tag failure; the counter is not advanced then (spec §5.1). */
  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
    if (!this.k) return ciphertext;
    const before = this.n;
    const nonce = this.nextNonce();
    try {
      return chacha20poly1305(this.k, nonce, ad).decrypt(ciphertext);
    } catch {
      this.n = before;
      throw new NoiseError("bad-frame", "decryption failed");
    }
  }
}

/** The handshake's chaining key and transcript hash (spec §5.2). */
export class SymmetricState {
  private ck: Uint8Array;
  private h: Uint8Array;
  private readonly cipher = new CipherState();

  constructor(protocolName: string) {
    const name = encoder.encode(protocolName);
    // ≤ HASHLEN: zero-padded; longer: hashed.
    if (name.length <= HASHLEN) {
      this.h = new Uint8Array(HASHLEN);
      this.h.set(name);
    } else {
      this.h = sha256(name);
    }
    this.ck = this.h;
  }

  get handshakeHash(): Uint8Array {
    return this.h;
  }

  mixKey(ikm: Uint8Array): void {
    const [ck, temp] = hkdf2(this.ck, ikm);
    this.ck = ck;
    this.cipher.initializeKey(temp);
  }

  mixHash(data: Uint8Array): void {
    this.h = sha256(concat(this.h, data));
  }

  encryptAndHash(plaintext: Uint8Array): Uint8Array {
    const ciphertext = this.cipher.encryptWithAd(this.h, plaintext);
    this.mixHash(ciphertext);
    return ciphertext;
  }

  decryptAndHash(ciphertext: Uint8Array): Uint8Array {
    let plaintext: Uint8Array;
    try {
      plaintext = this.cipher.decryptWithAd(this.h, ciphertext);
    } catch {
      throw new NoiseError("handshake-failed", "handshake message failed to decrypt");
    }
    this.mixHash(ciphertext);
    return plaintext;
  }

  /** c1 carries initiator → responder, c2 the reverse. */
  split(): [CipherState, CipherState] {
    const [k1, k2] = hkdf2(this.ck, EMPTY);
    return [new CipherState(k1), new CipherState(k2)];
  }
}

export interface IkRoleOptions {
  /** This side's X25519 private key. */
  readonly staticKey: Uint8Array;
  /** This handshake's ephemeral private key (fresh randomness per connection). */
  readonly ephemeralKey: Uint8Array;
  readonly prologue: Uint8Array;
}

/**
 * A `KemError` names the check that failed and never carries key material; it
 * leaves here as `handshake-failed`, the only kind the channel reports.
 */
function kem<T>(step: string, op: () => T): T {
  try {
    return op();
  } catch (error) {
    if (error instanceof KemError) throw new NoiseError("handshake-failed", error.message);
    throw new NoiseError("handshake-failed", `ml-kem ${step} failed`);
  }
}

export interface Transport {
  readonly send: CipherState;
  readonly recv: CipherState;
  readonly handshakeHash: Uint8Array;
}

/**
 * IKhfs, `<- s` then `-> e, es, e1, s, ss` then `<- e, ee, ekem1, se`: the
 * initiator. `e1` carries an ML-KEM-768 encapsulation key generated from
 * `kemSeed`; its secret key never leaves this object and is dropped on use.
 */
export class IkHfsInitiator {
  private readonly ss = new SymmetricState(PROTOCOL_NAME);
  private readonly s: Uint8Array;
  private readonly sPub: Uint8Array;
  private readonly e: Uint8Array;
  private readonly ePub: Uint8Array;
  private readonly rs: Uint8Array;
  private kemSeed: Uint8Array | null;
  private decapsulationKey: Uint8Array | null = null;
  private step = 0;

  constructor(
    options: IkRoleOptions & { readonly remoteStatic: Uint8Array; readonly kemSeed: Uint8Array },
  ) {
    need(options.remoteStatic, DHLEN, "the remote static key");
    need(options.kemSeed, KEM_SEED_BYTES, "the ML-KEM seed");
    this.s = options.staticKey;
    this.sPub = publicKeyOf(options.staticKey);
    this.e = options.ephemeralKey;
    this.ePub = publicKeyOf(options.ephemeralKey);
    this.rs = options.remoteStatic;
    this.kemSeed = options.kemSeed;
    this.ss.mixHash(options.prologue);
    this.ss.mixHash(this.rs);
  }

  writeMessage1(payload: Uint8Array): Uint8Array {
    this.advance(0);
    need(payload, 0, "message 1's payload");
    const seed = this.kemSeed;
    if (!seed) throw new NoiseError("handshake-failed", "message 1 already written");
    const keys = kem("key generation", () => kemKeygen(seed));
    this.kemSeed = null;
    this.decapsulationKey = keys.secretKey;
    this.ss.mixHash(this.ePub);
    this.ss.mixKey(dh(this.e, this.rs));
    // `e1`: a key is set, so the encapsulation key is encrypted and in the hash.
    const e1 = this.ss.encryptAndHash(keys.publicKey);
    const s = this.ss.encryptAndHash(this.sPub);
    this.ss.mixKey(dh(this.s, this.rs));
    return concat(this.ePub, e1, s, this.ss.encryptAndHash(payload));
  }

  readMessage2(message: Uint8Array): Uint8Array {
    this.advance(1);
    if (message.length !== IKHFS_MESSAGE_2_BYTES) {
      throw new NoiseError(
        "handshake-failed",
        `handshake message 2 must be ${IKHFS_MESSAGE_2_BYTES} bytes`,
      );
    }
    const dk = this.decapsulationKey;
    if (!dk) throw new NoiseError("handshake-failed", "message 1 not written yet");
    const re = message.subarray(0, DHLEN);
    this.ss.mixHash(re);
    this.ss.mixKey(dh(this.e, re));
    // `ekem1`: the ciphertext, then the secret it yields.
    const ct = this.ss.decryptAndHash(
      message.subarray(DHLEN, DHLEN + KEM_CIPHERTEXT_BYTES + TAGLEN),
    );
    const secret = kem("decapsulation", () => kemDecapsulate(ct, dk));
    this.decapsulationKey = null;
    this.ss.mixKey(secret);
    this.ss.mixKey(dh(this.s, re));
    return this.ss.decryptAndHash(message.subarray(DHLEN + KEM_CIPHERTEXT_BYTES + TAGLEN));
  }

  split(): Transport {
    this.advance(2);
    const [c1, c2] = this.ss.split();
    return { send: c1, recv: c2, handshakeHash: this.ss.handshakeHash };
  }

  private advance(expected: number): void {
    if (this.step !== expected) throw new NoiseError("handshake-failed", "handshake out of order");
    this.step += 1;
  }
}

/**
 * IKhfs, the responder: learns the initiator's static key and KEM key from
 * message 1, and encapsulates to that key in message 2.
 */
export class IkHfsResponder {
  private readonly ss = new SymmetricState(PROTOCOL_NAME);
  private readonly s: Uint8Array;
  private readonly e: Uint8Array;
  private readonly ePub: Uint8Array;
  private kemMessage: Uint8Array | null;
  private rs: Uint8Array | null = null;
  private re: Uint8Array | null = null;
  private ek: Uint8Array | null = null;
  private step = 0;

  constructor(options: IkRoleOptions & { readonly kemMessage: Uint8Array }) {
    need(options.kemMessage, KEM_MESSAGE_BYTES, "the ML-KEM message");
    this.s = options.staticKey;
    const sPub = publicKeyOf(options.staticKey);
    this.e = options.ephemeralKey;
    this.ePub = publicKeyOf(options.ephemeralKey);
    this.kemMessage = options.kemMessage;
    this.ss.mixHash(options.prologue);
    this.ss.mixHash(sPub);
  }

  /** The initiator's static public key, authenticated by message 1. */
  get remoteStatic(): Uint8Array {
    if (!this.rs) throw new NoiseError("handshake-failed", "message 1 not read yet");
    return this.rs;
  }

  readMessage1(message: Uint8Array): Uint8Array {
    this.advance(0);
    if (message.length !== IKHFS_MESSAGE_1_BYTES) {
      throw new NoiseError(
        "handshake-failed",
        `handshake message 1 must be ${IKHFS_MESSAGE_1_BYTES} bytes`,
      );
    }
    const re = message.subarray(0, DHLEN);
    this.ss.mixHash(re);
    this.ss.mixKey(dh(this.s, re));
    // `e1`: the encapsulation key (kept until message 2), then the static key.
    const ek = this.ss.decryptAndHash(
      message.subarray(DHLEN, DHLEN + KEM_PUBLIC_KEY_BYTES + TAGLEN),
    );
    const rs = this.ss.decryptAndHash(
      message.subarray(
        DHLEN + KEM_PUBLIC_KEY_BYTES + TAGLEN,
        DHLEN + KEM_PUBLIC_KEY_BYTES + TAGLEN + DHLEN + TAGLEN,
      ),
    );
    this.ss.mixKey(dh(this.s, rs));
    const payload = this.ss.decryptAndHash(
      message.subarray(DHLEN + KEM_PUBLIC_KEY_BYTES + TAGLEN + DHLEN + TAGLEN),
    );
    this.re = Uint8Array.from(re);
    this.rs = rs;
    this.ek = Uint8Array.from(ek);
    return payload;
  }

  writeMessage2(payload: Uint8Array): Uint8Array {
    this.advance(1);
    need(payload, STATUS_PAYLOAD_BYTES, "message 2's payload");
    const re = this.re;
    const rs = this.rs;
    const ek = this.ek;
    const message = this.kemMessage;
    if (!re || !rs || !ek || !message) {
      throw new NoiseError("handshake-failed", "message 1 not read yet");
    }
    const sent = kem("encapsulation", () => kemEncapsulate(ek, message));
    this.ek = null;
    this.kemMessage = null;
    this.ss.mixHash(this.ePub);
    this.ss.mixKey(dh(this.e, re));
    // `ekem1`: the ciphertext in the transcript, then the secret it carries.
    const ekem1 = this.ss.encryptAndHash(sent.cipherText);
    this.ss.mixKey(sent.sharedSecret);
    this.ss.mixKey(dh(this.e, rs));
    return concat(this.ePub, ekem1, this.ss.encryptAndHash(payload));
  }

  split(): Transport {
    this.advance(2);
    const [c1, c2] = this.ss.split();
    return { send: c2, recv: c1, handshakeHash: this.ss.handshakeHash };
  }

  private advance(expected: number): void {
    if (this.step !== expected) throw new NoiseError("handshake-failed", "handshake out of order");
    this.step += 1;
  }
}
