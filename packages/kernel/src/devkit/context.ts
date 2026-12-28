/**
 * The devkit's context-window hooks over `runLoop` (docs/feat/tentacle-devkit.md
 * S3c-2, revision 1): the request planned against the window (anchored on the
 * last measured prompt, R1), `max_tokens` clamped to the room, a server
 * refusal / a `length` stop at a full window recognised, and — with
 * `compact: "auto"` — ONE compaction per run over the kernel's summariser
 * (`compact.ts`) with neutral words. Without `compact`, a run that cannot fit
 * fails with `ContextWindowFullError` instead of sending.
 *
 * Installed only when the run asked for it (`compact`) or the model declared a
 * `contextWindow`: otherwise `runAgent` passes none of these hooks and its
 * requests are S3's, byte for byte.
 */
import { CompactError, type SummaryWords, recentTailStart, summarizeRolling } from "../compact.ts";
import {
  type ContextBudget,
  classifyStop,
  effectiveWindow,
  isContextFull,
  planContextBudget,
} from "../context-budget.ts";
import {
  type LoopContextStage,
  type LoopHooks,
  type LoopRecovery,
  TRUNCATION_REASK_NOTE,
} from "../loop.ts";
import type { ChatRequest, KernelMessage, ModelProvider, ToolDefinition, Usage } from "../model.ts";
import {
  COUNT_TOKENS_CAP_MS,
  HeuristicTokenCounter,
  type TokenCounter,
  countTokensBounded,
} from "../token-counter.ts";
import { ContextWindowFullError, DevkitUsageError } from "./errors.ts";

/** The first line of a devkit summary: a marker no user writes by accident (R7a). */
export const DEVKIT_SUMMARY_HEAD = "[devkit: summary of the earlier conversation]";

const SUMMARY_SYSTEM =
  "You compress a conversation between a user and an assistant into a dense " +
  "briefing for the assistant to continue from. Preserve: the user's goals and " +
  "constraints, decisions made, key facts, names and identifiers, what was done " +
  "(tool calls and their results), and open tasks / next steps. Drop pleasantries " +
  "and redundant detail. Write it as notes, not prose. Do not add anything that " +
  "was not in the conversation.";

/** The devkit's neutral words for the kernel summariser (design 5, R2c). */
export const DEVKIT_SUMMARY_WORDS: SummaryWords = {
  prompts: {
    system: SUMMARY_SYSTEM,
    instruction: "Summarise the following conversation as a briefing to continue from:",
    first:
      "Summarise the following conversation (the first part; more follows) as a briefing to continue from:",
    next: (briefing) =>
      `Here is the briefing so far:\n\n<briefing>\n${briefing}\n</briefing>\n\nUpdate it with the next part of the conversation. Keep everything in the briefing that still matters; the result replaces it:`,
  },
  texts: {
    empty: "the model returned an empty summary",
    cut: (reason) =>
      reason === "length"
        ? "the summary was cut at the model's output limit"
        : "the summary stream ended without a stop reason",
    noFit: "a part of the conversation does not fit the context window even when split",
    tooSmall: (window) => `the context window (${window} tokens) is too small to compact into`,
  },
};

/** The planning counter: conservative (3 chars/token, the summariser's own ratio). */
const COUNTER: TokenCounter = new HeuristicTokenCounter({ charsPerToken: 3 });

/** The provider's measure of the request that carried `history[0, len)`. */
interface Anchor {
  readonly promptTokens: number;
  readonly len: number;
  readonly ref: KernelMessage;
}

/**
 * The size of the request `history` is about to become: the measured prompt
 * of the anchored prefix plus an estimate of what came after it, or, with no
 * valid anchor, an estimate of everything plus the tool definitions — the
 * algorithm of tentacle's `estimateUsed`, over the messages exactly as the
 * devkit sends them (no `renderForModel`: the devkit adds no context lines).
 */
export function estimatePrompt(
  history: readonly KernelMessage[],
  tools: readonly ToolDefinition[],
  anchor: Anchor | undefined,
  counter: TokenCounter = COUNTER,
): number {
  if (anchor !== undefined && history[anchor.len - 1] === anchor.ref) {
    return anchor.promptTokens + counter.countMessages(history.slice(anchor.len));
  }
  return counter.countMessages(history) + counter.countText(JSON.stringify(tools));
}

/** An event the context hooks add to the loop's stream. */
export interface CompactionEvent {
  readonly type: "compaction";
  readonly before: number;
  readonly after: number;
  readonly usage: Usage;
}

export interface ContextHookInput {
  readonly provider: ModelProvider;
  /** The loop's own history: a compaction rewrites it in place. */
  readonly messages: KernelMessage[];
  /** The round's tools (for the estimate and the rebuild's after-size). */
  readonly tools: readonly ToolDefinition[];
  /** The model's declared window. */
  readonly declared: number | undefined;
  readonly compact: boolean;
  readonly signal: AbortSignal;
}

type ContextHooks = Pick<
  LoopHooks<KernelMessage, CompactionEvent, ChatRequest, LoopRecovery, unknown>,
  | "planRequest"
  | "sizeRequest"
  | "onUsage"
  | "isContextRefused"
  | "isLengthContextFull"
  | "onContextFull"
>;

const ZERO: Usage = { promptTokens: 0, completionTokens: 0 };

/** The hooks a run with a context window installs. */
export function contextHooks(input: ContextHookInput): ContextHooks {
  const { provider, messages, signal } = input;
  let resolved: Promise<number | undefined> | undefined;
  /** The run's window: the declared one, or the server's when smaller (or the only one). */
  const windowOf = (): Promise<number | undefined> => {
    resolved ??= (async () => {
      let server: number | undefined;
      try {
        server = await provider.serverContextWindow?.();
      } catch {
        server = undefined;
      }
      const usable = server !== undefined && Number.isInteger(server) && server > 0;
      if (input.declared !== undefined) {
        return effectiveWindow(input.declared, usable ? server : undefined);
      }
      return usable ? server : undefined;
    })();
    return resolved;
  };
  let anchor: Anchor | undefined;
  /** The latest round's plan: what the `length` classifier and the ladder read. */
  let budget: ContextBudget | undefined;
  let compacted = false;

  const fail = (
    stage: LoopContextStage,
    detail: { readonly used?: number; readonly window?: number; readonly cause?: unknown },
  ): LoopRecovery => ({ kind: "fail", error: new ContextWindowFullError(stage, detail) });

  async function* onContextFull(
    stage: LoopContextStage,
    info: { readonly error?: unknown; readonly usage?: Usage },
  ): AsyncGenerator<CompactionEvent, LoopRecovery> {
    const window = budget?.window ?? (await windowOf());
    const measured = (info.usage?.promptTokens ?? 0) + (info.usage?.completionTokens ?? 0);
    const used =
      stage === "length" && measured > 0 ? measured : (budget?.promptTokens ?? undefined);
    const detail = {
      ...(used !== undefined ? { used } : {}),
      ...(window !== undefined ? { window } : {}),
      ...(info.error !== undefined ? { cause: info.error } : {}),
    };
    // No compaction asked, one already done this run, or no window to bound it.
    if (!input.compact || compacted || window === undefined) {
      return fail(stage, detail);
    }
    compacted = true;
    const tailStart = recentTailStart(messages, {
      window,
      counter: COUNTER,
      isSummary: (m) => m.role === "user" && m.content.startsWith(DEVKIT_SUMMARY_HEAD),
    });
    let run: Awaited<ReturnType<typeof summarizeRolling>>;
    try {
      run = await summarizeRolling(provider, messages.slice(0, tailStart), {
        words: DEVKIT_SUMMARY_WORDS,
        signal,
        bounds: {
          window,
          ...(provider.maxOutputTokens !== undefined
            ? { maxOutputTokens: provider.maxOutputTokens }
            : {}),
          counter: COUNTER,
        },
      });
      signal.throwIfAborted();
    } catch (error) {
      if (signal.aborted) {
        return { kind: "cancelled" };
      }
      if (error instanceof CompactError) {
        return fail(stage, { ...detail, cause: error });
      }
      throw error;
    }
    // The rebuild: the head's system messages verbatim and in order (the
    // `system` option stays at index 0, by identity), the summary, the tail.
    const next: KernelMessage[] = [
      ...messages.slice(0, tailStart).filter((m) => m.role === "system"),
      { role: "user", content: `${DEVKIT_SUMMARY_HEAD}\n\n${run.summary}` },
      ...messages.slice(tailStart),
    ];
    // A `length` exit kept the cut reply's text: ask to continue, as the
    // loop's own re-ask does, so the retry ends on a user turn.
    const last = next.at(-1);
    if (stage === "length" && last?.role === "assistant" && (last.toolCalls ?? []).length === 0) {
      next.push({ role: "user", content: TRUNCATION_REASK_NOTE });
    }
    const before = used ?? estimatePrompt(messages, input.tools, anchor);
    const after = estimatePrompt(next, input.tools, undefined);
    // COMMIT: one synchronous stretch, after every await.
    messages.length = 0;
    messages.push(...next);
    anchor = undefined;
    budget = undefined;
    yield { type: "compaction", before, after, usage: run.usage ?? ZERO };
    return { kind: "retry" };
  }

  return {
    async planRequest(request) {
      const window = await windowOf();
      if (window === undefined) {
        // Only reachable with `compact` and no declared window (a declared one is always known).
        throw new DevkitUsageError(
          'runAgent: compact: "auto" needs a context window: set contextWindow on the model, or use a server that reports one',
        );
      }
      const configuredMaxTokens = provider.maxOutputTokens;
      const plan = (promptTokens: number): ContextBudget =>
        planContextBudget({ window, promptTokens, configuredMaxTokens });
      const estimated = plan(estimatePrompt(request.messages, request.tools ?? [], anchor));
      if (estimated.level !== "full") {
        return estimated;
      }
      // A heuristic over-estimate must not refuse a request that fits: one exact count.
      const exact = await countTokensBounded(provider, request, signal, COUNT_TOKENS_CAP_MS);
      return exact === undefined ? estimated : plan(exact);
    },
    sizeRequest(request, plan, round) {
      const planned = plan as ContextBudget | undefined;
      if (planned === undefined) {
        return { request, full: false };
      }
      if (round === "final" && planned.level === "full") {
        // The final round's own catch ends the turn (as capped).
        throw new ContextWindowFullError("preflight", {
          used: planned.promptTokens,
          window: planned.window,
        });
      }
      if (round !== "final") {
        budget = planned;
      }
      if (planned.level === "full") {
        return { request, full: true };
      }
      return {
        request:
          provider.maxOutputTokens !== undefined
            ? { ...request, maxTokens: planned.maxTokens }
            : request,
        full: false,
      };
    },
    onUsage(usage, _round, sent) {
      const ref = messages[sent - 1];
      // 0 = the provider did not report it: keep estimating.
      if (usage.promptTokens > 0 && ref !== undefined) {
        anchor = { promptTokens: usage.promptTokens, len: sent, ref };
      }
    },
    isContextRefused: (error) =>
      classifyStop({ error, produced: false }) === "server_refused_context",
    isLengthContextFull: (usage, produced) =>
      budget !== undefined &&
      isContextFull(
        classifyStop({
          stopReason: "length",
          usage,
          budget: provider.maxOutputTokens !== undefined ? budget : { ...budget, clamped: false },
          produced,
        }),
      ),
    onContextFull,
  };
}
