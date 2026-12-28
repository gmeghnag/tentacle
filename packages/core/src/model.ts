/**
 * Model provider contract.
 *
 * Concrete adapters each target one wire format and normalise its streaming
 * and tool-calling quirks behind this single interface: the OpenAI-compatible
 * `/v1/chat/completions` endpoint (local llama.cpp / vLLM / cloud) and the
 * native Anthropic Messages API (`/v1/messages`). See ADR-003.
 */
import type {
  ChatRequest as KernelChatRequest,
  KernelMessage,
  ModelProvider as KernelModelProvider,
  ReasoningRecord,
} from "@tentacle/kernel/internal";
import type { AttachmentRef } from "@tentacle/protocol";
import type { DateStamp } from "./current-date.ts";
import type { ScheduledFire } from "./scheduled-fire.ts";
import type { ToolResultSpill } from "./tool.ts";

export type { AttachmentRef };
// The provider contract lives in the kernel (docs/feat/tentacle-devkit.md S1):
// re-exported here under the same names, one definition.
export type {
  AnthropicReasoningBlock,
  AttachmentSource,
  ImageRef,
  JsonSchema,
  KernelMessage,
  ModelStopReason,
  ReasoningBody,
  ReasoningEffort,
  ReasoningRecord,
  Role,
  StreamEvent,
  ToolCall,
  ToolDefinition,
  Usage,
} from "@tentacle/kernel/internal";
export { tokenCount } from "@tentacle/kernel/internal";

export interface ChatMessage extends KernelMessage {
  /**
   * On a `role: "tool"` message whose result was spilled: the spill as data,
   * for display only (provider mappers copy field by field, so the model
   * never sees it; `content` is what it sees).
   */
  readonly spill?: ToolResultSpill;
  /**
   * On a `role: "tool"` message whose tool actually ran: how long the run took
   * (ms, measured agent-side on a monotonic clock; docs/fix/tool-duration.md).
   * Display only, like `spill`: the model never sees it.
   */
  readonly durationMs?: number;
  /**
   * On a `role: "tool"` message of a call the person refused with a reply:
   * the reply (docs/feat/permission-reply.md). Display only, like `spill`:
   * the model sees it inside `content`.
   */
  readonly denialReply?: string;
  /**
   * On a `role: "tool"` message whose result was an error (`ToolResult.isError`):
   * `true`, else absent (docs/fix/mobile-qa-1117.md, bug 2). Display only, like
   * `durationMs`: the model reads the failure in `content`; a reload uses this to
   * draw the step as failed, as the live `tool_result` did.
   */
  readonly isError?: true;
  /**
   * On a `user` or `tool` message that crossed a new step of context fill: how
   * full the context was (docs/feat/context-awareness.md). NOT display-only,
   * unlike `spill`/`durationMs`: the agent loop renders it into `content` as a
   * `[context: …]` line on every request (`renderForModel`), so the model sees
   * it while the stored `content` stays clean. The TUI ignores it.
   */
  readonly contextUsage?: ContextUsage;
  /**
   * On a user message whose turn needed one (docs/fix/prompt-current-date.md):
   * when it was sent, and the LAPTOP's zone to render it in. NOT display-only,
   * like `contextUsage`: the agent loop prepends its `[Fri 2026-11-20 13:42 CET]`
   * line to the model's copy of `content` (`renderForModel`) on every request,
   * so a stamp the model once saw stays byte-identical (the prompt cache) while
   * `content` itself stays clean for every other reader.
   */
  readonly dateStamp?: DateStamp;
  /**
   * On a tentacle-written `user` message: what kind of note it is and what it is
   * about (docs/feat/subagent-ledger-log.md). Display only, like `spill`: the
   * provider mappers copy field by field, so the model sees only `content`. The
   * load derivation keys on it (structural, idempotent), and a resume renders
   * such a message as a notice, not as a row the person typed.
   */
  readonly note?: MessageNote;
  /**
   * On a USER message: image refs to send with it (docs/feat/attachments-core.md).
   * Refs, never bytes: the bytes live behind an `AttachmentSource` on the side
   * trusted to read them, and non-empty when present. A message without refs
   * has no key (never `[]`), so it hashes and serialises as it always did.
   */
  readonly attachments?: readonly AttachmentRef[];
  /**
   * On a USER message: the files attached to it, for the chip
   * (docs/feat/pdf-read.md D4). Display only for the renderers — the text is in
   * `content` as `<file>` blocks; the agent loop adds one "this is data" line to
   * the model's copy (`renderForModel`). Non-empty when present.
   */
  readonly media?: readonly MessageMedia[];
  /**
   * ONLY on the summary `user` message a compaction writes: the context size
   * before and after it (docs/feat/harness-notices.md S1). Display only, like
   * `spill`: the provider mappers copy field by field, so the model never sees
   * it. Rides the critical `message` log entry fail-soft (a malformed value is
   * dropped, the entry still loads), so every replay path draws the separator.
   */
  readonly compacted?: CompactionFact;
  /**
   * ONLY on the user message a fired scheduled wake writes: which wake, its
   * ordinal and the instant it fired (docs/feat/scheduled-fire-row.md). Display
   * only, like `compacted`: the model reads the `[scheduled …]` prefix in
   * `content`, never this. Rides the critical `message` entry fail-soft, so a
   * reload draws the same `Wake 15:54` row as live.
   */
  readonly scheduled?: ScheduledFire;
  /**
   * On an ASSISTANT message whose round streamed reasoning: how long the model
   * thought (ms, agent-side monotonic clock, summed over the round's reasoning
   * runs) — a PLACEHOLDER, never the reasoning text (docs/fix/thought-placeholder.md,
   * owner option 3). Display only, like `scheduled`: the provider mappers copy
   * field by field, so the model never sees it. A reload draws `Thought · 12 s`.
   */
  readonly thought?: ThoughtFact;
  /**
   * On an ASSISTANT message: the model's own reasoning for it, as its provider
   * must get it back (docs/fix/reasoning-echo.md D1). NOT display-only, unlike
   * `thought`: the provider that produced it (`source`) re-sends it on every
   * later request; any other provider skips it. The loop never looks inside.
   * Rides the critical `message` log entry fail-soft (persisted, owner Q1 A).
   */
  readonly reasoning?: ReasoningRecord;
}

/** A round's thinking, as a placeholder: its duration only (docs/fix/thought-placeholder.md). */
export interface ThoughtFact {
  readonly ms: number;
}

/** A compaction's context sizes, in tokens. `toExact` only when the provider counted. */
export interface CompactionFact {
  readonly fromTokens: number;
  readonly toTokens: number;
  readonly toExact?: true;
}

/** One attached file on a user message (the wire's `MessageMediaSchema`; `kind` is a free string). */
export interface MessageMedia {
  readonly kind: string;
  readonly name: string;
  readonly pages?: number;
  readonly chars?: number;
}

/**
 * A tentacle-written note's kind and subject. `kind` is a bounded free string on
 * the wire (an enum would refuse a newer build's kind inside a CRITICAL entry);
 * the known ones are `NOTE_KIND` constants below.
 */
export interface MessageNote {
  readonly kind: string;
  /** The job (`sh-N`) or sub-agent (`sa-N`) it is about. */
  readonly id?: string;
  /** How that job or sub-agent ended: what both frontends draw (job-end.ts). */
  readonly end?: JobEndFacts;
}

/**
 * The facts of one job's or sub-agent's end, as a note stores them
 * (docs/fix/job-end-parity.md). Display only; the model reads `content`.
 */
export interface JobEndFacts {
  /** A shell job's status (`exited`, `killed`). */
  readonly status?: string;
  /** A shell job's exit code; absent when it has none. */
  readonly exitCode?: number;
  /** A sub-agent's stop reason. */
  readonly stopReason?: string;
  readonly name?: string;
  readonly description?: string;
  readonly command?: string;
  /** Why a sub-agent that ended `error` failed (`failureWhy`). */
  readonly why?: string;
  /** A sub-agent a restart found unfinished. */
  readonly lost?: boolean;
}

/** The `note.kind` values this build writes. They are constants, never a schema enum. */
export const NOTE_KIND = {
  /** A shell job exited (agent.ts's flush). */
  backgroundExit: "background_exit",
  /** A finished background sub-agent's report, delivered. */
  subagentReport: "subagent_report",
  /** A running background sub-agent's `agent_notify` text, delivered mid-run. */
  subagentMessage: "subagent_message",
  /** A background sub-agent a restart found unfinished: its work product is gone. */
  subagentLost: "subagent_lost",
  /** What was still running when the chat was cleared (`/clear`'s head note). */
  stillRunning: "still_running",
  /**
   * The USER wrote directly to a background child (`session/subagent_message`,
   * docs/feat/subagent-panel.md): the parent agent is told, and asked for nothing.
   */
  userToSubagent: "user_to_subagent",
  /** A workflow run ended (`wf-N`): the live end note (docs/feat/agent-workflows.md D3). */
  workflowEnd: "workflow_end",
  /** A workflow run a restart found unfinished, closed `stopped: interrupted` at load (D4). */
  workflowInterrupted: "workflow_interrupted",
  /**
   * A live run's step waits for the user, and nobody was attached to see it
   * (docs/feat/workflow-run-awareness.md S6): told once, it never ends the run.
   */
  workflowWait: "workflow_wait",
} as const;

/** How full the model's context was: `used` tokens of a `window` (both tokens). */
export interface ContextUsage {
  readonly used: number;
  readonly window: number;
}

/**
 * The voice-turn profile of one request (docs/feat/voice-conversation.md §4,
 * C3). `off`: reason for no more than this turn's rounds BEFORE its first tool
 * call (a spoken reply is wanted now, not a long think); `keep`: reason as
 * configured. Both are a VOICE turn, which always gets the spoken-style line.
 */
export type VoiceReasoning = "off" | "keep";

/**
 * Tentacle's request: the kernel's, with tentacle's own messages and the two
 * laptop-only local-gate fields (`local-gate.ts`), which no provider reads.
 */
export interface ChatRequest extends KernelChatRequest {
  readonly messages: readonly ChatMessage[];
  /**
   * `"low"`: this request (a session title) gives way to any normal request for
   * the same local server (model-providers S3-B). Set by the laptop only; not
   * on the wire, so a pod cannot raise or lower it on its own say.
   */
  readonly priority?: "low";
  /**
   * Called once when the request gets its turn at a local server's line (right
   * after the wait, before the first byte). Lets a caller start its clock when
   * the work starts, not while it waits. Laptop only; never on the wire.
   */
  readonly onSlot?: () => void;
}

/**
 * A low-priority request was cancelled so a normal one could run, or was aborted
 * before it got its turn. It is NOT a failure: the caller keeps its wish and asks
 * again later (`generateTitle`).
 */
export class ModelYieldError extends Error {
  override readonly name = "ModelYieldError";
  constructor() {
    super("model request gave way to a normal request");
  }
}

/** Tentacle's provider: the kernel's contract over tentacle's `ChatRequest`. */
export type ModelProvider = KernelModelProvider<ChatRequest>;
