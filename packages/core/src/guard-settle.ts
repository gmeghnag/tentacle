/**
 * One guarded ask, settled (docs/feat/decision-guard.md D1, D2, R5.1): the
 * shared, pure-async step every laptop decider runs when `autoVerdict` said
 * `"guard"` — the TUI requester, the TUI's switch flip, the detached relay.
 *
 * D2: the switch is re-read AFTER the guard answers, and the live value wins —
 * `off` asks the person, `on` is plain auto-accept's quick allow, `guarded`
 * takes the verdict — and an ask that went away during the await settles
 * nothing. Every error path is the person's (fail-closed).
 */
import type { GuardVerdictBody } from "@tentacle/protocol";
import { ACTION_LIMITS, hasOmittedMarker } from "./guard-action.ts";
import { type GuardRequest, shapeAction, shapedGuardQuestion } from "./guard-input.ts";
import { type DecisionQuestion, type Guard, type GuardResult, guardBlock } from "./guard.ts";
import type { AutoAcceptMode, PermissionRequest } from "./permission.ts";

/** The status words when a `guarded` decider holds no guard (D10). */
export const GUARD_UNAVAILABLE = "guardrail unavailable";

export type GuardSettled =
  /** The quick allow: the guard let it through, or the switch is plain `on` now. */
  | { readonly outcome: "allow"; readonly result?: GuardResult }
  /** The person's ask; `reason` is the one line shown with it, when there is one. */
  | { readonly outcome: "person"; readonly result?: GuardResult; readonly reason?: string }
  /** The ask was cancelled or answered elsewhere during the await: nothing to do. */
  | { readonly outcome: "gone"; readonly result?: GuardResult };

export interface SettleGuardedArgs {
  /** The decider's guard now; `undefined` → the person, «guardrail unavailable». */
  readonly guard: Guard | undefined;
  /** The question; `undefined` → a block the decider computed (`too-large`). */
  readonly question: DecisionQuestion | undefined;
  readonly signal?: AbortSignal;
  /** The LIVE switch, read after the await (D2). */
  readonly live: () => AutoAcceptMode;
  /** Is the ask still the one waiting (shown, pending)? Absent → the signal decides. */
  readonly present?: () => boolean;
}

export async function settleGuarded(args: SettleGuardedArgs): Promise<GuardSettled> {
  if (args.guard === undefined) {
    return { outcome: "person", reason: GUARD_UNAVAILABLE };
  }
  const result =
    args.question === undefined
      ? guardBlock("too-large")
      : await args.guard.check(args.question, args.signal);
  if (args.signal?.aborted === true || args.present?.() === false) {
    return { outcome: "gone", result };
  }
  const mode = args.live();
  if (mode === "on") return { outcome: "allow", result };
  if (mode === "off") return { outcome: "person", result };
  return result.verdict === "allow"
    ? { outcome: "allow", result }
    : { outcome: "person", result, reason: result.reason };
}

/**
 * The guard's question for an ask of the broker: its kind, tool and the WHOLE
 * action (docs/fix/guard-sees-full-action.md D3, D5) — `guardArgs` when the
 * ask was rebuilt off the wire (the laptop: `input` stays `{}` for every rule),
 * else its `input` — and the ask's own title. The `detail` repeats the command
 * or path, so it is shown only when there are no arguments (an older daemon, a
 * kinded ask: a `browser_action`'s reasons). NEVER a partial view (code review
 * round 1, F1): arguments that had to be cut or cannot be read, or a detail
 * over the command limit → `undefined` → the caller blocks `too-large` and the
 * person answers, as the desktop's `whole: true` does.
 */
export function askGuardQuestion(
  req: PermissionRequest,
  requests: readonly GuardRequest[],
): DecisionQuestion | undefined {
  const shaped = shapeAction(req.tool, req.guardArgs ?? req.input);
  if (shaped.truncated) return undefined;
  const empty =
    shaped.value === null ||
    typeof shaped.value !== "object" ||
    Object.keys(shaped.value as object).length === 0;
  const detail = empty && req.detail !== undefined && req.detail !== "" ? req.detail : undefined;
  if (
    detail !== undefined &&
    (detail.length > ACTION_LIMITS.commandChars || hasOmittedMarker(detail))
  ) {
    return undefined;
  }
  return shapedGuardQuestion(requests, {
    kind: req.kind ?? "tool",
    tool: req.tool,
    args: shaped.value,
    facts: {
      title: req.title.slice(0, 512),
      ...(detail !== undefined ? { detail } : {}),
    },
  });
}

/** The `guard` log entry's body for one verdict (R5.1), tied to the call it decided. */
export type GuardEntryBody = GuardVerdictBody;

export function guardEntryOf(
  action: { readonly kind: string; readonly tool: string },
  at: { readonly turnId?: string; readonly callId?: string },
  result: GuardResult,
): GuardEntryBody {
  return {
    ...(at.turnId !== undefined && at.turnId !== "" ? { turnId: at.turnId.slice(0, 256) } : {}),
    ...(at.callId !== undefined && at.callId !== "" ? { callId: at.callId.slice(0, 256) } : {}),
    kind: (action.kind === "" ? "tool" : action.kind).slice(0, 64),
    tool: (action.tool === "" ? "?" : action.tool).slice(0, 256),
    verdict: result.verdict,
    cause: result.cause,
    ...(result.pAllow !== undefined ? { pAllow: result.pAllow } : {}),
    latencyMs: Math.max(0, Math.round(result.latencyMs)),
    ...(result.endpoint !== undefined ? { endpoint: result.endpoint } : {}),
  };
}
