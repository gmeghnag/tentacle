/**
 * Context compaction: summarise a conversation so the model keeps the thread
 * while shedding token weight. A one-off, tool-free model call turns the
 * transcript into a dense brief; the caller then rebuilds the history as the
 * system prompt + that brief + the skills that were active, each as a `skill`
 * round (docs/feat/skills-compaction.md). Pure w.r.t. the provider (injected).
 *
 * The summariser itself (the rolling bounded summary, the tail choice) is the
 * kernel's (`@tentacle/kernel/internal/compact`, docs/feat/tentacle-devkit.md
 * S3c-1): this module passes it tentacle's prompts and texts, and keeps the
 * carried skills and the rebuilt history.
 */
import type {
  ChatMessage,
  ChatRequest,
  ModelProvider,
  TokenCounter,
  ToolCall,
} from "@tentacle/core";
import { COMPACTION_SUMMARY_HEAD, compactionOf } from "@tentacle/core";
import {
  type SummaryBounds,
  type SummaryWords,
  collectSummary,
  cutCause,
  cutReason,
  recentTailStart as kernelRecentTailStart,
  summarizeRolling as kernelSummarizeRolling,
} from "@tentacle/kernel/internal/compact";

export {
  CompactError,
  KEEP_RECENT_DIVISOR,
  MAX_CHUNK_SPLITS,
  type SummaryBounds,
  planSummaryChunks,
} from "@tentacle/kernel/internal/compact";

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

const EMPTY_SUMMARY_MESSAGE =
  "model returned an empty summary — conversation left intact — retry /compact, or check the model emitted no visible text (a thinking model may have spent its budget on reasoning)";

const NO_FIT_MESSAGE =
  "a part of the conversation does not fit the model's context window even when split — conversation left intact";

const TOO_SMALL_MESSAGE = (window: number): string =>
  `the model's context window (${Math.round(window / 1000)}k) is too small to compact this conversation — conversation left intact`;

/** What a cut-off compaction summary means, in the words the user sees. */
function cutMessage(reason: "length" | "other"): string {
  return `model's summary was cut off (${cutCause(reason)}) — conversation left intact — retry /compact, or raise the model's output limit`;
}

/** Tentacle's words for the kernel summariser: the prompts and the `/compact` texts. */
const TENTACLE_WORDS: SummaryWords = {
  prompts: {
    system: COMPACT_SYSTEM,
    instruction: COMPACT_INSTRUCTION,
    first: COMPACT_FIRST_INSTRUCTION,
    next: compactNextInstruction,
  },
  texts: {
    empty: EMPTY_SUMMARY_MESSAGE,
    cut: cutMessage,
    noFit: NO_FIT_MESSAGE,
    tooSmall: TOO_SMALL_MESSAGE,
  },
};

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
 * The rolling summary (the kernel's, with tentacle's words): the transcript is
 * planned into chunks that each fit a bounded request, summarised in order,
 * each call continuing the briefing of the one before. Without `bounds` it is
 * today's one request carrying the whole transcript.
 */
export async function summarizeRolling(
  model: ModelProvider,
  messages: readonly ChatMessage[],
  signal?: AbortSignal,
  keep: readonly CarriedSkill[] = [],
  bounds?: SummaryBounds,
): Promise<SummaryRun> {
  const run = await kernelSummarizeRolling(model, messages, {
    words: TENTACLE_WORDS,
    signal,
    keep,
    bounds,
  });
  // Tentacle's result shape: the kernel's usage sum is not part of it.
  return { summary: run.summary, calls: run.calls };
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
 * (docs/feat/context-bounded-compaction.md D1): the kernel's choice, with a
 * compaction summary being a message `compactionOf` recognises.
 */
export function recentTailStart(
  messages: readonly ChatMessage[],
  { window, counter }: { readonly window: number; readonly counter?: TokenCounter },
): number {
  return kernelRecentTailStart(messages, {
    window,
    ...(counter !== undefined ? { counter } : {}),
    isSummary: (message) => compactionOf(message) !== null,
  });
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
