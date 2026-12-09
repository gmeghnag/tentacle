/**
 * A model reply that stopped early, and a turn that produced nothing
 * (docs/fix/truncated-reply-silent.md).
 *
 * Two different facts with two different remedies, so two sentences:
 * - a cut reply — now the `turn_notice` kind (docs/feat/context-turn-notice.md),
 *   (`finish_reason: "length"`, `max_tokens`). The text is real work, just
 *   unfinished; the loop re-asks once, and this says so.
 * - `empty_turn` — the model returned nothing at all, repeatedly, and the
 *   loop's bounded nudges ran out. Before this notice the turn ended in
 *   silence and the TUI looked hung.
 *
 * The wording is built here, once, so the TUI and the plain CLI cannot drift:
 * presentation is the components' job, wording is not (AGENTS §7). No React,
 * no I/O — the error type for a cut stream lives here too, beside its wording.
 */

import { type Notice, info, warning } from "./notice.ts";

/** Why a reply was cut, as the wire carries it. */
export type TruncationReason = "length" | "cut";

/** What is known about the cut reply when its notice is written. */
export interface TruncationContext {
  /** Whether any of the reply's text reached the user. */
  readonly answered: boolean;
  /** Whether the loop is re-asking the model once, from where it stopped. */
  readonly retrying: boolean;
  /**
   * The re-ask itself was cut too: this is the SECOND cut of the same turn
   * (docs/feat/harness-notices.md S2.6). One sentence then says both facts
   * (it was asked to continue, and it was cut again), instead of the two
   * near-identical lines the old dedupe forced the caller to print.
   */
  readonly again?: boolean;
}

/** The headline of a reply cut because the connection died (no re-ask follows). */
export const CONNECTION_DROPPED_HEADLINE = "Connection to the model dropped";

/**
 * The one user-facing line for a cut reply. Says what happens NEXT, because a
 * silent partial answer is the bug being fixed. A retry that is running is news
 * (info), not a warning: the fold marks that line `reask` and settles it at the
 * turn's end (docs/feat/notices-wording.md D13).
 */
export function truncationNotice(reason: TruncationReason, context: TruncationContext): Notice {
  if (reason === "cut") {
    // Never `again`: the loop does not re-ask a stream that was cut outright
    // (`agent.ts`, owner Q2a), so claiming a continuation would be a lie.
    return warning(
      CONNECTION_DROPPED_HEADLINE,
      context.answered ? "answer incomplete" : "nothing arrived",
    );
  }
  if (context.again) {
    return context.answered
      ? warning("Reply cut twice at the output limit", "this answer is incomplete")
      : warning("Empty reply", "output limit reached twice");
  }
  if (context.retrying) {
    return info(
      context.answered
        ? "Reply cut · asking it to continue"
        : "Empty reply · asking it to continue",
    );
  }
  return cutReplyNotice(context.answered);
}

/** The warning a cut reply leaves when nothing continues it (any more). */
export function cutReplyNotice(answered: boolean): Notice {
  return answered
    ? warning("Reply cut at the output limit", "this answer is incomplete — ask it to continue")
    : warning("Empty reply", "output limit reached");
}

/** The one user-facing line for a turn that ended with the model saying nothing. */
export function emptyTurnNotice(): Notice {
  return warning("Empty reply", "retry failed");
}

/** What a cut tool call looked like, for the error's message (never the args). */
export interface CutToolCallInfo {
  readonly toolCalls: number;
  readonly argumentBytes: number;
}

/**
 * Thrown by the agent loop when a reply was CUT, so the turn fails loudly
 * instead of presenting partial data as an answer:
 *
 * - `no-stop-reason` — the provider's stream carried NO stop reason, so the
 *   body ended mid-reply (owner Q2a). Text already streamed is kept in the
 *   history; the turn is an error.
 * - `cut-tool-call` — the reply was cut at the output limit WHILE emitting a
 *   tool call, so its arguments may be partial JSON (measured: 17 rounds on
 *   one cut call). The call is never run. Same refusal `AnthropicProvider`
 *   already makes for its own wire (`TRUNCATING_STOP_REASONS`), now both ways.
 *
 * A `length` reply carrying only text is NOT this error: it is real, unfinished
 * work, so the loop keeps the text, shows the notice and re-asks once.
 */
export class ModelStreamCutError extends Error {
  constructor(
    /** Which cut this is. */
    readonly kind: "no-stop-reason" | "cut-tool-call",
    /** Whether text had been streamed (it is kept), for the message. */
    readonly answered: boolean,
    /** For `cut-tool-call`: what was refused. */
    readonly toolCall?: CutToolCallInfo,
  ) {
    super(ModelStreamCutError.message(kind, answered, toolCall));
    this.name = "ModelStreamCutError";
  }

  private static message(
    kind: "no-stop-reason" | "cut-tool-call",
    answered: boolean,
    toolCall: CutToolCallInfo | undefined,
  ): string {
    if (kind === "cut-tool-call" && toolCall) {
      const n = toolCall.toolCalls === 1 ? "a tool call" : `${toolCall.toolCalls} tool calls`;
      return (
        `the reply was cut at the model's output limit while emitting ${n}: ` +
        `${toolCall.argumentBytes} bytes of arguments, possibly partial JSON — the call was not run`
      );
    }
    return answered
      ? "the model's stream was cut before the reply finished (no stop reason) — the answer is incomplete"
      : "the model's stream was cut before it produced a reply (no stop reason)";
  }
}

/**
 * Where a context-full turn was stopped (docs/feat/context-exhaustion-s2.md D4/D5):
 * `preflight` — the request was never sent; `length` — the model stopped for lack
 * of room; `refused` — the server rejected the prompt as too large.
 */
export type ContextFullStage = "preflight" | "length" | "refused";

/** What the server said, at most this long, in a refused turn's message (untrusted). */
const SERVER_MESSAGE_CAP = 300;

const CONTEXT_FULL_REMEDY =
  "Make room with /compact or /clear, or use a model with a larger window";

/**
 * What the recovery ladder did before a context-full turn failed
 * (docs/feat/context-recovery-ladder.md): `off` — automatic compaction is
 * disabled; `compacted` — it ran and the new history still does not fit;
 * `failed` — it was attempted and threw, with its own reason.
 */
export type ContextRecovery =
  | { readonly kind: "off" }
  | { readonly kind: "compacted"; readonly fromTokens: number; readonly toTokens: number }
  | { readonly kind: "failed"; readonly reason: string };

/** The ladder's outcome as the last sentence of a context-full message. */
function recoverySentence(recovery: ContextRecovery): string {
  if (recovery.kind === "off") {
    return "automatic compaction is off (context.autoCompact)";
  }
  if (recovery.kind === "compacted") {
    return `compacted ${kTokens(recovery.fromTokens)} → ${kTokens(recovery.toTokens)} tokens, still does not fit`;
  }
  return `automatic compaction failed: ${recovery.reason}`;
}

/** `113900` → `113.9k`; below 1000 the plain number. */
function kTokens(n: number): string {
  if (n < 1000) {
    return String(Math.max(0, Math.round(n)));
  }
  const k = Math.round(n / 100) / 10;
  return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1)}k`;
}

/** The one user-facing line for a context-full turn (pure, the error's message). */
export function describeContextFull(
  stage: ContextFullStage,
  used: number | undefined,
  window: number | undefined,
  serverMessage?: string,
  /** What the recovery ladder did, when it ran (docs/feat/context-recovery-ladder.md). */
  recovery?: ContextRecovery,
): string {
  const base = describeContextFullBase(stage, used, window, serverMessage);
  return recovery === undefined ? base : `${base} — ${recoverySentence(recovery)}.`;
}

function describeContextFullBase(
  stage: ContextFullStage,
  used: number | undefined,
  window: number | undefined,
  serverMessage?: string,
): string {
  // `undefined` ⇒ no window was known (a soft-default refusal, D3): print no
  // size at all rather than inventing one from a `NaN`.
  const fill =
    window === undefined ? undefined : `${kTokens(used ?? 0)} of ${kTokens(window)} tokens`;
  if (stage === "preflight") {
    return fill === undefined
      ? `the context window is full: the next request does not fit — it was not sent. ${CONTEXT_FULL_REMEDY}`
      : `the context window is full: the next request needs ~${fill} — it was not sent. ${CONTEXT_FULL_REMEDY}`;
  }
  if (stage === "refused") {
    const raw = (serverMessage ?? "").replace(/\s+/g, " ").trim();
    const words = raw.length > SERVER_MESSAGE_CAP ? `${raw.slice(0, SERVER_MESSAGE_CAP)}…` : raw;
    return (
      `the server refused the prompt as larger than its context window${fill === undefined ? "" : ` (~${fill})`}` +
      `${words ? `: ${words}` : ""} — not asking the model to continue. ${CONTEXT_FULL_REMEDY}`
    );
  }
  return (
    `the context window is full${fill === undefined ? "" : ` (${fill})`}: the model stopped for ` +
    `lack of room, not at its output limit — not asking it to continue. ${CONTEXT_FULL_REMEDY}`
  );
}

/**
 * Thrown by the agent loop when the context window is full: the turn fails
 * through the existing failed-turn path, never re-asking the model to continue
 * (docs/feat/context-exhaustion-s2.md D4). Text already streamed is kept.
 */
export class ContextFullError extends Error {
  constructor(
    readonly stage: ContextFullStage,
    /** The prompt (+ output, for `length`) as measured or estimated; `undefined` when no window was known. */
    readonly used: number | undefined,
    /** The effective window the request was planned against; `undefined` when none was known. */
    readonly window: number | undefined,
    /** For `refused`: the server's own words (untrusted; capped in the message). */
    readonly serverMessage?: string,
    /** What the recovery ladder did before this failure (docs/feat/context-recovery-ladder.md). */
    readonly recovery?: ContextRecovery,
  ) {
    super(describeContextFull(stage, used, window, serverMessage, recovery));
    this.name = "ContextFullError";
  }
}
