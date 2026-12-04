import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
} from "node:crypto";
/**
 * An INDEPENDENT Noise `IK` / `IKhfs` implementation, for tests only
 * (docs/feat/e2e-pq-kex.md, Tests 1–2 and 7–9). It shares no code with
 * `src/noise.ts`: X25519, SHA-256 and HMAC come from `node:crypto` (OpenSSL),
 * ChaCha20-Poly1305 from noble (Bun's `node:crypto` has no AEAD), and ML-KEM
 * from Bun's WebCrypto — not from `src/kem.ts`. Agreement between the two is
 * therefore evidence, not a tautology.
 *
 * With `kem` absent it is classical IK (`Noise_IK_25519_ChaChaPoly_SHA256`,
 * the published snow/cacophony vectors); with `kem` present it is
 * `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256`. Bun's encapsulation takes
 * its own randomness, so a reference encapsulation is not byte-reproducible —
 * every other step is.
 */
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";

const DHLEN = 32;
const HASHLEN = 32;
/** `302e020100300506032b656e04220420` ‖ 32-byte key: PKCS#8 X25519. */
const PKCS8_PREFIX = Uint8Array.from(Buffer.from("302e020100300506032b656e04220420", "hex"));
/** `302a300506032b656e032100` ‖ 32-byte key: SPKI X25519. */
const SPKI_PREFIX = Uint8Array.from(Buffer.from("302a300506032b656e032100", "hex"));
const EMPTY = new Uint8Array(0);

/** d ‖ z, then m. Re-declared here on purpose: the reference imports nothing from `src/`. */
export const REF_KEM_SEED_BYTES = 64;
export const REF_KEM_PUBLIC_KEY_BYTES = 1184;
export const REF_KEM_CIPHERTEXT_BYTES = 1088;

export const REF_NAME_IK = "Noise_IK_25519_ChaChaPoly_SHA256";
export const REF_NAME_IKHFS = "Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256";

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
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

function nonce(counter: number): Uint8Array {
  const out = new Uint8Array(12);
  const view = new DataView(out.buffer);
  view.setUint32(4, counter >>> 0, true);
  view.setUint32(8, Math.floor(counter / 2 ** 32), true);
  return out;
}

/** One direction's AEAD (spec §5.1). */
export class RefCipher {
  private readonly k: Uint8Array | null;
  private n = 0;

  constructor(key: Uint8Array | null = null) {
    this.k = key;
  }

  private next(): Uint8Array {
    const at = this.n;
    this.n += 1;
    return nonce(at);
  }

  encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    if (!this.k) return Uint8Array.from(plaintext);
    return chacha20poly1305(this.k, this.next(), ad).encrypt(plaintext);
  }

  decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
    if (!this.k) return Uint8Array.from(ciphertext);
    const before = this.n;
    const at = this.next();
    try {
      return chacha20poly1305(this.k, at, ad).decrypt(ciphertext);
    } catch {
      this.n = before;
      throw new Error("reference: decryption failed");
    }
  }
}

/** Chaining key and transcript hash (spec §5.2), HKDF-SHA256 per §4.3. */
class RefSymmetricState {
  private ck: Uint8Array;
  private h: Uint8Array;
  private cipher = new RefCipher();

  constructor(protocolName: string) {
    const name = new TextEncoder().encode(protocolName);
    if (name.length <= HASHLEN) {
      const padded = new Uint8Array(HASHLEN);
      padded.set(name);
      this.h = padded;
    } else {
      this.h = sha256(name);
    }
    this.ck = this.h.slice();
  }

  get handshakeHash(): Uint8Array {
    return this.h;
  }

  mixHash(data: Uint8Array): void {
    this.h = sha256(concat(this.h, data));
  }

  mixKey(ikm: Uint8Array): void {
    const temp = hmac(this.ck, ikm);
    const out1 = hmac(temp, Uint8Array.of(1));
    const out2 = hmac(temp, concat(out1, Uint8Array.of(2)));
    this.ck = out1;
    this.cipher = new RefCipher(out2);
  }

  encryptAndHash(plaintext: Uint8Array): Uint8Array {
    const ciphertext = this.cipher.encryptWithAd(this.h, plaintext);
    this.mixHash(ciphertext);
    return ciphertext;
  }

  decryptAndHash(ciphertext: Uint8Array): Uint8Array {
    const plaintext = this.cipher.decryptWithAd(this.h, ciphertext);
    this.mixHash(ciphertext);
    return plaintext;
  }

  split(): [RefCipher, RefCipher] {
    const temp = hmac(this.ck, EMPTY);
    const k1 = hmac(temp, Uint8Array.of(1));
    const k2 = hmac(temp, concat(k1, Uint8Array.of(2)));
    return [new RefCipher(k1), new RefCipher(k2)];
  }
}

/** The KEM steps the reference needs; Bun's WebCrypto, or anything else in tests. */
export interface RefKem {
  readonly keygen: (seed: Uint8Array) => Promise<{ publicKey: Uint8Array; secretKey: unknown }>;
  readonly encapsulate: (
    publicKey: Uint8Array,
  ) => Promise<{ cipherText: Uint8Array; sharedSecret: Uint8Array }>;
  readonly decapsulate: (cipherText: Uint8Array, secretKey: unknown) => Promise<Uint8Array>;
}

const ALGORITHM = { name: "ML-KEM-768" };
// The ML-KEM methods are not in the DOM typings this repo compiles against.
// biome-ignore lint/suspicious/noExplicitAny: untyped WebCrypto extension
const subtle = crypto.subtle as any;
const raw = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer;
const toBytes = (value: ArrayBuffer | Uint8Array): Uint8Array =>
  value instanceof Uint8Array ? value.slice() : new Uint8Array(value);

/** Bun's native ML-KEM-768 (crypto.subtle), an implementation independent of `kem.ts`. */
export const bunKem: RefKem = {
  async keygen(seed) {
    const privateKey = await subtle.importKey("raw-seed", raw(seed), ALGORITHM, true, [
      "decapsulateBits",
    ]);
    const publicKey = await subtle.getPublicKey(privateKey, ["encapsulateBits"]);
    return {
      publicKey: toBytes(await subtle.exportKey("raw-public", publicKey)),
      secretKey: privateKey,
    };
  },
  async encapsulate(publicKey) {
    const imported = await subtle.importKey("raw-public", raw(publicKey), ALGORITHM, true, [
      "encapsulateBits",
    ]);
    const sent = await subtle.encapsulateBits(ALGORITHM, imported);
    return { cipherText: toBytes(sent.ciphertext), sharedSecret: toBytes(sent.sharedKey) };
  },
  async decapsulate(cipherText, secretKey) {
    return toBytes(await subtle.decapsulateBits(ALGORITHM, secretKey, raw(cipherText)));
  },
};

export interface RefInitiatorOptions {
  readonly staticKey: Uint8Array;
  readonly ephemeralKey: Uint8Array;
  readonly remoteStatic: Uint8Array;
  readonly prologue: Uint8Array;
  /** Present ⇒ IKhfs. `publicKey` overrides key generation (a crafted `ek`). */
  readonly kem?: { readonly seed?: Uint8Array; readonly publicKey?: Uint8Array };
  readonly kemOps?: RefKem;
}

export interface RefTransport {
  readonly send: RefCipher;
  readonly recv: RefCipher;
  readonly handshakeHash: Uint8Array;
}

/** IK(IKhfs), `<- s` …, `-> e, es, [e1,] s, ss`, `<- e, ee, [ekem1,] se`. */
export class RefInitiator {
  private readonly ss: RefSymmetricState;
  private readonly s: Uint8Array;
  private readonly ePub: Uint8Array;
  private readonly e: Uint8Array;
  private readonly rs: Uint8Array;
  private readonly kem: RefInitiatorOptions["kem"];
  private readonly kemOps: RefKem;
  private decapsulationKey: unknown;
  private step = 0;

  constructor(options: RefInitiatorOptions) {
    this.ss = new RefSymmetricState(options.kem ? REF_NAME_IKHFS : REF_NAME_IK);
    this.s = options.staticKey;
    this.e = options.ephemeralKey;
    this.ePub = refPublicKey(options.ephemeralKey);
    this.rs = options.remoteStatic;
    this.kem = options.kem;
    this.kemOps = options.kemOps ?? bunKem;
    this.ss.mixHash(options.prologue);
    this.ss.mixHash(this.rs);
  }

  async writeMessage1(payload: Uint8Array): Promise<Uint8Array> {
    this.advance(0);
    this.ss.mixHash(this.ePub);
    this.ss.mixKey(refDh(this.e, this.rs));
    const e1 = await this.encapsulationKey();
    const s = this.ss.encryptAndHash(refPublicKey(this.s));
    this.ss.mixKey(refDh(this.s, this.rs));
    return concat(this.ePub, ...(e1 ? [e1] : []), s, this.ss.encryptAndHash(payload));
  }

  async readMessage2(message: Uint8Array): Promise<Uint8Array> {
    this.advance(1);
    const re = message.subarray(0, DHLEN);
    this.ss.mixHash(re);
    this.ss.mixKey(refDh(this.e, re));
    let at = DHLEN;
    if (this.kem) {
      const ct = this.ss.decryptAndHash(message.subarray(at, at + REF_KEM_CIPHERTEXT_BYTES + 16));
      at += REF_KEM_CIPHERTEXT_BYTES + 16;
      this.ss.mixKey(await this.kemOps.decapsulate(ct, this.decapsulationKey));
      this.decapsulationKey = undefined;
    }
    this.ss.mixKey(refDh(this.s, re));
    return this.ss.decryptAndHash(message.subarray(at));
  }

  split(): RefTransport {
    this.advance(2);
    const [c1, c2] = this.ss.split();
    return { send: c1, recv: c2, handshakeHash: this.ss.handshakeHash };
  }

  /** `EncryptAndHash(ek)`: the key generation, or a crafted key. */
  private async encapsulationKey(): Promise<Uint8Array | null> {
    const kem = this.kem;
    if (!kem) return null;
    if (kem.publicKey) return this.ss.encryptAndHash(kem.publicKey);
    if (!kem.seed) throw new Error("reference: a kem needs a seed or a public key");
    const keys = await this.kemOps.keygen(kem.seed);
    this.decapsulationKey = keys.secretKey;
    return this.ss.encryptAndHash(keys.publicKey);
  }

  private advance(expected: number): void {
    if (this.step !== expected) throw new Error("reference: handshake out of order");
    this.step += 1;
  }
}

export interface RefResponderOptions {
  readonly staticKey: Uint8Array;
  readonly ephemeralKey: Uint8Array;
  readonly prologue: Uint8Array;
  /** Present ⇒ IKhfs. */
  readonly kem?: { readonly ops?: RefKem };
}

/** IK(IKhfs), the responder. */
export class RefResponder {
  private readonly ss: RefSymmetricState;
  private readonly s: Uint8Array;
  private readonly ePub: Uint8Array;
  private readonly e: Uint8Array;
  private readonly kem: RefResponderOptions["kem"];
  private readonly kemOps: RefKem;
  private rs: Uint8Array | null = null;
  private re: Uint8Array | null = null;
  private ek: Uint8Array | null = null;
  private step = 0;

  constructor(options: RefResponderOptions) {
    this.ss = new RefSymmetricState(options.kem ? REF_NAME_IKHFS : REF_NAME_IK);
    this.s = options.staticKey;
    this.e = options.ephemeralKey;
    this.ePub = refPublicKey(options.ephemeralKey);
    this.kem = options.kem;
    this.kemOps = options.kem?.ops ?? bunKem;
    this.ss.mixHash(options.prologue);
    this.ss.mixHash(refPublicKey(options.staticKey));
  }

  get remoteStatic(): Uint8Array {
    if (!this.rs) throw new Error("reference: message 1 not read yet");
    return this.rs;
  }

  async readMessage1(message: Uint8Array): Promise<Uint8Array> {
    this.advance(0);
    const re = message.subarray(0, DHLEN);
    this.ss.mixHash(re);
    this.ss.mixKey(refDh(this.s, re));
    let at = DHLEN;
    if (this.kem) {
      this.ek = this.ss.decryptAndHash(message.subarray(at, at + REF_KEM_PUBLIC_KEY_BYTES + 16));
      at += REF_KEM_PUBLIC_KEY_BYTES + 16;
    }
    const rs = this.ss.decryptAndHash(message.subarray(at, at + DHLEN + 16));
    at += DHLEN + 16;
    this.ss.mixKey(refDh(this.s, rs));
    const payload = this.ss.decryptAndHash(message.subarray(at));
    this.re = Uint8Array.from(re);
    this.rs = rs;
    return payload;
  }

  async writeMessage2(payload: Uint8Array): Promise<Uint8Array> {
    this.advance(1);
    const re = this.re;
    const rs = this.rs;
    if (!re || !rs) throw new Error("reference: message 1 not read yet");
    this.ss.mixHash(this.ePub);
    this.ss.mixKey(refDh(this.e, re));
    let ekem1: Uint8Array | null = null;
    if (this.kem) {
      if (!this.ek) throw new Error("reference: no encapsulation key in message 1");
      const sent = await this.kemOps.encapsulate(this.ek);
      ekem1 = this.ss.encryptAndHash(sent.cipherText);
      this.ss.mixKey(sent.sharedSecret);
    }
    this.ss.mixKey(refDh(this.e, rs));
    return concat(this.ePub, ...(ekem1 ? [ekem1] : []), this.ss.encryptAndHash(payload));
  }

  split(): RefTransport {
    this.advance(2);
    const [c1, c2] = this.ss.split();
    return { send: c2, recv: c1, handshakeHash: this.ss.handshakeHash };
  }

  private advance(expected: number): void {
    if (this.step !== expected) throw new Error("reference: handshake out of order");
    this.step += 1;
  }
}
