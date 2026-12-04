/**
 * Which ML-KEM backend the phone gives the E2E channel (docs/feat/pq-ios-cryptokit.md
 * O1/O2). Pure and React/Expo-free: `App.tsx` calls it ONCE per process with
 * `Platform.OS` / `Platform.Version` and the optional native module, and logs the
 * answer (`backend=… reason=…`).
 *
 * CryptoKit only when BOTH agree: the OS says iOS ≥ 26 AND the module says
 * `cryptoKit === true` (its own `#available` check). Every other case is noble —
 * the current FIPS 203 backend, byte-identical on the wire — so a packaging bug
 * (module missing, inconsistent build) degrades to the working path, never to an
 * outage and never below ML-KEM (O2). P3 replaces the `<26` branch with aws-lc.
 *
 * This and the dev timing probe are the phone's only importers of the noble
 * adapter (`pq-noble-guard.test.ts`).
 */
import { nobleKem } from "@tentacle/transport/kem";
import type { Random } from "@tentacle/transport/noise";
import type { PqKem } from "@tentacle/transport/pq-native";
import { type NativePq, cryptoKitKem } from "./pq-cryptokit.ts";

/** CryptoKit's ML-KEM / ML-DSA exist from iOS 26. */
export const CRYPTOKIT_MIN_IOS = 26;

export type PhoneKemReason =
  | "ios26"
  | "ios<26"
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
  const noble = (reason: PhoneKemReason): PhoneKemSelection => {
    const kem = nobleKem(input.random);
    return { kem, backend: kem.backend, reason };
  };
  if (input.os !== "ios") return noble("not-ios");
  const major = osMajor(input.osVersion);
  if (major === undefined) return noble("bad-version");
  if (major < CRYPTOKIT_MIN_IOS) return noble("ios<26");
  if (input.native === null || input.native === undefined) return noble("module-absent");
  if (input.native.cryptoKit !== true) return noble("module-unavailable");
  const kem = cryptoKitKem(input.native);
  return { kem, backend: kem.backend, reason: "ios26" };
}
