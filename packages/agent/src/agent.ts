import { randomUUID } from "node:crypto";
import { DEFAULT_MAX_ITERATIONS, type SkillInfo } from "@tentacle/config";
/**
 * The agent loop.
 *
 * One turn drives model/tool rounds until the model stops calling tools
 * (`end_turn`), the caller aborts (`cancelled`), or a safety cap is hit
 * (`max_iterations`):
 *
 *   model.stream → collect text + tool calls
 *     → append the assistant message
 *     → if no tool calls: done
 *     → else run each tool, append its result as a `tool` message, loop
 *
 * `runMessages` operates on a caller-owned (mutable) message list, so a `Session`
 * can keep multi-turn history simply by reusing the same array. The loop is
 * transport-agnostic: it emits `AgentEvent`s a CLI, daemon or test can consume.
 */
import {
  type AgentJobExit,
  type AgentJobs,
  type AgentNotify,
  type ArtifactSink,
  type AttachmentRef,
  type AttachmentSource,
  type BackgroundJob,
  COUNT_TOKENS_CAP_MS,
  type ChatMessage,
  type ChatRequest,
  type ContextBudget,
  ContextFullError,
  type ContextFullStage,
  type ContextRecovery,
  type ContextUsage,
  type ExecutionEnvironment,
  HeuristicTokenCounter,
  IMAGE_VIEW_TOOL_NAME,
  type JobController,
  type MessageMedia,
  type ModelProvider,
  type ModelStopReason,
  ModelStreamCutError,
  NOTE_KIND,
  PROJECT_PATHS,
  type PermissionRequester,
  type ReasoningRecord,
  type SteerWake,
  type TokenCounter,
  type Tool,
  type ToolCall,
  ToolCallLeakError,
  type ToolContext,
  type ToolDefinition,
  type ToolImageStore,
  type ToolProgressEvent,
  type ToolResult,
  type TraceSink,
  type TurnNotice,
  type Usage,
  type VoiceReasoning,
  type VoiceTurn,
  allowAll,
  answerOutstandingCalls,
  boundJobEnd,
  browserSwitchesOf,
  checkAttachmentRefs,
  classifyStop,
  countTokensBounded,
  effectiveWindow,
  failureWhy,
  isContextFull,
  planContextBudget,
  subagentReportNote,
  timeSpan,
  voiceReasoning,
  withSpokenLine,
} from "@tentacle/core";
import {
  CONTEXT_RESET_TOOL_NAME,
  SKILL_TOOL_NAME,
  type SkillActivator,
  ToolRegistry,
  skillActivations,
  skillContentName,
  userSkillCall,
} from "@tentacle/tools";
import {
  type BuiltinToolEntry,
  NO_CAPABILITIES,
  type SessionCapabilities,
  builtinToolList,
  isHidden,
  isSkillHidden,
  isToolDisabled,
  projectSystem,
  projectTools,
} from "./capabilities.ts";
import {
  type CarriedSkill,
  type CompactionPlan,
  carryOverSkills,
  compactedHistory,
  recentTailStart,
  stillRunningNote,
  summarizeConversation,
  summarizeRolling,
} from "./compact.ts";
import {
  type ContextAnchor,
  estimateUsed,
  lastEmitted,
  modelView,
  renderForModel,
  shouldEmit,
  withStatusLine,
} from "./context-awareness.ts";
import {
  ladderRecovery,
  ladderStep,
  pressureInstruction,
  turnFromAfterReplacement,
} from "./context-recovery.ts";
import {
  contextResetHistory,
  offeredSkillNames,
  resetPromptOf,
  resetRefusal,
  skillSetDelta,
} from "./context-reset.ts";
import {
  type PromptEnvironment,
  renderEnvironmentBlock,
  withEnvironment,
} from "./environment-prompt.ts";
import { EventQueue } from "./event-queue.ts";
import { type AskHooksTrust, type HookRunner, hookNote } from "./hooks.ts";
import { ModelRoundTrace } from "./model-trace.ts";
import { projectOldImages } from "./old-images.ts";
import { type GateOutcome, PermissionGate } from "./permission-gate.ts";
import {
  type PruneEntry,
  type PruneSet,
  applyPrune,
  estimateGain,
  pruneCandidates,
} from "./prune.ts";
import { type ResultTransform, applyResultTransforms } from "./result-pipeline.ts";
import { suspendedCalls } from "./resume.ts";
import {
  type CallState,
  type ExecutionMode,
  classOf,
  dependencies,
  nextRunnable,
  planRound,
  spawnDependencies,
  spawnKindOf,
} from "./round-plan.ts";
import { createSavedImages, saveImages, withSavedImageLines } from "./saved-images.ts";
import type { SessionGrants } from "./session-grants.ts";
import { EMPTY_SKILL_LISTING, type SkillListing, userRescanListing } from "./session-skills.ts";
import { ThinkingClock } from "./thinking-clock.ts";
import { renderToolGroupsHint } from "./tool-groups-hint.ts";
import type { ToolOutputSink } from "./tool-output.ts";

export type AgentStopReason = "end_turn" | "cancelled" | "max_iterations" | "max_token_budget";

/**
 * `runMessages` was asked to resume before a tool call the history is not
 * suspended on (`suspendedCalls`). Thrown before anything is yielded, pushed or
 * run: resuming a call that may have been RUNNING would repeat its effects.
 */
export class ResumeShapeError extends Error {
  constructor(readonly toolCallId: string) {
    super(`cannot resume: the history is not suspended before tool call ${toolCallId}`);
    this.name = "ResumeShapeError";
  }
}

/**
 * The user asked for a skill this agent cannot activate for them (unknown, not
 * user-invocable, skills disabled), or for one with nothing to say. Thrown
 * before anything is pushed or yielded.
 */
export class UnknownSkillError extends Error {
  constructor(readonly skill: string) {
    super(`unknown skill "${skill}": not invocable here`);
    this.name = "UnknownSkillError";
  }
}

export interface RunOptions {
  /**
   * Continue a turn suspended before this tool call (a daemon restart): run it
   * and the rest of its round — each through the permission gate again — then
   * the loop as usual. Explicit, never inferred from the history: only the
   * caller's record knows the call never started.
   */
  readonly resumeFrom?: string;
  /**
   * The turn's steer queue (`Session`'s, docs/feat/steer-wakes-wait.md): put
   * into every tool's context so a blocking `shell_output{wait_s}` returns as
   * soon as the user writes. Absent outside a `Session`.
   */
  readonly steer?: SteerWake;
  /**
   * The user activates this skill (`/name`): before the model's first round,
   * the loop writes a `skill` round — the call, then its result — exactly as
   * if the model had called the tool, so dedup, compaction and replay treat
   * both alike (docs/feat/skills-slash.md). The caller checked
   * `canActivateForUser`; not combinable with `resumeFrom`.
   */
  readonly skill?: string;
  /**
   * Asks the client with a human behind this turn whether to run the
   * project's hooks (docs/feat/hooks-project-trust.md); beats the agent's own
   * `askHooksTrust`. Asked once per session, before a fresh turn's hooks.
   */
  readonly askHooksTrust?: AskHooksTrust;
  /**
   * The first history index this turn added (the caller's push of the user
   * prompt): only a message at or past it may carry a context line — never one
   * an earlier request already sent (docs/feat/context-awareness.md). Absent →
   * the history's length at entry (nothing of the caller's is new).
   */
  readonly newFrom?: number;
  /**
   * The turn starts with a new user message (a `send` with text): the
   * per-message count of context resets restarts. Absent → a continuation or
   * a resume, which keep it.
   */
  readonly userMessage?: boolean;
  /**
   * Make a group's start durable before it runs (R2,
   * docs/feat/round-groups-persistence.md). Contract for the round executor:
   * awaited after a group of MORE THAN ONE call is authorized (one at a time,
   * in call order) and before any of its calls runs, with `ids` = the calls
   * that will run (authorized, not cancelled); never for a call alone. Then
   * the abort is checked again: aborted → those calls are answered cancelled
   * and never start. Resolves whether the set landed (`false`: a failed write,
   * or an abort released the wait) — on `false` the executor runs the group
   * one call at a time, a commit after each (`runGroup`). Absent → nothing to
   * persist. Called only when `toolExecution` groups calls.
   */
  readonly beforeRun?: BeforeRun;
  /**
   * A call of the resumed round (`resumeFrom`) is about to run: awaited
   * before the resumed round's first start of each group — for a call alone
   * after its allow, for a group once between its phases, BEFORE `beforeRun`
   * (docs/feat/parallel-tools.md) — then the abort is checked again (aborted
   * → answered cancelled, never started). The daemon makes "this call may
   * have started" durable here when no ask did
   * (docs/fix/resumed-call-pending.md). Never for a later round. Absent →
   * nothing to persist.
   */
  readonly beforeResumedCall?: BeforeResumedCall;
  /**
   * This turn came from voice mode (docs/feat/voice-conversation.md §4, C3):
   * `off` reasons for no more than the rounds before the turn's first tool
   * call. Present at all ⇒ every round also carries the transient spoken-style
   * system line — on the REQUEST only, never in the history (F10).
   */
  readonly voice?: VoiceTurn;
  /**
   * The voice profile in force, CONSUMED per round (synchronous, never awaited):
   * a voice steer accepted mid-turn lands here, so the rounds after it carry
   * its own `reasoning`, and `restarted` reopens the reasoning-off window at
   * that round (§4: "an enqueued voice steer marks the rest of its turn as a
   * voice turn"). `undefined` → the turn's own `voice` alone applies. The
   * caller owns the queue, so the caller owns the mark (`Session.takeVoice`).
   */
  readonly voiceMark?: () => VoiceMark | undefined;
  /**
   * A live status line (the session's workflow run,
   * docs/feat/workflow-run-awareness.md), read SYNCHRONOUSLY once per request
   * built and appended at the request's tail (`withStatusLine`) — never in the
   * history. Only `Session` passes it, so a sub-agent (its own `Agent`) never
   * sees it. `undefined` result → no line.
   */
  readonly statusLine?: () => string | undefined;
}

/** What a voice turn asks of one round: see `@tentacle/core`'s `voiceReasoning`. */
export interface VoiceMark {
  readonly reasoning: "off" | "keep";
  /** A voice steer landed since the last round: the reasoning-off window reopens here. */
  readonly restarted: boolean;
}

/** `RunOptions.beforeRun`: resolves whether the group's in-flight set is durable. */
export type BeforeRun = (ids: readonly string[], signal: AbortSignal) => Promise<boolean>;

/** `RunOptions.beforeResumedCall`: resolves once it is safe to start the call (never rejects). */
export type BeforeResumedCall = (signal: AbortSignal) => Promise<void>;

/** The context-line estimate's counter when the config names none. */
const DEFAULT_COUNTER = new HeuristicTokenCounter();

/** The sub-agent spawn tool: the default of `spawnToolName` (`createSubagentRunner`, subagent.ts). */
const SPAWN_TOOL_NAME = "agent_task";

/** The bound on a provider's exact count at open: past it the estimate is shown. */
export const CONTEXT_COUNT_TIMEOUT_MS = COUNT_TOKENS_CAP_MS;
/** Max consecutive empty-response auto-nudges before a stall ends the turn. */
const MAX_EMPTY_CONTINUES = 2;
/** Max `turn_end` hook continues per turn (R2, docs/feat/hooks-turn.md). */
const MAX_HOOK_CONTINUES = 3;
/** The internal nudge injected to un-stick a model that returned an empty round. */
const CONTINUE_NUDGE = "Continue with the task.";
/** Max re-asks per turn after the model leaked a tool call as text — DSML or `<tool_call>` (never unbounded). */
const MAX_LEAK_REASKS = 1;
/**
 * Max re-asks per turn after a reply was CUT at the model's output limit: ONE,
 * because a truncation caused by a full context re-truncates at once — a second
 * would loop (docs/fix/truncated-reply-silent.md, Q1a; the `dsml_leak` shape).
 */
const MAX_TRUNCATION_REASKS = 1;
/** The internal note that re-asks a model whose reply was cut at its output limit. */
const TRUNCATION_REASK_NOTE =
  "Your previous reply was cut off at the output limit. Continue from exactly where it stopped — no preamble, no repetition of what you already wrote.";
/** Result recorded for a tool call skipped because the user cancelled mid-round,
 * so the assistant's `toolCalls` stay answered in the history. */
const CANCELLED_TOOL_NOTE = "Cancelled by the user before this tool ran.";

/**
 * A call the turn's unexpected stop (a throw, or a consumer that stopped at a
 * yield) reached before it started: certainly not run (`authorizeCall` never
 * runs a tool). Error-phrased, like every synthesized answer — never read as a
 * success (docs/feat/history-validity-invariant.md, Part B).
 */
const TURN_STOPPED_NOT_RUN_NOTE =
  "Not run: the turn stopped unexpectedly before this call started. Ask again if it is still needed.";
/** A call that had started when the turn stopped unexpectedly: it may have run. */
const TURN_STOPPED_INTERRUPTED_NOTE =
  "Interrupted: the turn stopped unexpectedly after this tool started; its result was not recorded. It may have completed — check before retrying.";

/**
 * A finished call's history message. A spill rides with it, so a resume or a
 * snapshot shows the same note as the live row (docs/feat/tui-spill-note.md);
 * the model never sees it (providers copy field by field). So does the run's
 * measured duration, when the tool actually ran (docs/fix/tool-duration.md),
 * and a failed result's error flag (docs/fix/mobile-qa-1117.md).
 */
function toolMessage(callId: string, result: ToolResult, durationMs?: number): ChatMessage {
  // `image_view`'s ONE image (docs/feat/image-view.md D9): a ref that fails the
  // wire's own check becomes an error result naming why — never a thrown turn,
  // never a message the log would refuse.
  const image = result.image === undefined ? undefined : imageCheck(result.image);
  if (image !== undefined && "error" in image) {
    const { image: _dropped, ...rest } = result;
    return toolMessage(
      callId,
      {
        ...rest,
        content: `${result.content}\n[image not attached: ${image.error}]`,
        isError: true,
      },
      durationMs,
    );
  }
  return {
    role: "tool",
    content: result.content,
    ...(image !== undefined ? { attachments: [image.ref] } : {}),
    toolCallId: callId,
    ...(result.spill ? { spill: result.spill } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(result.denialReply !== undefined ? { denialReply: result.denialReply } : {}),
    // A failed run says so in the history too: a reload projects the step red,
    // as live did (docs/fix/mobile-qa-1117.md, bug 2). Display only.
    ...(result.isError === true ? { isError: true as const } : {}),
  };
}

/**
 * A user message queued mid-turn (docs/feat/attachments-mid-turn.md): its text
 * plus the refs / files it carries, exactly as a prompt's message does.
 */
export interface SteerItem {
  readonly text: string;
  readonly attachments?: readonly AttachmentRef[];
  readonly media?: readonly MessageMedia[];
}

export function asSteerItem(steer: string | SteerItem): SteerItem {
  return typeof steer === "string" ? { text: steer } : steer;
}

/** The history message of a drained steer — the shape `Session.send` pushes for a prompt. */
function steerMessage(item: SteerItem): ChatMessage {
  return {
    role: "user",
    content: item.text,
    ...(item.attachments !== undefined && item.attachments.length > 0
      ? { attachments: [...item.attachments] }
      : {}),
    ...(item.media !== undefined && item.media.length > 0 ? { media: [...item.media] } : {}),
  };
}

function steerEvent(item: SteerItem): AgentEvent {
  return {
    type: "steer",
    text: item.text,
    ...(item.attachments !== undefined && item.attachments.length > 0
      ? { attachments: item.attachments }
      : {}),
    ...(item.media !== undefined && item.media.length > 0 ? { media: item.media } : {}),
  };
}

function imageCheck(ref: AttachmentRef): { ref: AttachmentRef } | { error: string } {
  try {
    checkAttachmentRefs([ref]);
    return { ref };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** A tool run's outcome: `durationMs` is set iff the tool (or the skill read) actually ran. */
interface ToolRun {
  readonly result: ToolResult;
  readonly durationMs?: number;
}

/** The last user message's text, for `turn_start` hooks ("" if none). */
/**
 * Does the history end in a final answer — an assistant message with no tool
 * calls? The stale-wake guard's precondition: only then is a continuation over
 * it a turn with nothing to do (`docs/feat/agent-message-two-way.md`).
 */
function endsWithFinalAnswer(messages: readonly ChatMessage[]): boolean {
  const last = messages.at(-1);
  return (
    last?.role === "assistant" && (last.toolCalls === undefined || last.toolCalls.length === 0)
  );
}

function lastUserText(messages: readonly ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role === "user") {
      return m.content;
    }
  }
  return "";
}

/** A finished background job awaiting its note: a shell job, or a sub-agent (`agentId` in it). */
export type PendingExit =
  | BackgroundJob
  | AgentJobExit
  | PendingAgentMessage
  | PendingUserNote
  | PendingWorkflowEnd
  | PendingWorkflowWait;

/**
 * A workflow run ended (docs/feat/agent-workflows.md D3): its end note, keyed
 * `note.id = runId` (the load derivation's dedupe), rides the SAME queue as a
 * job exit, so it WAKES like one. It is told at the next round boundary of a
 * running turn (the mid-turn drain, like a sub-agent's exit), else at the next
 * turn's start (docs/feat/workflow-run-awareness.md S4).
 */
export type PendingWorkflowEnd = {
  readonly kind: "workflow_end";
  readonly runId: string;
  readonly text: string;
};

const isWorkflowEnd = (job: PendingExit): job is PendingWorkflowEnd =>
  "kind" in job && job.kind === "workflow_end";

/**
 * A live run's step waits for the user and nobody is attached
 * (docs/feat/workflow-run-awareness.md S6): its note WAKES like an end note, but
 * is told at a turn's START only — never mid-turn, where the status line
 * already says it. `note.id = runId`, under its own kind: never taken for the
 * run's end by the load derivation.
 */
export type PendingWorkflowWait = {
  readonly kind: "workflow_wait";
  readonly runId: string;
  readonly text: string;
};

const isWorkflowWait = (job: PendingExit): job is PendingWorkflowWait =>
  "kind" in job && job.kind === "workflow_wait";

/** THE end note's message: the start flush and the mid-turn drain both use it. */
const workflowEndNote = (job: PendingWorkflowEnd): ChatMessage => ({
  role: "user",
  content: job.text,
  note: { kind: NOTE_KIND.workflowEnd, id: job.runId },
});

/**
 * A running background child's `agent_notify` text, queued for the parent agent
 * (docs/feat/agent-message-two-way.md). It rides the SAME queue as an exit, so
 * every existing waker (a turn's start flush, `serve`'s `pendingExitCount`, an
 * attach's `unflushedExits`) sees it with no second path. `kind` is checked
 * FIRST: an exit has `agentId` too, and the shell job has neither.
 */
export type PendingAgentMessage = { readonly kind: "agent_message" } & AgentNotify;

const isAgentMessage = (job: PendingExit): job is PendingAgentMessage =>
  "kind" in job && job.kind === "agent_message";

/**
 * The USER wrote directly to a running background child
 * (`session/subagent_message`, docs/feat/subagent-panel.md). It rides the SAME
 * queue as an exit — so it inherits the carry-over on agent replacement and the
 * flush point — but it wakes NOBODY (`pendingExitCount` skips it) and emits no
 * event (the user was already told, by the update).
 */
export type PendingUserNote = {
  readonly kind: "user_note";
  readonly agentId: string;
  readonly text: string;
};

/** Checked AFTER `isAgentMessage`: both are notes, with an `agentId` too. */
const isUserNote = (job: PendingExit): job is PendingUserNote =>
  "kind" in job && job.kind === "user_note";

/**
 * A finished SUB-AGENT's exit (`sa-N`), as opposed to a shell job's (`id`). The
 * two note shapes are checked first: they carry an `agentId` too.
 */
const isSubagentExit = (job: PendingExit): job is AgentJobExit =>
  !isAgentMessage(job) && !isUserNote(job) && "agentId" in job;

/**
 * The note a user's direct message to a background child leaves in the parent's
 * conversation: a `user` message (the model reads it as a fact it may act on),
 * tagged so a resume renders it as a notice and never as a row the person typed.
 *
 * The second line is owner question P7 (a): a small local model otherwise tends
 * to act on the text itself — re-send it to the child, or do the work.
 */
export function userToSubagentNote(note: PendingUserNote): ChatMessage {
  return {
    role: "user",
    content: `[user → ${note.agentId}] ${note.text}\n(the user wrote this directly to background sub-agent ${note.agentId}; it was delivered to it. For your information: no reply is expected.)`,
    note: { kind: NOTE_KIND.userToSubagent, id: note.agentId },
  };
}

/**
 * The note a running background child's `agent_notify` leaves in the parent's
 * conversation (docs/feat/agent-message-two-way.md): a `user` message, so the
 * model reads it as something it must react to, tagged so a resume renders it
 * as a notice and never as a row the person typed.
 */
export function agentMessageNote(note: AgentNotify): ChatMessage {
  return {
    role: "user",
    content: `[sub-agent ${note.agentId} → you] ${note.text}\n(background sub-agent ${note.agentId} (${note.description}) sent this while it was running. To answer, use agent_control({ action: "message", agent_id: "${note.agentId}", text }). Its final report still arrives as a [background] note.)`,
    note: { kind: NOTE_KIND.subagentMessage, id: note.agentId },
  };
}

export type AgentEvent =
  | { readonly type: "text"; readonly delta: string }
  | { readonly type: "reasoning"; readonly delta: string }
  | {
      readonly type: "tool_start";
      readonly id: string;
      readonly name: string;
      readonly arguments: string;
    }
  | {
      readonly type: "tool_result";
      readonly id: string;
      readonly name: string;
      readonly result: ToolResult;
      /** The tool's own run time (ms); absent when it never ran (denied, blocked, cancelled). */
      readonly durationMs?: number;
    }
  // A call's phase in its round (docs/feat/parallel-tools.md): `queued` —
  // approved in a group, not started yet; `running` — yielded right BEFORE
  // the call starts (every executed call; never one that did not start).
  // Rendering-only: never persisted.
  | { readonly type: "tool_phase"; readonly id: string; readonly phase: "queued" | "running" }
  | {
      readonly type: "usage";
      readonly usage: Usage;
      /**
       * 0-based index of this model round inside the turn, and how many messages
       * the request carried — the two facts the daemon cannot see, recorded per
       * round in the session log (docs/feat/token-usage-log.md). Optional: an
       * agent built elsewhere (tests) yields the provider's numbers alone.
       */
      readonly round?: number;
      /** The ONE no-tools report a spent step budget forces, so it has no round. */
      readonly final?: true;
      readonly messages?: number;
    }
  // Nested sub-agent progress (the `agent_task` tool), keyed by the parent tool-call id.
  | {
      readonly type: "subagent_start";
      readonly id: string;
      readonly agentType: string;
      readonly description: string;
      /**
       * The model id the child runs on — a DAEMON-side fact, never on the wire
       * (AGENTS §7: `tool_progress` carries the `models` NAME or nothing). It is
       * what a row's `model` label is decided against on every publish, so a
       * mid-session `/model` re-decides it (docs/feat/subagent-panel.md, M2).
       */
      readonly modelId?: string;
    }
  | { readonly type: "subagent_tool"; readonly id: string; readonly label: string }
  | {
      readonly type: "subagent_usage";
      readonly id: string;
      readonly promptTokens: number;
      readonly completionTokens: number;
    }
  | {
      readonly type: "subagent_end";
      readonly id: string;
      readonly toolUses: number;
      readonly stopReason: string;
      /**
       * Set when the child MOVED to the background (someone wrote while it ran):
       * the `sa-N` it now is (docs/feat/subagent-detach.md). Its report arrives
       * later as a `[background]` note; the tool call ends here.
       */
      readonly agentId?: string;
    }
  // A background shell job finished; surfaced at the start of the next turn.
  | {
      readonly type: "background_exit";
      readonly jobId: string;
      readonly command: string;
      readonly status: string;
      readonly exitCode: number | null;
      /** Set for a sub-agent's exit (`jobId` is its `sa-N`). */
      readonly agent?: {
        readonly stopReason: string;
        readonly toolUses: number;
        readonly error?: string;
      };
    }
  // A user message queued mid-turn ("steering") was injected into the loop.
  // `id`: its enqueue id — set by the daemon (the loop knows only texts).
  | {
      readonly type: "steer";
      readonly text: string;
      readonly id?: string;
      /** The steer's refs / files (docs/feat/attachments-mid-turn.md): display, as on its message. */
      readonly attachments?: readonly AttachmentRef[];
      readonly media?: readonly MessageMedia[];
    }
  // The loop itself added a user-role message to the history (the empty-round
  // nudge, a background-job note, a hook's note): emitted right after the
  // push, so every history message has an event and a replay can rebuild it.
  | {
      readonly type: "context_note";
      readonly text: string;
      readonly reason: "continue" | "background_exit" | "hook";
    }
  // The model wrote a tool call as text (DSML or Qwen/Hermes `<tool_call>`) and
  // the reply was refused; the re-ask note rides the conversation, this is the
  // notice to show (docs/fix/deepseek-dsml-leak.md,
  // docs/fix/qwen-xml-toolcall-leak.md). Its own event, not a `context_note`
  // reason: it crosses the wire as its own update KIND, so an older client
  // skips it as `unsupported` instead of failing its schema (Review MEDIUM-1).
  | { readonly type: "dsml_leak"; readonly text: string }
  // A system privacy notice (docs/feat/mobile-sensors-tools.md D5): shown ONCE
  // per agent per text, before sensor tools first reach a warned provider.
  | { readonly type: "privacy_notice"; readonly text: string }
  // The model's reply was CUT at its output limit (`finish_reason: "length"`,
  // `max_tokens`) — or its stream was cut outright (`stream_cut`: no stop
  // reason at all, which the loop turns into a failed turn) — or the recovery
  // ladder trimmed/compacted the context to make room. ONE typed fact, flat:
  // the wire carries the same fields as `turn_notice`
  // (docs/feat/context-turn-notice.md). It supersedes `truncated_reply`.
  | ({ readonly type: "turn_notice" } & TurnNotice)
  // The turn is ending with NOTHING produced: the model kept returning an empty
  // reply and the loop's bounded nudges ran out. Before this, the turn ended
  // `end_turn` in complete silence and the TUI looked hung. Display only.
  | { readonly type: "empty_turn" }
  // The model was sent a repaired copy of the history
  // (docs/feat/history-validity-invariant.md): invalid tool arguments replaced
  // by a marker, unanswered calls answered, stray tool results left out. The
  // STORED history is unchanged, so this is never a commit point; it is display
  // only, and the daemon sends it at most once per session.
  | {
      readonly type: "history_repaired";
      readonly invalidArguments: number;
      readonly unansweredCalls: number;
      readonly orphanResults: number;
    }
  // The history now reflects every event yielded so far (a consistent cut for a
  // snapshot + replay). Carries no data; frontends ignore it. Yielded only
  // where that holds — never between a push and the `pop` that may undo it.
  | { readonly type: "history_commit" }
  // The history was REPLACED in place inside the turn (the model renewed its
  // own context): `messages` is the new history, the turn goes on over it. A
  // commit point too (the history reflects every event so far) — and, for the
  // daemon, a barrier: a new epoch whose cut names the running turn.
  | {
      readonly type: "context_reset";
      readonly messages: readonly ChatMessage[];
      readonly cause?: "auto_compact";
    }
  | { readonly type: "turn_end"; readonly reason: AgentStopReason };

/** Map a tool's neutral progress event onto a nested `AgentEvent` for a call. */
function progressToEvent(id: string, event: ToolProgressEvent): AgentEvent {
  switch (event.kind) {
    case "subagent_start":
      return {
        type: "subagent_start",
        id,
        agentType: event.agentType,
        description: event.description,
        ...(event.modelId !== undefined ? { modelId: event.modelId } : {}),
      };
    case "subagent_tool":
      return { type: "subagent_tool", id, label: event.label };
    case "subagent_usage":
      return {
        type: "subagent_usage",
        id,
        promptTokens: event.promptTokens,
        completionTokens: event.completionTokens,
      };
    case "subagent_end":
      return {
        type: "subagent_end",
        id,
        toolUses: event.toolUses,
        stopReason: event.stopReason,
        ...(event.agentId !== undefined ? { agentId: event.agentId } : {}),
      };
  }
}

/**
 * The window a session counts against (docs/feat/context-exhaustion-s2.md D6):
 * configured, the server's when it reported one, and the effective (smaller).
 */
export interface ContextWindowInfo {
  readonly configured: number;
  readonly server?: number;
  readonly effective: number;
}

export interface AgentConfig {
  readonly model: ModelProvider;
  /**
   * The model ID `model` was built for (the wiring's `config.model`). DAEMON-side
   * only, and `undefined` when this process cannot know it — a pod's main model
   * is a tunnel to the laptop's (AGENTS §7). It is what a sub-agent row's `model`
   * label is decided against on every publish (docs/feat/subagent-panel.md, M2).
   */
  readonly modelId?: string;
  readonly tools: ToolRegistry;
  readonly env: ExecutionEnvironment;
  readonly systemPrompt?: string;
  /**
   * Where `env` works (docs/feat/system-prompt-cwd.md): every request's system
   * head ends with the block it renders, the stored history never holds it. No
   * system head, no block. Absent = none.
   */
  readonly environment?: PromptEnvironment;
  /** Max tool-call rounds before giving up. Absent or `-1` = unlimited; a positive value caps the rounds. */
  readonly maxIterations?: number;
  /**
   * Token budget for this whole conversation: `promptTokens + completionTokens`
   * summed over every model call, never reset by a `context_reset`. Reaching it
   * exits the round loop like a spent step budget does, forcing the final
   * report (`max_token_budget`). Absent or `-1` = unlimited (only a sub-agent is
   * given one today, docs/feat/subagent-token-budget.md).
   */
  readonly maxTokens?: number;
  readonly temperature?: number;
  /** Authorizes `"ask"` tools before they run. Defaults to approving all. */
  readonly requestPermission?: PermissionRequester;
  /** User hooks (docs/feat/hooks-core.md): `tool_call` in the gate, `tool_result` in the pipeline. */
  readonly hooks?: HookRunner;
  /**
   * A turn ended — normally, by an error, or by a cancel (called from a
   * `finally`, exactly once per `runMessages`). `turnId` is the one the turn's
   * `ToolContext.turnId` carried, so a holder of per-turn state (the desktop
   * control lease, docs/feat/desktop-control-d3.md O1) can drop it.
   */
  readonly onTurnFinished?: (sessionId: string, turnId: string) => void;
  /**
   * Where this side reads an image ref's bytes from (docs/feat/attachments-core.md).
   * Carried on every request the loop builds — the run, the step-limit final
   * request and the context count — so all three inline the same images. Nothing
   * wires one in this task: until a producer exists, every ref is a placeholder.
   */
  readonly attachments?: AttachmentSource;
  /**
   * Where the save step reads a ref's bytes to write it as a FILE in the
   * workspace, where `attachments` cannot (docs/fix/image-attachment-pod.md):
   * a `--model-proxy` pod does not hold the model's bytes, but the laptop
   * pushed a copy up. Used ONLY by that save step — never on a provider's
   * request, never as `toolImages` (the model's images stay on the laptop).
   */
  readonly attachmentFiles?: AttachmentSource;
  /**
   * The session's tool-image store (docs/feat/image-view.md D1/D9): handed to
   * every tool call as `ctx.images` (`fs_read` keeps a PDF's pictures in it,
   * `image_view` picks one). The SAME object as `attachments`; absent = off.
   */
  readonly toolImages?: ToolImageStore;
  /**
   * Tokens one image ref costs the loop's default counter (docs/feat/image-view.md
   * D7: the provider's estimate or `model.imageTokens`). Absent = 1600.
   */
  readonly imageTokens?: number;
  /**
   * The session's artifact store (docs/feat/model-artifacts.md D4): handed to
   * every tool call's context for `present`. A sub-agent is built without one,
   * so it cannot present.
   */
  readonly artifacts?: ArtifactSink;
  /** The trust asker when a turn brings none (the in-process TUI: no RPC). */
  readonly askHooksTrust?: AskHooksTrust;
  /** Background-job registry; when set, the shell tools can launch jobs and
   * their exits are surfaced to the model (and frontend) on the next turn. */
  readonly jobs?: JobController;
  /**
   * The background sub-agent runtime (docs/feat/subagent-background.md); its
   * exits are surfaced like a job's, as a noted report. Carried across a rebuild.
   */
  readonly agentJobs?: AgentJobs;
  /** Transforms applied to every tool result before it enters the conversation
   * (e.g. spilling large output to a file). Applied in order. */
  readonly resultTransforms?: readonly ResultTransform[];
  /**
   * Activates skills: the user's `/name` round and the `/compact` re-read.
   * (The model's `skill` tool, registered in `tools`, is a façade over the
   * same path with the narrower, model-offered enum.) Absent → no skills.
   */
  readonly skills?: SkillActivator;
  /** The listing of the skill set at the start (`skills` and the `skill` tool's). Absent → empty. */
  readonly skillListing?: SkillListing;
  /**
   * The session's capability switches (docs/feat/session-capabilities.md):
   * the MCP servers and skills hidden from the model. A value is the initial
   * state (`setCapabilities` replaces it); a function is a LIVE source, read
   * once per round — a sub-agent follows its parent's switches this way.
   * Absent → everything on.
   */
  readonly capabilities?: SessionCapabilities | (() => SessionCapabilities);
  /**
   * Re-read the skill folders into a full fresh set (docs/feat/skills-hot-reload.md):
   * `refreshUserSkills` installs its activator and listing, never its tool.
   * It may throw (nothing is installed). Absent → the installed set is
   * answered as is, with no I/O.
   */
  readonly rescanSkills?: () => Promise<SessionSkills>;
  /**
   * The monotonic clock (ms) a tool run is timed on: read right before and
   * right after `execute`, so the permission prompt, the pre-hooks and the
   * result transforms are never counted. Default `performance.now`; tests
   * inject a fake one.
   */
  readonly now?: () => number;
  /**
   * Latency trace (docs/feat/desktop-latency-trace.md): `model:ttft`,
   * `model:decode` per model round and `tool:<name>` per tool run. Absent →
   * nothing is timed, no clock is read.
   */
  readonly trace?: TraceSink;
  /**
   * Tell the model how full its context is (docs/feat/context-awareness.md): a
   * `[context: …]` line on the message that crosses each new `stepPercent` of
   * `window`. Absent → no new line (stored ones are still rendered). `counter`
   * estimates what the provider has not measured; default the heuristic.
   */
  readonly contextAwareness?: {
    readonly window: number;
    readonly stepPercent: number;
    readonly counter?: TokenCounter;
  };
  /**
   * Lossless-first pruning of the model's copy (docs/feat/smart-compaction.md):
   * once the request reaches `pruneAtPercent` of `window` and the not-yet-pruned
   * candidates would save `minGainPercent` of it, ONE batch stubs them all. The
   * stored history is never touched; the set only grows. Absent → off.
   */
  /**
   * Size each request to the room its window has left
   * (docs/feat/context-exhaustion-s2.md): `max_tokens` clamped to it when the
   * provider's cap is known, a pre-flight refusal when nothing fits, and a
   * `length` stop / server refusal at a full window ending the turn with a
   * `ContextFullError` instead of a re-ask. `window` is the configured one; the
   * server's smaller one (`serverContextWindow`) wins. Absent → off.
   * `implicitWindow` is the built-in default the user never chose: a `window`
   * equal to it is not a limit anyone stated, so with no server window it
   * sizes nothing (today's request shape; review round 1, M1). Absent → every
   * window is the user's.
   */
  readonly contextBudget?: { readonly window: number; readonly implicitWindow?: number };
  /**
   * The recovery ladder's compaction step (docs/feat/context-recovery-ladder.md
   * D5/D4): at a context-full exit the loop prunes (only with `contextPrune`),
   * compacts and retries the round ONCE, instead of failing the turn. Absent →
   * no ladder: the turn fails as today. The MAIN agent's only — a sub-agent is
   * never given one, so a child's overflow reaches its parent as the tool's
   * error.
   */
  readonly autoCompact?: boolean;
  readonly contextPrune?: {
    readonly window: number;
    readonly pruneAtPercent: number;
    readonly minGainPercent: number;
    readonly keepRecentRounds?: number;
    readonly outputChars?: number;
    readonly counter?: TokenCounter;
  };
  /**
   * The model may renew its own context (`context_reset`, registered in
   * `tools`; docs/feat/context-reset.md): the loop runs it — refusals, the
   * approval, then the history and the skill set replaced between rounds.
   * `maxPerMessage`: resets per user message, -1 = unlimited. `refresh`
   * re-reads the files the session's context is built from (the system prompt
   * and the skill set); it may throw (the reset is then refused). Absent → a
   * `context_reset` call is not intercepted.
   */
  readonly contextReset?: {
    readonly maxPerMessage: number;
    refresh(): Promise<{ readonly systemPrompt: string; readonly skills: SessionSkills }>;
  };
  /**
   * How a round's calls may overlap (`tools.execution` / `tools.maxParallel`,
   * docs/feat/parallel-tools.md). Absent → sequential: every call alone, as
   * every agent built without it (tests) expects.
   */
  readonly toolExecution?: { readonly mode: ExecutionMode; readonly maxParallel: number };
  /**
   * How a round's `agent_task` calls may overlap (`subagents.execution` /
   * `subagents.maxParallel`, docs/feat/parallel-agents.md): their own lane,
   * independent of `toolExecution`. The cap is exactly `maxParallel`: no server
   * is asked for its slots (owner 2026-11-08, docs/feat/models-map.md). Absent →
   * sequential.
   */
  readonly subagentExecution?: {
    readonly mode: ExecutionMode;
    readonly maxParallel: number;
  };
  /**
   * The session tree's approvals and ask lane, shared with its sub-agents
   * (docs/feat/parallel-agents.md, Design 3). Absent → this agent's own.
   */
  readonly grants?: SessionGrants;
  /**
   * A prefix for this agent's spill files. A sub-agent has one: the path is
   * built from a call id the server chose, which two children may share.
   */
  readonly spillScope?: string;
  /**
   * Where a large output is spilled (docs/fix/tool-output-location.md): the
   * daemon host's cache, outside the workspace-confined `env`. Absent → the
   * library fallback: `.tentacle/tool-output/` through `env.writeFile`.
   */
  readonly toolOutput?: ToolOutputSink;
}

/** What `runToolCalls` reports to the loop: an accepted context reset ran. */
type RoundOutcome = "context_reset" | undefined;

/** How the recovery ladder left a round (docs/feat/context-recovery-ladder.md). */
type LadderOutcome =
  | {
      readonly kind: "retry";
      readonly turnFrom: number;
      readonly compacted?: { readonly fromTokens: number; readonly toTokens: number };
    }
  | { readonly kind: "cancelled" }
  | { readonly kind: "fail"; readonly error: ContextFullError };

/** The `RunOptions` hooks a round's executor calls (the resumed round gets both). */
interface RoundHooks {
  readonly beforeRun?: BeforeRun | undefined;
  readonly beforeResumedCall?: BeforeResumedCall | undefined;
  /**
   * The capability snapshot the round's request was built from: a call to a
   * tool or skill hidden in it is answered "turned off", never run. Absent (a
   * resumed round: its calls were issued when they were visible) → no guard.
   */
  readonly capabilities?: SessionCapabilities | undefined;
}

/** What a group's phase 2 runs under: its lane's cap and dependency rule. */
interface GroupRule {
  readonly cap: number;
  dependencies(
    calls: readonly { readonly tool: Tool | undefined; readonly input: unknown }[],
  ): number[][];
}

/** An item of a group's queue: a call's live progress, or a call's settled run. */
type GroupItem =
  | { readonly kind: "event"; readonly event: AgentEvent }
  | { readonly kind: "done"; readonly index: number; readonly run: ToolRun };

/**
 * `work`'s outcome, unless `signal` aborts first: then reject with its reason
 * at once (the work is left to finish unobserved — only for work that is safe
 * to abandon, like a read).
 */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) {
    return work;
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) {
      onAbort();
    }
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * A session's skill set, built once from a discovery (`buildSessionSkills`):
 * the model's `skill` tool, the activator behind every activation and the
 * listing (`session/skills`). Absent `tool` = none offered to the model (no
 * `skill` tool); absent `activator` = no skills at all; absent `listing` =
 * an empty one.
 */
export interface SessionSkills {
  readonly tool?: Tool | undefined;
  readonly activator?: SkillActivator | undefined;
  readonly listing?: SkillListing | undefined;
}

export class Agent {
  private readonly config: AgentConfig;
  /** The loop's own default counter: per-provider image cost (docs/feat/image-view.md D7). */
  private readonly counter: HeuristicTokenCounter;
  private readonly gate: PermissionGate;
  /**
   * The activator behind every skill activation: `config.skills` at the start,
   * then whatever `installSkills` last put in.
   */
  private activator: SkillActivator | undefined;
  /** The installed set's listing (`skillListing`), replaced with the activator. */
  private listing: SkillListing;
  /**
   * Bumped by every install (a context reset's, a user rescan's): a rescan
   * whose scan started before another install landed installs nothing — its
   * disk snapshot may be older than that install's (F3).
   */
  private skillsGeneration = 0;
  /** The user rescan in flight: concurrent askers share it (one scan). */
  private rescan: Promise<SkillListing> | null = null;
  /** Background jobs that finished since the last turn, awaiting surfacing. */
  private readonly pendingExits: PendingExit[] = [];
  /** Leaves the jobs' exit stream (`retire`). */
  private unsubscribeExits: (() => void) | undefined;
  /** Leaves the sub-agents' exit stream (`retire`). */
  private unsubscribeAgentExits: (() => void) | undefined;
  /** Leaves the sub-agents' notify stream (`retire`). */
  private unsubscribeAgentNotify: (() => void) | undefined;
  /**
   * A child's note was flushed INTO a running turn (docs/feat/agent-message-two-way.md):
   * a continuation armed by that note's notice would start a turn over a
   * history with nothing new. Memory only; cleared by the turn's start flush,
   * and read by the narrow stale-wake guard.
   */
  private notesFlushedMidTurn = false;
  /**
   * The provider's last measure of each history (keyed by the array a Session
   * keeps for its life), so a turn's first request counts from real numbers.
   * Memory only: a reload starts from the estimate.
   */
  private readonly anchors = new WeakMap<ChatMessage[], ContextAnchor>();
  /**
   * Attached images saved in the workspace (docs/fix/image-attachment-file.md):
   * decided once per sent message, for this agent's life, so a path line never
   * appears or disappears between requests.
   */
  private readonly savedImages = createSavedImages();
  /** The model's copy of each user message that got path lines (stable identity). */
  private readonly savedCopies = new WeakMap<ChatMessage, ChatMessage>();
  /**
   * Tokens each conversation has spent so far (keyed by the array a Session — or
   * a sub-agent — keeps for its life, as `anchors` is), against
   * `AgentConfig.maxTokens`. Memory only: a new conversation starts at 0, and a
   * reload cannot resume a child's count.
   */
  private readonly spend = new WeakMap<ChatMessage[], { tokens: number }>();
  /**
   * Each conversation's prune set (keyed like `anchors`; docs/feat/smart-compaction.md).
   * Memory only: a reload recomputes it in one batch. The history is replaced
   * IN PLACE (`/compact`, `/clear`, `context_reset` reuse the array), so every
   * replacement drops it explicitly (`forgetPrune`).
   */
  private readonly pruneState = new WeakMap<ChatMessage[], PruneSet>();
  /** Spill names already used on the env fallback path: see `spillId`. Memory only. */
  private readonly spillNames = new Set<string>();
  /**
   * Privacy notices already shown by THIS agent (docs/feat/mobile-sensors-tools.md
   * D5), keyed by TEXT: a `/model` switch to another warned provider has its own
   * wording and raises one more. Memory only: a reload starts fresh, once.
   */
  private readonly shownPrivacyNotices = new Set<string>();
  /**
   * The context-reset guard (one agent per session): accepted resets since
   * the last user message, and whether the model made another tool call since
   * the last one. Memory only: a reload starts permissive.
   */
  private resetsThisMessage = 0;
  private otherCallSinceReset = true;
  /** Where the capability switches are read from (`capabilities()`), once per round. */
  private readCapabilities: () => SessionCapabilities;
  /**
   * The descriptions the system prompt's skills catalog is re-rendered from
   * when a skill is hidden: the listing's model-offered skills at the start
   * and at every `installSkills` (a context reset) — the moments the prompt
   * and the `skill` enum are composed — never at a user rescan, which leaves
   * the model's catalog as it is.
   */
  private catalogSkills: readonly SkillInfo[];
  /** `config.environment` rendered once: the same bytes on every request (`""` = none). */
  private readonly environmentBlock: string;
  /** The same without the remote agents: what a session with `agent_task` off sends. */
  private readonly localEnvironmentBlock: string;

  constructor(config: AgentConfig) {
    this.config = config;
    this.environmentBlock =
      config.environment === undefined ? "" : renderEnvironmentBlock(config.environment);
    this.localEnvironmentBlock =
      config.environment === undefined
        ? ""
        : renderEnvironmentBlock({ ...config.environment, remoteAgents: [] });
    this.counter =
      config.imageTokens === undefined
        ? DEFAULT_COUNTER
        : new HeuristicTokenCounter({ imageTokens: config.imageTokens });
    this.activator = config.skills;
    this.listing = config.skillListing ?? EMPTY_SKILL_LISTING;
    const initial = config.capabilities ?? NO_CAPABILITIES;
    this.readCapabilities = typeof initial === "function" ? initial : () => initial;
    this.catalogSkills = catalogOf(this.listing);
    this.gate = new PermissionGate(
      config.requestPermission ?? allowAll,
      config.hooks,
      config.grants,
    );
    // Collect background-job exits as they happen; they are flushed into the
    // conversation (and event stream) at the top of the next turn.
    this.unsubscribeExits = config.jobs?.onExit((job) => this.pendingExits.push(job));
    this.unsubscribeAgentExits = config.agentJobs?.onExit((exit) => this.pendingExits.push(exit));
    // A running child's `agent_notify` joins the SAME queue, so every existing
    // waker (the turn-start flush, `pendingExitCount`, `unflushedExits`) sees it.
    this.unsubscribeAgentNotify = config.agentJobs?.onNotify((note) =>
      this.pendingExits.push({ kind: "agent_message", ...note }),
    );
  }

  /**
   * This agent is replaced (docs/feat/session-settings-apply.md): it stops
   * collecting job exits and hands back the ones no turn has surfaced yet, for
   * the next agent's `adoptExits`. Idempotent.
   */
  retire(): PendingExit[] {
    this.unsubscribeExits?.();
    this.unsubscribeExits = undefined;
    this.unsubscribeAgentExits?.();
    this.unsubscribeAgentExits = undefined;
    this.unsubscribeAgentNotify?.();
    this.unsubscribeAgentNotify = undefined;
    return this.pendingExits.splice(0);
  }

  /**
   * What runs in the background right now: shell jobs and sub-agents. A history
   * replacement (compaction, context reset) names them to the model.
   */
  runningBackground(): {
    readonly jobs: readonly { readonly id: string; readonly command: string }[];
    readonly agents: readonly { readonly agentId: string; readonly description: string }[];
  } {
    return {
      jobs: (this.config.jobs?.list() ?? [])
        .filter((j) => j.status === "running")
        .map((j) => ({ id: j.id, command: j.command })),
      agents: (this.config.agentJobs?.list() ?? []).map((a) => ({
        agentId: a.agentId,
        description: a.description,
      })),
    };
  }

  /**
   * Job exits no turn has surfaced yet: what the next turn's start will flush.
   * A child's note counts only when it ASKS for a wake: a note over the wake
   * budget is still delivered at the next start, it just wakes nobody. Neither
   * does the USER's own note (`user_note`): they were told at send time, and it
   * is not a child's report to react to now (docs/feat/subagent-panel.md).
   */
  get pendingExitCount(): number {
    return this.pendingExits.filter(
      (job) => !isUserNote(job) && (!isAgentMessage(job) || job.wakes),
    ).length;
  }

  /** Job exits a retired agent had not surfaced: told at this agent's next turn. */
  adoptExits(exits: readonly PendingExit[]): void {
    this.pendingExits.unshift(...exits);
  }

  /**
   * The model ID this agent's provider was built for (daemon-side; `undefined`
   * when this process cannot know it). What a child row's `model` label is
   * decided against, live (docs/feat/subagent-panel.md, Review round 3 M2).
   */
  get mainModelId(): string | undefined {
    return this.config.modelId;
  }

  /**
   * The user wrote to a background child (`session/subagent_message`,
   * docs/feat/subagent-panel.md): queue the parent's note. Synchronous and
   * never throwing — the daemon has already put the text in the child's inbox
   * by the time it calls this, and it must not undo that.
   *
   * Wakes nobody: it is not a child's report, and the user is watching.
   */
  noteUserToSubagent(agentId: string, text: string): void {
    this.pendingExits.push({ kind: "user_note", agentId, text });
  }

  /** A workflow run ended: its note, told at the next round boundary or turn start (and it wakes). */
  noteWorkflowEnd(runId: string, text: string): void {
    this.pendingExits.push({ kind: "workflow_end", runId, text });
  }

  /** A workflow step waits for the user, unattended: its note, told at the next turn's start (and it wakes). */
  noteWorkflowWait(runId: string, text: string): void {
    this.pendingExits.push({ kind: "workflow_wait", runId, text });
  }

  /** Whether the user may activate `name` (`/name`) in this agent. */
  canActivateForUser(name: string): boolean {
    return this.activator?.userInvocable(name) ?? false;
  }

  /**
   * Swap the session's skill set: the registry's `skill` tool (set, or removed
   * when none is offered) and the activator. Synchronous, so a caller can do it
   * in the same stretch as a history replacement; takes effect from the next
   * model round (the tool list is read per round) and the next activation.
   */
  installSkills(skills: SessionSkills): void {
    this.config.tools.replace(SKILL_TOOL_NAME, skills.tool);
    this.activator = skills.activator;
    this.listing = skills.listing ?? EMPTY_SKILL_LISTING;
    this.catalogSkills = catalogOf(this.listing);
    this.skillsGeneration++;
  }

  /** The installed skill set's listing: what `/name` may activate now, and who else may. */
  skillListing(): SkillListing {
    return this.listing;
  }

  /** The registered built-ins for `/tools` (docs/feat/tool-toggles.md D6), under the current switches. */
  builtinTools(): BuiltinToolEntry[] {
    return builtinToolList(this.config.tools.definitions(), this.serverOf, this.capabilities());
  }

  /** The session's capability switches now (what the NEXT model call will be projected with). */
  capabilities(): SessionCapabilities {
    return this.readCapabilities();
  }

  /**
   * Replace the session's capability switches. Synchronous and allowed
   * mid-turn: it takes effect from the next model call — a round already
   * streaming keeps the snapshot it was built with, and its calls are judged
   * against that snapshot (F1/F2).
   */
  setCapabilities(state: SessionCapabilities): void {
    this.readCapabilities = () => state;
  }

  /** A tool's MCP server, from the adapter's tag (never parsed from the name). */
  private readonly serverOf = (toolName: string): string | undefined =>
    this.config.tools.get(toolName)?.mcpServer;

  /** The tool list a request built under `caps` advertises (the registry is never mutated). */
  private projectedTools(
    caps: SessionCapabilities,
    conversation: readonly ChatMessage[],
  ): readonly ToolDefinition[] {
    // A tool the host does not OFFER right now (no sensor source seen yet, D2;
    // physics before the user asks for motion) is absent from this round's
    // request only; the registry and `/tools` keep it.
    return projectTools(
      this.config.tools.definitions().filter((def) => this.isOffered(def.name, conversation)),
      this.serverOf,
      caps,
    );
  }

  /**
   * Whether a registered tool is offered right now (absent `offered` = always),
   * for the history a request is built from; no history = the view that does
   * not depend on the conversation (the system prompt's groups hint).
   */
  private isOffered(name: string, conversation?: readonly ChatMessage[]): boolean {
    return this.config.tools.get(name)?.offered?.(conversation) !== false;
  }

  /**
   * `messages` as a request built under `caps` sends them: the system message's
   * skills catalog re-rendered without the hidden skills, then the environment
   * block (without the remote agents when `agent_task` is off). A copy when it
   * differs; the stored history is never touched. Every other message is the
   * same object, so a context anchor still matches it, and the length is
   * unchanged, so a prune index does too.
   */
  private projectedHistory(
    messages: readonly ChatMessage[],
    caps: SessionCapabilities,
  ): readonly ChatMessage[] {
    const first = messages[0];
    if (first?.role !== "system" || typeof first.content !== "string") {
      return messages;
    }
    const base = isToolDisabled(SPAWN_TOOL_NAME, caps)
      ? this.localEnvironmentBlock
      : this.environmentBlock;
    // The groups that are on (docs/fix/prompt-tool-groups-hint.md): under the same
    // switch as the block (`systemPromptEnvironment: false` opts out).
    const hint =
      this.config.environment === undefined
        ? ""
        : renderToolGroupsHint(
            (name) => this.config.tools.get(name) !== undefined && this.isOffered(name),
            caps,
          );
    const content = withEnvironment(
      projectSystem(first.content, this.catalogSkills, caps),
      [base, hint].filter((part) => part !== "").join("\n"),
    );
    return content === first.content ? messages : [{ ...first, content }, ...messages.slice(1)];
  }

  /**
   * What a request built under `caps` sends: the projection, the user's images
   * past `OLD_IMAGE_TURNS` answered turns replaced by their `image_view` line
   * (docs/feat/image-old-on-demand.md D2), then the conversation's prune set.
   * A copy when anything changes; every other message keeps its identity (a
   * context anchor still matches it).
   */
  private requestHistory(
    messages: ChatMessage[],
    caps: SessionCapabilities,
    turnFrom: number,
  ): readonly ChatMessage[] {
    const projected = withSavedImageLines(
      this.projectedHistory(messages, caps),
      this.savedImages,
      this.savedCopies,
    );
    const images = this.oldImagesOnDemand(caps) ? projectOldImages(projected, turnFrom) : projected;
    const set = this.pruneState.get(messages);
    return set === undefined ? images : applyPrune(images, set);
  }

  /**
   * Whether old user images are projected out of the request: only when the
   * placeholder names a tool the model can actually call — the store is wired
   * AND `image_view` is registered AND not switched off in `caps`. Decided on
   * the capability snapshot (not the request's tool list), so the forced final
   * report sends the same bytes as the turn's other rounds (F5/F6/F7).
   */
  private oldImagesOnDemand(caps: SessionCapabilities): boolean {
    return (
      this.config.toolImages !== undefined &&
      this.config.tools.get(IMAGE_VIEW_TOOL_NAME) !== undefined &&
      !isToolDisabled(IMAGE_VIEW_TOOL_NAME, caps)
    );
  }

  /**
   * The batch trigger, at a round boundary: when the request would be at least
   * `pruneAtPercent` of the window AND the candidates not yet pruned would save
   * at least `minGainPercent` of it, add them ALL to the set (never removing an
   * entry, never re-stubbing one: the earlier bytes stay) and drop the anchor,
   * which measured the larger request. Otherwise nothing changes, so every
   * request between two batches repeats the previous one's bytes.
   */
  private maybePrune(
    messages: ChatMessage[],
    tools: readonly ToolDefinition[],
    caps: SessionCapabilities,
    turnFrom: number,
    server?: number,
    /** The recovery ladder's prune step: skip the percentage/gain gates (D-ladder). */
    force = false,
  ): void {
    const configured = this.config.contextPrune;
    if (configured === undefined || !(configured.window > 0)) {
      return;
    }
    // The server's smaller window wins (docs/feat/context-exhaustion-s2.md D7).
    const prune = { ...configured, window: effectiveWindow(configured.window, server) };
    const used = estimateUsed(
      this.requestHistory(messages, caps, turnFrom),
      tools,
      this.anchors.get(messages),
      prune.counter ?? this.counter,
    );
    if (!force && used * 100 < prune.window * prune.pruneAtPercent) {
      return;
    }
    const prior = this.pruneState.get(messages);
    const fresh = new Map<number, PruneEntry>();
    for (const [index, entry] of pruneCandidates(messages, {
      ...(prune.keepRecentRounds !== undefined ? { keepRecentRounds: prune.keepRecentRounds } : {}),
      ...(prune.outputChars !== undefined ? { outputChars: prune.outputChars } : {}),
    })) {
      if (prior?.get(index)?.original !== messages[index]) {
        fresh.set(index, entry);
      }
    }
    const imageTokens = this.counter.imageTokens;
    if (
      !force &&
      estimateGain(messages, fresh, { imageTokens }).tokens * 100 <
        prune.window * prune.minGainPercent
    ) {
      return;
    }
    const next = new Map<number, PruneEntry>();
    for (const [index, entry] of prior ?? []) {
      // Live entries only: a stale one (the history was replaced) fires on nothing.
      if (messages[index] === entry.original) {
        next.set(index, entry);
      }
    }
    for (const [index, entry] of fresh) {
      next.set(index, entry);
    }
    this.pruneState.set(messages, next);
    this.anchors.delete(messages);
  }

  /**
   * The conversation's history was replaced in place (`/compact`, `/clear`):
   * its prune set describes the old one. The array is reused, so the
   * `WeakMap` entry would otherwise survive the replacement.
   */
  forgetPrune(messages: ChatMessage[]): void {
    this.pruneState.delete(messages);
  }

  /** Why a call is refused under the round's `caps`: a hidden server's tool, a disabled built-in or skill; else undefined. */
  private hiddenCallRefusal(
    call: ToolCall,
    caps: SessionCapabilities,
    conversation: readonly ChatMessage[],
  ): ToolResult | undefined {
    if (!this.isOffered(call.name, conversation)) {
      // A source vanished (revoked phone) or a tool was never offered here (F3/F7):
      // refused before the gate, never run.
      return { content: `${call.name} is not available now`, isError: true };
    }
    if (isHidden(call.name, this.serverOf, caps) || isToolDisabled(call.name, caps)) {
      return { content: `${call.name} is turned off for this session`, isError: true };
    }
    if (call.name === SKILL_TOOL_NAME) {
      const name = (parseArguments(call.arguments) as { name?: unknown } | null)?.name;
      if (typeof name === "string" && isSkillHidden(name, caps)) {
        return { content: `skill "${name}" is turned off for this session`, isError: true };
      }
    }
    return undefined;
  }

  /**
   * The user's rescan (docs/feat/skills-hot-reload.md): read the skill folders
   * again and install the fresh ACTIVATOR and listing — never the model's
   * `skill` tool (its set changes only at a context reset), so `/name` follows
   * the disk while the model's catalog stays as it is. Resolves with the
   * INSTALLED listing: when a context reset installed meanwhile, the scan
   * installs nothing (it may be older) and the reset's set is answered.
   * Concurrent calls share one scan. Rejects when the scan throws (nothing
   * installed). Allowed mid-turn: a user round captured its activator.
   */
  refreshUserSkills(): Promise<SkillListing> {
    const rescanSkills = this.config.rescanSkills;
    if (!rescanSkills) {
      return Promise.resolve(this.listing);
    }
    if (this.rescan) {
      return this.rescan;
    }
    const generation = this.skillsGeneration;
    const rescan = rescanSkills()
      .then((fresh) => {
        // One synchronous stretch from the check to the install.
        if (this.skillsGeneration === generation) {
          this.activator = fresh.activator;
          this.listing = userRescanListing(
            fresh.listing ?? EMPTY_SKILL_LISTING,
            offeredSkillNames(this.config.tools.definitions()),
          );
          this.skillsGeneration++;
        }
        return this.listing;
      })
      .finally(() => {
        if (this.rescan === rescan) {
          this.rescan = null;
        }
      });
    this.rescan = rescan;
    return rescan;
  }

  /** Seed message list for a new conversation (the system prompt, if configured). */
  startConversation(): ChatMessage[] {
    return this.config.systemPrompt ? [{ role: "system", content: this.config.systemPrompt }] : [];
  }

  /**
   * Summarise a conversation (for `/compact`) using the configured model,
   * leaving out the bodies of the skills in `keep` (the rebuilt history
   * carries them).
   */
  summarize(
    messages: readonly ChatMessage[],
    signal?: AbortSignal,
    keep: readonly CarriedSkill[] = [],
  ): Promise<string> {
    return summarizeConversation(this.config.model, messages, signal, keep);
  }

  /**
   * Prepare a compaction without mutating anything (docs/feat/context-bounded-compaction.md
   * D1/D2): the verbatim tail (when a window is known), the carried skills of
   * the head, the rolling bounded summary and the rebuilt history. `Session.compact`
   * installs it; slice 4 (the recovery ladder) runs the same call inside the loop.
   */
  async prepareCompaction(
    sessionId: string,
    messages: readonly ChatMessage[],
    signal?: AbortSignal,
  ): Promise<CompactionPlan> {
    const window = await this.compactionWindow();
    const tailStart =
      window === undefined
        ? messages.length
        : recentTailStart(messages, { window, counter: this.counter });
    // Only a skill activated in the HEAD is carried: one activated inside the
    // tail is already there verbatim, so it is re-read IN PLACE instead
    // (carrying it again would duplicate it) — an edited SKILL.md is picked up
    // wherever the activation sits (docs/feat/skills-compaction.md).
    const active = await this.reloadSkills(sessionId, messages, signal);
    const skills = carryOverSkills(
      active.filter((skill) => skill.resultIndex < tailStart),
      undefined,
      this.capabilities().disabledSkills,
    );
    const refreshed = new Map(
      active
        .filter((skill) => skill.resultIndex >= tailStart && skill.source === "fresh")
        .map((skill) => [skill.resultIndex, skill.content] as const),
    );
    signal?.throwIfAborted();
    const run = await summarizeRolling(
      this.config.model,
      messages.slice(0, tailStart),
      signal,
      skills.kept,
      window === undefined
        ? undefined
        : {
            window,
            ...(this.config.model.maxOutputTokens !== undefined
              ? { maxOutputTokens: this.config.model.maxOutputTokens }
              : {}),
          },
    );
    signal?.throwIfAborted();
    const running = this.runningBackground();
    const history = compactedHistory(
      messages,
      run.summary,
      skills,
      stillRunningNote(running.jobs, running.agents),
      tailStart,
      refreshed,
    );
    const summaryIndex = history.findIndex((m) => m.role === "user");
    return { summary: run.summary, history, summaryIndex, tailStart, calls: run.calls };
  }

  /**
   * The window compaction chunks against: the same one rounds budget on
   * (`budgetWindow`), so chunking and the round agree. `undefined` with no
   * usable `contextBudget` → today's single call and no tail (D3).
   */
  private async compactionWindow(): Promise<number | undefined> {
    const configured = this.config.contextBudget;
    if (
      configured === undefined ||
      !Number.isInteger(configured.window) ||
      configured.window <= 0
    ) {
      return undefined;
    }
    return this.budgetWindow(configured, await this.serverWindow());
  }

  /**
   * Would a round sent NOW fit? The same estimate `planRequest` makes, without
   * sending — what the ladder's prune step asks after forcing one batch.
   */
  private fitsContext(
    messages: ChatMessage[],
    tools: readonly ToolDefinition[],
    caps: SessionCapabilities,
    turnFrom: number,
    server: number | undefined,
  ): { readonly fits: boolean; readonly promptTokens: number } | undefined {
    const configured = this.config.contextBudget;
    if (configured === undefined || !(configured.window > 0)) {
      return undefined;
    }
    const budget = planContextBudget({
      window: this.budgetWindow(configured, server),
      promptTokens: estimateUsed(
        this.requestHistory(messages, caps, turnFrom),
        tools,
        this.anchors.get(messages),
        this.counter,
      ),
      configuredMaxTokens: this.config.model.maxOutputTokens,
    });
    return { fits: budget.level !== "full", promptTokens: budget.promptTokens };
  }

  /**
   * The recovery ladder (docs/feat/context-recovery-ladder.md D5), entered at a
   * context-full exit instead of throwing: lossless prune (only where
   * `contextPrune` is configured) → bounded compaction (where `autoCompact`) →
   * retry the round. Every other ending is the failure outcome, which names
   * what the ladder did.
   *
   * `ladder` is THIS turn's state (mutated here): a second fill in the same
   * turn never compacts again — it fails, with the first compaction's figures.
   * The compaction COMMIT is one synchronous stretch, mirroring
   * `Session.compact` and `runContextReset`, up to the event (the daemon's
   * barrier). An abort before it leaves the history untouched.
   */
  private async *recoverContext(input: {
    readonly sessionId: string;
    readonly messages: ChatMessage[];
    readonly tools: readonly ToolDefinition[];
    readonly caps: SessionCapabilities;
    readonly turnFrom: number;
    readonly server: number | undefined;
    readonly signal: AbortSignal | undefined;
    readonly stage: ContextFullStage;
    readonly used: number;
    readonly window: number;
    readonly serverMessage?: string;
    readonly ladder: {
      ran: boolean;
      compacted?: { readonly fromTokens: number; readonly toTokens: number };
    };
  }): AsyncGenerator<AgentEvent, LadderOutcome> {
    const autoCompact = this.config.autoCompact === true;
    const fail = (recovery: ContextRecovery | undefined): LadderOutcome => ({
      kind: "fail",
      error: new ContextFullError(
        input.stage,
        input.used,
        input.window,
        input.serverMessage,
        recovery,
      ),
    });
    if (input.ladder.ran) {
      // D5: one ladder per turn. The figures of the compaction it installed,
      // when one ran, so the notice says why the retry was not enough.
      return fail(
        ladderRecovery({
          autoCompact,
          ...(input.ladder.compacted !== undefined ? { compacted: input.ladder.compacted } : {}),
        }),
      );
    }
    input.ladder.ran = true;
    const pruneConfigured = (this.config.contextPrune?.window ?? 0) > 0;
    let step = ladderStep({ pruneConfigured, pruned: false, autoCompact, compacted: false });
    if (step === "prune") {
      this.maybePrune(input.messages, input.tools, input.caps, input.turnFrom, input.server, true);
      const fit = this.fitsContext(
        input.messages,
        input.tools,
        input.caps,
        input.turnFrom,
        input.server,
      );
      if (fit?.fits === true) {
        // Say what the trim bought: a silent prune is the gap this closes
        // (docs/feat/context-turn-notice.md D3). A prune that does NOT fit
        // emits nothing: the compaction that follows reports the same `before`.
        yield {
          type: "turn_notice",
          cause: "context_full",
          action: "pruned",
          outcome: "retrying",
          before: input.used,
          after: fit.promptTokens,
        };
        return { kind: "retry", turnFrom: input.turnFrom };
      }
      step = ladderStep({ pruneConfigured, pruned: true, autoCompact, compacted: false });
    }
    if (step !== "compact") {
      return fail(ladderRecovery({ autoCompact: false }));
    }
    let prepared: CompactionPlan;
    try {
      prepared = await this.prepareCompaction(input.sessionId, input.messages, input.signal);
      input.signal?.throwIfAborted();
    } catch (error) {
      if (input.signal?.aborted) {
        return { kind: "cancelled" };
      }
      return fail(
        ladderRecovery({
          autoCompact,
          failure: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    const to = await this.contextUsage(prepared.history, input.signal);
    input.signal?.throwIfAborted();
    const fact = {
      fromTokens: input.used,
      toTokens: to.used,
      ...(to.exact ? { toExact: true as const } : {}),
    };
    const next = prepared.history.map((message, index) =>
      index === prepared.summaryIndex ? { ...message, compacted: fact } : message,
    );
    // A `length` exit kept the cut reply's partial text (`agent.ts:2365-2366`),
    // so the compacted history can END on an assistant turn — a shape some
    // providers read as a prefill and reject. Ask to continue first, exactly as
    // the loop's own truncation re-ask does: the retry ends on a user turn.
    const compactedTail = next.at(-1);
    const reask =
      input.stage === "length" &&
      compactedTail?.role === "assistant" &&
      (compactedTail.toolCalls ?? []).length === 0;
    // Computed BEFORE the re-ask is appended: `turnFrom` is the opener's index
    // in the replacement, and an append at the end never moves it (counting
    // the re-ask as part of the tail would read one index too high).
    const nextTurnFrom = turnFromAfterReplacement({
      oldLength: input.messages.length,
      newLength: next.length,
      turnFrom: input.turnFrom,
      tailStart: prepared.tailStart,
    });
    if (reask) {
      next.push({ role: "user", content: TRUNCATION_REASK_NOTE });
    }
    // COMMIT: one synchronous stretch, no `await`, up to the event.
    input.messages.length = 0;
    input.messages.push(...next);
    this.anchors.delete(input.messages);
    this.forgetPrune(input.messages);
    this.config.hooks?.forgetModelRequestBaseline(input.sessionId);
    if (reask) {
      // The model-facing note, said to the person as today's re-ask says it
      // (never a row they typed).
      yield { type: "context_note", text: TRUNCATION_REASK_NOTE, reason: "continue" };
    }
    yield { type: "context_reset", messages: [...input.messages], cause: "auto_compact" };
    // AFTER the barrier: a client that resyncs on `context_reset` must not lose
    // the figures — and `noticeRow` draws nothing for this row, because the
    // barrier's separator already carries them (docs/feat/context-turn-notice.md
    // D3/D4).
    yield {
      type: "turn_notice",
      cause: "context_full",
      action: "compacted",
      outcome: "retrying",
      before: fact.fromTokens,
      after: fact.toTokens,
    };
    return {
      kind: "retry",
      turnFrom: nextTurnFrom,
      compacted: { fromTokens: fact.fromTokens, toTokens: fact.toTokens },
    };
  }

  /**
   * The session's history was replaced (`/compact`): the next `model_request`
   * hook reports the whole history as new.
   */
  forgetModelRequestBaseline(sessionId: string): void {
    this.config.hooks?.forgetModelRequestBaseline(sessionId);
  }

  /**
   * The skills active in `messages`, each with its content read again (for
   * `/compact`) through the activator — the path every activation takes, the
   * user's included, so a skill hidden from the model is re-read too — then
   * the result transforms, with an empty history so it is not deduplicated.
   * When the activator no longer knows it (`unavailable`: removed, skills
   * disabled) or the read does not yield it (`unreadable`), the content from
   * the history is used instead. Emits no events: not a turn. `activator`
   * reads through another skill set than the installed one (the NEW set of a
   * context reset, before it is installed); omitted (`undefined`) → the
   * installed one, `null` → none (every skill is `unavailable`).
   */
  async reloadSkills(
    sessionId: string,
    messages: readonly ChatMessage[],
    signal?: AbortSignal,
    through?: SkillActivator | null,
  ): Promise<CarriedSkill[]> {
    const activator = through === undefined ? this.activator : (through ?? undefined);
    const ctx: ToolContext = {
      sessionId,
      signal: signal ?? new AbortController().signal,
      env: this.config.env,
      history: [],
    };
    const skills: CarriedSkill[] = [];
    for (const { name, call, content, resultIndex } of skillActivations(messages)) {
      const stored = { name, call, content, resultIndex };
      // No longer activatable (removed, skills disabled): nothing to read.
      if (!activator?.has(name)) {
        skills.push({ ...stored, source: "unavailable" });
        continue;
      }
      // A read can hang (a pod's exec, a stuck mount) and `readFile` takes no
      // signal: a cancel must still end the compaction and free the busy slot.
      const result = await unlessAborted(
        (async () =>
          this.transformResult(call, await activator.activate(name, ctx), signal, { sessionId }))(),
        signal,
      );
      // Only the skill's own content is fresh: an error, or a result a
      // transform reshaped (no marker), keeps the earlier copy.
      if (!result.isError && skillContentName(result.content) === name) {
        skills.push({ ...stored, content: result.content, source: "fresh" });
      } else {
        skills.push({ ...stored, source: "unreadable" });
      }
    }
    return skills;
  }

  /** Single-shot: run to completion over the system prompt + the given user messages. */
  async *run(
    sessionId: string,
    userMessages: readonly ChatMessage[],
    signal?: AbortSignal,
  ): AsyncGenerator<AgentEvent> {
    const messages = this.startConversation();
    const newFrom = messages.length;
    messages.push(...userMessages);
    yield* this.runMessages(messages, sessionId, signal, undefined, {
      newFrom,
      userMessage: true,
    });
  }

  /**
   * Drive one turn over an existing (mutable) message list — the caller's
   * conversation history — appending the assistant and tool messages it produces.
   *
   * `drainSteering`, when given, is polled at each iteration boundary; any
   * strings it returns are injected as user messages before the next model
   * round (interactive "steering" while a turn is already running).
   *
   * `opts.resumeFrom` resumes a suspended turn instead of starting with a model
   * round (see `RunOptions`); a history not suspended there → `ResumeShapeError`.
   */
  async *runMessages(
    messages: ChatMessage[],
    sessionId: string,
    signal?: AbortSignal,
    drainSteering?: () => readonly (string | SteerItem)[],
    opts: RunOptions = {},
  ): AsyncGenerator<AgentEvent> {
    // One id per turn, minted here and nowhere else: the desktop control lease
    // compares it (docs/feat/desktop-control-d3.md O1), so a missed turn-end can
    // never leave a lease alive — the next turn's id differs.
    const turnId = randomUUID();
    try {
      yield* this.runTurn(messages, sessionId, signal, drainSteering, opts, turnId);
    } finally {
      this.config.onTurnFinished?.(sessionId, turnId);
    }
  }

  /** `runMessages`' body: one turn, under the `turnId` the wrapper minted. */
  private async *runTurn(
    messages: ChatMessage[],
    sessionId: string,
    signal: AbortSignal | undefined,
    drainSteering: (() => readonly (string | SteerItem)[]) | undefined,
    opts: RunOptions,
    turnId: string,
  ): AsyncGenerator<AgentEvent> {
    // Checked before anything runs or is yielded: a wrong resume point is a
    // caller bug, never a reason to re-run a call.
    const resumed =
      opts.resumeFrom !== undefined ? suspendedCalls(messages, opts.resumeFrom) : null;
    if (opts.resumeFrom !== undefined && resumed === null) {
      throw new ResumeShapeError(opts.resumeFrom);
    }
    if (opts.skill !== undefined && opts.resumeFrom !== undefined) {
      throw new Error("a user skill cannot be activated while resuming a suspended turn");
    }
    // A negative limit means "unlimited" (the loop only ends on end_turn /
    // cancel / error); otherwise cap the number of model/tool rounds.
    const configured = this.config.maxIterations ?? DEFAULT_MAX_ITERATIONS;
    const maxIterations = configured < 0 ? Number.POSITIVE_INFINITY : configured;
    // The same for the conversation's token budget: a negative limit is
    // unlimited, so the extra loop condition is always false.
    const configuredTokens = this.config.maxTokens ?? Number.POSITIVE_INFINITY;
    const maxTokens = configuredTokens < 0 ? Number.POSITIVE_INFINITY : configuredTokens;
    /** Whether this conversation has spent its token budget. Checked at a round
     * boundary, like the step cap, so the overshoot is at most one round. */
    const overBudget = (): boolean => this.spendOf(messages) >= maxTokens;
    // A user message — the turn's own, or a steer drained into it — restarts
    // the per-message count of context resets, and the sub-agents' notify
    // budgets (docs/feat/agent-message-two-way.md): a person wrote, so ping-pong
    // with a child is allowed again.
    if (opts.userMessage === true) {
      this.resetsThisMessage = 0;
      this.config.agentJobs?.userMessage();
    }
    const drain = (): readonly SteerItem[] => {
      const texts = (drainSteering?.() ?? []).map(asSteerItem);
      if (texts.length > 0) {
        this.resetsThisMessage = 0;
        this.config.agentJobs?.userMessage();
      }
      return texts;
    };
    // How many times in a row we auto-nudge a stalled model (an empty round:
    // no text, no tool calls) to continue before giving up, so a stall after a
    // tool result doesn't silently end the turn (the user had to type "go on").
    let emptyRounds = 0;
    // `turn_end` hook continues so far this turn (capped at MAX_HOOK_CONTINUES).
    let hookContinues = 0;
    const toolContext: ToolContext = {
      sessionId,
      turnId,
      signal: signal ?? new AbortController().signal,
      env: this.config.env,
      ...(this.config.jobs ? { jobs: this.config.jobs } : {}),
      ...(opts.steer ? { steer: opts.steer } : {}),
      ...(this.config.artifacts ? { artifacts: this.config.artifacts } : {}),
      ...(this.config.toolImages ? { images: this.config.toolImages } : {}),
      history: messages,
      // Dereferences `this.readCapabilities` at CALL time: `setCapabilities`
      // swaps the function, so a mid-turn flip reaches the next call (B5b).
      browserSecrets: () => browserSwitchesOf(this.readCapabilities()).secrets,
    };

    // The user's prompt for `turn_start` hooks, read before any note lands.
    const prompt = lastUserText(messages);
    // From here on, the messages the model has not seen yet: the only ones a
    // context line may ride on (moves past each request as it is sent).
    let unseen = Math.min(opts.newFrom ?? messages.length, messages.length);
    // Where THIS turn began, captured once: the old-image projection reads only
    // `messages[0, turnFrom)`, so every round of the turn sends those bytes
    // identically and the prompt-cache prefix holds
    // (docs/feat/image-old-on-demand.md D2/F1).
    let turnFrom = unseen;
    // The recovery ladder's state for this turn (docs/feat/context-recovery-ladder.md
    // D5): entered at most once; a compaction it installed is named by a later
    // failure. `turnFrom` moves onto the replacement when it commits.
    const ladder: {
      ran: boolean;
      compacted?: { readonly fromTokens: number; readonly toTokens: number };
    } = { ran: false };
    // Project hooks run only once trusted: decided before a fresh turn runs
    // any hook or tool (never on a resumed turn, which already started).
    const runner = this.config.hooks;
    if (opts.resumeFrom === undefined && runner?.needsProjectTrust()) {
      await runner.resolveProjectTrust(
        sessionId,
        opts.askHooksTrust ?? this.config.askHooksTrust,
        signal,
      );
    }

    // A resumed turn first finishes its suspended round — exactly the calls an
    // uninterrupted run would still have run, each asked again — so the round's
    // results follow its assistant message with nothing in between.
    if (resumed) {
      // A reset in it: the fresh history is all unseen (the loop below starts
      // at round 0 anyway).
      if (
        (yield* this.runToolCalls(resumed, messages, toolContext, signal, {
          beforeRun: opts.beforeRun,
          beforeResumedCall: opts.beforeResumedCall,
        })) === "context_reset"
      ) {
        unseen = 0;
      }
    }

    // The user's `/name`: its `skill` round goes right after their message and
    // before anything else is injected, so the model's first round sees it.
    if (opts.skill !== undefined) {
      yield* this.runUserSkill(opts.skill, messages, toolContext, signal);
    }

    // Surface any background jobs that finished since the last turn: emit an
    // event for the frontend and inject a note so the model knows to react.
    // (After a resumed round, never inside it: a note between an assistant's
    // tool calls and their results is an invalid history.)
    const flushedAtStart = this.flushBackgroundExits(messages);
    for (const event of flushedAtStart.events) {
      yield event;
    }

    // The stale-wake guard (owner Q4 a): a client arms a continuation on a
    // child's note NOTICE, which may land while this turn is already running.
    // The note was then delivered mid-turn (below), so this continuation has
    // nothing new to answer: end it at once, with no model request. Narrow on
    // purpose — only a continuation (no user message, no resume, no skill), only
    // after a mid-turn note, only over a history ending in a final answer, and
    // only when nothing was flushed at this start.
    if (
      this.notesFlushedMidTurn &&
      opts.userMessage !== true &&
      opts.resumeFrom === undefined &&
      opts.skill === undefined &&
      flushedAtStart.events.length === 0 &&
      endsWithFinalAnswer(messages)
    ) {
      this.notesFlushedMidTurn = false;
      const early = drain();
      if (early.length === 0) {
        yield { type: "turn_end", reason: "end_turn" };
        return;
      }
      for (const item of early) {
        messages.push(steerMessage(item));
        yield steerEvent(item);
      }
    }
    this.notesFlushedMidTurn = false;
    // Q4 (a) holds at the START too: a client arms on a note's NOTICE, so two
    // notices in one stretch (a child's parallel calls, or two children) arm TWO
    // continuations; the first turn's start flush takes BOTH notes, and the
    // second continuation would then run a model round over nothing new. So a
    // start flush that delivered a note counts as the note having been consumed.
    if (flushedAtStart.deliveredNote) {
      this.notesFlushedMidTurn = true;
    }

    // `turn_start` hooks: not on a resumed turn, which already started (R4).
    // A cancel during them is handled by the loop's first check.
    const hooks = this.config.hooks;
    if (opts.resumeFrom === undefined && hooks?.hasAny("turn_start")) {
      const start = await hooks.turnStart({
        sessionId,
        prompt,
        ...(signal ? { signal } : {}),
      });
      for (const note of start.notes) {
        messages.push({ role: "user", content: note });
        yield { type: "context_note", text: note, reason: "hook" };
      }
      if (start.stop) {
        const text = hookNote("turn_start", `turn stopped: ${start.reason}`);
        messages.push({ role: "user", content: text });
        yield { type: "context_note", text, reason: "hook" };
        // A steer accepted while the hook ran is kept and echoed, never
        // accepted and then dropped — but gets NO model round: the stop holds,
        // and the steer must not reach the model without passing `turn_start`
        // (the user's next message starts a turn that runs it). Same no-await
        // invariant as the late-steer drain: nothing awaits from here to `turn_end`.
        for (const steer of drain()) {
          messages.push(steerMessage(steer));
          yield steerEvent(steer);
        }
        yield { type: "turn_end", reason: "end_turn" };
        return;
      }
    }

    // The round the budget counts from: an accepted context reset restarts it
    // ("fresh context, fresh rounds"). `iteration` stays the turn's round
    // index (the `model_request` hook's).
    let budgetFrom = 0;
    /** Re-asks spent on a tool call leaked as text, per turn (`MAX_LEAK_REASKS`). */
    let leakReasks = 0;
    /** Re-asks spent on a reply cut at the output limit, per turn (`MAX_TRUNCATION_REASKS`). */
    let truncationReasks = 0;
    /**
     * Whether ANY of this turn's replies carried text. A later empty round must
     * not report `empty_turn` then: the turn did produce something (a cut reply's
     * text is kept, owner Q1a), so the honest end is silence on that count.
     */
    let turnSaidSomething = false;
    /**
     * This turn's voice profile (docs/feat/voice-conversation.md §4, C3):
     * `null` = not a voice turn, so no line and no `reasoning`. A voice steer
     * accepted later re-marks the rest of the turn (`voiceMark`), with its own
     * `reasoning` and a REOPENED reasoning-off window — the loop owns that
     * window, because only it knows whether a tool call has run.
     */
    let voice: VoiceReasoning | null = opts.voice?.reasoning ?? null;
    /** A tool call has run in this turn: the reasoning-off window is closed. */
    let toolCalled = false;
    const markVoice = (): void => {
      const mark = opts.voiceMark?.();
      if (mark === undefined) {
        return;
      }
      voice = mark.reasoning;
      // A voice steer REOPENS the window at this round: the person just spoke
      // again, so its answer is wanted now, whatever ran before it.
      if (mark.restarted) {
        toolCalled = false;
      }
    };
    /** The voice fields of the request about to be built (never in the history). */
    const voiceRequest = (
      messages: ChatMessage[],
    ): { readonly messages: ChatMessage[]; readonly reasoning?: "off" } => {
      markVoice();
      if (voice === null) {
        return { messages };
      }
      const reasoning = voiceReasoning({ reasoning: voice, toolCalled });
      return {
        messages: withSpokenLine(messages),
        ...(reasoning !== undefined ? { reasoning } : {}),
      };
    };
    // Attached images become files the model can open — BEFORE the loop, so the
    // drain → request stretch of each round stays synchronous; a cancel ends the
    // turn at the loop's first check and the rest is tried next turn. The source
    // is `attachmentFiles` where the model's bytes are not here (a pod
    // `--model-proxy`: only the save step may read the laptop's copy).
    const fileSource = this.config.attachmentFiles ?? this.config.attachments;
    if (fileSource !== undefined && this.config.env !== undefined) {
      await saveImages(messages, this.config.env, fileSource, this.savedImages, signal);
    }
    for (let iteration = 0; iteration - budgetFrom < maxIterations && !overBudget(); iteration++) {
      if (signal?.aborted) {
        this.notifyTurnEnd(sessionId, "cancelled");
        yield { type: "turn_end", reason: "cancelled" };
        return;
      }
      // The server's window (docs/feat/context-exhaustion-s2.md D3), memoised
      // per provider: the round's only new await, BEFORE the steering drain, so
      // the drain → build stretch below stays synchronous.
      const server = await this.serverWindow();
      if (signal?.aborted) {
        this.notifyTurnEnd(sessionId, "cancelled");
        yield { type: "turn_end", reason: "cancelled" };
        return;
      }

      // Inject any user messages queued since the last boundary (steering).
      for (const item of drain()) {
        messages.push(steerMessage(item));
        yield steerEvent(item);
      }
      // A child's note, and a SUB-AGENT's exit, that arrived while this turn ran
      // are delivered HERE, at the round boundary, in the same turn
      // (docs/feat/agent-message-two-way.md, docs/fix/subagent-error-report.md):
      // it is a steer the parent must see before its next step, never a wake.
      const midNotes = this.flushMidTurn(messages);
      if (midNotes.length > 0) {
        this.notesFlushedMidTurn = true;
        for (const event of midNotes) {
          yield event;
        }
      }

      // The round's capability snapshot (docs/feat/session-capabilities.md),
      // read ONCE: the request is built from it and this round's calls are
      // judged against it, so a toggle while it streams applies from the next
      // round (F1/F2) and rapid toggles coalesce.
      const caps = this.capabilities();
      const tools = this.projectedTools(caps, messages);
      // A warned provider is told ONCE that sensors carry health data, before
      // the tools first travel (D5/F8). The text is read per round, so a model
      // switch to another warned host raises its own notice (F10).
      for (const def of tools) {
        const text = this.config.tools.get(def.name)?.offerNotice?.();
        if (text !== undefined && !this.shownPrivacyNotices.has(text)) {
          this.shownPrivacyNotices.add(text);
          yield { type: "privacy_notice", text };
        }
      }
      // A prune batch first (it changes what is sent), so the context line
      // below reports the request the model actually gets.
      this.maybePrune(messages, tools, caps, turnFrom, server);
      this.noteContextUsage(messages, unseen, tools, caps, turnFrom, server);
      // The model's copy: stored context lines rendered into `content`, always
      // (enabled or not), so every request repeats the same bytes for a
      // message an earlier one sent — the provider's prompt cache holds.
      const history = this.requestHistory(messages, caps, turnFrom);
      const view = modelView(history);
      const voiceTurn = voiceRequest(view.messages);
      let request: ChatRequest = {
        // The live status line (a workflow run's) at the TAIL, request only.
        messages: withStatusLine(voiceTurn.messages, opts.statusLine?.()),
        tools,
        ...(this.config.temperature !== undefined ? { temperature: this.config.temperature } : {}),
        ...(signal ? { signal } : {}),
        ...(this.config.attachments ? { attachments: this.config.attachments } : {}),
        ...(voiceTurn.reasoning !== undefined ? { reasoning: voiceTurn.reasoning } : {}),
      };
      if (view.repairs !== null) {
        yield { type: "history_repaired", ...view.repairs };
      }
      const sent = messages.length;
      unseen = sent;
      // Size the request to the room left (docs/feat/context-exhaustion-s2.md
      // D1/D2/D5): nothing fits → not sent, the turn ends saying why.
      const budget = await this.planRequest(messages, history, request, server, signal);
      // Room left, said to the model (docs/feat/context-recovery-ladder.md D2/D3):
      // request-only, at the TAIL, every round in the zone — never in `messages`,
      // never saved (Q5). Only where `context_reset` is actually offered.
      const instruction = pressureInstruction(
        budget,
        this.config.contextReset !== undefined &&
          tools.some((tool) => tool.name === CONTEXT_RESET_TOOL_NAME),
      );
      if (instruction !== undefined) {
        request = {
          ...request,
          messages: [...request.messages, { role: "user", content: instruction }],
        };
      }
      if (budget?.level === "full") {
        if (signal?.aborted) {
          this.notifyTurnEnd(sessionId, "cancelled");
          yield { type: "turn_end", reason: "cancelled" };
          return;
        }
        const outcome = yield* this.recoverContext({
          sessionId,
          messages,
          tools,
          caps,
          turnFrom,
          server,
          signal,
          stage: "preflight",
          used: budget.promptTokens,
          window: budget.window,
          ladder,
        });
        if (outcome.kind === "retry") {
          if (outcome.compacted !== undefined) {
            ladder.compacted = outcome.compacted;
          }
          budgetFrom++;
          unseen = 0;
          turnFrom = outcome.turnFrom;
          continue;
        }
        if (outcome.kind === "cancelled") {
          this.notifyTurnEnd(sessionId, "cancelled");
          yield { type: "turn_end", reason: "cancelled" };
          return;
        }
        throw outcome.error;
      }
      if (budget !== undefined && this.config.model.maxOutputTokens !== undefined) {
        request = { ...request, maxTokens: budget.maxTokens };
      }
      /** The round's measured usage, for the stop classifier. */
      let roundUsage: Usage | undefined;

      let text = "";
      const toolCalls: ToolCall[] = [];
      /** Why the provider's stream ended; `undefined` from a provider that does not say. */
      let stopReason: ModelStopReason | undefined;
      /**
       * The model's own reasoning for this round, as its provider must get it
       * back (docs/fix/reasoning-echo.md D4). Opaque here: only stored on the
       * assistant message; the provider that produced it decides the echo.
       */
      let reasoning: ReasoningRecord | undefined;
      /** How long this round thought: a placeholder kept with its message (thought-placeholder). */
      const thinking = new ThinkingClock(this.config.now ?? (() => performance.now()));
      this.notifyModelRequest(sessionId, iteration, request);
      const roundTrace = new ModelRoundTrace(
        this.config.trace,
        this.config.now ?? (() => performance.now()),
      );
      try {
        for await (const event of this.config.model.stream(request)) {
          thinking.see(event);
          roundTrace.see(event);
          switch (event.type) {
            case "text":
              text += event.delta;
              yield { type: "text", delta: event.delta };
              break;
            case "reasoning":
              yield { type: "reasoning", delta: event.delta };
              break;
            case "tool_call":
              toolCalls.push(event.toolCall);
              break;
            case "done":
              stopReason = event.stopReason;
              reasoning = event.reasoning;
              roundUsage = event.usage;
              if (event.usage) {
                this.anchorContext(messages, sent, event.usage);
                this.addSpend(messages, event.usage);
                // `round`/`messages` ride the event too (docs/feat/token-usage-log.md):
                // the daemon logs them per round; the provider's own numbers are
                // `usage`, unchanged for every other consumer.
                yield { type: "usage", usage: event.usage, round: iteration, messages: sent };
              }
              break;
          }
        }
        roundTrace.finish(true);
      } catch (error) {
        roundTrace.finish(false);
        // A mid-stream abort rejects the underlying fetch/stream read with an
        // AbortError. Turn it into the clean cancellation path (not an error the
        // frontend renders as a failed turn); any other error propagates.
        if (signal?.aborted) {
          this.notifyTurnEnd(sessionId, "cancelled");
          yield { type: "turn_end", reason: "cancelled" };
          return;
        }
        // The model leaked a tool call as text — DSML or Qwen/Hermes
        // `<tool_call>` (docs/fix/deepseek-dsml-leak.md,
        // docs/fix/qwen-xml-toolcall-leak.md): not an answer, so never stored as
        // one. Tell the model how to call for real and run the round again —
        // bounded to ONE re-ask, shared by both formats (a second leak is a
        // model-side failure the user must see, not a loop to sit in).
        // `continue` needs no history fixup: nothing was pushed for this round.
        if (error instanceof ToolCallLeakError && leakReasks < MAX_LEAK_REASKS) {
          leakReasks++;
          yield { type: "dsml_leak", text: error.note };
          messages.push({ role: "user", content: error.note });
          // The re-ask replaces the leaked round, not the turn's budget for
          // real work: `budgetFrom` moves WITH the iteration, so the next round
          // costs what this one would have (the `context_reset` shape, one
          // step). Moving it DOWN would spend TWO steps on the re-ask, since
          // `continue` increments `iteration` as well — a small cap is then gone
          // before any work (docs/fix/reask-budget-and-compact-length.md).
          budgetFrom++;
          continue;
        }
        // A tool-call leak is NOT an answer: the text is dropped, never pushed,
        // so a second leak fails the turn without storing markup as the
        // assistant's reply. A failure after other text was streamed (a lost
        // model connection) keeps what the user already saw, so a later attach
        // or resume shows it too (docs/fix/detach-live.md round 10, owner B).
        if (text !== "" && !(error instanceof ToolCallLeakError)) {
          messages.push({ role: "assistant", content: text, ...thinking.fact() });
        }
        // The server refused the prompt as too large for its window
        // (docs/feat/context-exhaustion-s2.md D4): say so, in its own words —
        // with no known window too, where the message carries no size at all
        // rather than the default the user never chose
        // (docs/fix/context-window-engines.md D4).
        if (classifyStop({ error, produced: false }) === "server_refused_context") {
          const serverMessage = error instanceof Error ? error.message : String(error);
          if (budget === undefined) {
            throw new ContextFullError("refused", undefined, undefined, serverMessage);
          }
          const outcome = yield* this.recoverContext({
            sessionId,
            messages,
            tools,
            caps,
            turnFrom,
            server,
            signal,
            stage: "refused",
            used: budget.promptTokens,
            window: budget.window,
            serverMessage,
            ladder,
          });
          if (outcome.kind === "retry") {
            if (outcome.compacted !== undefined) {
              ladder.compacted = outcome.compacted;
            }
            budgetFrom++;
            unseen = 0;
            turnFrom = outcome.turnFrom;
            continue;
          }
          if (outcome.kind === "cancelled") {
            this.notifyTurnEnd(sessionId, "cancelled");
            yield { type: "turn_end", reason: "cancelled" };
            return;
          }
          throw outcome.error;
        }
        throw error;
      }

      // The provider may complete normally *after* the abort (a batch fallback,
      // a third-party provider that swallows its signal, or an Esc landing just
      // after the last event). Don't keep the late reply or run its tools — end
      // the turn cancelled. (Providers that THROW on abort take the catch above.)
      if (signal?.aborted) {
        this.notifyTurnEnd(sessionId, "cancelled");
        yield { type: "turn_end", reason: "cancelled" };
        return;
      }

      // A stream with NO stop reason at all ended mid-reply: missing data, not a
      // short answer (owner Q2a), so the turn FAILS. The text already shown is
      // kept in the history, as in the provider-throw path below — this is a
      // decision on a completed stream, not a throw from the provider
      // (docs/fix/truncated-reply-silent.md).
      if (stopReason === "other") {
        // Never retried: a stream that was cut is missing data, not a short
        // answer, so no re-ask follows (owner Q2a).
        yield { type: "turn_notice", cause: "stream_cut", action: "none", outcome: "failed" };
        if (text !== "") {
          messages.push({ role: "assistant", content: text, ...thinking.fact() });
        }
        throw new ModelStreamCutError("no-stop-reason", text.trim() !== "");
      }

      // A `length` stop at a full WINDOW is not the output limit
      // (docs/feat/context-exhaustion-s2.md D4): no re-ask can fit, so the turn
      // ends saying so. The text already streamed is kept, as in the cut paths;
      // a tool call cut this way is never run. With the cap unknown no clamp
      // was SENT, so the plan cannot claim the window set it (`clamped: false`):
      // only measured usage can then say "full" — no usage, `output_limit`,
      // today's behaviour.
      if (
        budget !== undefined &&
        stopReason === "length" &&
        isContextFull(
          classifyStop({
            stopReason,
            usage: roundUsage,
            budget:
              this.config.model.maxOutputTokens !== undefined
                ? budget
                : { ...budget, clamped: false },
            produced: text.trim() !== "" || toolCalls.length > 0,
          }),
        )
      ) {
        if (text !== "") {
          messages.push({ role: "assistant", content: text, ...thinking.fact() });
        }
        const measured = (roundUsage?.promptTokens ?? 0) + (roundUsage?.completionTokens ?? 0);
        const outcome = yield* this.recoverContext({
          sessionId,
          messages,
          tools,
          caps,
          turnFrom,
          server,
          signal,
          stage: "length",
          used: measured > 0 ? measured : budget.promptTokens,
          window: budget.window,
          ladder,
        });
        if (outcome.kind === "retry") {
          if (outcome.compacted !== undefined) {
            ladder.compacted = outcome.compacted;
          }
          budgetFrom++;
          unseen = 0;
          turnFrom = outcome.turnFrom;
          continue;
        }
        if (outcome.kind === "cancelled") {
          this.notifyTurnEnd(sessionId, "cancelled");
          yield { type: "turn_end", reason: "cancelled" };
          return;
        }
        throw outcome.error;
      }

      // A reply cut at the output limit (`finish_reason: "length"`) is real work,
      // just unfinished. Never run its tool call: the arguments may be partial
      // JSON (measured: 17 rounds on one cut call), so it is refused exactly as
      // `AnthropicProvider` already refuses one (case 5).
      if (stopReason === "length" && toolCalls.length > 0) {
        // Refused outright, so no re-ask follows either.
        yield { type: "turn_notice", cause: "output_limit", action: "none", outcome: "failed" };
        throw new ModelStreamCutError("cut-tool-call", text.trim() !== "", {
          toolCalls: toolCalls.length,
          argumentBytes: toolCalls.reduce((n, call) => n + call.arguments.length, 0),
        });
      }

      // A reply cut at the output limit: keep whatever text it managed as the
      // answer (it is real work, just unfinished), show the notice, and re-ask
      // ONCE from where it stopped (owner Q1a — the bounded `dsml_leak` shape).
      // With NO text either, the same one re-ask applies: an empty `length`
      // round is not the model's choice to say nothing (case 3).
      const cutByLength = stopReason === "length";
      if (cutByLength) {
        // Only the loop knows whether a re-ask is still available: a bounded
        // budget may already be spent, and a frontend guessing it from the
        // cause promised a continuation that never came (Review MEDIUM-2).
        const retrying = truncationReasks < MAX_TRUNCATION_REASKS;
        yield {
          type: "turn_notice",
          cause: "output_limit",
          action: retrying ? "continue" : "none",
          outcome: retrying ? "retrying" : "failed",
        };
      }

      // Only a round that reached a normal end stores its reasoning: the throw
      // paths above (a failed or cut stream) never do (D4).
      const echo = reasoning ? { reasoning } : {};
      messages.push(
        toolCalls.length > 0
          ? { role: "assistant", content: text, toolCalls, ...thinking.fact(), ...echo }
          : { role: "assistant", content: text, ...thinking.fact(), ...echo },
      );

      // Any real progress (text or a tool call) resets the stall counter.
      if (toolCalls.length > 0 || text.trim() !== "") {
        emptyRounds = 0;
      }
      // §4 (a): a voice turn's "answer fast" window closes at its FIRST tool
      // call — the model asked for real work, so the rounds after it reason as
      // configured, for the rest of the turn.
      if (toolCalls.length > 0) {
        toolCalled = true;
      }
      if (text.trim() !== "") {
        turnSaidSomething = true;
      }
      // A round with tool calls is kept as is: commit it. (Not without tool
      // calls: an empty round's message is popped again below.)
      if (toolCalls.length > 0) {
        yield { type: "history_commit" };
      }

      if (toolCalls.length === 0) {
        // `turn_end` hooks may ask for another round (R2: at most 3 per turn).
        // Awaited HERE, before the late-steer drain: anything queued while a
        // hook runs is drained below, so the no-await invariant holds. Not on
        // a stalled (empty) round — the nudge handles that.
        const stalled = text.trim() === "" && emptyRounds < MAX_EMPTY_CONTINUES;
        if (!stalled && hooks?.hasAny("turn_end") && hookContinues < MAX_HOOK_CONTINUES) {
          const end = await hooks.turnEnd({
            sessionId,
            reason: "end_turn",
            lastAssistantMessage: text,
            continued: hookContinues,
            ...(signal ? { signal } : {}),
          });
          if (signal?.aborted) {
            this.notifyTurnEnd(sessionId, "cancelled");
            yield { type: "turn_end", reason: "cancelled" };
            return;
          }
          if (end.continue) {
            hookContinues++;
            const note = hookNote("turn_end", end.reason);
            messages.push({ role: "user", content: note });
            yield { type: "context_note", text: note, reason: "hook" };
            continue;
          }
        }
        // Before ending, handle anything the user queued during the reply so a
        // last-moment steer is not dropped — inject it and run another round.
        // INVARIANT: from this drain to the `turn_end` yield (and on through the
        // daemon's `HostedSession.finishTurn` clearing its controller and fanning
        // `turn_end` out to every attached client, never awaited) there must be
        // NO `await` — no end-of-turn hook, no async persist. (`serve`'s
        // turn-end write is `persister.schedule` inside the synchronous
        // `finishTurn`: a capture, never awaited — never `await` a flush there.) A transport message
        // is a macrotask and cannot interleave, so a remote `session/enqueue` is
        // either drained here or rejected as `NoTurnRunning`. An await here
        // reopens a window where it is accepted and then silently dropped.
        // Pinned by the daemon test "no macrotask fits between the last
        // steering drain and the turn's end"; the `max_iterations` path below
        // keeps the same invariant.
        const late = drain();
        const lateNotes = this.flushMidTurn(messages);
        if (late.length > 0 || lateNotes.length > 0) {
          for (const item of late) {
            messages.push(steerMessage(item));
            yield steerEvent(item);
          }
          if (lateNotes.length > 0) {
            this.notesFlushedMidTurn = true;
            for (const event of lateNotes) {
              yield event;
            }
          }
          continue;
        }
        // Empty round (no text, no tool calls): the model stalled — it stopped
        // after a tool result instead of continuing. Nudge it to carry on, a
        // bounded number of times, rather than ending the turn with nothing
        // (which forced the user to type "go on" to un-stick it). The nudge is
        // internal: it is not surfaced as a `steer` event.
        //
        // A CUT reply (`length`) is not the model's choice to stop: whatever it
        // managed is the answer (text) or nothing at all (empty), and either way
        // it gets ONE re-ask from where it stopped — not the stall nudge, so a
        // cut round never spends `MAX_EMPTY_CONTINUES`. Bounded to ONE: a
        // truncation caused by a full context re-truncates at once, so a second
        // would loop. The `turn_notice` above already told the user.
        if (cutByLength && truncationReasks < MAX_TRUNCATION_REASKS) {
          truncationReasks++;
          if (text.trim() === "") {
            messages.pop(); // drop the empty assistant turn; keep history clean
          }
          messages.push({ role: "user", content: TRUNCATION_REASK_NOTE });
          yield { type: "context_note", text: TRUNCATION_REASK_NOTE, reason: "continue" };
          // The re-ask replaces the cut round, not the turn's budget for real
          // work: `budgetFrom` moves WITH the iteration, so the next round costs
          // what this one would have (the `context_reset` shape, one step).
          budgetFrom++;
          continue;
        }
        if (text.trim() === "" && emptyRounds < MAX_EMPTY_CONTINUES) {
          emptyRounds++;
          messages.pop(); // drop the empty assistant turn; keep history clean
          if (messages.at(-1)?.content !== CONTINUE_NUDGE) {
            messages.push({ role: "user", content: CONTINUE_NUDGE });
            yield { type: "context_note", text: CONTINUE_NUDGE, reason: "continue" };
          }
          continue;
        }
        // Nothing was produced and nothing is left to try: SAY so. Before this
        // the turn ended in complete silence and the TUI looked hung
        // (`agent4.ts`: 3 model calls, no user-visible event at all). Only when
        // the WHOLE turn said nothing — a cut reply's text was already shown.
        if (text.trim() === "" && !turnSaidSomething) {
          yield { type: "empty_turn" };
        }
        // A spent token budget still ends the turn honestly, even when the
        // child answers in prose on that very round: the cap is why it ended.
        const clean: AgentStopReason = overBudget() ? "max_token_budget" : "end_turn";
        if (clean !== "end_turn") {
          this.notifyTurnEnd(sessionId, clean);
        }
        yield { type: "turn_end", reason: clean };
        return;
      }

      if (
        (yield* this.runToolCalls(toolCalls, messages, toolContext, signal, {
          beforeRun: opts.beforeRun,
          capabilities: caps,
        })) === "context_reset"
      ) {
        budgetFrom = iteration + 1;
        // The model has seen nothing of the fresh history: its context line
        // may ride on any of it (the next request's).
        unseen = 0;
      }
    }

    // The cap was hit. If the user cancelled while the last tool ran (after the
    // iteration-top check, before the final stream below could even start), the
    // cancel wins over the `max_iterations` report. (An abort *during* the final
    // stream is handled inside it, below.)
    if (signal?.aborted) {
      this.notifyTurnEnd(sessionId, "cancelled");
      yield { type: "turn_end", reason: "cancelled" };
      return;
    }
    // WHY the loop ended: a spent token budget is never blamed on steps (a
    // spend-shaped stop must say so), and when both are spent in the same
    // boundary the token one is the honest answer.
    const capped: AgentStopReason = overBudget() ? "max_token_budget" : "max_iterations";
    // The same in prose: a token-capped child told about a step limit would be
    // told a falsehood, and it is what the report it writes is shaped by.
    const nudge =
      capped === "max_token_budget"
        ? "You've reached the token budget for this task. Give your final answer/report now, " +
          "using what you've gathered so far. Do not call any tools."
        : "You've reached the step limit. Give your final answer/report now, " +
          "using what you've gathered so far. Do not call any tools.";

    // Out of iterations. Give the model ONE final turn with no tools offered, so
    // it must deliver its answer/report in prose instead of calling yet another
    // tool. Without this, a turn (or a sub-agent) that spent its whole budget on
    // tool calls ends with no visible result at all ("stopped without a report").
    // Best-effort: any failure still ends the turn as `max_iterations`.
    if (!signal?.aborted) {
      // Anything queued during the last allowed round is injected first, so the
      // final report can address it (no round is left to run it otherwise).
      for (const item of drain()) {
        messages.push(steerMessage(item));
        yield steerEvent(item);
      }
      // That drain may have carried a voice steer, so this report is part of a
      // voice turn: consume the mark here too. This is the ONE request the loop
      // builds by hand, and skipping it answered a spoken person unspeakably.
      markVoice();
      try {
        // No tools are sent, but the system prompt is: its catalog is projected.
        const finalHistory = this.requestHistory(messages, this.capabilities(), turnFrom);
        const view = modelView(finalHistory);
        if (view.repairs !== null) {
          yield { type: "history_repaired", ...view.repairs };
        }
        const nudgeMessage: ChatMessage = { role: "user", content: nudge };
        const finalMessages: ChatMessage[] = [
          // The status line before the nudge, so the nudge stays the last word.
          ...withStatusLine(
            voice === null ? view.messages : withSpokenLine(view.messages),
            opts.statusLine?.(),
          ),
          nudgeMessage,
        ];
        let finalText = "";
        let finalRequest: ChatRequest = {
          messages: finalMessages,
          ...(this.config.temperature !== undefined
            ? { temperature: this.config.temperature }
            : {}),
          ...(signal ? { signal } : {}),
          ...(this.config.attachments ? { attachments: this.config.attachments } : {}),
          // No `reasoning`: this call exists because the turn SPENT its rounds on
          // tool calls, so a voice turn's reasoning-off window is closed — only
          // the spoken line still applies to it.
        };
        // Sized like a round (docs/feat/context-exhaustion-s2.md): nothing fits
        // → not sent; the throw lands in the catch below, and the turn still
        // ends as `max_iterations`.
        const finalBudget = await this.planRequest(
          messages,
          [...finalHistory, nudgeMessage],
          finalRequest,
          await this.serverWindow(),
          signal,
        );
        if (finalBudget?.level === "full") {
          throw new ContextFullError("preflight", finalBudget.promptTokens, finalBudget.window);
        }
        if (finalBudget !== undefined && this.config.model.maxOutputTokens !== undefined) {
          finalRequest = { ...finalRequest, maxTokens: finalBudget.maxTokens };
        }
        this.notifyModelRequest(sessionId, "final", finalRequest);
        const finalThinking = new ThinkingClock(this.config.now ?? (() => performance.now()));
        /** The report's own reasoning, stored with it (D4). */
        let finalReasoning: ReasoningRecord | undefined;
        const finalTrace = new ModelRoundTrace(
          this.config.trace,
          this.config.now ?? (() => performance.now()),
        );
        for await (const event of this.config.model.stream(finalRequest)) {
          finalTrace.see(event);
          finalThinking.see(event);
          if (event.type === "done") {
            finalReasoning = event.reasoning;
          }
          if (event.type === "text") {
            finalText += event.delta;
            yield { type: "text", delta: event.delta };
          } else if (event.type === "reasoning") {
            yield { type: "reasoning", delta: event.delta };
          } else if (event.type === "done" && event.usage) {
            // The forced report is a real model call and its tokens are really
            // spent: count them, or a step-capped pass leaks a whole context
            // and the NEXT pass (a `twoWay` continuation) runs a productive
            // round it should have been refused.
            this.addSpend(messages, event.usage);
            yield {
              type: "usage",
              usage: event.usage,
              final: true,
              messages: finalMessages.length,
            };
          }
          // tool_call events are ignored: no tools were offered.
        }
        finalTrace.finish(true);
        // The final stream may complete after an abort (mirrors the post-stream
        // check above): the cancel wins over the `max_iterations` report, and
        // the late reply is not kept (providers that THROW take the catch below).
        if (signal?.aborted) {
          this.notifyTurnEnd(sessionId, "cancelled");
          yield { type: "turn_end", reason: "cancelled" };
          return;
        }
        // Persist only the summary (not the synthetic nudge), so history stays clean.
        if (finalText.trim() !== "") {
          messages.push({
            role: "assistant",
            content: finalText,
            ...finalThinking.fact(),
            ...(finalReasoning ? { reasoning: finalReasoning } : {}),
          });
        }
      } catch (error) {
        if (signal?.aborted) {
          this.notifyTurnEnd(sessionId, "cancelled");
          yield { type: "turn_end", reason: "cancelled" };
          return;
        }
        // Otherwise fall through: the turn still ends as max_iterations below.
      }
      // Queued DURING the final report: no round is left to answer it, but it
      // is kept in the history (the model sees it next turn) rather than being
      // accepted and then dropped by the next send's reset. Same no-await
      // invariant as the late-steer drain above: nothing awaits from here to
      // `turn_end`.
      for (const item of drain()) {
        messages.push(steerMessage(item));
        yield steerEvent(item);
      }
    }

    this.notifyTurnEnd(sessionId, capped);
    yield { type: "turn_end", reason: capped };
  }

  /**
   * Before a request: when the context has crossed a new step since the last
   * line, put the current count on the LAST user/tool message the model has
   * not seen (index >= `unseen`) — a copy replacing it, its other fields kept.
   * None such → no line now; the next one carries it. Synchronous.
   */
  private noteContextUsage(
    messages: ChatMessage[],
    unseen: number,
    tools: NonNullable<ChatRequest["tools"]>,
    caps: SessionCapabilities,
    turnFrom: number,
    server?: number,
  ): void {
    const awareness = this.config.contextAwareness;
    if (!awareness) {
      return;
    }
    // The server's smaller window wins (docs/feat/context-exhaustion-s2.md D7).
    const window = effectiveWindow(awareness.window, server);
    let target = -1;
    for (let i = messages.length - 1; i >= unseen; i--) {
      const role = messages[i]?.role;
      if (role === "user" || role === "tool") {
        target = i;
        break;
      }
    }
    const message = messages[target];
    if (message === undefined) {
      return;
    }
    const current: ContextUsage = {
      used: estimateUsed(
        this.requestHistory(messages, caps, turnFrom),
        tools,
        this.anchors.get(messages),
        awareness.counter ?? this.counter,
      ),
      window,
    };
    if (shouldEmit(current, lastEmitted(messages), awareness.stepPercent)) {
      messages[target] = { ...message, contextUsage: current };
    }
  }

  /** The provider measured the request of `messages[0, sent)`: anchor the next estimate there. */
  private anchorContext(messages: ChatMessage[], sent: number, usage: Usage): void {
    const stored = messages[sent - 1];
    // The request carried the model's copy of a message with path lines.
    const ref = stored === undefined ? undefined : (this.savedCopies.get(stored) ?? stored);
    // 0 = the provider did not report it (`?? 0`): keep estimating.
    if (usage.promptTokens > 0 && ref !== undefined) {
      this.anchors.set(messages, { promptTokens: usage.promptTokens, len: sent, ref });
    }
  }

  /** Tokens this conversation has spent (`prompt + completion`, cache included). */
  private spendOf(messages: ChatMessage[]): number {
    return this.spend.get(messages)?.tokens ?? 0;
  }

  /**
   * Add one model call's spend to the conversation's running total — the same
   * `done`-with-usage branch as `anchorContext`, so every call that is measured
   * is counted, the forced final report's included. Keyed by the CONVERSATION
   * array: a continuation pass cannot refill its budget, and a `context_reset`
   * un-spends nothing (it restarts rounds, not tokens).
   */
  private addSpend(messages: ChatMessage[], usage: Usage): void {
    const entry = this.spend.get(messages);
    const spent = (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0);
    if (entry === undefined) {
      this.spend.set(messages, { tokens: spent });
    } else {
      entry.tokens += spent;
    }
  }

  /**
   * The server's context window, when a budget is configured and the provider
   * can probe one (memoised by the provider: one probe per instance). Never
   * rejects (docs/feat/context-exhaustion-s2.md D3).
   */
  private async serverWindow(): Promise<number | undefined> {
    if (this.config.contextBudget === undefined) {
      return undefined;
    }
    const probe = this.config.model.serverContextWindow;
    if (probe === undefined) {
      return undefined;
    }
    try {
      return await probe.call(this.config.model);
    } catch {
      return undefined;
    }
  }

  /**
   * The plan of one request (docs/feat/context-exhaustion-s2.md D1/D5), or
   * `undefined` with no `contextBudget`. A `full` estimate is checked ONCE
   * with the provider's exact count (bounded): a heuristic over-estimate must
   * not refuse a request that fits. Still `full` → the caller does not send it.
   */
  private async planRequest(
    messages: ChatMessage[],
    history: readonly ChatMessage[],
    request: ChatRequest,
    server: number | undefined,
    signal: AbortSignal | undefined,
  ): Promise<ContextBudget | undefined> {
    const configured = this.config.contextBudget;
    if (configured === undefined || !(configured.window > 0)) {
      return undefined;
    }
    // A default window with no server window is nobody's limit: a 200k model
    // left on the 128k default must not be clamped or refused (review round 1, M1).
    const serverKnown = server !== undefined && Number.isInteger(server) && server > 0;
    if (!serverKnown && configured.window === configured.implicitWindow) {
      return undefined;
    }
    const window = this.budgetWindow(configured, server);
    const configuredMaxTokens = this.config.model.maxOutputTokens;
    const plan = (promptTokens: number): ContextBudget =>
      planContextBudget({ window, promptTokens, configuredMaxTokens });
    const estimated = plan(
      estimateUsed(history, request.tools ?? [], this.anchors.get(messages), this.counter),
    );
    if (estimated.level !== "full") {
      return estimated;
    }
    const exact = await countTokensBounded(
      this.config.model,
      {
        messages: request.messages,
        ...(request.tools ? { tools: request.tools } : {}),
        ...(this.config.attachments ? { attachments: this.config.attachments } : {}),
      },
      signal,
      CONTEXT_COUNT_TIMEOUT_MS,
    );
    return exact === undefined ? estimated : plan(exact);
  }

  /**
   * The size of the request `messages` would become now — the context a client
   * shows BEFORE any turn measured it (docs/feat/tui-target-badge.md). Counted
   * by the provider without generating when it can (`countTokens`, bounded by
   * `timeoutMs`); otherwise (cannot, failed, too slow, `signal` aborted) the
   * estimate, silently. Never throws.
   */
  async contextUsage(
    messages: ChatMessage[],
    signal?: AbortSignal,
    timeoutMs: number = CONTEXT_COUNT_TIMEOUT_MS,
  ): Promise<{
    readonly used: number;
    readonly exact: boolean;
    readonly window?: ContextWindowInfo;
  }> {
    // What the next request would really send: the same projection as a round.
    // Between turns, `turnFrom` is the history's length — what the next turn
    // computes, since a turn's opener is a user message (no answer).
    const caps = this.capabilities();
    const tools = this.projectedTools(caps, messages);
    const sent = this.requestHistory(messages, caps, messages.length);
    // Bounded and silent (`countTokensBounded`): a count that cannot, fails or
    // is slow falls through to the estimate. The window probe (memoised,
    // bounded by the provider) runs alongside it.
    const [exact, window] = await Promise.all([
      countTokensBounded(
        this.config.model,
        {
          messages: modelView(sent).messages,
          tools,
          ...(this.config.attachments ? { attachments: this.config.attachments } : {}),
        },
        signal,
        timeoutMs,
      ),
      this.windowInfo(),
    ]);
    const windowField = window !== undefined ? { window } : {};
    if (exact !== undefined) {
      return { used: exact, exact: true, ...windowField };
    }
    return {
      // `sent` keeps every stored message but the system one by identity, so
      // the anchor (keyed by the stored array) still matches past index 0.
      used: estimateUsed(sent, tools, this.anchors.get(messages), this.counter),
      exact: false,
      ...windowField,
    };
  }

  /**
   * The window a request is budgeted against. "Config wins" (Q3) holds only for
   * a window the user set: the implicit default under a known server window is
   * the server's window (review round 2 — a 262k vLLM left on the 128k default
   * must not be refused at ~121k).
   */
  private budgetWindow(
    budget: { readonly window: number; readonly implicitWindow?: number },
    server: number | undefined,
  ): number {
    const serverKnown = server !== undefined && Number.isInteger(server) && server > 0;
    if (serverKnown && budget.window === budget.implicitWindow) {
      return server;
    }
    return effectiveWindow(budget.window, server);
  }

  /** The window the session counts against, for `session/context` (D6); `undefined` with no budget. */
  private async windowInfo(): Promise<ContextWindowInfo | undefined> {
    const budget = this.config.contextBudget;
    const configured = budget?.window;
    if (
      budget === undefined ||
      configured === undefined ||
      !Number.isInteger(configured) ||
      configured <= 0
    ) {
      return undefined;
    }
    const probed = await this.serverWindow();
    const server =
      probed !== undefined && Number.isInteger(probed) && probed > 0 ? probed : undefined;
    return {
      configured,
      ...(server !== undefined ? { server } : {}),
      effective: this.budgetWindow(budget, server),
    };
  }

  /** `turn_end` notification hooks (cancelled / a spent budget): synchronous, never awaited. */
  private notifyTurnEnd(
    sessionId: string,
    reason: "cancelled" | "max_iterations" | "max_token_budget",
  ): void {
    if (this.config.hooks?.hasAny("turn_end")) {
      void this.config.hooks.turnEndNotify({ sessionId, reason });
    }
  }

  /** `model_request` notification hooks: synchronous, never awaited (D2). */
  private notifyModelRequest(
    sessionId: string,
    iteration: number | "final",
    request: ChatRequest,
  ): void {
    this.config.hooks?.notifyModelRequest({
      sessionId,
      iteration,
      messages: request.messages,
      toolNames: (request.tools ?? []).map((t) => t.name),
    });
  }

  /**
   * Run one round's tool calls, group by group (`planRound`, by
   * `toolExecution` and `subagentExecution`; absent = sequential, every call
   * alone). A call alone is
   * authorized and run, and its result pushed and committed before the next
   * one starts — so a history suspended inside it is "earlier calls answered,
   * this one and the later ones not" (`suspendedCalls`). A group of several
   * is `runGroup`. A call reached after an abort is answered as cancelled
   * without prompting, keeping the round answered.
   */
  private async *runToolCalls(
    calls: readonly ToolCall[],
    messages: ChatMessage[],
    toolContext: ToolContext,
    signal: AbortSignal | undefined,
    hooks: RoundHooks = {},
  ): AsyncGenerator<AgentEvent, RoundOutcome> {
    const mode = this.config.toolExecution?.mode ?? "sequential";
    const maxParallel = this.config.toolExecution?.maxParallel ?? 1;
    const classes = calls.map((call) =>
      classOf(this.config.tools.get(call.name), parseArguments(call.arguments)),
    );
    const kinds = calls.map((call) =>
      spawnKindOf(this.config.tools.get(call.name), parseArguments(call.arguments)),
    );
    const agents = this.config.subagentExecution;
    const agentMode = agents?.mode ?? "sequential";
    // The user's `subagents.maxParallel`, exactly (owner 2026-11-08: no slot probe).
    const agentCap = agents?.maxParallel ?? 1;
    const rules: Record<"tools" | "agents", GroupRule> = {
      tools: {
        cap: maxParallel,
        dependencies: (items) =>
          dependencies(
            items.map((item) => classOf(item.tool, item.input)),
            mode,
          ),
      },
      agents: {
        cap: agentCap,
        dependencies: (items) =>
          spawnDependencies(
            items.map((item) => spawnKindOf(item.tool, item.input)),
            agentMode,
          ),
      },
    };
    const round = planRound(
      classes,
      kinds,
      { mode, maxParallel },
      { mode: agentMode, cap: agentCap },
    );
    // Part B (docs/feat/history-validity-invariant.md): an abnormal exit (a
    // throw, or a consumer that stopped at a yield) must never leave the
    // stored history with an assistant tool call no result answers. Nothing
    // here yields or awaits — the `finally` below cannot.
    const owner = messages.findLast(
      (m) => m.role === "assistant" && (m.toolCalls ?? []).some((c) => c.id === calls[0]?.id),
    );
    /** Ids whose `executeCall`/`runPrepared` was invoked: "it may have run". */
    const started = new Set<string>();
    /** An alone call's finished message, between its `tool_result` yield and its push. */
    let inHand: ChatMessage | undefined;
    /** Set immediately before every normal return. */
    let settled = false;
    try {
      for (const { indexes, lane } of round) {
        const group = indexes.flatMap((i) => (calls[i] ? [calls[i]] : []));
        if (group.length > 1) {
          yield* this.runGroup(group, messages, toolContext, hooks, rules[lane], started);
          continue;
        }
        const call = group[0];
        if (call === undefined) {
          continue;
        }
        const resetConfig = this.config.contextReset;
        if (
          call.name === CONTEXT_RESET_TOOL_NAME &&
          resetConfig !== undefined &&
          this.config.tools.get(CONTEXT_RESET_TOOL_NAME) !== undefined
        ) {
          if (yield* this.runContextReset(call, resetConfig, messages, toolContext, signal)) {
            // The only call of its message (checked): the round is over.
            settled = true;
            return "context_reset";
          }
          continue;
        }
        this.otherCallSinceReset = true;
        if (signal?.aborted) {
          // The user cancelled while the previous tool ran (or before this one
          // could start). It must not start — and must not prompt for
          // permission either (`authorizeCall` asks). Answer it
          // synthetically so the assistant's `toolCalls` stay valid in the
          // history; the next iteration top ends the turn as cancelled.
          // ONE result for the event and the history, so a reload shows the
          // same failed step the live row did (docs/fix/mobile-qa-1117.md).
          const cancelled: ToolResult = { content: CANCELLED_TOOL_NOTE, isError: true };
          messages.push(toolMessage(call.id, cancelled));
          yield { type: "tool_result", id: call.id, name: call.name, result: cancelled };
          yield { type: "history_commit" };
          continue;
        }
        yield { type: "tool_start", id: call.id, name: call.name, arguments: call.arguments };
        // Interleave the tool's live progress (e.g. a sub-agent's activity) into
        // our own stream while it runs, then yield the final result.
        const progress = new EventQueue<AgentEvent>();
        const ctx: ToolContext = {
          ...toolContext,
          emitProgress: (event: ToolProgressEvent) =>
            progress.push(progressToEvent(call.id, event)),
          toolCallId: call.id,
          shapeResult: (result, sig) =>
            this.transformResult(call, result, sig, { sessionId: toolContext.sessionId }),
        };
        const prepared = await this.authorizeCall(call, ctx, {
          beforeStart: hooks.beforeResumedCall,
          capabilities: hooks.capabilities,
        });
        let run: ToolRun & { input: unknown };
        if (prepared.kind === "done") {
          run = prepared;
        } else if (yield* this.signalRunning(call.id, toolContext.signal)) {
          // Cancelled in the hop after the signal: never started.
          run = { result: cancelledResult(), input: prepared.input };
        } else {
          started.add(call.id);
          const resultPromise = this.executeCall(prepared, ctx).finally(() => progress.close());
          for await (const event of progress.drain()) {
            yield event;
          }
          run = await resultPromise;
        }
        const { result: raw, input, durationMs } = run;
        // After the duration was taken: a transform is harness time, not the tool's.
        const transformed = await this.transformResult(call, raw, signal, {
          sessionId: toolContext.sessionId,
          input,
        });
        const result = keepDenialReply(raw, transformed);
        // In hand across the yield below: a consumer that stops at the
        // `tool_result` has seen this result, so it must reach the history.
        const message = toolMessage(call.id, result, durationMs);
        inHand = message;
        yield {
          type: "tool_result",
          id: call.id,
          name: call.name,
          result,
          ...(durationMs !== undefined ? { durationMs } : {}),
        };
        messages.push(message);
        inHand = undefined;
        // After the push, not before: the `tool_result` above precedes it.
        yield { type: "history_commit" };
      }
      settled = true;
      return undefined;
    } finally {
      // No yield, no await: synchronous pushes only. The answers are in
      // `session.messages` before the error reaches either consumer, so both
      // persist them (`Session.send`'s finally, `drive`'s closeFailedTurn).
      if (!settled && owner !== undefined && messages.lastIndexOf(owner) !== -1) {
        if (inHand !== undefined) {
          // The REAL result, already transformed (redaction/spill applied):
          // pushing the raw output could leak what a transform hides.
          messages.push(inHand);
        }
        messages.push(
          ...answerOutstandingCalls(messages, owner, calls, (c) =>
            started.has(c.id) ? TURN_STOPPED_INTERRUPTED_NOTE : TURN_STOPPED_NOT_RUN_NOTE,
          ),
        );
      }
    }
  }

  /**
   * A group of several calls (docs/feat/parallel-tools.md), in two phases.
   *
   * PHASE 1 — authorize, serially, in call order, each ask carrying the
   * group's head as `groupStart`. A refusal or a cancel is answered at once
   * (its `tool_result`); nothing is pushed. A call's OWN ask happens only here.
   *
   * A sub-agent's ask may be raised in phase 2, while its `agent_task` runs
   * (docs/feat/parallel-agents.md, the load-bearing assumption). That cannot
   * break the disk or the replay: such an ask is never resumable and the
   * group's `inFlight` is durable before any child starts, so a reload never
   * re-runs the group; and the group's one commit follows every child, so the
   * cut cannot pass a live ask.
   *
   * BETWEEN — if some call may run and no abort: the resumed round's F3 hold
   * (`beforeResumedCall`), then `beforeRun` with the ids that will run, each
   * followed by an abort check (aborted → those calls answered cancelled,
   * none starts).
   *
   * PHASE 2 — `beforeRun` landed: the calls run concurrently, each once the
   * earlier calls its lane's rule makes it wait for (on its EFFECTIVE input)
   * have settled, at most the lane's cap at a time; results are yielded as they complete and
   * pushed in call order with ONE commit at the end. Not landed: one at a
   * time, in call order, a commit after each (never parallel without a
   * durable record). Either way, a result-processing failure is that call's
   * error (the turn goes on); a running call is never abandoned.
   */
  private async *runGroup(
    calls: readonly ToolCall[],
    messages: ChatMessage[],
    toolContext: ToolContext,
    hooks: RoundHooks,
    rule: GroupRule,
    started: Set<string>,
  ): AsyncGenerator<AgentEvent, void> {
    const signal = toolContext.signal;
    const head = calls[0]?.id;
    // One queue for the whole group: live progress of every call, and the
    // completions of phase 2.
    const queue = new EventQueue<GroupItem>();
    const answered = new Map<number, ToolRun>();
    const ready = new Map<number, { prepared: RunPrepared; ctx: ToolContext }>();
    const answer = (index: number, call: ToolCall, run: ToolRun): AgentEvent => {
      answered.set(index, run);
      return {
        type: "tool_result",
        id: call.id,
        name: call.name,
        result: run.result,
        ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
      };
    };
    // Part B (docs/feat/history-validity-invariant.md): results the clients
    // already saw are kept on an abnormal exit, and no call is left
    // unanswered (the callers' `finally` classifies what this group did not do).
    const pushed = new Set<number>();
    let groupSettled = false;
    try {
      // PHASE 1.
      for (const [index, call] of calls.entries()) {
        this.otherCallSinceReset = true;
        if (signal.aborted) {
          yield answer(index, call, { result: cancelledResult() });
          continue;
        }
        yield { type: "tool_start", id: call.id, name: call.name, arguments: call.arguments };
        const ctx: ToolContext = {
          ...toolContext,
          emitProgress: (event: ToolProgressEvent) =>
            queue.push({ kind: "event", event: progressToEvent(call.id, event) }),
          toolCallId: call.id,
          shapeResult: (result, sig) =>
            this.transformResult(call, result, sig, { sessionId: toolContext.sessionId }),
        };
        const prepared = await this.authorizeCall(call, ctx, {
          ...(head !== undefined ? { groupStart: head } : {}),
          capabilities: hooks.capabilities,
        });
        if (prepared.kind === "done") {
          yield answer(index, call, await this.finishCall(call, prepared, toolContext));
          continue;
        }
        ready.set(index, { prepared, ctx });
        yield { type: "tool_phase", id: call.id, phase: "queued" };
      }

      // BETWEEN.
      let landed = true;
      if (ready.size > 0 && !signal.aborted) {
        await hooks.beforeResumedCall?.(signal);
        if (!signal.aborted && hooks.beforeRun) {
          const ids = [...ready.keys()].flatMap((i) => (calls[i] ? [calls[i].id] : []));
          landed = await hooks.beforeRun(ids, signal);
        }
      }
      if (signal.aborted) {
        for (const index of ready.keys()) {
          const call = calls[index];
          if (call) {
            yield answer(index, call, { result: cancelledResult() });
          }
        }
        ready.clear();
      }

      if (!landed) {
        // One at a time, a commit after each: the first commit clears the
        // daemon's in-memory in-flight set, after which "the first unanswered
        // call is the only one that may have started" holds again.
        for (const [index, call] of calls.entries()) {
          const entry = ready.get(index);
          if (entry !== undefined) {
            if (signal.aborted || (yield* this.signalRunning(call.id, signal))) {
              yield answer(index, call, { result: cancelledResult() });
            } else {
              const settled = this.runPrepared(
                entry.prepared,
                entry.ctx,
                toolContext,
                started,
              ).then((run) => {
                queue.push({ kind: "done", index, run });
              });
              yield* this.drainUntilDone(queue, index, (run) => answer(index, call, run));
              await settled;
            }
          }
          const run = answered.get(index);
          if (run !== undefined) {
            messages.push(toolMessage(call.id, run.result, run.durationMs));
            pushed.add(index);
            yield { type: "history_commit" };
          }
        }
        queue.close();
        groupSettled = true;
        return;
      }

      // PHASE 2 (landed): concurrent, under the dependency order and the cap.
      const order = [...ready.keys()];
      const deps = rule.dependencies(
        order.map((i) => ({
          tool: this.config.tools.get(calls[i]?.name ?? ""),
          input: ready.get(i)?.prepared.input,
        })),
      );
      const states: CallState[] = order.map(() => "pending");
      let running = 0;
      while (true) {
        while (!signal.aborted) {
          const k = nextRunnable(deps, states, rule.cap);
          const index = k === undefined ? undefined : order[k];
          const entry = index === undefined ? undefined : ready.get(index);
          const call = index === undefined ? undefined : calls[index];
          if (k === undefined || index === undefined || entry === undefined || call === undefined) {
            break;
          }
          if (yield* this.signalRunning(call.id, signal)) {
            break; // cancelled in the hop: still pending, answered cancelled below
          }
          states[k] = "running";
          running++;
          void this.runPrepared(entry.prepared, entry.ctx, toolContext, started).then((run) => {
            queue.push({ kind: "done", index, run });
          });
        }
        if (signal.aborted) {
          // Never started: answered cancelled. Running ones are awaited below.
          for (const [k, state] of states.entries()) {
            const index = order[k];
            const call = index === undefined ? undefined : calls[index];
            if (state === "pending" && index !== undefined && call !== undefined) {
              states[k] = "settled";
              yield answer(index, call, { result: cancelledResult() });
            }
          }
        }
        if (running === 0) {
          break;
        }
        const item = await queue.next();
        if (item === undefined) {
          break;
        }
        if (item.kind === "event") {
          yield item.event;
          continue;
        }
        running--;
        states[order.indexOf(item.index)] = "settled";
        const call = calls[item.index];
        if (call) {
          yield answer(item.index, call, item.run);
        }
      }
      queue.close();
      for (const [index, call] of calls.entries()) {
        const run = answered.get(index);
        if (run !== undefined) {
          messages.push(toolMessage(call.id, run.result, run.durationMs));
          pushed.add(index);
        }
      }
      // After every push: the group's results precede it. No ask is pending: every
      // call settled, so every sub-agent's ask did too.
      groupSettled = true;
      yield { type: "history_commit" };
    } finally {
      // No yield, no await. A closed queue drops late completions, so a call
      // still running cannot push after the answers below.
      queue.close();
      if (!groupSettled) {
        for (const [index, call] of calls.entries()) {
          const run = answered.get(index);
          if (run !== undefined && !pushed.has(index)) {
            messages.push(toolMessage(call.id, run.result, run.durationMs));
          }
        }
      }
    }
  }

  /**
   * Tell the stream a call is about to start (`tool_phase` `running`) — the
   * call starts only when the consumer pulls again, so every frame of the
   * signal precedes the start (the laptop's exact cut labels rely on it).
   * Returns whether a cancel landed in that hop (then the call must not start).
   */
  private async *signalRunning(
    id: string,
    signal: AbortSignal,
  ): AsyncGenerator<AgentEvent, boolean> {
    yield { type: "tool_phase", id, phase: "running" };
    return signal.aborted;
  }

  /** Yield `queue`'s progress until `index` completes; then yield its answer. */
  private async *drainUntilDone(
    queue: EventQueue<GroupItem>,
    index: number,
    answer: (run: ToolRun) => AgentEvent,
  ): AsyncGenerator<AgentEvent, void> {
    while (true) {
      const item = await queue.next();
      if (item === undefined) {
        return;
      }
      if (item.kind === "event") {
        yield item.event;
      } else if (item.index === index) {
        yield answer(item.run);
        return;
      }
    }
  }

  /** Run an authorized call of a group and process its result: never rejects. */
  private async runPrepared(
    prepared: RunPrepared,
    ctx: ToolContext,
    toolContext: ToolContext,
    started: Set<string>,
  ): Promise<ToolRun> {
    // First statement, before the await: from here the call may have run.
    started.add(prepared.call.id);
    const run = await this.executeCall(prepared, ctx);
    return this.finishCall(prepared.call, run, toolContext);
  }

  /**
   * A group's call's result through the transforms. A throw there is that
   * call's error result (the rest of the group and the turn go on —
   * decision 4 of docs/feat/parallel-tools.md); a call alone keeps failing
   * the turn.
   */
  private async finishCall(
    call: ToolCall,
    run: ToolRun & { readonly input: unknown },
    toolContext: ToolContext,
  ): Promise<ToolRun> {
    try {
      const transformed = await this.transformResult(call, run.result, toolContext.signal, {
        sessionId: toolContext.sessionId,
        input: run.input,
      });
      return {
        result: keepDenialReply(run.result, transformed),
        ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
      };
    } catch (error) {
      return {
        result: {
          content: `Result processing failed: ${error instanceof Error ? error.message : String(error)}`,
          isError: true,
        },
        ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
      };
    }
  }

  /**
   * A `context_reset` call (docs/feat/context-reset.md). Refused — before the
   * gate, so nothing is asked for a call that cannot run — or denied: an error
   * result like any call's. Accepted: PREPARE (all I/O: the fresh system
   * prompt and skill set, the active skills re-read through the NEW
   * activator), then COMMIT in one synchronous stretch — the history replaced
   * in place, the skill set installed, the guard updated — up to the
   * `context_reset` event, the daemon's barrier. Only where a `history_commit`
   * may be yielded (between calls: no push is pending its `pop`). Returns
   * whether the context was reset. A cancel or a failure before the commit
   * leaves the history, the skill set and the counters untouched.
   */
  private async *runContextReset(
    call: ToolCall,
    config: NonNullable<AgentConfig["contextReset"]>,
    messages: ChatMessage[],
    toolContext: ToolContext,
    signal: AbortSignal | undefined,
  ): AsyncGenerator<AgentEvent, boolean> {
    const answer = function* (result: ToolResult): Generator<AgentEvent> {
      yield { type: "tool_result", id: call.id, name: call.name, result };
      messages.push(toolMessage(call.id, result));
      yield { type: "history_commit" };
    };
    const cancelled: ToolResult = { content: CANCELLED_TOOL_NOTE, isError: true };
    if (signal?.aborted) {
      // As any call reached after a cancel: answered, never asked.
      yield* answer(cancelled);
      return false;
    }
    yield { type: "tool_start", id: call.id, name: call.name, arguments: call.arguments };
    const input = parseArguments(call.arguments);
    // Its own assistant message (the last one naming it, a resumed round too).
    const own = messages.findLast((m) => m.toolCalls?.some((c) => c.id === call.id));
    const refusal = resetRefusal({
      calls: own?.toolCalls?.length ?? 0,
      prompt: (input as { prompt?: unknown }).prompt,
      otherCallSinceReset: this.otherCallSinceReset,
      resetsThisMessage: this.resetsThisMessage,
      maxPerMessage: config.maxPerMessage,
    });
    if (refusal !== null) {
      yield* answer({ content: refusal, isError: true });
      return false;
    }
    const tool = this.config.tools.get(CONTEXT_RESET_TOOL_NAME);
    if (!tool) {
      return false; // unreachable: the caller checked it
    }
    const outcome = await this.gate.authorize(tool, input, {
      sessionId: toolContext.sessionId,
      toolCallId: call.id,
      signal: toolContext.signal,
    });
    if (signal?.aborted) {
      yield* answer(cancelled);
      return false;
    }
    if (!outcome.allowed) {
      yield* answer(gateRefusal(call, outcome));
      return false;
    }
    // A `tool_call` hook may have rewritten the input: checked again.
    const prompt = resetPromptOf(outcome.input);
    if (prompt === null) {
      yield* answer({
        content: resetRefusal({
          calls: 1,
          prompt: undefined,
          otherCallSinceReset: true,
          resetsThisMessage: 0,
          maxPerMessage: -1,
        }) as string,
        isError: true,
      });
      return false;
    }

    // PREPARE — every read, no effect: a cancel or a failure leaves all as is.
    let fresh: Awaited<ReturnType<typeof config.refresh>>;
    let carried: ReturnType<typeof carryOverSkills>;
    try {
      fresh = await unlessAborted(config.refresh(), signal);
      carried = carryOverSkills(
        await this.reloadSkills(
          toolContext.sessionId,
          messages,
          signal,
          fresh.skills.activator ?? null,
        ),
        undefined,
        // The fresh history must not re-introduce what the user hid (F12).
        this.capabilities().disabledSkills,
      );
    } catch (error) {
      if (signal?.aborted) {
        yield* answer(cancelled);
        return false;
      }
      yield* answer({
        content: `context_reset failed: could not rebuild the context: ${error instanceof Error ? error.message : String(error)}; the context was NOT reset.`,
        isError: true,
      });
      return false;
    }
    if (signal?.aborted) {
      yield* answer(cancelled);
      return false;
    }
    const before = offeredSkillNames(this.config.tools.definitions());
    const after = fresh.skills.tool
      ? offeredSkillNames(new ToolRegistry().register(fresh.skills.tool).definitions())
      : [];
    const next = contextResetHistory({
      systemPrompt: fresh.systemPrompt,
      prompt,
      ...this.runningBackground(),
      skills: carried,
    });
    const delta = skillSetDelta(before, after);
    // Display only, NOT pushed: the call is discarded with the old history.
    yield {
      type: "tool_result",
      id: call.id,
      name: call.name,
      result: {
        content: `Context reset — continuing from the restart prompt.${delta === "" ? "" : `\n${delta}`}`,
      },
    };

    // COMMIT (a cancel from here on lands on the fresh history: the loop's
    // top ends the turn there) — one synchronous stretch, no `await`, up to the event.
    messages.length = 0;
    messages.push(...next);
    this.installSkills(fresh.skills);
    this.anchors.delete(messages);
    this.forgetPrune(messages);
    this.config.hooks?.forgetModelRequestBaseline(toolContext.sessionId);
    this.resetsThisMessage++;
    this.otherCallSinceReset = false;
    yield { type: "context_reset", messages: [...messages] };
    return true;
  }

  /**
   * Write the user's skill activation as a `skill` round, the same events and
   * history a model call of the tool produces: the assistant's call
   * (committed), `tool_start`, the activator's result (transformed like any
   * tool result), `tool_result`, the `tool` message (committed). Already
   * active → the activator's "already loaded" note: the round still runs, so
   * neither the user nor the model is left guessing. A cancel during the read
   * answers the call as cancelled (the round stays valid); the loop's top then
   * ends the turn.
   */
  private async *runUserSkill(
    name: string,
    messages: ChatMessage[],
    toolContext: ToolContext,
    signal: AbortSignal | undefined,
  ): AsyncGenerator<AgentEvent> {
    const call = userSkillCall(name);
    messages.push({ role: "assistant", content: "", toolCalls: [call] });
    const owner = messages.at(-1);
    let inHand: ChatMessage | undefined;
    let settled = false;
    yield { type: "history_commit" };
    try {
      yield { type: "tool_start", id: call.id, name: call.name, arguments: call.arguments };
      const cancelled: ToolResult = { content: CANCELLED_TOOL_NOTE, isError: true };
      let run: ToolRun;
      const activator = this.activator;
      if (signal?.aborted) {
        run = { result: cancelled };
      } else if (!activator) {
        run = { result: { content: `Unknown skill "${name}".`, isError: true } };
      } else {
        // Like the compaction re-read: a read can hang and takes no signal, so
        // a cancel must not wait for it. Only the read is timed, not the transforms.
        run = await unlessAborted(
          (async (): Promise<ToolRun> => {
            const timed = await this.timed(() => activator.activate(name, toolContext));
            return {
              result: await this.transformResult(call, timed.result, signal, {
                sessionId: toolContext.sessionId,
              }),
              ...(timed.durationMs !== undefined ? { durationMs: timed.durationMs } : {}),
            };
          })(),
          signal,
        ).catch(
          (error: unknown): ToolRun =>
            signal?.aborted
              ? { result: cancelled }
              : {
                  result: {
                    content: `Could not load skill "${name}": ${error instanceof Error ? error.message : String(error)}`,
                    isError: true,
                  },
                },
        );
      }
      const { result, durationMs } = run;
      // In hand across the yield: a consumer that stops at the `tool_result` has
      // seen this result, so it must reach the history (Part B).
      const message = toolMessage(call.id, result, durationMs);
      inHand = message;
      yield {
        type: "tool_result",
        id: call.id,
        name: call.name,
        result,
        ...(durationMs !== undefined ? { durationMs } : {}),
      };
      messages.push(message);
      inHand = undefined;
      settled = true;
      yield { type: "history_commit" };
    } finally {
      // No yield, no await. A skill read has no "not started" window worth
      // distinguishing: "Interrupted" is the conservative answer.
      if (!settled && owner !== undefined && messages.lastIndexOf(owner) !== -1) {
        if (inHand !== undefined) {
          messages.push(inHand);
        }
        messages.push(
          ...answerOutstandingCalls(messages, owner, [call], () => TURN_STOPPED_INTERRUPTED_NOTE),
        );
      }
    }
  }

  /**
   * Drain what a mid-turn boundary may deliver: the running children's notes
   * (`agent_message`) AND a SUB-AGENT's exit (`sa-N`), in queue order
   * (docs/fix/subagent-error-report.md root cause A — a child that ends while
   * the parent works is invisible until the next turn otherwise) AND a workflow
   * run's end note (docs/feat/workflow-run-awareness.md S4: told in the turn that
   * runs when it ends, the round its status line disappears). A shell job's
   * exit and the USER's note stay where they are: the turn's start only (owner
   * Q1). Synchronous (the late-drain invariant) and order preserving.
   */
  private flushMidTurn(messages: ChatMessage[]): AgentEvent[] {
    const midTurn: PendingExit[] = [];
    let kept = 0;
    for (let i = 0; i < this.pendingExits.length; i++) {
      const job = this.pendingExits[i];
      if (job !== undefined && (isAgentMessage(job) || isSubagentExit(job) || isWorkflowEnd(job))) {
        midTurn.push(job);
      } else if (job !== undefined) {
        this.pendingExits[kept++] = job;
      }
    }
    if (midTurn.length === 0) {
      return [];
    }
    this.pendingExits.length = kept;
    const events: AgentEvent[] = [];
    for (const job of midTurn) {
      // A child's own note: a steer the parent must see before its next step.
      if (isAgentMessage(job)) {
        const message = agentMessageNote(job);
        messages.push(message);
        events.push({ type: "context_note", text: message.content, reason: "background_exit" });
        continue;
      }
      if (isWorkflowEnd(job)) {
        messages.push(workflowEndNote(job));
        events.push({ type: "context_note", text: job.text, reason: "background_exit" });
        continue;
      }
      if (!isSubagentExit(job)) {
        continue;
      }
      const rendered = this.subagentExitNote(job);
      messages.push(rendered.message);
      events.push(rendered.event, {
        type: "context_note",
        text: rendered.message.content,
        reason: "background_exit",
      });
    }
    return events;
  }

  /**
   * One sub-agent's exit as the note it leaves and the live `background_exit` a
   * frontend renders. THE one renderer: a turn's start flush and the mid-turn
   * drain both use it, so the note reads the same wherever it lands.
   */
  private subagentExitNote(job: AgentJobExit): {
    readonly event: AgentEvent;
    readonly message: ChatMessage;
  } {
    const status = job.stopReason === "cancelled" ? "killed" : "exited";
    const why = job.stopReason === "error" ? failureWhy(job.report) : undefined;
    const event: AgentEvent = {
      type: "background_exit",
      jobId: job.agentId,
      command: job.description,
      status,
      exitCode: null,
      agent: {
        stopReason: job.stopReason,
        toolUses: job.toolUses,
        ...(why !== undefined ? { error: why } : {}),
      },
    };
    // The record `agent_control status` reads now says its report is in hand.
    this.config.agentJobs?.delivered(job.agentId);
    // The same helper as a load's note, with the live headline: a child that
    // THREW `failed`, never "finished (error)" — the model read that as
    // success-ish (owner Q5, docs/fix/subagent-error-report.md).
    const headline =
      job.stopReason === "error"
        ? `[background] sub-agent ${job.agentId} (${job.description}) failed:`
        : `[background] sub-agent ${job.agentId} (${job.description}) finished (${job.stopReason}):`;
    const message = subagentReportNote({ ...job, state: "ended" }, headline);
    return { event, message };
  }

  /**
   * Drain finished background jobs into the conversation. Returns the events to
   * emit; appends a user-visible note per job so the model learns it ended and
   * can read its output. A no-op when nothing has exited. `deliveredNote` says a
   * child's `agent_notify` was among them: that note is the ONE thing a notice
   * asked a client to wake for, so the turn it wakes must not be cut short as a
   * stale wake (Q4 a, docs/feat/agent-message-two-way.md).
   */
  private flushBackgroundExits(messages: ChatMessage[]): {
    readonly events: AgentEvent[];
    readonly deliveredNote: boolean;
  } {
    if (this.pendingExits.length === 0) {
      return { events: [], deliveredNote: false };
    }
    const exits = this.pendingExits.splice(0);
    const events: AgentEvent[] = [];
    let deliveredNote = false;
    for (const job of exits) {
      // BEFORE the `agentId` branch: a note has an id too, and its own note shape.
      if (isAgentMessage(job)) {
        const message = agentMessageNote(job);
        messages.push(message);
        deliveredNote = true;
        events.push({ type: "context_note", text: message.content, reason: "background_exit" });
        continue;
      }
      // The user's own note (docs/feat/subagent-panel.md): the message, and NO
      // event — the live notice came from `session/subagent_message`.
      if (isUserNote(job)) {
        messages.push(userToSubagentNote(job));
        continue;
      }
      if (isWorkflowEnd(job)) {
        messages.push(workflowEndNote(job));
        events.push({ type: "context_note", text: job.text, reason: "background_exit" });
        continue;
      }
      if (isWorkflowWait(job)) {
        messages.push({
          role: "user",
          content: job.text,
          note: { kind: NOTE_KIND.workflowWait, id: job.runId },
        });
        events.push({ type: "context_note", text: job.text, reason: "background_exit" });
        continue;
      }
      if ("agentId" in job) {
        // ONE renderer with the mid-turn drain (docs/fix/subagent-error-report.md).
        const rendered = this.subagentExitNote(job);
        events.push(rendered.event);
        messages.push(rendered.message);
        events.push({
          type: "context_note",
          text: rendered.message.content,
          reason: "background_exit",
        });
        continue;
      }
      events.push({
        type: "background_exit",
        jobId: job.id,
        command: job.command,
        status: job.status,
        exitCode: job.exitCode,
      });
      const code = job.exitCode !== null ? ` with exit code ${job.exitCode}` : "";
      const note = `[background] job ${job.id} (\`${job.command}\`) ${job.status}${code}. Read its output with shell_output({ job_id: "${job.id}" }) if relevant.`;
      // `note`: a resume renders it as a notice, not as a row the person typed
      // (docs/feat/subagent-ledger-log.md, M3). The model still sees `content`.
      const end = boundJobEnd({
        status: job.status,
        ...(job.exitCode !== null ? { exitCode: job.exitCode } : {}),
        ...(job.name !== undefined ? { name: job.name } : {}),
        ...(job.description !== undefined ? { description: job.description } : {}),
        command: job.command,
      });
      messages.push({
        role: "user",
        content: note,
        note: { kind: NOTE_KIND.backgroundExit, id: job.id, end },
      });
      events.push({ type: "context_note", text: note, reason: "background_exit" });
    }
    return { events, deliveredNote };
  }

  /**
   * Run a tool result through the configured transforms. Large output is spilled
   * and replaced in-context with a preview + pointer. With `config.toolOutput`
   * it goes to the daemon host's cache (never the project, never through the
   * confined `env`); without one, to `.tentacle/tool-output/<tool>-<id>.txt` via
   * `env.writeFile` (the library fallback).
   */
  private async transformResult(
    call: ToolCall,
    result: ToolResult,
    signal: AbortSignal | undefined,
    extra: { readonly sessionId: string; readonly input?: unknown },
  ): Promise<ToolResult> {
    const transforms = this.config.resultTransforms;
    if (!transforms || transforms.length === 0) {
      return result;
    }
    const hooks = this.config.hooks;
    const safe = (s: string): string => s.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 60);
    const scope = this.config.spillScope;
    const callId = this.spillId(extra.sessionId, scope, call);
    const path = `${PROJECT_PATHS.toolOutput}/${scope !== undefined ? `${safe(scope)}-` : ""}${safe(call.name)}-${safe(callId)}.txt`;
    const sink = this.config.toolOutput;
    return applyResultTransforms(result, transforms, {
      toolName: call.name,
      toolCallId: call.id,
      ...(signal ? { signal } : {}),
      sessionId: extra.sessionId,
      input: "input" in extra ? extra.input : parseArguments(call.arguments),
      ...(hooks ? { hooks } : {}),
      writeSpill: async (contents) => {
        try {
          if (sink) {
            return await sink.write(
              extra.sessionId,
              call.name,
              scope !== undefined ? `${scope}-${callId}` : callId,
              contents,
            );
          }
          await this.config.env.writeFile(path, contents);
          return path;
        } catch {
          return null;
        }
      },
    });
  }

  /**
   * The env FALLBACK path only (no `toolOutput` sink; the sink's store creates
   * files exclusively and is the truth on names): a call id unique within this
   * agent, since a server may reuse one (two `agent_task` calls of one message).
   * The first use keeps the id as is. The check and the claim are synchronous,
   * so parallel calls cannot both take a name.
   */
  private spillId(sessionId: string, scope: string | undefined, call: ToolCall): string {
    if (this.config.toolOutput) {
      return call.id;
    }
    let id = call.id;
    for (let n = 2; ; n += 1) {
      const key = `${sessionId}\0${scope ?? ""}\0${call.name}\0${id}`;
      if (!this.spillNames.has(key)) {
        this.spillNames.add(key);
        return id;
      }
      id = `${call.id}~${n}`;
    }
  }

  /**
   * Run `work` (a tool's `execute`, a skill read) timed on the monotonic
   * clock: its integer ms ≥ 0 rides as `durationMs` (docs/fix/tool-duration.md).
   */
  private async timed(work: () => Promise<ToolResult>): Promise<ToolRun> {
    const now = this.config.now ?? (() => performance.now());
    const start = now();
    const result = await work();
    return { result, durationMs: Math.max(0, Math.round(now() - start)) };
  }

  /**
   * Phase 1 of a call: authorize it (if the tool needs it). `done`: a result
   * without running — cancelled (the abort is checked first, whatever the
   * answer: a request settled by a cancel comes back as a refusal, the
   * daemon's `cancelled`, and must read as cancelled, never as a denial the
   * user did not give; an approval that lands after a cancel must not start
   * the tool) or refused. `run`: the arguments it will run with (a
   * `tool_call` hook may rewrite them) and the effective input, for the
   * `tool_result` hooks and the scheduler's keys. `groupStart`: the head of
   * the call's group (absent = a call alone, its own group —
   * docs/feat/round-groups-persistence.md). `beforeStart` (a resumed round's
   * call alone) is awaited after an allow, then the abort is checked again.
   * Never runs the tool.
   */
  private async authorizeCall(
    call: ToolCall,
    ctx: ToolContext,
    opts: {
      readonly groupStart?: string;
      readonly beforeStart?: BeforeResumedCall | undefined;
      readonly capabilities?: SessionCapabilities | undefined;
    },
  ): Promise<Prepared> {
    const tool = this.config.tools.get(call.name);
    const input = parseArguments(call.arguments);
    // Hidden in the round's snapshot: the model called it from memory of older
    // history. Refused before the gate — no prompt, never run (F3).
    const hidden =
      opts.capabilities && this.hiddenCallRefusal(call, opts.capabilities, ctx.history ?? []);
    if (hidden) {
      return { kind: "done", result: hidden, input };
    }
    if (!tool) {
      // Unknown: the registry answers it (an error result), timed like a run.
      return { kind: "run", call, args: call.arguments, input };
    }
    const outcome = await this.gate.authorize(tool, input, {
      sessionId: ctx.sessionId,
      toolCallId: call.id,
      ...(opts.groupStart !== undefined ? { groupStart: opts.groupStart } : {}),
      signal: ctx.signal,
    });
    if (ctx.signal.aborted) {
      return { kind: "done", result: cancelledResult(), input: outcome.input };
    }
    if (!outcome.allowed) {
      return { kind: "done", result: gateRefusal(call, outcome), input: outcome.input };
    }
    if (opts.beforeStart) {
      await opts.beforeStart(ctx.signal);
      // A cancel released the wait: the call must not start.
      if (ctx.signal.aborted) {
        return { kind: "done", result: cancelledResult(), input: outcome.input };
      }
    }
    if (!outcome.modified) {
      // Unchanged: the raw argument string, byte-identical to a hook-less run.
      return { kind: "run", call, args: call.arguments, input };
    }
    return {
      kind: "run",
      call,
      args: JSON.stringify(outcome.input),
      input: outcome.input,
      hookName: outcome.hookName ?? "hook",
    };
  }

  /**
   * Phase 2 of a call: run an authorized call. Returns the result, the input
   * it ran with, and the run's `durationMs`: the clock is read only around
   * `execute` — the prompt wait and the pre-hooks are never tool time. Never
   * throws (`ToolRegistry.execute` catches everything).
   */
  private async executeCall(
    prepared: RunPrepared,
    ctx: ToolContext,
  ): Promise<ToolRun & { input: unknown }> {
    const { call, args, input, hookName } = prepared;
    const run = await timeSpan(
      this.config.trace,
      `tool:${call.name}`,
      this.config.now ?? (() => performance.now()),
      () => this.timed(() => this.config.tools.execute(call.name, args, ctx)),
    );
    if (hookName === undefined) {
      return { ...run, input };
    }
    // H4: the history keeps the model's original arguments, so say what ran.
    const ran = clipText(args, 500);
    return {
      result: {
        ...run.result,
        content: `[hook] input modified by hook ${hookName}; ran with: ${ran}\n${run.result.content}`,
        hook: { action: "modified", name: hookName },
      },
      ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
      input,
    };
  }
}

/** An authorized call, ready to run (`Agent.authorizeCall`). */
interface RunPrepared {
  readonly kind: "run";
  readonly call: ToolCall;
  /** The argument string it runs with: the model's, or the hook-rewritten input. */
  readonly args: string;
  /** The effective input (for the `tool_result` hooks and the scheduler's keys). */
  readonly input: unknown;
  /** Set iff a `tool_call` hook rewrote the input (the H4 banner). */
  readonly hookName?: string;
}

/** A call's phase-1 outcome: answered without running, or ready to run. */
type Prepared =
  | { readonly kind: "done"; readonly result: ToolResult; readonly input: unknown }
  | RunPrepared;

/** A fresh cancelled result (a call that never started). */
function cancelledResult(): ToolResult {
  return { content: CANCELLED_TOOL_NOTE, isError: true };
}

/** The result of a call the gate refused: blocked by a hook, nobody to ask, or denied. */
function gateRefusal(
  call: ToolCall,
  outcome: Extract<GateOutcome, { allowed: false }>,
): ToolResult {
  if (outcome.by === "hook") {
    const name = outcome.hookName ?? "hook";
    return {
      content: `Blocked by a hook: \`${call.name}\` was not run. Reason: ${outcome.reason ?? ""}`,
      isError: true,
      hook: {
        action: "blocked",
        name,
        ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
      },
    };
  }
  if (outcome.by === "unavailable") {
    return {
      content: `Permission could not be requested: ${outcome.reason ?? "no client to ask"}. \`${call.name}\` was not run.`,
      isError: true,
    };
  }
  const denied = `Permission denied by the user: \`${call.name}\` was not run.`;
  if (outcome.message === undefined) {
    return { content: denied, isError: true };
  }
  // The person's reply (docs/feat/permission-reply.md): the turn goes on, so
  // the model answers it or changes plan instead of guessing why.
  return {
    content: `${denied} The user replied:\n${outcome.message}\n${REPLY_GUIDANCE}`,
    isError: true,
    denialReply: outcome.message,
  };
}

/**
 * A denial's reply survives the result transforms only if they left the
 * content byte-identical: a redaction, a hook or a spill that rewrote it means
 * the structured copy could show what the model did not see (or a secret).
 */
function keepDenialReply(raw: ToolResult, transformed: ToolResult): ToolResult {
  if (transformed.denialReply === undefined || transformed.content === raw.content) {
    return transformed;
  }
  const { denialReply: _dropped, ...rest } = transformed;
  return rest;
}

/** The line after a denial's reply: what the model should do with it. */
const REPLY_GUIDANCE =
  "Answer the user or change your approach; request this tool again only if you still need it.";

/**
 * The skills a listing offers the model now, in the renderer's shape. Only
 * `name` and `description` reach the catalog (`renderSkillsCatalog`); the
 * rest is filler. `projectSystem` re-renders only names the composed catalog
 * already holds, so this can never advertise a skill the `skill` tool lacks.
 */
function catalogOf(listing: SkillListing): readonly SkillInfo[] {
  return listing.skills
    .filter((s) => s.model)
    .map((s) => ({
      name: s.name,
      description: s.description,
      location: s.location,
      dir: "",
      scope: s.scope,
      files: [],
      filesTruncated: false,
      modelInvocable: true,
      userInvocable: s.user,
    }));
}

/** A call's parsed arguments; `{}` when empty or malformed (the registry reports those). */
function parseArguments(args: string): unknown {
  try {
    return args.trim() === "" ? {} : JSON.parse(args);
  } catch {
    return {};
  }
}

function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
