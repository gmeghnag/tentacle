/**
 * The iPhone's CryptoKit backend as the transport's `PqKem` seam
 * (docs/feat/pq-ios-cryptokit.md): a PURE adapter over the `TentaclePq` native
 * module's shape (`modules/tentacle-pq/ios/TentaclePqModule.swift`). No Expo import —
 * `pq-native-expo.ts` binds the real module, tests pass a fake with this shape.
 *
 * - The decapsulation key never becomes JS bytes (O3): the handle wraps only
 *   the native table's id; decapsulation is one-shot native side.
 * - Bytes cross as standard base64 (O4). Lengths are checked HERE before any
 *   native call, and every native answer is checked before it is passed on.
 * - A refusal is a `PqError` naming the check. A native rejection is forwarded
 *   only as the module's own fixed reason (`tentacle-pq: <reason>`); any other
 *   text is replaced, so key material can never ride an error message.
 */
import { decodeBase64Url, encodeBase64Url } from "@tentacle/protocol";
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
} from "@tentacle/transport/pq-native";

/** The `TentaclePq` native module, as the Expo bridge exposes it. */
export interface NativePq {
  /** `#available(iOS 26.0, *)`, computed once native side. */
  readonly cryptoKit: boolean;
  kemKeygen(): Promise<{ readonly ek: string; readonly handle: string }>;
  kemEncaps(ek: string): Promise<{ readonly ct: string; readonly ss: string }>;
  kemDecaps(handle: string, ct: string): Promise<string>;
  sigGenerate(
    preferSecureEnclave: boolean,
  ): Promise<{ readonly pk: string; readonly keyRef: string; readonly keyStore: string }>;
  sigSign(keyRef: string, keyStore: string, message: string, context: string): Promise<string>;
  sigVerify(pk: string, message: string, signature: string, context: string): Promise<boolean>;
}

export type PhoneKeyStore = "secure-enclave" | "software";

/**
 * An ML-DSA-65 signing key as the phone holds it. `keyRef` is the Secure Enclave
 * key's encrypted `dataRepresentation`, or a software key's seed (base64) — P5
 * decides where it is stored.
 */
export interface PhoneSigningKey {
  readonly pk: Uint8Array;
  readonly keyRef: string;
  readonly keyStore: PhoneKeyStore;
}

/** ML-DSA-65 on the phone (O5): in the module, with no caller on the wire until P5. */
export interface PhoneSigner {
  generate(preferSecureEnclave: boolean): Promise<PhoneSigningKey>;
  sign(
    key: Pick<PhoneSigningKey, "keyRef" | "keyStore">,
    message: Uint8Array,
    context: Uint8Array,
  ): Promise<Uint8Array>;
  verify(
    pk: Uint8Array,
    message: Uint8Array,
    signature: Uint8Array,
    context: Uint8Array,
  ): Promise<boolean>;
}

/** RFC 4648 §4 base64, padded — what Swift's `Data(base64Encoded:)` reads. */
export function toBase64(bytes: Uint8Array): string {
  const url = encodeBase64Url(bytes).replace(/-/g, "+").replace(/_/g, "/");
  return url + "=".repeat((4 - (url.length % 4)) % 4);
}

/** Strict: `undefined` for anything that is not canonical padded standard base64. */
export function fromBase64(text: string): Uint8Array | undefined {
  if (typeof text !== "string" || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    return undefined;
  }
  return decodeBase64Url(text.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_"));
}

/** The module's own refusal (`PqBridgeException`): a fixed literal, never key material. */
const NATIVE_REASON = /tentacle-pq: ([A-Za-z0-9 ,-]{1,80})$/m;
/** Any 20+ character run of key-like characters is not one of the module's literals. */
const LONG_RUN = /[A-Za-z0-9]{20,}/;

function nativeFailure(step: string, error: unknown): PqError {
  const text = error instanceof Error ? error.message : "";
  const match = NATIVE_REASON.exec(text);
  const reason = match?.[1];
  if (reason !== undefined && !LONG_RUN.test(reason)) return new PqError(reason);
  return new PqError(`cryptokit ${step} failed`);
}

async function call<T>(step: string, body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (error) {
    throw nativeFailure(step, error);
  }
}

function checkLength(field: string, value: Uint8Array, length: number): void {
  if (!(value instanceof Uint8Array) || value.length !== length) {
    throw new PqError(`${field} must be ${length} bytes`);
  }
}

function checkContext(context: Uint8Array): void {
  if (!(context instanceof Uint8Array) || context.length > MLDSA_CONTEXT_MAX_BYTES) {
    throw new PqError(`context must be at most ${MLDSA_CONTEXT_MAX_BYTES} bytes`);
  }
}

/** A native answer, decoded and size-checked (`length` undefined = any size). */
function answer(field: string, value: unknown, length?: number): Uint8Array {
  const bytes = typeof value === "string" ? fromBase64(value) : undefined;
  if (bytes === undefined || (length !== undefined && bytes.length !== length)) {
    throw new PqError(`cryptokit returned a malformed ${field}`);
  }
  return bytes;
}

/** The handle: the native table's id, and nothing else. */
interface CryptoKitHandle extends KemKeyHandle {
  readonly id: string;
}

const HANDLES = new WeakSet<object>();

function handleId(dk: KemKeyHandle): string {
  if (typeof dk !== "object" || dk === null || !HANDLES.has(dk)) {
    throw new PqError("unknown decapsulation key");
  }
  return (dk as CryptoKitHandle).id;
}

export function cryptoKitKem(native: NativePq): PqKem {
  return {
    backend: "cryptokit",
    async kemKeygen() {
      const pair = await call("keygen", () => native.kemKeygen());
      const ek = answer("ek", pair?.ek, KEM_PUBLIC_KEY_BYTES);
      const id = pair?.handle;
      if (typeof id !== "string" || id === "" || id.length > 64) {
        throw new PqError("cryptokit returned a malformed handle");
      }
      const dk: CryptoKitHandle = { id } as CryptoKitHandle;
      HANDLES.add(dk);
      return { ek, dk };
    },
    async kemEncaps(ek: Uint8Array) {
      checkLength("ek", ek, KEM_PUBLIC_KEY_BYTES);
      const sent = await call("encaps", () => native.kemEncaps(toBase64(ek)));
      return {
        ct: answer("ct", sent?.ct, KEM_CIPHERTEXT_BYTES),
        ss: answer("ss", sent?.ss, KEM_SHARED_SECRET_BYTES),
      };
    },
    async kemDecaps(dk: KemKeyHandle, ct: Uint8Array) {
      const id = handleId(dk);
      checkLength("ct", ct, KEM_CIPHERTEXT_BYTES);
      const ss = await call("decaps", () => native.kemDecaps(id, toBase64(ct)));
      return answer("ss", ss, KEM_SHARED_SECRET_BYTES);
    },
  };
}

export function cryptoKitSigner(native: NativePq): PhoneSigner {
  return {
    async generate(preferSecureEnclave: boolean) {
      const key = await call("sign keygen", () => native.sigGenerate(preferSecureEnclave));
      const keyStore = key?.keyStore;
      if (keyStore !== "secure-enclave" && keyStore !== "software") {
        throw new PqError("cryptokit returned a malformed keyStore");
      }
      answer("keyRef", key.keyRef);
      return { pk: answer("pk", key.pk, MLDSA_PUBLIC_KEY_BYTES), keyRef: key.keyRef, keyStore };
    },
    async sign(key, message: Uint8Array, context: Uint8Array) {
      checkContext(context);
      const signature = await call("sign", () =>
        native.sigSign(key.keyRef, key.keyStore, toBase64(message), toBase64(context)),
      );
      return answer("signature", signature, MLDSA_SIGNATURE_BYTES);
    },
    async verify(pk: Uint8Array, message: Uint8Array, signature: Uint8Array, context: Uint8Array) {
      checkContext(context);
      const valid = await call("verify", () =>
        native.sigVerify(toBase64(pk), toBase64(message), toBase64(signature), toBase64(context)),
      );
      return valid === true;
    },
  };
}
