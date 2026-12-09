/**
 * The browser's post-quantum backend: ML-KEM-768 and ML-DSA-65 through the
 * page's own WebCrypto (docs/feat/web-pq-webcrypto.md, slice S1 of
 * docs/eval/web-client.md). Reached only through the subpath
 * `@tentacle/transport/pq-webcrypto`; it imports nothing that needs Bun or
 * Node, and importing it never touches `crypto`: the caller passes `subtle`.
 *
 * The rules `pq-bun.ts` keeps, plus one: the ML-DSA private key is a
 * non-extractable `CryptoKey` closed over by `sign` — never returned, never a
 * property, never exported (no seed exists, so the seed-based `PqSign` is not
 * implemented). Keys live in tab memory only: nothing here stores.
 *
 * `detectWebCryptoPq` is how a page gets a backend: a trial run that proves
 * ML-KEM, ML-DSA, the honoured `context` and the non-extractable key, or a
 * refusal (never a flag, never a fallback).
 */
import type { PqIdentity, PqVerify } from "./noise-channel.ts";
import {
  KEM_CIPHERTEXT_BYTES,
  KEM_PUBLIC_KEY_BYTES,
  KEM_SHARED_SECRET_BYTES,
  type KemKeyHandle,
  MLDSA_CONTEXT_MAX_BYTES,
  MLDSA_PUBLIC_KEY_BYTES,
  MLDSA_SIGNATURE_BYTES,
  PqError,
  type PqKem,
} from "./pq-native.ts";

/** `{publicKey, sign}` and nothing else: no key, no seed. */
export interface WebPqIdentity extends PqIdentity {}

/**
 * A page's post-quantum backend, whichever answered: this module's WebCrypto
 * one, or aws-lc compiled to WebAssembly (`pq-wasm.ts`, chosen by
 * `pq-web-select.ts` only where WebCrypto refuses).
 */
export interface WebPq extends PqKem {
  readonly sigVerify: PqVerify;
  /** A fresh ML-DSA-65 identity: `{publicKey, sign}`, its private key never exposed. */
  generateIdentity(): Promise<WebPqIdentity>;
}

export type WebCryptoPq = WebPq;

export type WebPqRefusal =
  | "no-webcrypto"
  | "no-ml-kem"
  | "no-ml-dsa"
  | "context-ignored"
  | "key-extractable";

export type WebPqDetection =
  | { readonly ok: true; readonly pq: WebPq }
  | { readonly ok: false; readonly reason: WebPqRefusal };

/**
 * The page's `crypto.subtle`. Spelled through the global value, not the
 * `SubtleCrypto` interface: Bun's types declare that name as a value only, and
 * this module must typecheck with or without `lib.dom`.
 */
export type WebSubtle = typeof globalThis.crypto.subtle;

/** The Post-Quantum members of `SubtleCrypto` that `lib.dom` does not carry yet. */
interface PqSubtle {
  generateKey(
    algorithm: { readonly name: string },
    extractable: boolean,
    usages: readonly string[],
  ): Promise<{ readonly publicKey: CryptoKey; readonly privateKey: CryptoKey }>;
  importKey(
    format: "raw-public",
    keyData: Uint8Array,
    algorithm: { readonly name: string },
    extractable: boolean,
    usages: readonly string[],
  ): Promise<CryptoKey>;
  exportKey(format: "raw-public" | "pkcs8", key: CryptoKey): Promise<ArrayBuffer>;
  encapsulateBits(
    algorithm: { readonly name: string },
    key: CryptoKey,
  ): Promise<{ readonly ciphertext: ArrayBuffer; readonly sharedKey: ArrayBuffer }>;
  decapsulateBits(
    algorithm: { readonly name: string },
    key: CryptoKey,
    ciphertext: Uint8Array,
  ): Promise<ArrayBuffer>;
  sign(
    algorithm: { readonly name: string; readonly context: Uint8Array },
    key: CryptoKey,
    data: Uint8Array,
  ): Promise<ArrayBuffer>;
  verify(
    algorithm: { readonly name: string; readonly context: Uint8Array },
    key: CryptoKey,
    signature: Uint8Array,
    data: Uint8Array,
  ): Promise<boolean>;
}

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

/** A native result (a fresh `ArrayBuffer` WebCrypto owns no more), viewed whole and length-checked. */
function exact(bytes: ArrayBuffer, field: string, length: number): Uint8Array {
  const out = new Uint8Array(bytes);
  check(field, out, length);
  return out;
}

/** A decapsulation key as the seam hands it around: the `CryptoKey`, nothing else. */
interface WebHandle extends KemKeyHandle {
  readonly key: CryptoKey;
}

const handle = (key: CryptoKey): WebHandle => ({ key }) as WebHandle;

/** The identity, and (for `detectWebCryptoPq`'s extractability proof only) its private key. */
async function makeIdentity(
  subtle: PqSubtle,
): Promise<{ readonly identity: WebPqIdentity; readonly privateKey: CryptoKey }> {
  const pair = await subtle.generateKey(SIGN, false, ["sign", "verify"]);
  const publicKey = exact(
    await subtle.exportKey("raw-public", pair.publicKey),
    "pk",
    MLDSA_PUBLIC_KEY_BYTES,
  );
  const privateKey = pair.privateKey;
  const identity: WebPqIdentity = {
    publicKey,
    async sign(message: Uint8Array, context: Uint8Array) {
      checkContext(context);
      const signature = await subtle.sign({ ...SIGN, context }, privateKey, message);
      return exact(signature, "signature", MLDSA_SIGNATURE_BYTES);
    },
  };
  return { identity, privateKey };
}

export function webCryptoPq(subtleCrypto: WebSubtle): WebCryptoPq {
  const subtle = subtleCrypto as unknown as PqSubtle;
  return {
    backend: "webcrypto",

    async kemKeygen() {
      const pair = await subtle.generateKey(KEM, false, ["encapsulateBits", "decapsulateBits"]);
      const ek = exact(
        await subtle.exportKey("raw-public", pair.publicKey),
        "ek",
        KEM_PUBLIC_KEY_BYTES,
      );
      return { ek, dk: handle(pair.privateKey) };
    },

    /** The browser refuses an `ek` failing the FIPS 203 §7.2 modulus check; the length is checked first. */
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
        ct: exact(sent.ciphertext, "ct", KEM_CIPHERTEXT_BYTES),
        ss: exact(sent.sharedKey, "ss", KEM_SHARED_SECRET_BYTES),
      };
    },

    /** A well-formed but wrong ciphertext answers a derived secret (implicit rejection). */
    async kemDecaps(dk: KemKeyHandle, ct: Uint8Array) {
      check("ct", ct, KEM_CIPHERTEXT_BYTES);
      const ss = await subtle.decapsulateBits(KEM, (dk as WebHandle).key, ct);
      return exact(ss, "ss", KEM_SHARED_SECRET_BYTES);
    },

    /** A predicate: a malformed key, signature or context answers `false`. */
    async sigVerify(
      pk: Uint8Array,
      message: Uint8Array,
      signature: Uint8Array,
      context: Uint8Array,
    ) {
      if (pk.length !== MLDSA_PUBLIC_KEY_BYTES) return false;
      if (signature.length !== MLDSA_SIGNATURE_BYTES) return false;
      if (context.length > MLDSA_CONTEXT_MAX_BYTES) return false;
      try {
        const key = await subtle.importKey("raw-public", pk, SIGN, false, ["verify"]);
        return (await subtle.verify({ ...SIGN, context }, key, signature, message)) === true;
      } catch {
        return false;
      }
    },

    async generateIdentity() {
      return (await makeIdentity(subtle)).identity;
    },
  };
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/** Runs `step`; a throw or a `false` is the refusal. */
async function proves(step: () => Promise<boolean>): Promise<boolean> {
  try {
    return (await step()) === true;
  } catch {
    return false;
  }
}

/**
 * A trial run, not a name check: one ML-KEM round trip, one identity whose
 * signature verifies under its context and NOT under another, and a refused
 * `pkcs8` export of its private key. The backend is handed out only when all
 * pass; it never throws.
 */
export async function detectWebCryptoPq(subtle: WebSubtle | undefined): Promise<WebPqDetection> {
  if (subtle === undefined || subtle === null || typeof subtle !== "object") {
    return { ok: false, reason: "no-webcrypto" };
  }
  const pq = webCryptoPq(subtle);
  const kemOk = await proves(async () => {
    const { ek, dk } = await pq.kemKeygen();
    const sent = await pq.kemEncaps(ek);
    return sameBytes(await pq.kemDecaps(dk, sent.ct), sent.ss);
  });
  if (!kemOk) return { ok: false, reason: "no-ml-kem" };

  let made: Awaited<ReturnType<typeof makeIdentity>>;
  try {
    made = await makeIdentity(subtle as unknown as PqSubtle);
  } catch {
    return { ok: false, reason: "no-ml-dsa" };
  }
  const { identity, privateKey } = made;
  const message = new TextEncoder().encode("tentacle web pq detect");
  const context = new TextEncoder().encode("tentacle-e2e/4 initiator");
  let signature: Uint8Array;
  try {
    signature = await identity.sign(message, context);
  } catch {
    return { ok: false, reason: "no-ml-dsa" };
  }
  if (!(await proves(() => pq.sigVerify(identity.publicKey, message, signature, context)))) {
    return { ok: false, reason: "no-ml-dsa" };
  }
  const otherContext = new TextEncoder().encode("tentacle-e2e/4 responder");
  // `sigVerify` never throws, so `true` here is a real "the context was ignored".
  if (await pq.sigVerify(identity.publicKey, message, signature, otherContext)) {
    return { ok: false, reason: "context-ignored" };
  }

  if (privateKey.extractable !== false) return { ok: false, reason: "key-extractable" };
  const exported = await proves(async () => {
    await (subtle as unknown as PqSubtle).exportKey("pkcs8", privateKey);
    return true;
  });
  if (exported) return { ok: false, reason: "key-extractable" };
  return { ok: true, pq };
}
