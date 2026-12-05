/**
 * Which ML-KEM backend the phone gives the E2E channel (docs/feat/pq-ios-cryptokit.md
 * O1/O2, docs/feat/pq-ios-awslc.md). Pure and React/Expo-free: `App.tsx` calls it
 * ONCE per process with `Platform.OS` / `Platform.Version` and the optional native
 * module, and logs the answer (`backend=… reason=…`).
 *
 * In order: off iOS → noble; a version that does not parse → noble; no module →
 * noble (`module-absent`: aws-lc is statically linked, so that is a broken build,
 * and the e2e gate turns it red — O9); the Debug-only override → aws-lc; iOS ≥ 26
 * with CryptoKit → CryptoKit; else aws-lc; else noble (`module-unavailable`).
 * noble is FIPS 203 and byte-identical on the wire, so every fallback stays
 * post-quantum; P4 removes it.
 *
 * This and the dev timing probe are the phone's only importers of the noble
 * adapter (`pq-noble-guard.test.ts`).
 */
import { nobleKem } from "@tentacle/transport/kem";
import type { Random } from "@tentacle/transport/noise";
import type { PqKem } from "@tentacle/transport/pq-native";
import { type NativePq, awsLcKem, cryptoKitKem } from "./pq-cryptokit.ts";

/** CryptoKit's ML-KEM / ML-DSA exist from iOS 26. */
export const CRYPTOKIT_MIN_IOS = 26;

export type PhoneKemReason =
  | "ios26"
  | "ios<26"
  | "override"
  | "cryptokit-unavailable"
  | "not-ios"
  | "module-absent"
  | "module-unavailable"
  | "bad-version";

export interface PhoneKemSelection {
  readonly kem: PqKem;
  readonly backend: PqKem["backend"];
  readonly reason: PhoneKemReason;
}

export interface PhoneKemInput {
  /** `Platform.OS`. */
  readonly os: string;
  /** `String(Platform.Version)` — on iOS the system version, `"26.0"`, `"18.3.1"`. */
  readonly osVersion: string;
  /** The `TentaclePq` module, or null where it is absent (Android, a build without it). */
  readonly native: NativePq | null;
  readonly random: Random;
}

/** The major of a dotted numeric version; `undefined` for anything else. */
export function osMajor(version: string): number | undefined {
  const match = /^(\d{1,4})(?:\.\d{1,4}){0,3}$/.exec(version.trim());
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

export function selectPhoneKem(input: PhoneKemInput): PhoneKemSelection {
  const pick = (kem: PqKem, reason: PhoneKemReason): PhoneKemSelection => ({
    kem,
    backend: kem.backend,
    reason,
  });
  const noble = (reason: PhoneKemReason) => pick(nobleKem(input.random), reason);
  if (input.os !== "ios") return noble("not-ios");
  const major = osMajor(input.osVersion);
  if (major === undefined) return noble("bad-version");
  const native = input.native;
  if (native === null || native === undefined) return noble("module-absent");
  const awsLc = native.awsLc === true;
  if (awsLc && native.backendOverride === "aws-lc") return pick(awsLcKem(native), "override");
  if (major >= CRYPTOKIT_MIN_IOS && native.cryptoKit === true) {
    return pick(cryptoKitKem(native), "ios26");
  }
  if (awsLc) {
    return pick(awsLcKem(native), major < CRYPTOKIT_MIN_IOS ? "ios<26" : "cryptokit-unavailable");
  }
  return noble("module-unavailable");
}
