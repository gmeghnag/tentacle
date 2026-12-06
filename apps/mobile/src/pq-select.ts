/**
 * Which ML-KEM backend the phone gives the E2E channel (docs/feat/pq-ios-cryptokit.md
 * O1/O2, docs/feat/pq-ios-awslc.md, docs/feat/pq-native-android.md). Pure and
 * React/Expo-free: `App.tsx` calls it ONCE per process with `Platform.OS` /
 * `Platform.Version` and the optional native module, and logs the answer
 * (`backend=… reason=…`).
 *
 * In order: Android with the aws-lc module → aws-lc (`android`); iOS with a
 * version that parses and the module: the Debug-only override → aws-lc; iOS ≥ 26
 * with CryptoKit → CryptoKit; else aws-lc. Anything else — another OS, a bad
 * version, no module, a module with no usable backend — is REFUSED with
 * `update-app`, exactly when `selectPhoneSigner` refuses: there is no software
 * fallback (noble is gone, P4). The refusal surfaces before any dial.
 */
import { PqError, type PqKem } from "@tentacle/transport/pq-native";
import {
  type NativeBackend,
  type NativePq,
  type PhoneKeyStore,
  type PhoneSigner,
  awsLcKem,
  awsLcSigner,
  cryptoKitKem,
  cryptoKitSigner,
} from "./pq-cryptokit.ts";

/** CryptoKit's ML-KEM / ML-DSA exist from iOS 26. */
export const CRYPTOKIT_MIN_IOS = 26;

export type PhoneKemReason = "ios26" | "ios<26" | "override" | "cryptokit-unavailable" | "android";

export type PhoneKemSelection =
  | {
      readonly ok: true;
      readonly kem: PqKem;
      readonly backend: PqKem["backend"];
      readonly reason: PhoneKemReason;
    }
  | { readonly ok: false; readonly reason: "update-app" };

export interface PhoneKemInput {
  /** `Platform.OS`. */
  readonly os: string;
  /**
   * `String(Platform.Version)` — on iOS the system version, `"26.0"`, `"18.3.1"`;
   * on Android the API level (`"36"`), which no rule reads.
   */
  readonly osVersion: string;
  /** The `TentaclePq` module, or null where it is absent (a build without it). */
  readonly native: NativePq | null;
}

/** The major of a dotted numeric version; `undefined` for anything else. */
export function osMajor(version: string): number | undefined {
  const match = /^(\d{1,4})(?:\.\d{1,4}){0,3}$/.exec(version.trim());
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

export function selectPhoneKem(input: PhoneKemInput): PhoneKemSelection {
  const pick = (kem: PqKem, reason: PhoneKemReason): PhoneKemSelection => ({
    ok: true,
    kem,
    backend: kem.backend,
    reason,
  });
  const refused: PhoneKemSelection = { ok: false, reason: "update-app" };
  const native = input.native;
  if (native === null || native === undefined) return refused;
  const awsLc = native.awsLc === true;
  if (input.os === "android") return awsLc ? pick(awsLcKem(native), "android") : refused;
  if (input.os !== "ios") return refused;
  const major = osMajor(input.osVersion);
  if (major === undefined) return refused;
  if (awsLc && native.backendOverride === "aws-lc") return pick(awsLcKem(native), "override");
  if (major >= CRYPTOKIT_MIN_IOS && native.cryptoKit === true) {
    return pick(cryptoKitKem(native), "ios26");
  }
  if (awsLc) {
    return pick(awsLcKem(native), major < CRYPTOKIT_MIN_IOS ? "ios<26" : "cryptokit-unavailable");
  }
  return refused;
}

/**
 * The backend a phone signing key is bound to FOR LIFE (docs/feat/pq-identity.md
 * O8, eval `docs/eval/pq-auth.md` :305-309): `cryptokit-se` = a Secure Enclave
 * CryptoKit key, `cryptokit` = a software CryptoKit key, `aws-lc` = an aws-lc key.
 * Stored in the computer's record beside its `keyRef`.
 */
export type SigBackend = "cryptokit-se" | "cryptokit" | "aws-lc";

export type PhoneSignerRefusal = "update-app";

export type PhoneSignerSelection =
  | {
      readonly ok: true;
      readonly backend: NativeBackend;
      readonly signer: PhoneSigner;
      /** Ask CryptoKit for a Secure Enclave key (it falls back to software on its own). */
      readonly preferSecureEnclave: boolean;
      readonly reason: "ios26" | "ios<26" | "override" | "cryptokit-unavailable" | "android";
    }
  | { readonly ok: false; readonly reason: PhoneSignerRefusal };

export type PhoneSignerInput = PhoneKemInput;

/**
 * Which ML-DSA-65 backend generates a NEW signing key (pairing). There is no
 * noble/classical fallback: Android with the aws-lc module → aws-lc (a seed in
 * software, A6); anything that is neither that nor an iOS with the native
 * module → `update-app`. Pairing and connect consult this BEFORE any dial.
 */
export function selectPhoneSigner(input: PhoneSignerInput): PhoneSignerSelection {
  const native = input.native;
  if (native === null || native === undefined) return { ok: false, reason: "update-app" };
  if (input.os === "android") {
    return native.awsLc === true
      ? {
          ok: true,
          backend: "aws-lc",
          signer: awsLcSigner(native),
          preferSecureEnclave: false,
          reason: "android",
        }
      : { ok: false, reason: "update-app" };
  }
  const major = input.os === "ios" ? osMajor(input.osVersion) : undefined;
  if (major === undefined) return { ok: false, reason: "update-app" };
  const pick = (
    backend: NativeBackend,
    reason: Extract<PhoneSignerSelection, { ok: true }>["reason"],
  ): PhoneSignerSelection => ({
    ok: true,
    backend,
    signer: backend === "cryptokit" ? cryptoKitSigner(native) : awsLcSigner(native),
    preferSecureEnclave: backend === "cryptokit",
    reason,
  });
  const awsLc = native.awsLc === true;
  if (awsLc && native.backendOverride === "aws-lc") return pick("aws-lc", "override");
  if (major >= CRYPTOKIT_MIN_IOS && native.cryptoKit === true) return pick("cryptokit", "ios26");
  if (awsLc) return pick("aws-lc", major < CRYPTOKIT_MIN_IOS ? "ios<26" : "cryptokit-unavailable");
  return { ok: false, reason: "update-app" };
}

/** The life-long binding a freshly generated key gets. */
export function sigBackendOf(backend: NativeBackend, keyStore: PhoneKeyStore): SigBackend {
  if (backend === "aws-lc") return "aws-lc";
  return keyStore === "secure-enclave" ? "cryptokit-se" : "cryptokit";
}

/** The native backend a stored key's binding signs with. */
export function nativeBackendOf(sigBackend: SigBackend): NativeBackend {
  return sigBackend === "aws-lc" ? "aws-lc" : "cryptokit";
}

export type PhoneSignerLookup = (
  sigBackend: SigBackend,
) =>
  | { readonly ok: true; readonly signer: PhoneSigner }
  | { readonly ok: false; readonly reason: PhoneSignerRefusal };

/**
 * The signer for an EXISTING key (connect): the key's own binding, never the
 * process's current pick, so an iPhone updated 25 → 26 keeps signing its aws-lc
 * key on aws-lc. A phone `selectPhoneSigner` refuses is refused first; a binding
 * whose backend this phone lacks is `update-app`.
 */
export function phoneSignerLookup(input: PhoneSignerInput): PhoneSignerLookup {
  const selection = selectPhoneSigner(input);
  return (sigBackend) => {
    const native = input.native;
    if (!selection.ok || native === null) {
      return { ok: false, reason: selection.ok ? "update-app" : selection.reason };
    }
    if (nativeBackendOf(sigBackend) === "aws-lc") {
      return native.awsLc === true
        ? { ok: true, signer: awsLcSigner(native) }
        : { ok: false, reason: "update-app" };
    }
    return native.cryptoKit === true
      ? { ok: true, signer: cryptoKitSigner(native) }
      : { ok: false, reason: "update-app" };
  };
}

/** The copy of a signer refusal (pairing and connect say the same thing). */
export const SIGNER_REFUSAL_MESSAGES: Record<PhoneSignerRefusal, string> = {
  "update-app": "Update the app — this build can’t sign in to tentacle (post-quantum)",
};

/**
 * The KEM a REFUSED selection wires (defence in depth, never a fallback): every
 * call rejects with the `update-app` copy. Pairing and connect refuse earlier, on
 * the signer, before any dial (KEM refused ⇔ signer refused); this only makes a
 * path that forgot to ask fail loudly instead of reaching a software KEM.
 */
export function unavailableKem(): PqKem {
  const refuse = (): Promise<never> =>
    Promise.reject(new PqError(SIGNER_REFUSAL_MESSAGES["update-app"]));
  return { backend: "none", kemKeygen: refuse, kemEncaps: refuse, kemDecaps: refuse };
}
