/**
 * The permission before the first pairing, on disk
 * (docs/feat/app-privacy-consent.md): `{v:1, allowed:true}` behind the `SecureKV`
 * port, the `photo-settings-store.ts` pattern. One record for this phone, for all
 * computers. Only a yes is ever stored.
 *
 * - **Anything else than exactly that record reads as "ask"**: absent, garbage,
 *   another version, a Keychain error. An unreadable record is never a yes.
 * - **Another version's record is never overwritten** (the repo's
 *   versioned-record rule); the yes then lasts for this run.
 */
import type { SecureKV } from "./computer-store.ts";

/** The Keychain key (one item: this phone's answer). */
export const PAIR_CONSENT_KEY = "tentacle.pair-consent";

/** The record version this build writes AND reads. */
export const PAIR_CONSENT_VERSION = 1;

type Stored = "allowed" | "ask" | "other-version";

function parse(raw: string | null): Stored {
  if (raw === null) {
    return "ask";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "ask";
  }
  if (typeof parsed !== "object" || parsed === null) {
    return "ask";
  }
  const record = parsed as { v?: unknown; allowed?: unknown };
  if (typeof record.v === "number" && record.v !== PAIR_CONSENT_VERSION) {
    return "other-version";
  }
  return record.v === PAIR_CONSENT_VERSION && record.allowed === true ? "allowed" : "ask";
}

export interface PairConsentDeps {
  readonly kv: SecureKV;
  /** The Keychain accessibility class to write with (injected: no native import here). */
  readonly keychainAccessible: number;
}

export interface PairConsent {
  /** Whether this run already knows the yes (the first frame needs no read then). */
  known(): boolean;
  /** Whether pairing is allowed on this phone. Never rejects: a read error asks again. */
  allowed(): Promise<boolean>;
  /** The person tapped Continue. Holds for this run even when it rejects (not stored). */
  allow(): Promise<void>;
}

export function createPairConsent(deps: PairConsentDeps): PairConsent {
  let known = false;
  const stored = async (): Promise<Stored> => {
    try {
      return parse(await deps.kv.get(PAIR_CONSENT_KEY));
    } catch {
      return "ask";
    }
  };
  return {
    known: () => known,
    async allowed() {
      if (!known && (await stored()) === "allowed") {
        known = true;
      }
      return known;
    },
    async allow() {
      known = true;
      if ((await stored()) === "other-version") {
        throw new Error("another version's pairing permission is on this phone, left untouched");
      }
      await deps.kv.set(
        PAIR_CONSENT_KEY,
        JSON.stringify({ v: PAIR_CONSENT_VERSION, allowed: true }),
        { keychainAccessible: deps.keychainAccessible },
      );
    },
  };
}
