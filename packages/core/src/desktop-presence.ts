/**
 * Whole-PC access (docs/feat/desktop-whole-pc.md): is the person AT this
 * computer (D4), and is their one consent usable right now (D5)? PURE: no I/O
 * and no clock of its own. Everything unknown is «not present» (fail closed), so
 * the action falls back to the per-app grants.
 */

/** Hardware input older than this is nobody at the computer (D4.3). */
export const PRESENCE_IDLE_MS = 15 * 60_000;

/** The consent's minutes (D6): the choices a surface offers, and the default. */
export const WHOLE_PC_MINUTES: readonly number[] = [15, 30, 60, 120];
export const WHOLE_PC_DEFAULT_MINUTES = 30;

/**
 * The whole minutes a surface shows (D7), counted from the frame's RECEIPT on the
 * client's own clock, never the computer's. 0 = over: show nothing.
 */
export function wholePcMinutesLeft(expiresInMs: number, receivedAt: number, now: number): number {
  return Math.max(0, Math.ceil((receivedAt + expiresInMs - now) / 60_000));
}

/**
 * Why a standing consent is paused: the ONE wording every surface uses (D7), the
 * phone's banner with what follows from it, the terminal's bar alone.
 */
export const WHOLE_PC_PAUSED_WHY = {
  idle: "Nobody at the PC",
  remote: "Started elsewhere",
} as const;

/** What is known of the computer for ONE action. An absent fact is an unknown. */
export interface PresenceFacts {
  /** The running turn was started by a client on this computer. */
  readonly local: boolean;
  readonly onConsole?: boolean;
  readonly screenLocked?: boolean;
  /** Since the last HARDWARE input; never the helper's own events. */
  readonly hidIdleMs?: number;
}

export type Presence =
  | { readonly present: true }
  | { readonly present: false; readonly why: "locked" | "remote" | "idle" };

/**
 * Every clause must hold (D4). `locked` is judged first: it ENDS the consent,
 * while the other two only suspend it, so it must never be masked by them.
 */
export function presence(facts: PresenceFacts): Presence {
  if (facts.screenLocked === true) return { present: false, why: "locked" };
  if (!facts.local) return { present: false, why: "remote" };
  const idle = facts.hidIdleMs;
  const recent =
    idle !== undefined && Number.isFinite(idle) && idle >= 0 && idle <= PRESENCE_IDLE_MS;
  if (facts.onConsole !== true || facts.screenLocked !== false || !recent) {
    return { present: false, why: "idle" };
  }
  return { present: true };
}

/** The person's consent: memory only, per session. */
export interface WholePcConsent {
  readonly grantedAt: number;
  readonly expiresAt: number;
}

export type WholePcState =
  | "live"
  | "suspended:idle"
  | "suspended:remote"
  | "ended:expiry"
  | "ended:locked";

/**
 * D5 from the clock and the presence. The other ends (a person's stop, the kill
 * switch, auto-accept off) DELETE the consent, so they have no state here.
 */
export function wholePcState(consent: WholePcConsent, at: Presence, now: number): WholePcState {
  // As a lease: over AT its expiry, and a clock gone backwards never lengthens it.
  if (!(now < consent.expiresAt && now >= consent.grantedAt)) return "ended:expiry";
  if (at.present) return "live";
  return at.why === "locked" ? "ended:locked" : `suspended:${at.why}`;
}
