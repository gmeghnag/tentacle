/**
 * `daemon --pair-code-file` (docs/feat/review-pairing-code.md): the review
 * computer's one-time code, its window and its wrong-code ceiling, as PURE
 * decisions (AGENTS §7 "logic in pure modules"). No filesystem here — the
 * runner (`review-pairing-run.ts`) reads and writes, this file decides.
 *
 * The shape exists for one reason: Apple's reviewer pairs at a time nobody is
 * at the computer, so the human `[y/N]` cannot be the gate. The gate becomes a
 * one-time code the operator generated, valid for at most 14 days, for at most
 * 3 phones, with a persistent ceiling on wrong guesses (`REVIEW_MAX_WRONG_CODES`)
 * that makes the long window strictly stronger than today's 5-minute one.
 */
import { dirname } from "node:path";
import { normalizePairingCode } from "@tentacle/protocol";

/** The longest window an operator may ask for (owner decision, 2026-12-15). */
export const REVIEW_MAX_DAYS = 14;
/** The most phones one review window may pair. */
export const REVIEW_MAX_DEVICES = 3;
/** `--pair-max`'s default (owner decision). */
export const REVIEW_DEFAULT_DEVICES = 2;
/**
 * Wrong codes the WHOLE review window tolerates, across connections and
 * restarts. Today a 5-minute window has no cross-connection cap: at ~500
 * connections/s that is ~1.5 × 10⁵ guesses for 3 × 10⁻¹⁰. 100 over 50 bits is
 * 8.9 × 10⁻¹⁴, so 14 days is stronger than 5 minutes was.
 */
export const REVIEW_MAX_WRONG_CODES = 100;
/** A code is 10 characters (the app's parser): anything longer is not a code file. */
export const REVIEW_CODE_FILE_MAX_BYTES = 64;
/** The review state, in the daemon's store (the directory whose `.lock` this daemon holds). */
export const REVIEW_STATE_FILENAME = "review-pairing.json";
/** The paste line `pair` hands over through `show`: a FILE, never stdout (the code is in it). */
export const REVIEW_LINE_FILENAME = "review-pairing.line";
/** The state file's own version, independent of the wire's (`DAEMON_STATE_VERSION`'s sibling). */
export const REVIEW_STATE_VERSION = 1;

export type ReviewClosed = "used" | "expired" | "wrong_codes";

export interface ReviewAcceptance {
  readonly id: string;
  readonly name: string;
  readonly at: number;
}

/** `<daemonStoreDir>/review-pairing.json` — the code's digest, never the code. */
export interface ReviewState {
  readonly v: typeof REVIEW_STATE_VERSION;
  readonly codeHash: string;
  readonly createdAt: number;
  readonly until: number;
  readonly max: number;
  readonly accepted: readonly ReviewAcceptance[];
  readonly wrongCodes: number;
  readonly closed?: ReviewClosed;
}

/** What the state file said: absent, readable, or a refusal that leaves the file untouched. */
export type ReviewStateRead =
  | { readonly kind: "absent" }
  | { readonly kind: "ok"; readonly state: ReviewState }
  | { readonly kind: "invalid"; readonly why: "malformed" | "version" };

/** Parse the state file's text. A bad file is reported, never repaired (it is the operator's). */
export function readReviewStateText(text: string): ReviewStateRead {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "invalid", why: "malformed" };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { kind: "invalid", why: "malformed" };
  }
  const record = raw as Record<string, unknown>;
  if (record.v !== REVIEW_STATE_VERSION) {
    return { kind: "invalid", why: "version" };
  }
  if (
    typeof record.codeHash !== "string" ||
    typeof record.createdAt !== "number" ||
    typeof record.until !== "number" ||
    typeof record.max !== "number" ||
    !Number.isInteger(record.max) ||
    typeof record.wrongCodes !== "number" ||
    !Array.isArray(record.accepted) ||
    (record.closed !== undefined &&
      record.closed !== "used" &&
      record.closed !== "expired" &&
      record.closed !== "wrong_codes")
  ) {
    return { kind: "invalid", why: "malformed" };
  }
  const accepted: ReviewAcceptance[] = [];
  for (const entry of record.accepted as unknown[]) {
    if (typeof entry !== "object" || entry === null) {
      return { kind: "invalid", why: "malformed" };
    }
    const a = entry as Record<string, unknown>;
    if (typeof a.id !== "string" || typeof a.name !== "string" || typeof a.at !== "number") {
      return { kind: "invalid", why: "malformed" };
    }
    accepted.push({ id: a.id, name: a.name, at: a.at });
  }
  return {
    kind: "ok",
    state: {
      v: REVIEW_STATE_VERSION,
      codeHash: record.codeHash,
      createdAt: record.createdAt,
      until: record.until,
      max: record.max,
      accepted,
      wrongCodes: record.wrongCodes,
      ...(record.closed !== undefined ? { closed: record.closed as ReviewClosed } : {}),
    },
  };
}

/** The code file's text as a code: trimmed, canonicalised; anything else is malformed. */
export function parseCodeFile(text: string): { ok: true; code: string } | { ok: false } {
  const code = normalizePairingCode(text.trim());
  return code === undefined ? { ok: false } : { ok: true, code };
}

/** What `main` should do with the flags + the state on disk, before `startDaemon`. */
export type ReviewStart =
  /** Open the window; `state` is the (created or re-read) state to write. */
  | { readonly start: "open"; readonly state: ReviewState }
  /** Start the daemon with NO window (N used up, or the budget burnt). */
  | { readonly start: "closed"; readonly reason: ReviewClosed; readonly state: ReviewState }
  /** Refuse to start: the message is the whole answer (exit 1, daemon not started). */
  | { readonly refuse: string };

/**
 * Judge the flags against the state on disk (owner decisions 4 and 5,
 * docs/feat/review-pairing-code.md):
 * - an expired `--pair-until` refuses; N used up or the budget burnt starts
 *   the daemon with no window (the reviewer's paired phone keeps working);
 * - a state made with another code/date/limit refuses, so a restart can never
 *   extend the window or reset N — the operator deletes the file to reset.
 */
export function checkStart(input: {
  readonly codeHash: string;
  /** Epoch ms, or `NaN` when the flag was not an ISO date. */
  readonly until: number;
  readonly max: number;
  readonly now: number;
  readonly state: ReviewStateRead;
  /** Where the state lives: the message names it, so the operator can delete it. */
  readonly statePath: string;
  /** The `--pair-until` text as given, for the refusal (never the code). */
  readonly untilText?: string;
}): ReviewStart {
  const file = input.statePath;
  const days = REVIEW_MAX_DAYS * 24 * 60 * 60 * 1000;
  if (!Number.isFinite(input.until)) {
    return {
      refuse: `--pair-until ${JSON.stringify(input.untilText ?? "")} is not an ISO date (e.g. 2026-12-29T00:00:00Z)`,
    };
  }
  if (!Number.isInteger(input.max) || input.max < 1 || input.max > REVIEW_MAX_DEVICES) {
    return { refuse: `--pair-max must be 1 to ${REVIEW_MAX_DEVICES}` };
  }
  if (input.until <= input.now) {
    return { refuse: "--pair-until is in the past" };
  }
  const state = input.state;
  if (state.kind === "invalid") {
    return {
      refuse:
        state.why === "version"
          ? `the review state in ${dirname(file)} has an unknown version — delete ${file} to start a new review window`
          : `the review state in ${dirname(file)} is malformed — delete ${file} to start a new review window`,
    };
  }
  if (state.kind === "absent") {
    if (input.until - input.now > days) {
      return { refuse: `--pair-until is more than ${REVIEW_MAX_DAYS} days away` };
    }
    return {
      start: "open",
      state: {
        v: REVIEW_STATE_VERSION,
        codeHash: input.codeHash,
        createdAt: input.now,
        until: input.until,
        max: input.max,
        accepted: [],
        wrongCodes: 0,
      },
    };
  }
  const found = state.state;
  if (found.codeHash !== input.codeHash || found.until !== input.until || found.max !== input.max) {
    return {
      refuse: `the review state in ${dirname(file)} was made with another code/date/limit — delete ${file} to start a new review window`,
    };
  }
  if (found.closed !== undefined) {
    return { start: "closed", reason: found.closed, state: found };
  }
  return { start: "open", state: found };
}

export type ReviewReserve =
  | { readonly ok: true; readonly state: ReviewState }
  | { readonly ok: false; readonly reason: "used" | "expired" | "closed" };

/**
 * Take one slot for `claim`. The runner calls this BEFORE the registry write
 * (docs/feat/review-pairing-code.md decision 3): a crash between the two
 * over-counts by one, so an (N+1)th phone can never be paired.
 */
export function reserve(
  state: ReviewState,
  claim: { readonly id: string; readonly name: string },
  now: number,
): ReviewReserve {
  if (state.closed !== undefined) {
    return { ok: false, reason: "closed" };
  }
  if (now >= state.until) {
    return { ok: false, reason: "expired" };
  }
  if (state.accepted.length >= state.max) {
    return { ok: false, reason: "used" };
  }
  const accepted = [...state.accepted, { id: claim.id, name: claim.name, at: now }];
  return {
    ok: true,
    state: {
      ...state,
      accepted,
      // The last slot closes the window: nothing reopens a `used` state.
      ...(accepted.length >= state.max ? { closed: "used" as const } : {}),
    },
  };
}

/** Count one wrong code; the ceiling closes the window for good. */
export function noteWrongCode(state: ReviewState): ReviewState {
  const wrongCodes = state.wrongCodes + 1;
  return {
    ...state,
    wrongCodes,
    ...(wrongCodes >= REVIEW_MAX_WRONG_CODES && state.closed === undefined
      ? { closed: "wrong_codes" as const }
      : {}),
  };
}
