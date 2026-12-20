/**
 * The person's input PAUSES desktop control (docs/feat/desktop-person-pause.md
 * D1): the pure rules. React-free and I/O-free — the store
 * (`tools/src/desktop-leases.ts`) owns the state, this module owns every decision
 * about it, so the rules are tested in one place.
 *
 * The helper ALWAYS drops every token on a person's input (today's stop). A
 * "pause" is TS choosing not to revoke the turn's lend, and re-arming only on a
 * person's answer (Riprendi). Only a person resumes; anyone may stop.
 */
import { type LeaseEndReason, type PersonOrigin, isPersonOrigin } from "./desktop-lease.ts";

/** After this long with no answer the pause ends like today's stop (owner Q2). */
export const PAUSE_CAP_MS = 120_000;

/** Pointer gate (decision 7): cumulative |dx|+|dy| in points that trips it. */
export const POINTER_GATE_POINTS = 8;

/** Pointer gate: this long with no move resets the running sum. */
export const POINTER_GATE_IDLE_MS = 500;

/** Which kind of the person's input paused control (the chip/banner text). */
export type DesktopInputKind = "pointer" | "key" | "click" | "scroll" | "gesture";

export const DESKTOP_INPUT_KINDS: readonly DesktopInputKind[] = [
  "pointer",
  "key",
  "click",
  "scroll",
  "gesture",
];

/** A helper's `input` field, validated: anything else is `undefined`. */
export function inputKindOf(raw: unknown): DesktopInputKind | undefined {
  return typeof raw === "string" && (DESKTOP_INPUT_KINDS as readonly string[]).includes(raw)
    ? (raw as DesktopInputKind)
    : undefined;
}

/** Whose token the helper dropped: a held lease, a LENT one-shot, a hard ask's one-shot. */
export type DesktopTokenClass = "lease" | "lent" | "hard" | "unknown";

export interface StopContext {
  /** The helper's probe said `controls.pause: true`. */
  readonly capable: boolean;
  readonly token: DesktopTokenClass;
}

/**
 * The helper stopped a token: does TS pause, or stop as today? Pause ONLY for
 * the person's own input, with a capable helper, on a token TS knows: a held
 * lease, a lent one-shot, or a hard ask's one-shot (feat/desktop-whole-pc P1,
 * the owner 2026-12-19: a key during the step they just allowed pauses it too —
 * decision 10 of person-pause no longer holds). A pause creates no approval: an
 * interrupted op is never retried, and the next one is decided afresh. Every
 * other reason — the kill switch, the menu Stop, lost controls, an unknown
 * reason (fail-closed) — and an unknown token stops.
 */
export function stopDisposition(reason: string | undefined, ctx: StopContext): "pause" | "stop" {
  if (reason !== "user-input") return "stop";
  if (!ctx.capable) return "stop";
  return ctx.token === "unknown" ? "stop" : "pause";
}

/** How a pause was answered or ended. */
export type PauseAnswer = "resume" | "stop" | "timeout" | "kill" | "turn-end";

/** May `by` give this answer? A resume needs a person; a stop is always allowed. */
export function answerAllowed(answer: "resume" | "stop", by: unknown): by is PersonOrigin {
  return answer === "stop" || isPersonOrigin(by);
}

/** The lease end a pause that did NOT resume stands for. */
export function pauseEnd(answer: Exclude<PauseAnswer, "resume">): LeaseEndReason {
  switch (answer) {
    case "stop":
      return "user-input";
    case "timeout":
      return "pause-timeout";
    case "kill":
      return "stop";
    case "turn-end":
      return "turn-end";
  }
}

/** The running state of the pointer gate. */
export interface PointerGate {
  readonly dx: number;
  readonly dy: number;
  readonly lastAt: number | undefined;
}

export const POINTER_GATE_START: PointerGate = { dx: 0, dy: 0, lastAt: undefined };

/**
 * Feed one pointer move. A stamped (tentacle's own) move never counts and
 * leaves the gate as it was. An unstamped one adds to the distance from where the
 * pointer was (there and back is none, so jitter never adds up), after a reset if
 * the last move is older than the idle window. `trips` when the distance reaches
 * the threshold; the caller then stops and starts over from `POINTER_GATE_START`.
 */
export function feedPointerGate(
  gate: PointerGate,
  move: {
    readonly dx: number;
    readonly dy: number;
    readonly at: number;
    readonly stamped: boolean;
  },
): { readonly gate: PointerGate; readonly trips: boolean } {
  if (move.stamped) return { gate, trips: false };
  const fresh = gate.lastAt === undefined || move.at - gate.lastAt > POINTER_GATE_IDLE_MS;
  const dx = (fresh ? 0 : gate.dx) + move.dx;
  const dy = (fresh ? 0 : gate.dy) + move.dy;
  if (Math.hypot(dx, dy) >= POINTER_GATE_POINTS) return { gate: POINTER_GATE_START, trips: true };
  return { gate: { dx, dy, lastAt: move.at }, trips: false };
}

/**
 * The phrase the chip, the banner and the tool text show (the mockup's «hai
 * mosso il mouse»; the product's copy is English).
 */
export function inputPhrase(kind: DesktopInputKind | undefined): string {
  switch (kind) {
    case "pointer":
      return "you moved the mouse";
    case "key":
      return "you pressed a key";
    case "click":
      return "you clicked";
    case "scroll":
      return "you scrolled";
    case "gesture":
      return "you used a gesture";
    default:
      return "you used the computer";
  }
}
