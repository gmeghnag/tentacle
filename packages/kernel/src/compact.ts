/**
 * The compaction core (docs/feat/tentacle-devkit.md S3c-1): the rolling,
 * window-bounded summary of a conversation and the choice of the verbatim
 * tail. Moved from `@tentacle/agent`'s `compact.ts`, which keeps its prompts,
 * its user-facing texts, the carried skills and the rebuilt history; the
 * devkit passes its own neutral prompts and texts. Pure w.r.t. the provider
 * (injected).
 */
import {
  CONTEXT_FLOOR_TOKENS,
  CONTEXT_MARGIN_DIVISOR,
  classifyStop,
  isContextFull,
  planContextBudget,
} from "./context-budget.ts";
import { attachmentLabel } from "./image-labels.ts";
import type { ChatRequest, KernelMessage, ModelProvider, ModelStopReason, Usage } from "./model.ts";
import {
  COUNT_TOKENS_CAP_MS,
  HeuristicTokenCounter,
  type TokenCounter,
  countTokensBounded,
} from "./token-counter.ts";

/** What the tail of the history may take: a fraction of the window (D1). */
export const KEEP_RECENT_DIVISOR = 8;

/** Halvings of a chunk that does not fit, before compaction gives up (D4). */
export const MAX_CHUNK_SPLITS = 3;

/** The summariser's prompts: the caller's (tentacle's, or the devkit's neutral ones). */
export interface SummaryPrompts {
  /** The system prompt of every summary call. */
  readonly system: string;
  /** A one-call summary's instruction. */
  readonly instruction: string;
  /** The opening call of a multi-call summary. */
  readonly first: string;
  /** A continuing call: the briefing so far, then the next part. */
  next(briefing: string): string;
}

/** The texts a failed summary throws with (`CompactError`), in the caller's words. */
export interface SummaryTexts {
  readonly empty: string;
  cut(reason: "length" | "other"): string;
  readonly noFit: string;
  tooSmall(window: number): string;
}

/** The summariser's words: prompts + failure texts. */
export interface SummaryWords {
  readonly prompts: SummaryPrompts;
  readonly texts: SummaryTexts;
}

/**
 * Thrown when compaction cannot produce a usable summary. An empty summary
 * would irreversibly wipe the conversation (the history is replaced by the
 * system prompt + summary), so it is a hard failure that leaves the history
 * untouched instead.
 */
export class CompactError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompactError";
  }
}

/** A carried-over result the summary leaves out (its name, by its message's index). */
export interface SummaryKeep {
  readonly name: string;
  readonly resultIndex: number;
}

/**
 * Render one message as a line of the transcript fed to the summariser. A
 * carried-over skill's result (`kept`: its name, matched by the message's
 * position — call ids may repeat across rounds) is not summarised: the rebuilt
 * history has it in full.
 */
function renderMessage(message: KernelMessage, kept: string | undefined): string {
  if (kept !== undefined) {
    return `TOOL: [skill "${kept}" — its instructions are re-loaded after compaction]`;
  }
  const role = message.role.toUpperCase();
  const calls =
    message.toolCalls && message.toolCalls.length > 0
      ? ` [called: ${message.toolCalls.map((c) => c.name).join(", ")}]`
      : "";
  // Images do NOT survive compaction (owner Q6): the summary learns that one
  // existed, by name, so it can say so — and never claims to have seen it.
  const images = (message.attachments ?? []).map((ref) => ` [image: ${attachmentLabel(ref)}]`);
  return `${role}: ${message.content}${calls}${images.join("")}`;
}

/** `a + b`, with the cached part kept only when either side reports one. */
export function addUsage(a: Usage | undefined, b: Usage | undefined): Usage | undefined {
  if (a === undefined) {
    return b;
  }
  if (b === undefined) {
    return a;
  }
  const cached =
    a.cachedPromptTokens === undefined && b.cachedPromptTokens === undefined
      ? undefined
      : (a.cachedPromptTokens ?? 0) + (b.cachedPromptTokens ?? 0);
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    ...(cached !== undefined ? { cachedPromptTokens: cached } : {}),
  };
}

/**
 * Read a summariser's stream to its end, keeping the text and the provider's
 * stop reason. One reader for both kinds of summary, so they judge a cut reply
 * identically (docs/fix/reask-budget-and-compact-length.md).
 */
export async function collectSummary<R extends ChatRequest>(
  model: ModelProvider<R>,
  request: R,
): Promise<{ text: string; stopReason: ModelStopReason | undefined; usage: Usage | undefined }> {
  let text = "";
  let stopReason: ModelStopReason | undefined;
  let usage: Usage | undefined;
  for await (const event of model.stream(request)) {
    if (event.type === "text") {
      text += event.delta;
    } else if (event.type === "done") {
      stopReason = event.stopReason;
      usage = event.usage;
    }
  }
  return { text: text.trim(), stopReason, usage };
}

/**
 * Why a summary is not usable, or `undefined` when it is. `length` is a reply
 * CUT at the model's output limit and `other` a stream that ended with no stop
 * reason at all — both incomplete data, not a short briefing (the same reading
 * the agent loop takes of a cut reply). `undefined` (a provider that does not
 * say) is accepted: failing every summary on such a provider would be worse
 * than the false negative.
 */
export function cutReason(stopReason: ModelStopReason | undefined): "length" | "other" | undefined {
  return stopReason === "length" || stopReason === "other" ? stopReason : undefined;
}

/** What was cut, in the words the user reads. */
export function cutCause(reason: "length" | "other"): string {
  return reason === "length" ? "the output limit" : "the stream ended without a stop reason";
}

/**
 * A summary part either is usable, or compaction fails with the caller's
 * words. An intermediate brief is judged exactly like the final one: an empty
 * or cut brief would silently drop the parts summarised before it.
 */
function usableSummary(
  text: string,
  stopReason: ModelStopReason | undefined,
  texts: SummaryTexts,
): string {
  const cut = cutReason(stopReason);
  if (cut !== undefined) {
    throw new CompactError(texts.cut(cut));
  }
  if (text.length === 0) {
    throw new CompactError(texts.empty);
  }
  return text;
}

/** What a bounded summary fits into: the window, its output cap and its counter. */
export interface SummaryBounds {
  /** The effective context window, in tokens. */
  readonly window: number;
  /** The model's configured output cap, when it has one. */
  readonly maxOutputTokens?: number | undefined;
  /** Counts with this estimate (default: a conservative 3 chars/token). */
  readonly counter?: TokenCounter | undefined;
}

/** A summary, how many requests produced it, and what the ones that were sent cost. */
export interface SummaryRun {
  readonly summary: string;
  readonly calls: number;
  /** The summed usage of every request that streamed one; absent when none reported any. */
  readonly usage?: Usage | undefined;
}

/** What `summarizeRolling` is given besides the model and the messages. */
export interface SummaryOptions {
  readonly words: SummaryWords;
  readonly signal?: AbortSignal | undefined;
  readonly keep?: readonly SummaryKeep[];
  /** Absent → one request carrying the whole transcript. */
  readonly bounds?: SummaryBounds | undefined;
}

/**
 * The rolling summary: the transcript is planned into chunks that each fit a
 * bounded request, summarised in order, each call continuing the briefing of
 * the one before. Without `bounds` it is one request carrying the whole
 * transcript.
 */
export async function summarizeRolling<R extends ChatRequest>(
  model: ModelProvider<R>,
  messages: readonly KernelMessage[],
  options: SummaryOptions,
): Promise<SummaryRun> {
  const { words, signal, bounds } = options;
  const keepAt = new Map((options.keep ?? []).map((k) => [k.resultIndex, k.name] as const));
  const lines = messages.flatMap((m, i) =>
    m.role === "system" ? [] : [renderMessage(m, keepAt.get(i))],
  );
  if (bounds === undefined) {
    // The unbounded request carries the caller's `signal` too: a cancel must
    // reach the provider, or a hanging summary hangs the compaction.
    const request = {
      ...summaryRequest(words.prompts.system, words.prompts.instruction, lines, undefined),
      ...(signal ? { signal } : {}),
    } as R;
    const { text, stopReason, usage } = await collectSummary(model, request);
    return {
      summary: usableSummary(text, stopReason, words.texts),
      calls: 1,
      ...(usage !== undefined ? { usage } : {}),
    };
  }
  const plan = planSummaryBudget(bounds, words);
  const chunks = planSummaryChunks(lines, plan.chunkTokens, plan.counter);
  // An empty transcript (a system-only history) is still one call.
  const planned = chunks.length === 0 ? [[]] : chunks;
  let briefing: string | null = null;
  let calls = 0;
  let usage: Usage | undefined;
  for (const chunk of planned) {
    const run: ChunkResult = await runSummaryChunk({
      model,
      chunk,
      briefing,
      single: planned.length === 1,
      plan,
      words,
      signal,
    });
    briefing = run.text;
    calls += run.calls;
    usage = addUsage(usage, run.usage);
  }
  return { summary: briefing ?? "", calls, ...(usage !== undefined ? { usage } : {}) };
}

interface SummaryPlan {
  readonly window: number;
  readonly margin: number;
  /** Tokens held for this reply AND for the briefing fed to the next call. */
  readonly reserve: number;
  readonly counter: TokenCounter;
  /** What one chunk may take. */
  readonly chunkTokens: number;
}

/**
 * The budget of one bounded request (docs/feat/context-bounded-compaction.md
 * D2/D4): margin + two reserves + the prompt's fixed overhead come off the
 * window; the planning counter is conservative (code runs nearer 3 chars/token).
 * The overhead counts the CALLER's prompts.
 */
export function planSummaryBudget(bounds: SummaryBounds, words: SummaryWords): SummaryPlan {
  const { window } = bounds;
  const counter = bounds.counter ?? new HeuristicTokenCounter({ charsPerToken: 3 });
  const margin = Math.ceil(window / CONTEXT_MARGIN_DIVISOR);
  const floor = Math.max(CONTEXT_FLOOR_TOKENS, Math.floor(window / KEEP_RECENT_DIVISOR));
  const configured = bounds.maxOutputTokens;
  const reserve = configured !== undefined && configured > 0 ? Math.min(configured, floor) : floor;
  const overhead =
    counter.countMessages([
      { role: "system", content: words.prompts.system },
      { role: "user", content: words.prompts.instruction },
    ]) +
    counter.countText("\n\n<transcript>\n\n</transcript>") +
    100;
  const chunkTokens = window - margin - reserve - reserve - overhead;
  if (chunkTokens < CONTEXT_FLOOR_TOKENS) {
    throw new CompactError(words.texts.tooSmall(window));
  }
  return {
    window,
    margin,
    reserve,
    counter,
    chunkTokens,
  };
}

/** The user message of one summary call: the instruction, then the transcript. */
function summaryRequest(
  system: string,
  instruction: string,
  lines: readonly string[],
  maxTokens: number | undefined,
): ChatRequest {
  return {
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content: `${instruction}\n\n<transcript>\n${lines.join("\n\n")}\n</transcript>`,
      },
    ],
    tools: [],
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  };
}

interface ChunkRun<R extends ChatRequest> {
  readonly model: ModelProvider<R>;
  readonly chunk: readonly string[];
  /** The briefing the previous call left, or `null` for the first part. */
  readonly briefing: string | null;
  /** The plan has ONE chunk: the first call uses the one-call instruction. */
  readonly single: boolean;
  readonly plan: SummaryPlan;
  readonly words: SummaryWords;
  readonly signal?: AbortSignal | undefined;
  /** Halvings left for this chunk (a chunk that does not fit is cut in two). */
  readonly splitsLeft?: number | undefined;
}

interface ChunkResult {
  readonly text: string;
  readonly calls: number;
  /** Every SENT request's usage, the over-full attempts included. */
  readonly usage: Usage | undefined;
}

/**
 * One summary call, bounded: the request is estimated and (when the provider
 * can) counted before it is sent, a request over the room is cut in two, and a
 * `context_full` / server refusal is cut too. Every other outcome is final.
 */
async function runSummaryChunk<R extends ChatRequest>(run: ChunkRun<R>): Promise<ChunkResult> {
  const { plan, signal, words } = run;
  const instruction =
    run.briefing !== null
      ? words.prompts.next(run.briefing)
      : run.single
        ? words.prompts.instruction
        : words.prompts.first;
  const request = {
    ...summaryRequest(words.prompts.system, instruction, run.chunk, plan.reserve),
    ...(signal ? { signal } : {}),
  } as R;
  const fitBound = plan.window - plan.margin - plan.reserve;
  const estimated = plan.counter.countMessages(request.messages);
  const counted = await countTokensBounded(
    run.model,
    { messages: request.messages, tools: [] } as unknown as R,
    signal,
    COUNT_TOKENS_CAP_MS,
  );
  const promptTokens = counted ?? estimated;
  if (promptTokens > fitBound) {
    // Not sent: nothing spent.
    return splitChunk(run, undefined);
  }
  signal?.throwIfAborted();
  const budget = planContextBudget({
    window: plan.window,
    promptTokens,
    // The cap THIS request sent, not the model's configured one: they differ
    // when the floor/window reserves the cap (a model with no declared cap).
    configuredMaxTokens: plan.reserve,
  });
  let outcome: { text: string; stopReason: ModelStopReason | undefined; usage: Usage | undefined };
  try {
    outcome = await collectSummary(run.model, request);
  } catch (error) {
    if (isContextFull(classifyStop({ error, produced: false }))) {
      // A refusal reports no usage: nothing is invented.
      return splitChunk(run, undefined);
    }
    throw error;
  }
  const stop = classifyStop({
    stopReason: outcome.stopReason,
    usage: outcome.usage,
    budget,
    produced: outcome.text.length > 0,
  });
  if (isContextFull(stop)) {
    // Sent and billed: its usage is part of the sum.
    return splitChunk(run, outcome.usage);
  }
  return {
    text: usableSummary(outcome.text, outcome.stopReason, words.texts),
    calls: 1,
    usage: outcome.usage,
  };
}

/** Cut a chunk that did not fit in two and summarise each half, in order. */
async function splitChunk<R extends ChatRequest>(
  run: ChunkRun<R>,
  spent: Usage | undefined,
): Promise<ChunkResult> {
  const splitsLeft = run.splitsLeft ?? MAX_CHUNK_SPLITS;
  const halves = splitsLeft > 0 ? halveChunk(run.chunk) : undefined;
  if (halves === undefined) {
    throw new CompactError(run.words.texts.noFit);
  }
  const first = await runSummaryChunk({
    ...run,
    chunk: halves[0],
    splitsLeft: splitsLeft - 1,
  });
  const second = await runSummaryChunk({
    ...run,
    chunk: halves[1],
    briefing: first.text,
    splitsLeft: splitsLeft - 1,
  });
  // The attempt that did not fit was a request too.
  return {
    text: second.text,
    calls: 1 + first.calls + second.calls,
    usage: addUsage(addUsage(spent, first.usage), second.usage),
  };
}

/** Two halves of a chunk: at a line boundary, else inside its one line. */
function halveChunk(chunk: readonly string[]): [string[], string[]] | undefined {
  if (chunk.length > 1) {
    const at = Math.ceil(chunk.length / 2);
    return [chunk.slice(0, at), chunk.slice(at)];
  }
  const line = chunk[0] ?? "";
  if (line.length < 2) {
    return undefined;
  }
  const at = Math.ceil(line.length / 2);
  return [[line.slice(0, at)], [line.slice(at)]];
}

/**
 * Where the verbatim tail of `messages` starts: the longest suffix that
 *  (a) estimates to at most `floor(window / KEEP_RECENT_DIVISOR)` tokens,
 *  (b) starts on a `user` or `assistant` message and never splits a tool call
 *      from its result,
 *  (c) starts after the last compaction summary (`isSummary`), and
 *  (d) leaves a non-empty head to summarise.
 * `messages.length` when nothing qualifies (an empty tail).
 */
export function recentTailStart<M extends KernelMessage>(
  messages: readonly M[],
  {
    window,
    counter,
    isSummary,
  }: {
    readonly window: number;
    readonly counter?: TokenCounter;
    readonly isSummary?: (message: M) => boolean;
  },
): number {
  const first = messages.findIndex((m) => m.role !== "system");
  if (first < 0) {
    return messages.length;
  }
  const count = counter ?? new HeuristicTokenCounter();
  const budget = Math.floor(window / KEEP_RECENT_DIVISOR);
  const sizes = messages.map((m) => count.countMessages([m]));
  const suffix = new Array<number>(messages.length + 1).fill(0);
  for (let i = messages.length - 1; i >= 0; i--) {
    suffix[i] = (suffix[i + 1] ?? 0) + (sizes[i] ?? 0);
  }
  let lastSummary = -1;
  if (isSummary !== undefined) {
    for (let i = 0; i < messages.length; i++) {
      const message = messages[i];
      if (message !== undefined && isSummary(message)) {
        lastSummary = i;
      }
    }
  }
  // Walking down, `unmatched` holds the tool results in the tail whose call is
  // not in it (yet): a candidate start is pairing-valid iff it is empty. The
  // suffix size only grows downwards, so the first overshoot ends the search;
  // the last valid start is the LONGEST suffix.
  const unmatched = new Set<string>();
  let best = messages.length;
  for (let i = messages.length - 1; i > first; i--) {
    const message = messages[i];
    if (message === undefined) {
      continue;
    }
    if (message.role === "tool" && message.toolCallId !== undefined) {
      unmatched.add(message.toolCallId);
    }
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        unmatched.delete(call.id);
      }
    }
    if ((suffix[i] ?? 0) > budget || i <= lastSummary) {
      break;
    }
    if ((message.role === "user" || message.role === "assistant") && unmatched.size === 0) {
      best = i;
    }
  }
  return best;
}

/**
 * Pack the transcript into summary chunks that each fit `budgetTokens`
 * (docs/feat/context-bounded-compaction.md D4): lines in order, and a line too
 * large for a chunk on its own cut into `[part i of n]` pieces, packed like
 * lines. Chunks are finite by construction.
 */
export function planSummaryChunks(
  lines: readonly string[],
  budgetTokens: number,
  counter: TokenCounter = new HeuristicTokenCounter({ charsPerToken: 3 }),
): string[][] {
  const budget = Math.floor(budgetTokens);
  if (lines.length === 0 || budget < 1) {
    return [];
  }
  const chunks: string[][] = [];
  let current: string[] = [];
  let used = 0;
  // The `\n\n` between lines is charged one token a line.
  const cost = (line: string): number => counter.countText(line) + 1;
  for (const line of lines) {
    const pieces = cost(line) <= budget ? [line] : splitLine(line, budget, counter);
    for (const piece of pieces) {
      const size = cost(piece);
      if (current.length > 0 && used + size > budget) {
        chunks.push(current);
        current = [];
        used = 0;
      }
      current.push(piece);
      used += size;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

/** `line` cut into equal pieces, each prefixed `[part i of n]` and within budget. */
function splitLine(line: string, budget: number, counter: TokenCounter): string[] {
  const start = Math.max(2, Math.ceil((counter.countText(line) + 1) / budget));
  for (let n = start; n <= line.length; n++) {
    const size = Math.ceil(line.length / n);
    const bodies: string[] = [];
    for (let at = 0; at < line.length; at += size) {
      bodies.push(line.slice(at, at + size));
    }
    const parts = bodies.map((body, i) => `[part ${i + 1} of ${bodies.length}]\n${body}`);
    if (parts.every((part) => counter.countText(part) + 1 <= budget)) {
      return parts;
    }
  }
  // Unbounded below the prefix's own cost: the caller's split/refusal path decides.
  return [line];
}
