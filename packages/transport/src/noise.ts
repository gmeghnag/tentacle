/**
 * Noise, spec revision 34 (noiseprotocol.org/noise.html), for exactly one
 * protocol: `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256` — IK with a hybrid
 * X25519 + ML-KEM-768 key exchange in the HFS shape (tokens `e1`/`ekem1`,
 * docs/feat/e2e-pq-kex.md). Pure and synchronous: no I/O, no timers, no
 * randomness of its own — every key is injected, and so is every ML-KEM INPUT or
 * OUTPUT (the encapsulation key and the ciphertext/secret pair), which is what
 * lets a fixed transcript drive it byte for byte (docs/feat/e2e-channel.md) and
 * what keeps it free of any KEM implementation (docs/feat/pq-native-computer.md):
 * the async native ops run in `noise-channel.ts`, between the steps here.
 * The only module that touches `@noble/*` for the channel.
 */
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SHARED_SECRET_BYTES,
  MLDSA_PUBLIC_KEY_BYTES,
  MLDSA_SIGNATURE_BYTES,
} from "./pq-native.ts";

export const PROTOCOL_NAME = "Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256";
export const DHLEN = 32;
export const HASHLEN = 32;
export const TAGLEN = 16;
/** The largest Noise message (spec §3). */
export const MAX_NOISE_MESSAGE = 65_535;
/** One status byte (allow or deny), the first byte of message 2's payload. */
export const STATUS_PAYLOAD_BYTES = 1;
/**
 * Message 1's payload (E2E v4, docs/feat/pq-identity.md O1): the initiator's
 * ML-DSA-65 public key ‖ its signature over the transcript hash `h1`.
 */
export const MESSAGE_1_PAYLOAD_BYTES = MLDSA_PUBLIC_KEY_BYTES + MLDSA_SIGNATURE_BYTES;
/** Message 2's payload: status ‖ the responder's ML-DSA-65 public key ‖ its signature over `h2`. */
export const MESSAGE_2_PAYLOAD_BYTES =
  STATUS_PAYLOAD_BYTES + MLDSA_PUBLIC_KEY_BYTES + MLDSA_SIGNATURE_BYTES;
/**
 * Message 1's exact length: e ‖ EncryptAndHash(ek) ‖ EncryptAndHash(s) ‖
 * EncryptAndHash(payload). Fixed, so it is checked exactly (a shorter or longer
 * message is refused before any DH).
 */
export const IKHFS_MESSAGE_1_BYTES =
  DHLEN + (KEM_PUBLIC_KEY_BYTES + TAGLEN) + (DHLEN + TAGLEN) + (MESSAGE_1_PAYLOAD_BYTES + TAGLEN);
/** Message 2's exact length: e ‖ EncryptAndHash(ct) ‖ EncryptAndHash(payload). */
export const IKHFS_MESSAGE_2_BYTES =
  DHLEN + (KEM_CIPHERTEXT_BYTES + TAGLEN) + (MESSAGE_2_PAYLOAD_BYTES + TAGLEN);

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
 * A `KemError`/`PqError` names the check that failed and never carries key
 * material — `kemFailureMessage` keeps that message and leaves it to
 * `noise-channel.ts` to report as `handshake-failed`.
 */
export interface Transport {
  readonly send: CipherState;
  readonly recv: CipherState;
  readonly handshakeHash: Uint8Array;
}

/**
 * IKhfs, `<- s` then `-> e, es, e1, s, ss` then `<- e, ee, ekem1, se`: the
 * initiator. `e1` carries an ML-KEM-768 encapsulation key the CALLER generated;
 * its decapsulation key never enters this object, and the ciphertext read from
 * message 2 leaves it again as the caller's input to the KEM.
 */
export class IkHfsInitiator {
  private readonly ss = new SymmetricState(PROTOCOL_NAME);
  private readonly s: Uint8Array;
  private readonly sPub: Uint8Array;
  private readonly e: Uint8Array;
  private readonly ePub: Uint8Array;
  private readonly rs: Uint8Array;
  private re: Uint8Array | null = null;
  private status: Uint8Array | null = null;
  private head1: Uint8Array | null = null;
  private step = 0;

  constructor(options: IkRoleOptions & { readonly remoteStatic: Uint8Array }) {
    need(options.remoteStatic, DHLEN, "the remote static key");
    this.s = options.staticKey;
    this.sPub = publicKeyOf(options.staticKey);
    this.e = options.ephemeralKey;
    this.ePub = publicKeyOf(options.ephemeralKey);
    this.rs = options.remoteStatic;
    this.ss.mixHash(options.prologue);
    this.ss.mixHash(this.rs);
  }

  /**
   * Message 1 up to its payload: returns `h1`, the transcript hash the
   * initiator's signature covers (the caller signs it, then `finishMessage1`).
   */
  beginMessage1(encapsulationKey: Uint8Array): Uint8Array {
    this.advance(0);
    need(encapsulationKey, KEM_PUBLIC_KEY_BYTES, "the ML-KEM encapsulation key");
    this.ss.mixHash(this.ePub);
    this.ss.mixKey(dh(this.e, this.rs));
    // `e1`: a key is set, so the encapsulation key is encrypted and in the hash.
    const e1 = this.ss.encryptAndHash(encapsulationKey);
    const s = this.ss.encryptAndHash(this.sPub);
    this.ss.mixKey(dh(this.s, this.rs));
    this.head1 = concat(this.ePub, e1, s);
    return Uint8Array.from(this.ss.handshakeHash);
  }

  /** The signed payload (pk ‖ signature), encrypted: the whole message 1. */
  finishMessage1(payload: Uint8Array): Uint8Array {
    this.advance(1);
    need(payload, MESSAGE_1_PAYLOAD_BYTES, "message 1's payload");
    const head = this.head1;
    if (!head) throw new NoiseError("handshake-failed", "message 1 not begun");
    this.head1 = null;
    return concat(head, this.ss.encryptAndHash(payload));
  }

  /** Message 2 up to the KEM ciphertext: what it returns is the caller's `kemDecaps` input. */
  readMessage2(message: Uint8Array): Uint8Array {
    this.advance(2);
    if (message.length !== IKHFS_MESSAGE_2_BYTES) {
      throw new NoiseError(
        "handshake-failed",
        `handshake message 2 must be ${IKHFS_MESSAGE_2_BYTES} bytes`,
      );
    }
    const re = Uint8Array.from(message.subarray(0, DHLEN));
    this.ss.mixHash(re);
    this.ss.mixKey(dh(this.e, re));
    // `ekem1`: the ciphertext, then (in `finishMessage2`) the secret it yields.
    const ct = this.ss.decryptAndHash(
      message.subarray(DHLEN, DHLEN + KEM_CIPHERTEXT_BYTES + TAGLEN),
    );
    this.re = re;
    this.status = Uint8Array.from(message.subarray(DHLEN + KEM_CIPHERTEXT_BYTES + TAGLEN));
    return ct;
  }

  /**
   * The decapsulated secret, then the rest of the transcript: message 2's
   * payload, and `h2` — the transcript hash right before it, which the
   * responder's signature covers (the caller verifies it).
   */
  finishMessage2(sharedSecret: Uint8Array): {
    readonly payload: Uint8Array;
    readonly h2: Uint8Array;
  } {
    this.advance(3);
    need(sharedSecret, KEM_SHARED_SECRET_BYTES, "the ML-KEM shared secret");
    const re = this.re;
    const status = this.status;
    if (!re || !status) throw new NoiseError("handshake-failed", "message 2 not read yet");
    this.re = null;
    this.status = null;
    this.ss.mixKey(sharedSecret);
    this.ss.mixKey(dh(this.s, re));
    const h2 = Uint8Array.from(this.ss.handshakeHash);
    return { payload: this.ss.decryptAndHash(status), h2 };
  }

  split(): Transport {
    this.advance(4);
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
 * message 1, and is handed the ciphertext/secret pair to put in message 2.
 */
export class IkHfsResponder {
  private readonly ss = new SymmetricState(PROTOCOL_NAME);
  private readonly s: Uint8Array;
  private readonly e: Uint8Array;
  private readonly ePub: Uint8Array;
  private rs: Uint8Array | null = null;
  private re: Uint8Array | null = null;
  private ek: Uint8Array | null = null;
  private head2: Uint8Array | null = null;
  private step = 0;

  constructor(options: IkRoleOptions) {
    this.s = options.staticKey;
    const sPub = publicKeyOf(options.staticKey);
    this.e = options.ephemeralKey;
    this.ePub = publicKeyOf(options.ephemeralKey);
    this.ss.mixHash(options.prologue);
    this.ss.mixHash(sPub);
  }

  /** The initiator's static public key, authenticated by message 1. */
  get remoteStatic(): Uint8Array {
    if (!this.rs) throw new NoiseError("handshake-failed", "message 1 not read yet");
    return this.rs;
  }

  /** The initiator's ML-KEM encapsulation key: the caller's `kemEncaps` input. */
  get encapsulationKey(): Uint8Array {
    if (!this.ek) throw new NoiseError("handshake-failed", "message 1 not read yet");
    return this.ek;
  }

  readMessage1(message: Uint8Array): { readonly payload: Uint8Array; readonly h1: Uint8Array } {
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
    const h1 = Uint8Array.from(this.ss.handshakeHash);
    const payload = this.ss.decryptAndHash(
      message.subarray(DHLEN + KEM_PUBLIC_KEY_BYTES + TAGLEN + DHLEN + TAGLEN),
    );
    this.re = Uint8Array.from(re);
    this.rs = rs;
    this.ek = Uint8Array.from(ek);
    // `h1`: the transcript hash right before the payload — what the
    // initiator's signature (inside `payload`) covers.
    return { payload, h1 };
  }

  /**
   * Message 2 up to its payload: returns `h2`, the transcript hash the
   * responder's signature covers (the caller signs it, then `finishMessage2`).
   */
  beginMessage2(encapsulated: { readonly ct: Uint8Array; readonly ss: Uint8Array }): Uint8Array {
    this.advance(1);
    need(encapsulated.ct, KEM_CIPHERTEXT_BYTES, "the ML-KEM ciphertext");
    need(encapsulated.ss, KEM_SHARED_SECRET_BYTES, "the ML-KEM shared secret");
    const re = this.re;
    const rs = this.rs;
    if (!re || !rs || !this.ek) {
      throw new NoiseError("handshake-failed", "message 1 not read yet");
    }
    // The encapsulation key is used once: this is where the sync handshake
    // encapsulated with it (see `encapsulationKey`).
    this.ek = null;
    this.ss.mixHash(this.ePub);
    this.ss.mixKey(dh(this.e, re));
    // `ekem1`: the ciphertext in the transcript, then the secret it carries.
    const ekem1 = this.ss.encryptAndHash(encapsulated.ct);
    this.ss.mixKey(encapsulated.ss);
    this.ss.mixKey(dh(this.e, rs));
    this.head2 = concat(this.ePub, ekem1);
    return Uint8Array.from(this.ss.handshakeHash);
  }

  /** The signed payload (status ‖ pk ‖ signature), encrypted: the whole message 2. */
  finishMessage2(payload: Uint8Array): Uint8Array {
    this.advance(2);
    need(payload, MESSAGE_2_PAYLOAD_BYTES, "message 2's payload");
    const head = this.head2;
    if (!head) throw new NoiseError("handshake-failed", "message 2 not begun");
    this.head2 = null;
    return concat(head, this.ss.encryptAndHash(payload));
  }

  split(): Transport {
    this.advance(3);
    const [c1, c2] = this.ss.split();
    return { send: c2, recv: c1, handshakeHash: this.ss.handshakeHash };
  }

  private advance(expected: number): void {
    if (this.step !== expected) throw new NoiseError("handshake-failed", "handshake out of order");
    this.step += 1;
  }
}
