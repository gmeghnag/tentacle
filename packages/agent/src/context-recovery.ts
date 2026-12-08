/**
 * The context-recovery ladder's decisions, pure (docs/feat/context-recovery-ladder.md):
 * the live room-left instructions and the ladder's next step. No I/O, no clock,
 * no React (AGENTS §7) — the loop reads these and does the effects.
 *
 * Thresholds ride the existing pressure levels (`ContextBudget.level`): `warn`
 * is room ≤ 3 × the floor, `ultimatum` room ≤ 1.5 × the floor, `full` below the
 * floor. Owner decisions (2026-11-28, docs/eval/context-exhaustion.md): they are
 * on ROOM LEFT, never a percentage, so a 32k and a 1M window behave alike.
 */
import type { ContextBudget, ContextRecovery } from "@tentacle/core";

/** `12288` → `12k`, `1701` → `1.7k`: the same shape `describeContextFull` uses. */
function kTokens(n: number): string {
  if (n < 1000) {
    return String(Math.max(0, Math.round(n)));
  }
  const k = Math.round(n / 100) / 10;
  return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1)}k`;
}

/**
 * What the model is told about the room it has left, or `undefined` when there
 * is nothing to say (`ok`, `full`, no plan) or nobody able to act on it
 * (`resetOffered === false`: no `context_reset` in this round's tools — D3).
 * The text is REQUEST-ONLY (a tail user message, never pushed to the history:
 * Q5 says live only, and the cached prefix must not move).
 */
export function pressureInstruction(
  budget: ContextBudget | undefined,
  resetOffered: boolean,
): string | undefined {
  if (budget === undefined || !resetOffered) {
    return undefined;
  }
  const room = kTokens(Math.max(0, budget.room));
  const window = kTokens(budget.window);
  if (budget.level === "warn") {
    return (
      `[context: ~${room} tokens of room left in a ${window} window. Update memory / ` +
      "the plan if needed, then call context_reset with a restart prompt that lets you carry on.]"
    );
  }
  if (budget.level === "ultimatum") {
    return (
      `[context: only ~${room} tokens of room left. Call context_reset now, with your ` +
      "restart prompt — nothing else: no other tool call, no other text.]"
    );
  }
  return undefined;
}

/** What the ladder has already tried in this turn. */
export interface LadderState {
  /** `contextPrune` is configured (its `enabled` and a window): the first step exists. */
  readonly pruneConfigured: boolean;
  readonly pruned: boolean;
  /** `context.autoCompact` (default on). */
  readonly autoCompact: boolean;
  readonly compacted: boolean;
}

/**
 * The ladder's next step: the lossless prune first (only when the user turned
 * `contextPrune` on — Q2 keeps it off by default, so by default this is never
 * taken), then the bounded compaction, else the failure notice.
 */
export function ladderStep(state: LadderState): "prune" | "compact" | "fail" {
  if (state.pruneConfigured && !state.pruned) {
    return "prune";
  }
  if (state.autoCompact && !state.compacted) {
    return "compact";
  }
  return "fail";
}

/**
 * Why the turn is failing, for the notice's last sentence: the compaction ran
 * and did not help, it was attempted and threw, or the user turned it off.
 */
export function ladderRecovery(input: {
  readonly autoCompact: boolean;
  readonly compacted?: { readonly fromTokens: number; readonly toTokens: number };
  readonly failure?: string;
}): ContextRecovery {
  if (input.failure !== undefined) {
    return { kind: "failed", reason: input.failure };
  }
  if (input.compacted !== undefined) {
    return { kind: "compacted", ...input.compacted };
  }
  return { kind: "off" };
}

/**
 * Where the current turn's opener sits in the REPLACED history (a compaction
 * commits in place, `agent.ts`'s `context_reset` shape). The old image
 * projection reads `messages[0, turnFrom)` (docs/feat/image-old-on-demand.md
 * D2), so a stale index would project out — or send — the wrong turn's images.
 *
 * `tailStart` is the compaction's verbatim tail: when the opener is inside it,
 * it keeps its distance from the end; when it was summarised, the turn starts
 * at the tail's first message in the new history (the array ends where it
 * ended: `newLength - (oldLength - tailStart)`), or at the end with no tail.
 */
export function turnFromAfterReplacement(input: {
  readonly oldLength: number;
  readonly newLength: number;
  readonly turnFrom: number;
  readonly tailStart: number;
}): number {
  const kept = Math.max(0, Math.min(input.turnFrom, input.oldLength));
  const tail = Math.max(kept, Math.min(input.tailStart, input.oldLength));
  const moved = input.newLength - (input.oldLength - tail);
  return Math.max(0, Math.min(input.newLength, moved));
}
