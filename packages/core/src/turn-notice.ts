/**
 * ONE typed fact behind every "the reply was cut / the context was trimmed"
 * notice, and the ONE place its words are written
 * (docs/eval/context-exhaustion.md slice 5, docs/feat/context-turn-notice.md).
 *
 * The wire carries the FACT (cause, action, outcome, and the two token figures
 * when a ladder step produced them); each frontend renders it through
 * `describeNotice`, so the TUI, the phone, the plain CLI and the `-p` log
 * cannot drift (AGENTS §7: logic in a pure module, components only render).
 */

import { formatTokens } from "./format.ts";
import { type Notice, info, noticePlainText, warning } from "./notice.ts";
import { truncationNotice } from "./truncation.ts";

/** Why a turn needed a notice. Closed on purpose: a new member is a wire break. */
export type NoticeCause = "output_limit" | "stream_cut" | "context_full";

/** What the loop DID about it. `none`: nothing could be done. */
export type NoticeAction = "continue" | "pruned" | "compacted" | "none";

/** What happens NEXT: it is retrying, or the turn fails. */
export type NoticeOutcome = "retrying" | "failed";

/**
 * The fact, flat on both the agent event and the wire (`turn_notice`).
 *
 * `before`/`after` are token counts; they are set only by a ladder step that
 * measured both (`context_full`), and are absent otherwise — never a guessed
 * `0`, which would read as "nothing was trimmed".
 */
export interface TurnNotice {
  readonly cause: NoticeCause;
  readonly action: NoticeAction;
  readonly outcome: NoticeOutcome;
  /** Tokens before the step (context_full only). */
  readonly before?: number;
  /** Tokens after the step (context_full only). */
  readonly after?: number;
}

/** What is known about the turn when its notice is written. */
export interface NoticeContext {
  /** Whether any of the reply's text reached the user. */
  readonly answered: boolean;
  /**
   * The re-ask itself was cut too: this is the SECOND cut of the same turn
   * (docs/feat/harness-notices.md S2.6).
   */
  readonly again?: boolean;
}

/** The row an event draws, plus its plain one-line form (the CLI trace / `-p` log). */
export interface DescribedNotice {
  readonly short: Notice;
  readonly full: string;
}

/** `118000 → 92000` → `118k → 92k tokens`; absent when either figure is missing. */
function figures(n: TurnNotice): string | undefined {
  return n.before === undefined || n.after === undefined
    ? undefined
    : `${formatTokens(n.before)} → ${formatTokens(n.after)} tokens`;
}

/**
 * The `context_full` rows. Only a step the ladder actually took (`pruned` /
 * `compacted`, retrying) names itself and its figures; every other combo — the
 * failure, which the failed-turn error already words, and an incoherent pair —
 * falls back to the cause's generic sentence.
 */
function contextFullShort(n: TurnNotice): Notice {
  if (n.outcome === "retrying" && (n.action === "pruned" || n.action === "compacted")) {
    const f = figures(n);
    const headline = n.action === "pruned" ? "Context trimmed" : "Context compacted";
    return info(f === undefined ? headline : `${headline} · ${f}`);
  }
  return warning("Context full", "couldn't make room");
}

/**
 * The one description of a turn notice. TOTAL over cause × action × outcome:
 * an incoherent combo yields its cause's generic sentence, never `undefined`.
 *
 * For `output_limit`/`stream_cut` the row is EXACTLY today's
 * `truncationNotice`, so every existing wording test stays green (the parity
 * guard); `stream_cut` maps to that module's `cut`, `retrying` is
 * `outcome === "retrying"`.
 */
export function describeNotice(n: TurnNotice, ctx: NoticeContext): DescribedNotice {
  const reason =
    n.cause === "stream_cut" ? "cut" : n.cause === "output_limit" ? "length" : undefined;
  const short =
    reason === undefined
      ? contextFullShort(n)
      : truncationNotice(reason, {
          answered: ctx.answered,
          retrying: n.outcome === "retrying",
          ...(ctx.again === true ? { again: true } : {}),
        });
  return { short, full: noticePlainText(short) };
}

/**
 * The row a frontend appends — `short`, except an in-turn auto-compaction,
 * whose `context_reset` barrier already draws the compaction separator with the
 * same figures. Drawing both would repeat them.
 */
export function noticeRow(n: TurnNotice, ctx: NoticeContext): Notice | null {
  if (n.cause === "context_full" && n.action === "compacted" && n.outcome === "retrying") {
    return null;
  }
  return describeNotice(n, ctx).short;
}
