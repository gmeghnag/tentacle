/**
 * Context compaction: summarise a conversation so the model keeps the thread
 * while shedding token weight. A one-off, tool-free model call turns the
 * transcript into a dense brief; the caller then rebuilds the history as the
 * system prompt + that brief + the skills that were active, each as a `skill`
 * round (docs/feat/skills-compaction.md). Pure w.r.t. the provider (injected).
 */
import type {
  ChatMessage,
  ChatRequest,
  ModelProvider,
  ModelStopReason,
  TokenCounter,
  ToolCall,
  Usage,
} from "@tentacle/core";
import {
  COMPACTION_SUMMARY_HEAD,
  CONTEXT_FLOOR_TOKENS,
  CONTEXT_MARGIN_DIVISOR,
  COUNT_TOKENS_CAP_MS,
  HeuristicTokenCounter,
  attachmentLabel,
  classifyStop,
  compactionOf,
  countTokensBounded,
  isContextFull,
  planContextBudget,
} from "@tentacle/core";

const COMPACT_SYSTEM =
  "You compress a coding-assistant conversation into a dense briefing for the " +
  "assistant to continue from. Preserve: the user's goals and constraints, " +
  "decisions made, key facts, file paths and identifiers, what was done, and " +
  "open tasks / next steps. Drop pleasantries and redundant detail. Write it as " +
  "notes, not prose. Do not add anything that was not in the conversation.";

const COMPACT_INSTRUCTION = "Summarise the following conversation as a briefing to continue from:";

/** The opening call of a multi-call summary. */
const COMPACT_FIRST_INSTRUCTION =
  "Summarise the following conversation (the first part; more follows) as a briefing to continue from:";

/**
 * A continuing call: the briefing so far, then the next part (orchestrator D6,
 * docs/feat/context-bounded-compaction.md).
 */
function compactNextInstruction(briefing: string): string {
  return `Here is the briefing so far:\n\n<briefing>\n${briefing}\n</briefing>\n\nUpdate it with the next part of the conversation. Keep everything in the briefing that still matters; the result replaces it:`;
}

/** What the tail of the history may take: a fraction of the window (D1). */
export const KEEP_RECENT_DIVISOR = 8;

/** Halvings of a chunk that does not fit, before compaction gives up (D4). */
export const MAX_CHUNK_SPLITS = 3;

const EMPTY_SUMMARY_MESSAGE =
  "model returned an empty summary — conversation left intact — retry /compact, or check the model emitted no visible text (a thinking model may have spent its budget on reasoning)";

const NO_FIT_MESSAGE =
  "a part of the conversation does not fit the model's context window even when split — conversation left intact";

const TOO_SMALL_MESSAGE = (window: number): string =>
  `the model's context window (${Math.round(window / 1000)}k) is too small to compact this conversation — conversation left intact`;

/**
 * Render one message as a line of the transcript fed to the summariser. A
 * carried-over skill's result (`kept`: its name, matched by the message's
 * position — call ids may repeat across rounds) is not summarised: the rebuilt
 * history has it in full.
 */
function renderMessage(message: ChatMessage, kept: string | undefined): string {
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

/**
 * Read a summariser's stream to its end, keeping the text and the provider's
 * stop reason. One reader for both kinds of summary, so they judge a cut reply
 * identically (docs/fix/reask-budget-and-compact-length.md).
 */
async function collectSummary(
  model: ModelProvider,
  request: ChatRequest,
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
function cutReason(stopReason: ModelStopReason | undefined): "length" | "other" | undefined {
  return stopReason === "length" || stopReason === "other" ? stopReason : undefined;
}

/** What was cut, in the words the user reads. */
function cutCause(reason: "length" | "other"): string {
  return reason === "length" ? "the output limit" : "the stream ended without a stop reason";
}

/** What a cut-off compaction summary means, in the words the user sees. */
function cutMessage(reason: "length" | "other"): string {
  return `model's summary was cut off (${cutCause(reason)}) — conversation left intact — retry /compact, or raise the model's output limit`;
}

/**
 * A summary part either is usable, or compaction fails with today's words. An
 * intermediate brief is judged exactly like the final one: an empty or cut
 * brief would silently drop the parts summarised before it.
 */
function usableSummary(text: string, stopReason: ModelStopReason | undefined): string {
  const cut = cutReason(stopReason);
  if (cut !== undefined) {
    throw new CompactError(cutMessage(cut));
  }
  if (text.length === 0) {
    throw new CompactError(EMPTY_SUMMARY_MESSAGE);
  }
  return text;
}

/**
 * Produce a compact summary of a conversation using the model (no tools).
 * `keep` lists the skills the rebuilt history carries over (`resultIndex`
 * into `messages`): their bodies are left out of the transcript. `bounds`
 * makes every request fit the window (docs/feat/context-bounded-compaction.md):
 * chunked, rolling, with an output cap. Absent → today's single call.
 */
export async function summarizeConversation(
  model: ModelProvider,
  messages: readonly ChatMessage[],
  signal?: AbortSignal,
  keep: readonly CarriedSkill[] = [],
  bounds?: SummaryBounds,
): Promise<string> {
  return (await summarizeRolling(model, messages, signal, keep, bounds)).summary;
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

/** A summary and how many requests produced it (slice 4 shows the progress). */
export interface SummaryRun {
  readonly summary: string;
  readonly calls: number;
}

/**
 * What a compaction would install, built WITHOUT touching the session
 * (`Agent.prepareCompaction`): `history[summaryIndex]` is the summary message,
 * the only one the caller stamps `compacted`.
 */
export interface CompactionPlan {
  readonly summary: string;
  readonly history: ChatMessage[];
  readonly summaryIndex: number;
  /** Where the verbatim tail of `history` starts (indices into the source). */
  readonly tailStart: number;
  /** How many summariser requests this took. */
  readonly calls: number;
}

/**
 * The rolling summary: the transcript is planned into chunks that each fit a
 * bounded request, summarised in order, each call continuing the briefing of
 * the one before. Without `bounds` it is today's one request carrying the
 * whole transcript.
 */
export async function summarizeRolling(
  model: ModelProvider,
  messages: readonly ChatMessage[],
  signal?: AbortSignal,
  keep: readonly CarriedSkill[] = [],
  bounds?: SummaryBounds,
): Promise<SummaryRun> {
  const keepAt = new Map(keep.map((k) => [k.resultIndex, k.name] as const));
  const lines = messages.flatMap((m, i) =>
    m.role === "system" ? [] : [renderMessage(m, keepAt.get(i))],
  );
  if (bounds === undefined) {
    // The unbounded request carries the caller's `signal` too: a cancel must
    // reach the provider, or a hanging summary hangs `/compact`.
    const request = {
      ...summaryRequest(COMPACT_INSTRUCTION, lines, undefined),
      ...(signal ? { signal } : {}),
    };
    const { text, stopReason } = await collectSummary(model, request);
    return { summary: usableSummary(text, stopReason), calls: 1 };
  }
  const plan = planSummaryBudget(bounds);
  const chunks = planSummaryChunks(lines, plan.chunkTokens, plan.counter);
  // An empty transcript (a system-only history) is still one call, as today.
  const planned = chunks.length === 0 ? [[]] : chunks;
  let briefing: string | null = null;
  let calls = 0;
  for (const chunk of planned) {
    const run = await runSummaryChunk({
      model,
      chunk,
      briefing,
      single: planned.length === 1,
      plan,
      signal,
    });
    briefing = run.text;
    calls += run.calls;
  }
  return { summary: briefing ?? "", calls };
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
 */
function planSummaryBudget(bounds: SummaryBounds): SummaryPlan {
  const { window } = bounds;
  const counter = bounds.counter ?? new HeuristicTokenCounter({ charsPerToken: 3 });
  const margin = Math.ceil(window / CONTEXT_MARGIN_DIVISOR);
  const floor = Math.max(CONTEXT_FLOOR_TOKENS, Math.floor(window / KEEP_RECENT_DIVISOR));
  const configured = bounds.maxOutputTokens;
  const reserve = configured !== undefined && configured > 0 ? Math.min(configured, floor) : floor;
  const overhead =
    counter.countMessages([
      { role: "system", content: COMPACT_SYSTEM },
      { role: "user", content: COMPACT_INSTRUCTION },
    ]) +
    counter.countText("\n\n<transcript>\n\n</transcript>") +
    100;
  const chunkTokens = window - margin - reserve - reserve - overhead;
  if (chunkTokens < CONTEXT_FLOOR_TOKENS) {
    throw new CompactError(TOO_SMALL_MESSAGE(window));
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
  instruction: string,
  lines: readonly string[],
  maxTokens: number | undefined,
): ChatRequest {
  return {
    messages: [
      { role: "system", content: COMPACT_SYSTEM },
      {
        role: "user",
        content: `${instruction}\n\n<transcript>\n${lines.join("\n\n")}\n</transcript>`,
      },
    ],
    tools: [],
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  };
}

interface ChunkRun {
  readonly model: ModelProvider;
  readonly chunk: readonly string[];
  /** The briefing the previous call left, or `null` for the first part. */
  readonly briefing: string | null;
  /** The plan has ONE chunk: the first call uses today's exact instruction. */
  readonly single: boolean;
  readonly plan: SummaryPlan;
  readonly signal?: AbortSignal | undefined;
  /** Halvings left for this chunk (a chunk that does not fit is cut in two). */
  readonly splitsLeft?: number | undefined;
}

/**
 * One summary call, bounded: the request is estimated and (when the provider
 * can) counted before it is sent, a request over the room is cut in two, and a
 * `context_full` / server refusal is cut too. Every other outcome is today's.
 */
async function runSummaryChunk(run: ChunkRun): Promise<{ text: string; calls: number }> {
  const { plan, signal } = run;
  const instruction =
    run.briefing !== null
      ? compactNextInstruction(run.briefing)
      : run.single
        ? COMPACT_INSTRUCTION
        : COMPACT_FIRST_INSTRUCTION;
  const request: ChatRequest = {
    ...summaryRequest(instruction, run.chunk, plan.reserve),
    ...(signal ? { signal } : {}),
  };
  const fitBound = plan.window - plan.margin - plan.reserve;
  const estimated = plan.counter.countMessages(request.messages);
  const counted = await countTokensBounded(
    run.model,
    { messages: request.messages, tools: [] },
    signal,
    COUNT_TOKENS_CAP_MS,
  );
  const promptTokens = counted ?? estimated;
  if (promptTokens > fitBound) {
    return splitChunk(run);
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
      return splitChunk(run);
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
    return splitChunk(run);
  }
  return { text: usableSummary(outcome.text, outcome.stopReason), calls: 1 };
}

/** Cut a chunk that did not fit in two and summarise each half, in order. */
async function splitChunk(run: ChunkRun): Promise<{ text: string; calls: number }> {
  const splitsLeft = run.splitsLeft ?? MAX_CHUNK_SPLITS;
  const halves = splitsLeft > 0 ? halveChunk(run.chunk) : undefined;
  if (halves === undefined) {
    throw new CompactError(NO_FIT_MESSAGE);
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
  return { text: second.text, calls: 1 + first.calls + second.calls };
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

const SUMMARIZE_TEXT_SYSTEM =
  "You condense a tool's output for a coding assistant. Keep the facts that matter " +
  "(results, errors, names, paths, numbers, structure) and drop noise and repetition. " +
  "Be terse; the full output remains available on disk. Do not invent anything.";

/** Summarise a block of tool output using the model (no tools). */
export async function summarizeText(
  model: ModelProvider,
  text: string,
  signal?: AbortSignal,
): Promise<string> {
  const request: ChatRequest = {
    messages: [
      { role: "system", content: SUMMARIZE_TEXT_SYSTEM },
      { role: "user", content: `Summarise this output:\n\n<output>\n${text}\n</output>` },
    ],
    tools: [],
    ...(signal ? { signal } : {}),
  };
  const { text: summary, stopReason } = await collectSummary(model, request);
  // A cut summary is not the output condensed, it is the output's beginning
  // with the rest missing. Throw: the pipeline's own catch renders the honest
  // "summary failed" pointer, and the full output is already spilled to disk.
  const cut = cutReason(stopReason);
  if (cut !== undefined) {
    throw new Error(`model's summary was cut off (${cutCause(cut)})`);
  }
  return summary;
}

export interface CompactResult {
  readonly summary: string;
  readonly before: number;
  readonly after: number;
  /** Context size in tokens before and after (docs/feat/harness-notices.md S1). */
  readonly fromTokens?: number;
  readonly toTokens?: number;
  /** The after was counted by the provider (else an estimate). */
  readonly toExact?: boolean;
}

/**
 * The most skill content (chars) a compaction carries over. Two bodies at the
 * `skill` tool's cap, or about 20 typical skills: past this, compaction would
 * free too little context.
 */
export const MAX_KEPT_SKILL_CHARS = 100_000;

/**
 * Where a carried-over skill's content comes from: `fresh` — `SKILL.md` read
 * again; otherwise the copy from the history, because the read failed
 * (`unreadable`) or the skill is no longer offered — removed, hidden, or
 * skills disabled (`unavailable`, nothing was read).
 */
export type CarriedSkillSource = "fresh" | "unreadable" | "unavailable";

/** An active skill, with the content compaction would carry over. */
export interface CarriedSkill {
  readonly name: string;
  /** The original activation call, reused as is. */
  readonly call: ToolCall;
  readonly content: string;
  readonly source: CarriedSkillSource;
  /** Index of the activation's result message in the compacted history. */
  readonly resultIndex: number;
}

/** What a compaction carries over of the active skills. */
export interface SkillCarryOver {
  /** Re-loaded after the summary, in activation order. */
  readonly kept: readonly CarriedSkill[];
  /** Over the budget: named in the summary, not re-loaded (so loadable again). */
  readonly dropped: readonly string[];
}

const NO_SKILLS: SkillCarryOver = { kept: [], dropped: [] };

/**
 * Split the active skills (activation order) into kept and dropped: keep the
 * most recent ones while their contents fit in `budget`; the first that does
 * not fit, and every older one, is dropped. A skill in `disabled` (hidden
 * for this session, docs/feat/session-capabilities.md) is neither kept nor
 * named as dropped: the rebuilt history must not re-introduce what the user hid.
 */
export function carryOverSkills(
  all: readonly CarriedSkill[],
  budget = MAX_KEPT_SKILL_CHARS,
  disabled: readonly string[] = [],
): SkillCarryOver {
  const skills = disabled.length === 0 ? all : all.filter((s) => !disabled.includes(s.name));
  let used = 0;
  let firstKept = skills.length;
  for (let i = skills.length - 1; i >= 0; i--) {
    const size = skills[i]?.content.length ?? 0;
    if (used + size > budget) {
      break;
    }
    used += size;
    firstKept = i;
  }
  return {
    kept: skills.slice(firstKept),
    dropped: skills.slice(0, firstKept).map((s) => s.name),
  };
}

/**
 * The note closing the summary (or a context reset's restart message) when
 * skills are carried over (or dropped); `before` names the replacement.
 */
export function skillsNote(
  { kept, dropped }: SkillCarryOver,
  before: "compaction" | "the context reset" = "compaction",
): string {
  const list = (names: readonly string[]): string => names.map((n) => `"${n}"`).join(", ");
  const lines: string[] = [];
  if (kept.length > 0) {
    lines.push(
      `The skills active before ${before} are loaded again below; their instructions still apply: ${list(kept.map((k) => k.name))}.`,
    );
    const from = (source: CarriedSkillSource): string[] =>
      kept.filter((k) => k.source === source).map((k) => k.name);
    const unreadable = from("unreadable");
    if (unreadable.length > 0) {
      lines.push(
        `SKILL.md could not be read again for ${list(unreadable)}: the earlier copy is loaded instead.`,
      );
    }
    const unavailable = from("unavailable");
    if (unavailable.length > 0) {
      lines.push(
        `No longer in the Skills list: ${list(unavailable)}. The earlier copy is loaded instead.`,
      );
    }
  }
  if (dropped.length > 0) {
    lines.push(
      `Not loaded again (too much skill content to keep): ${list(dropped)}. Load one again with the skill tool if it is still needed.`,
    );
  }
  return lines.join("\n");
}

/**
 * Background work still running when the history is replaced (a compaction or a
 * context reset), told to the model so it does not forget or relaunch it: shell
 * jobs (read/kill with their tools) and sub-agents (each report arrives later
 * as a [background] note). `""` when nothing runs.
 */
export function stillRunningNote(
  jobs: readonly { readonly id: string; readonly command: string }[],
  agents: readonly { readonly agentId: string; readonly description: string }[],
): string {
  const parts: string[] = [];
  if (jobs.length > 0) {
    parts.push(
      `Background jobs still running (shell_output / shell_kill):\n${jobs
        .map((j) => `- ${j.id}: \`${j.command}\``)
        .join("\n")}`,
    );
  }
  if (agents.length > 0) {
    parts.push(
      `Background sub-agents still running (each report arrives later as a [background] note):\n${agents
        .map((a) => `- ${a.agentId}: ${a.description}`)
        .join("\n")}`,
    );
  }
  return parts.join("\n\n");
}

/**
 * Where the verbatim tail of a compacted history starts
 * (docs/feat/context-bounded-compaction.md D1): the longest suffix that
 *  (a) estimates to at most `floor(window / KEEP_RECENT_DIVISOR)` tokens,
 *  (b) starts on a `user` or `assistant` message and never splits a tool call
 *      from its result,
 *  (c) starts after the last compaction summary, and
 *  (d) leaves a non-empty head to summarise.
 * `messages.length` when nothing qualifies (today's empty tail).
 */
export function recentTailStart(
  messages: readonly ChatMessage[],
  { window, counter }: { readonly window: number; readonly counter?: TokenCounter },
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
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message !== undefined && compactionOf(message) !== null) {
      lastSummary = i;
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

/**
 * Build the post-compaction history: keep the leading system message (if any),
 * then a single user message carrying the summary, then one `skill` round per
 * carried-over skill — the shape the `skill` tool's own activation leaves, so
 * the skill reads as active (dedup) and a later compaction finds it again —
 * then the verbatim tail from `tailStart` (its `contextUsage` stamps dropped:
 * a stale «97 %» would suppress every awareness line until the fill passes it),
 * with `refreshed` giving a tail message's re-read content (a skill activated
 * inside the tail: `/compact` re-reads it, so an edit is picked up).
 * With no skill to carry and no tail, the output is exactly system + summary.
 */
export function compactedHistory(
  messages: readonly ChatMessage[],
  summary: string,
  skills: SkillCarryOver = NO_SKILLS,
  /** `stillRunningNote(...)`: the background work running at the compaction. */
  running = "",
  /** Where the verbatim tail starts (`recentTailStart`); `messages.length` → none. */
  tailStart = messages.length,
  /** Source index in the tail → its fresh content (a re-read skill result). */
  refreshed: ReadonlyMap<number, string> = new Map(),
): ChatMessage[] {
  const next: ChatMessage[] = [];
  const system = messages.find((m) => m.role === "system");
  if (system) {
    next.push(system);
  }
  const note = skillsNote(skills);
  next.push({
    role: "user",
    content: `${COMPACTION_SUMMARY_HEAD}\n\n${summary}${running === "" ? "" : `\n\n${running}`}${note === "" ? "" : `\n\n${note}`}`,
  });
  for (const skill of skills.kept) {
    next.push({ role: "assistant", content: "", toolCalls: [skill.call] });
    next.push({ role: "tool", content: skill.content, toolCallId: skill.call.id });
  }
  for (let i = tailStart; i < messages.length; i++) {
    const message = messages[i];
    if (message === undefined) {
      continue;
    }
    const fresh = refreshed.get(i);
    const base = fresh === undefined ? message : { ...message, content: fresh };
    if (base.contextUsage === undefined) {
      next.push(base);
    } else {
      const { contextUsage, ...rest } = base;
      void contextUsage;
      next.push(rest);
    }
  }
  return next;
}
