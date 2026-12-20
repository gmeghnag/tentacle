/**
 * `session/update` streaming notifications (agent → client).
 *
 * These carry everything that happens *during* a turn: streamed assistant text,
 * reasoning, tool-call lifecycle, and plan updates. Members are intentionally
 * NOT `.strict()` so new optional fields can be added without breaking older
 * clients (forward compatibility of a streamed event feed).
 */
import { z } from "zod";
import { ArtifactMetaSchema } from "./artifact.ts";
import { AttachmentRefSchema, MAX_ATTACHMENTS_PER_MESSAGE } from "./attachment.ts";
import { ContentBlockSchema } from "./content.ts";
import {
  DesktopKeptPictureSchema,
  DesktopLeaseViewSchema,
  DesktopPauseViewSchema,
  DesktopPhoneViewStateSchema,
  DesktopRealEndSchema,
  DesktopWholePcViewSchema,
} from "./desktop.ts";
import { PermissionReplyTextSchema } from "./permission-reply.ts";
import { PermissionRequestUpdateSchema, PermissionResolvedUpdateSchema } from "./permission.ts";
import { PreviewRowSchema } from "./preview.ts";
import {
  AppRowSchema,
  JobRowSchema,
  MAX_SESSION_TITLE,
  MessageMediaSchema,
  QueuedEntrySchema,
  ReturnedEntrySchema,
  ScheduleIdSchema,
  ScheduleRowSchema,
  SessionCapabilitiesSchema,
  SessionIdSchema,
  SessionSettingsReportSchema,
  StopReasonSchema,
  SubagentRowSchema,
  TurnErrorSchema,
  TurnIdSchema,
  WorkflowRowSchema,
} from "./session.ts";
import { ToolResultSpillSchema } from "./spill.ts";
import { line } from "./text-line.ts";

export const ToolCallStatusSchema = z.enum(["pending", "in_progress", "completed", "failed"]);
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>;

/** A streamed chunk of the assistant's visible message. */
export const AgentMessageChunkSchema = z.object({
  type: z.literal("agent_message_chunk"),
  content: ContentBlockSchema,
});

/** A streamed chunk of the assistant's reasoning (if the model exposes it). */
export const AgentThoughtChunkSchema = z.object({
  type: z.literal("agent_thought_chunk"),
  content: ContentBlockSchema,
});

/** A tool call the agent is about to run / is running. */
export const ToolCallSchema = z.object({
  type: z.literal("tool_call"),
  toolCallId: z.string().min(1),
  title: z.string(),
  status: ToolCallStatusSchema,
  /** Raw arguments the model produced (shape depends on the tool). */
  rawInput: z.unknown().optional(),
});

/** A later status/result update for a previously announced tool call. */
export const ToolCallUpdateSchema = z.object({
  type: z.literal("tool_call_update"),
  toolCallId: z.string().min(1),
  status: ToolCallStatusSchema,
  content: z.array(ContentBlockSchema).optional(),
  /** Set when the result was spilled: `content` is the model's banner (docs/feat/tui-spill-note.md). */
  spill: ToolResultSpillSchema.optional(),
  /** Set when the tool actually ran: its daemon-measured run time in ms (display only, docs/fix/tool-duration.md). */
  durationMs: z.number().int().nonnegative().optional(),
  /** Set on a refused call the person replied to: their reply (display only, docs/feat/permission-reply.md). */
  denialReply: PermissionReplyTextSchema.optional(),
  /**
   * Set when the call PRESENTED an artifact (docs/feat/model-artifacts.md): its
   * version's meta, so the card can be drawn live. A FREE field on a display
   * update (no new kind, no version bump): an older client strips it and shows
   * the tool's text. A client re-reads `artifact/list` on it, so the gallery
   * also learns of a present that no card was drawn for.
   */
  artifact: ArtifactMetaSchema.optional(),
});

export const PlanEntryStatusSchema = z.enum(["pending", "in_progress", "completed"]);
export const PlanEntrySchema = z.object({
  content: z.string(),
  status: PlanEntryStatusSchema,
});

/** The agent's current plan / todo list for the turn. */
export const PlanSchema = z.object({
  type: z.literal("plan"),
  entries: z.array(PlanEntrySchema),
});

/** Token usage so far this turn — lets a remote client drive its context meter. */
export const AgentUsageSchema = z.object({
  type: z.literal("agent_usage"),
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
});

/**
 * A background shell job finished. Unlike the other updates this is NOT
 * turn-scoped: a job can exit while the session is idle, so the daemon streams
 * it the moment it happens (the client surfaces it like a local job-exit
 * notice). The model is told separately, server-side, at the next turn.
 */
export const BackgroundExitSchema = z.object({
  type: z.literal("background_exit"),
  jobId: z.string().min(1),
  command: z.string(),
  status: z.string(),
  exitCode: z.number().int().nullable(),
  /**
   * The exit's launch metadata, the same two labels its `jobs` row carried
   * (docs/feat/job-rows-s1.md): once the job exits its row leaves the list, so
   * this frame is the only carrier left that a UI can join to the launch.
   * Daemon-supplied display labels, cut daemon-side and again client-side.
   */
  description: z.string().optional(),
  callId: z.string().optional(),
  /**
   * The job's name, the same display-only label its `jobs` row carried
   * (docs/feat/job-rows-s3.md D4). Every reader validates it with
   * `isSubagentName` and treats a failure as absent; it is never a key.
   */
  name: z.string().optional(),
  /** Present: a sub-agent's exit (`jobId` is its `sa-N` id). It rides this update, not a second one. */
  agent: z
    .object({
      stopReason: z.string(),
      toolUses: z.number().int().nonnegative(),
      /**
       * Why it failed, for `stopReason: "error"` (docs/fix/job-end-parity.md).
       * No `max`: a long value must not reject the frame; the client cuts it.
       */
      error: z.string().optional(),
    })
    .optional(),
});

/**
 * A user message queued mid-turn (steering) was injected into the running turn.
 * `id`: the row's enqueue id, so each client drops exactly that row — another
 * writer's steer drops none of mine (absent from an older daemon).
 */
export const SteerSchema = z.object({
  type: z.literal("steer"),
  text: z.string(),
  id: z.string().min(1).optional(),
  /** The steer's image refs / files, DISPLAY data (docs/feat/attachments-mid-turn.md D3). */
  attachments: z.array(AttachmentRefSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
  media: z.array(MessageMediaSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
});

/**
 * The agent loop added a user-role message of its own to the history: the
 * nudge after an empty round, the note telling the model a background job
 * ended, or a user hook's note (`hook`: shown dimmed, docs/feat/hooks-turn.md).
 * Display-only (frontends usually hide the loop's own notes), but it makes
 * every history message replayable, so a client that resynced and one that
 * did not agree.
 *
 * The DSML re-ask is deliberately NOT a reason here: adding a member to a
 * KNOWN kind's enum would make an older client see a known update whose value
 * fails its schema (`malformed context_note`) — a new KIND is free instead
 * (docs/fix/deepseek-dsml-leak.md, Review MEDIUM-1).
 */
export const ContextNoteSchema = z.object({
  type: z.literal("context_note"),
  text: z.string(),
  reason: z.enum(["continue", "background_exit", "hook"]),
});

/**
 * The model wrote a tool call as text — DeepSeek DSML or Qwen/Hermes
 * `<tool_call>` — and the reply was refused, so it is being asked once more
 * (docs/fix/deepseek-dsml-leak.md, docs/fix/qwen-xml-toolcall-leak.md). Its own
 * kind, not a `context_note` reason: an OLDER client does not know this tag, so
 * it skips it
 * and says `unsupported` once — where a new enum value on the known
 * `context_note` would have failed its schema and surfaced as `malformed`
 * (Review MEDIUM-1). Display only: nothing waits on it, and the re-ask note
 * itself rides the conversation.
 */
export const DsmlLeakUpdateSchema = z.object({
  type: z.literal("dsml_leak"),
  /** The note the model was re-asked with (the same text it received). */
  text: z.string(),
});

/**
 * ONE typed fact behind every "the reply was cut / the context was trimmed"
 * notice (docs/feat/context-turn-notice.md, docs/eval/context-exhaustion.md
 * slice 5): it supersedes `truncated_reply` end to end.
 *
 * Display class, so an older client skips it as `unsupported` once and nothing
 * hangs (AGENTS §7). The enums are CLOSED on purpose: a new cause/action is a
 * new member of a KNOWN kind, which an older client reports as `malformed`,
 * so growing them is a breaking change (its own `protocol.d/` note).
 * `before`/`after` are set only by a ladder step that measured both.
 */
export const TurnNoticeSchema = z.object({
  type: z.literal("turn_notice"),
  cause: z.enum(["output_limit", "stream_cut", "context_full"]),
  action: z.enum(["continue", "pruned", "compacted", "none"]),
  outcome: z.enum(["retrying", "failed"]),
  before: z.number().int().nonnegative().optional(),
  after: z.number().int().nonnegative().optional(),
});

/**
 * The turn is ending with NOTHING produced: the model returned an empty reply
 * and the loop's bounded nudges ran out (docs/fix/truncated-reply-silent.md).
 * Its own display kind, so an older client shows `unsupported` once instead of
 * failing a known kind's schema. Nothing waits on it; display only.
 */
export const EmptyTurnSchema = z.object({
  type: z.literal("empty_turn"),
});

/**
 * Sensors may carry health data, and a hosted provider's terms may allow it to
 * use that data (docs/feat/mobile-sensors-tools.md D5). A SYSTEM notice, once
 * per agent per text; display class, so an older client shows `unsupported`
 * once and nothing hangs (AGENTS §7: a display kind is free to add).
 */
export const PrivacyNoticeSchema = z.object({
  type: z.literal("privacy_notice"),
  text: z.string(),
});

/**
 * The model was sent a repaired copy of the session's history (invalid tool
 * arguments replaced by a marker, unanswered calls answered, stray tool
 * results left out; docs/feat/history-validity-invariant.md). The STORED
 * history is unchanged. Sent at most once per loaded session. Display only.
 */
export const HistoryRepairedSchema = z.object({
  type: z.literal("history_repaired"),
  invalidArguments: z.number().int().nonnegative(),
  unansweredCalls: z.number().int().nonnegative(),
  orphanResults: z.number().int().nonnegative(),
});

/**
 * Live progress of a tool that runs a nested agent (the `agent_task` sub-agent),
 * keyed by the PARENT tool call. Display-only. `kind` is a free string so a
 * newer daemon's kind is skipped by an older client instead of failing the
 * turn; the fields each known kind needs are checked by the client's reverse
 * mapping (a label never fails a turn). Known kinds: `subagent_start`
 * (agentType, description), `subagent_tool` (label), `subagent_usage`
 * (promptTokens, completionTokens: one child model call, the child's own),
 * `subagent_end` (toolUses, stopReason, and — when the child MOVED to the
 * background because someone wrote while it ran — its `agentId`). Text is
 * sanitized client-side: a pod's daemon is not trusted (AGENTS §7).
 */
export const ToolProgressSchema = z.object({
  type: z.literal("tool_progress"),
  toolCallId: z.string().min(1),
  kind: z.string().min(1),
  agentType: z.string().optional(),
  description: z.string().optional(),
  label: z.string().optional(),
  toolUses: z.number().int().nonnegative().optional(),
  stopReason: z.string().optional(),
  /**
   * Set on a `subagent_end{stopReason: "background"}` once: the `sa-N` the
   * child moved to (docs/feat/subagent-detach.md). A free ADDITIONAL field of
   * a display update, so it needs no `PROTOCOL_VERSION` bump: an older client
   * strips it and shows `✗ background` with the tool's own text.
   */
  agentId: z.string().optional(),
  promptTokens: z.number().int().nonnegative().optional(),
  completionTokens: z.number().int().nonnegative().optional(),
});

/**
 * A tool call's phase inside its round (docs/feat/parallel-tools.md):
 * `queued` — approved in its group, waiting for its turn to start; `running` —
 * emitted, in stream order, right BEFORE the call starts (every executed call
 * gets it; a call that never started never does). Free string, like
 * `tool_progress.kind`: an unknown phase is skipped by the client mapping.
 * Rendering-only, never persisted.
 */
export const ToolCallPhaseSchema = z.object({
  type: z.literal("tool_call_phase"),
  toolCallId: z.string().min(1),
  phase: z.string().min(1),
});

/** A turn began (first update of every turn); carries the prompt so a replay shows what was asked. */
export const TurnStartSchema = z.object({
  type: z.literal("turn_start"),
  turnId: TurnIdSchema,
  prompt: z.string(),
  /**
   * The prompt's image refs (docs/feat/attachments-tui.md D1): DISPLAY data for
   * another device's rows, so a prompt this TUI did not send still shows
   * `[image: name]`. Optional and additive — a strip schema, so an older client
   * drops it (AGENTS §7 forward compat, no version bump); absent for a
   * text-only turn (never an empty array).
   */
  attachments: z.array(AttachmentRefSchema).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
  /**
   * The scheduled wake that started this turn (docs/feat/cron-tool.md D5, owner
   * Q9 = B): DISPLAY data only, so a client can style a fired row. Optional and
   * additive — a strip schema, so an older client drops it and still shows the
   * durable `[scheduled sc-1 · …]` prefix in `prompt` (M4 option A). Absent for
   * every turn no schedule started, and on a reload of a fired turn (the
   * conversation is the truth there).
   * `fire`/`at` (docs/feat/scheduled-fire-row.md): the ordinal and the instant
   * it fired, the same values the daemon stores on the message
   * (`ChatMessage.scheduled`), so the live row equals the reloaded one.
   * Optional: an older daemon sends `{id, spec}` and the row falls back to the
   * prompt's prefix.
   */
  schedule: z
    .object({
      id: ScheduleIdSchema,
      spec: z.string(),
      fire: z.number().int().positive().optional(),
      at: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

/** A turn ended (last update of every turn): the turn's outcome, in the stream. */
export const TurnEndUpdateSchema = z.object({
  type: z.literal("turn_end"),
  turnId: TurnIdSchema,
  // Spelled out, not `TurnEndSchema.extend`: a shared `.optional()` instance
  // exports as an anonymous cross-$def ref, which the exporter refuses.
  stopReason: StopReasonSchema,
  error: TurnErrorSchema.optional(),
  /** As `TurnEnd.delivered`: on a `session/send_now` turn's end only. */
  delivered: z.boolean().optional(),
});

/**
 * The history was replaced wholesale: a barrier. Anything a client holds from
 * before it is stale — resync (`snapshot`) instead of applying later updates
 * on top of it. Starts a new epoch. `compact`: a compaction, between turns
 * (the snapshot names no turn). `context_reset` (protocol 12): the model
 * renewed its own context INSIDE a turn — the snapshot's `turn` names that
 * turn, and its remaining updates follow the cut. `clear` (protocol 21):
 * `/clear` reset the conversation between turns, in the same session —
 * clients show a new, empty chat (docs/feat/clear-keeps-jobs.md).
 *
 * `cause: "auto_compact"` (with `context_reset`, docs/feat/context-recovery-ladder.md):
 * the model made no reset — the loop compacted the history in place at a
 * context-full exit. Once per turn, no protocol bump: an optional field, and an
 * older client shows what it shows for any reset.
 */
export const HistoryReplacedSchema = z.object({
  type: z.literal("history_replaced"),
  reason: z.enum(["compact", "context_reset", "clear"]),
  cause: z.literal("auto_compact").optional(),
});

/**
 * The session ended for every client: the last update an attached client
 * gets. Drop the session; a command on it now is `UnknownSession`. A running
 * turn's `turn_end{cancelled}` precedes it. `closed`: `session/close` or the
 * daemon's idle reaper / detached cap — on `serve` it is kept archived
 * (listed, reopenable). `deleted`: `session/delete` — it is gone.
 */
export const SessionClosedSchema = z.object({
  type: z.literal("session_closed"),
  reason: z.enum(["closed", "deleted"]),
});

/**
 * The session's chosen title changed (generated after the first exchange, or
 * set by `session/rename`): every attached client gets it, while idle too.
 * Not turn-scoped. Display only — the title is also in the snapshot and in
 * `session/list`, so a client that skips it misses nothing it must act on.
 */
export const SessionTitleUpdateSchema = z.object({
  type: z.literal("session_title"),
  title: line(MAX_SESSION_TITLE),
  source: z.enum(["model", "user"]),
});

/**
 * The session's queue changed (a row queued, delivered, sent now, returned to
 * its writer or reclaimed): the FULL state, replacing any earlier one (rules:
 * the queue comment in `session.ts`). Every attached client gets it, while
 * idle too. Not turn-scoped. Display only: a client that skips it loses
 * nothing daemon-side (returned rows wait for a reclaim; the snapshot carries
 * the state) and the daemon waits on nobody.
 */
export const QueuedUpdateSchema = z.object({
  type: z.literal("queued"),
  entries: z.array(QueuedEntrySchema),
  returned: z.array(ReturnedEntrySchema),
});

/**
 * The session's auto-accept changed (`session/set_auto_accept`,
 * docs/feat/session-auto-accept.md D2): every attached client follows, so the
 * switch is the session's, not one terminal's. Sent only on a CHANGE (a set to
 * the current value emits nothing), to every attachment, in one total order
 * (P2), own echoes included — so all clients converge on the daemon's last
 * emitted value. Display only: an older client shows it as `unsupported` once
 * and keeps deciding with its own local auto-accept and its own turns only —
 * it never answers more than before. `by` is the setter's label, filled by the
 * daemon from the AUTHENTICATED principal (docs/fix/auto-accept-news-device.md):
 * a device's registry name, this computer's own name for a loopback peer, else
 * the host the owner's token client declared — never client-chosen per call;
 * display only, untrusted text, so a surface must pass it through `untrustedText`.
 */
export const AutoAcceptUpdateSchema = z.object({
  type: z.literal("auto_accept"),
  on: z.boolean(),
  /**
   * Who set it: a short label of the authenticated setter (not what the client
   * declared), absent when the daemon knew no name → "another device".
   */
  by: z.string().min(1).max(64).optional(),
});

/**
 * The session's MCP/skill switches changed (`session/set_capability`,
 * docs/feat/session-capabilities.md): the whole state after, so every attached
 * client converges. Sent only on a CHANGE, to every attachment, in one total
 * order, own echoes included. Display only: an older client shows it as
 * `unsupported` once; what the model sees is decided daemon-side anyway. `by`
 * is the setter's label (as `auto_accept`'s): display only, untrusted text.
 */
export const CapabilitiesUpdateSchema = z.object({
  type: z.literal("capabilities"),
  capabilities: SessionCapabilitiesSchema,
  /** Who set it: a short label, absent when the daemon knew no name → "another device". */
  by: z.string().min(1).max(64).optional(),
});

/**
 * The session's settings changed (`session/update_settings`,
 * docs/feat/session-settings-apply.md): its report now, and the applier's
 * request `id`, so that client knows its own and every other one can tell its
 * user. Not turn-scoped; every attached client gets it, while idle. Display
 * only: the report also rides every `OpenResult`, and nothing waits on it.
 * From a pod (not trusted): a laptop filters it and only prints a notice.
 */
export const SessionSettingsUpdateSchema = z.object({
  type: z.literal("session_settings"),
  settings: SessionSettingsReportSchema,
  id: z.string().min(1).max(128).optional(),
});

/**
 * The session's running background shell jobs changed (a start or an exit):
 * the FULL list, replacing any earlier one (docs/feat/shell-jobs-panel.md).
 * Sent ONLY on a start or an exit — never a stream, never a delta; the elapsed
 * time is the client's, from `startedAt`, and the output is read on demand
 * through `session/job_output`. Display only: a client that skips it loses
 * nothing daemon-side (the snapshot's first page carries the list) and the
 * daemon waits on nobody.
 */
export const JobsUpdateSchema = z.object({
  type: z.literal("jobs"),
  jobs: z.array(JobRowSchema),
});

/**
 * The session's background sub-agents changed (started, made progress, ended):
 * the FULL list, replacing any earlier one (docs/feat/subagent-background-ui.md).
 * Every attached client gets it, while idle too: a child runs between turns, so
 * its row is never turn-scoped. Display only: a client that skips it loses
 * nothing daemon-side (the snapshot's first page carries the list) and the
 * daemon waits on nobody.
 */
export const SubagentsUpdateSchema = z.object({
  type: z.literal("subagents"),
  agents: z.array(SubagentRowSchema),
});

/**
 * The session's scheduled wakes changed (created, deleted, fired, expired, or
 * stopped after repeated failures): the FULL table, replacing any earlier one
 * (docs/feat/cron-tool.md D5). Sent to every attached client while idle too —
 * a wake fires between turns, so its row is never turn-scoped. Display only:
 * nothing waits on it (a client that skips it loses the live list, and the
 * snapshot's first page carries it), so an older client shows `unsupported`
 * once per session and nothing hangs.
 */
export const SchedulesUpdateSchema = z.object({
  type: z.literal("schedules"),
  schedules: z.array(ScheduleRowSchema),
});

/**
 * The session's published apps changed (published, updated, renewed into a new
 * state, stopped): the FULL list, replacing any earlier one
 * (docs/feat/session-apps-publish.md D7). Session-level like `schedules`: a lease
 * renews between turns. Display only: nothing waits on it.
 */
export const AppsUpdateSchema = z.object({
  type: z.literal("apps"),
  apps: z.array(AppRowSchema),
});

/**
 * The session's container previews changed (approved, stopped, gone): the FULL
 * list, replacing any earlier one (docs/feat/container-apps-devices.md).
 * Session-level like `apps`. Display only: nothing waits on it.
 */
export const PreviewsUpdateSchema = z.object({
  type: z.literal("previews"),
  previews: z.array(PreviewRowSchema),
});

/**
 * The session's desktop control lease changed (opened, extended, ended): the
 * FULL state (docs/feat/desktop-control-d4.md). Session-level like `previews`.
 * Display only: nothing waits on it.
 */
export const DesktopLeaseUpdateSchema = z.object({
  type: z.literal("desktop_lease"),
  /** The live lease; absent = none. */
  lease: DesktopLeaseViewSchema.optional(),
  /** Why the last one ended (see `DesktopLeaseStateSchema`). */
  ended: z.string().optional(),
  /** feat/desktop-person-pause: the person's pause (an older client strips it). */
  paused: DesktopPauseViewSchema.optional(),
  /** feat/desktop-whole-pc: the whole-computer consent (an older client strips it). */
  wholePc: DesktopWholePcViewSchema.optional(),
  /**
   * feat/desktop-live-view-manual: a paired phone watching without the model
   * (see `DesktopLeaseStateSchema`). NEVER a title. An older client strips it.
   */
  phoneView: DesktopPhoneViewStateSchema.optional().catch(undefined),
  /** The picture the last lease left on (see `DesktopLeaseStateSchema`). NEVER a title. */
  kept: DesktopKeptPictureSchema.optional().catch(undefined),
  /** A SITE ended that picture: the word the phone says (see `DesktopLeaseStateSchema`). */
  pictureEnded: z.string().max(32).optional().catch(undefined),
  /** The last real end of control (see `DesktopLeaseStateSchema`). An older client strips it. */
  stopped: DesktopRealEndSchema.optional().catch(undefined),
  /** No app is asked about here (see `DesktopLeaseStateSchema`). Display only. */
  unasked: z.literal(true).optional().catch(undefined),
});

/**
 * A RUNNING background sub-agent sent its parent agent a message
 * (`agent_notify`, docs/feat/agent-message-two-way.md): the text reached the
 * parent's conversation. `wake` says whether the note asks for a continuation
 * (the per-user-message wake budget allows it); a note without it is delivered
 * at the next turn's start and wakes nobody. Session-level, like `subagents`: a
 * child runs between turns. Display only: a client that skips it loses only the
 * live notice (the note itself arrives in the conversation), and the daemon
 * waits on nobody.
 */
export const SubagentNotifySchema = z.object({
  type: z.literal("subagent_notify"),
  agentId: z.string().min(1),
  text: z.string(),
  wake: z.boolean(),
});

/**
 * The USER wrote to a background child (`session/subagent_message`,
 * docs/feat/subagent-panel.md): one notice per attached client, the sender's own
 * included (one render path, no local echo — two TUIs stay consistent with each
 * other). Session-level, like `subagents`: a child runs between turns. Display
 * only: a client that skips it loses the live notice, and the parent's note
 * arrives in the conversation at its next turn regardless.
 */
export const SubagentMessageUpdateSchema = z.object({
  type: z.literal("subagent_message"),
  agentId: z.string().min(1),
  text: z.string(),
  /**
   * The message's place among the USER's messages to this child (1-based, the
   * cumulative count `AgentInbox.push` answers with): a `subagents` row whose
   * `userRead >= n` says this one was read (docs/fix/autoaccept-wake-turns.md).
   * Absent from an older daemon; display only.
   */
  n: z.number().int().positive().optional(),
});

/**
 * The session's workflow runs changed (a run started, a step moved, an ask
 * opened, a run ended): the FULL list — the current run + the last few ended —
 * replacing any earlier one (docs/feat/agent-workflows.md D5). Sent to every
 * attached client while idle too: a run lives between turns. Display only:
 * nothing waits on it (an ask a step raises is its own `permission_request`),
 * and the snapshot's first page carries the same list, so an older client
 * shows `unsupported` once per session and nothing hangs.
 */
export const WorkflowsUpdateSchema = z.object({
  type: z.literal("workflows"),
  runs: z.array(WorkflowRowSchema),
});

export const SessionUpdateSchema = z.discriminatedUnion("type", [
  AgentMessageChunkSchema,
  AgentThoughtChunkSchema,
  ToolCallSchema,
  ToolCallUpdateSchema,
  PlanSchema,
  AgentUsageSchema,
  BackgroundExitSchema,
  SteerSchema,
  ContextNoteSchema,
  DsmlLeakUpdateSchema,
  TurnNoticeSchema,
  EmptyTurnSchema,
  PrivacyNoticeSchema,
  HistoryRepairedSchema,
  ToolProgressSchema,
  ToolCallPhaseSchema,
  TurnStartSchema,
  TurnEndUpdateSchema,
  HistoryReplacedSchema,
  SessionClosedSchema,
  PermissionRequestUpdateSchema,
  PermissionResolvedUpdateSchema,
  SessionTitleUpdateSchema,
  QueuedUpdateSchema,
  SubagentsUpdateSchema,
  JobsUpdateSchema,
  SchedulesUpdateSchema,
  AppsUpdateSchema,
  PreviewsUpdateSchema,
  DesktopLeaseUpdateSchema,
  SubagentNotifySchema,
  SubagentMessageUpdateSchema,
  SessionSettingsUpdateSchema,
  AutoAcceptUpdateSchema,
  CapabilitiesUpdateSchema,
  WorkflowsUpdateSchema,
]);
export type SessionUpdate = z.infer<typeof SessionUpdateSchema>;

/**
 * Event class (parent `session-reattach` §14, decision E; protocol 10). A
 * client MUST skip an unknown `display` event (reporting it once as
 * `unsupported`) and MUST fail loudly on an unknown `mandatory` one (a
 * turn/history event it cannot act on would be a hang). `blocking` is a
 * mandatory event the daemon WAITS on a client to answer: it is sent
 * `mandatory` only to a client that declared it at `initialize`
 * (`clientCapabilities.updates`); another client gets it as display, and with
 * no declaring client attached the daemon takes the type's fallback at once
 * (docs/feat/protocol-v10-forward-compat.md).
 */
export type UpdateClass = "display" | "mandatory" | "blocking";

/**
 * The class of every known update type — the source of truth for the per-frame
 * `mandatory` flag and the schema's `x-event-class`. A `Record` makes a new
 * variant without a class a compile error.
 */
export const UPDATE_CLASS: Readonly<Record<SessionUpdate["type"], UpdateClass>> = {
  agent_message_chunk: "display",
  agent_thought_chunk: "display",
  tool_call: "display",
  tool_call_update: "display",
  plan: "display",
  agent_usage: "display",
  background_exit: "display",
  steer: "display",
  context_note: "display",
  // The DSML re-ask notice; the re-ask note rides the conversation itself.
  dsml_leak: "display",
  // A cut reply / a trimmed or compacted context: notices only, nothing waits on them.
  turn_notice: "display",
  empty_turn: "display",
  // A privacy notice: a line on screen; nothing waits on it.
  privacy_notice: "display",
  // A notice; nothing waits on it (the repair is in the model's copy only).
  history_repaired: "display",
  // A label/meter on a running tool: skipping it hangs nothing (the result rides tool_call_update).
  tool_progress: "display",
  // A row's queued/running label; the laptop's cut labels use `running` (v15).
  tool_call_phase: "display",
  turn_start: "mandatory",
  turn_end: "mandatory",
  history_replaced: "mandatory",
  session_closed: "mandatory",
  permission_request: "blocking",
  permission_resolved: "mandatory",
  // A label: skipping it hangs nothing (the snapshot and the list carry it).
  session_title: "display",
  // Full state, also in the snapshot; returned rows wait for a reclaim (nothing hangs).
  queued: "display",
  // Full state, also in the snapshot's first page; nothing waits on a row.
  subagents: "display",
  // Full state, sent only on a job's start or exit; nothing waits on it.
  jobs: "display",
  // Full state, sent only when a scheduled wake changes; nothing waits on it.
  schedules: "display",
  // Full state, also in the snapshot's first page; nothing waits on a row.
  apps: "display",
  // Full state, also in the snapshot's first page; nothing waits on a row.
  previews: "display",
  // Full state, also in the snapshot's first page; nothing waits on it.
  desktop_lease: "display",
  // A notice; the note itself rides the conversation (nothing hangs).
  subagent_notify: "display",
  // The user's own notice (every client shows it); the parent's note lands at its turn.
  subagent_message: "display",
  // A notice; the report also rides every OpenResult (nothing hangs).
  session_settings: "display",
  // A switch's new value; the snapshot also rides every OpenResult (nothing hangs).
  auto_accept: "display",
  // The switches' new state; the snapshot also rides every OpenResult (nothing hangs).
  capabilities: "display",
  // Full state, also in the snapshot's first page; a step's ask is its own permission_request.
  workflows: "display",
};

/** Every update type this build knows — what a client declares at `initialize`. */
export const KNOWN_UPDATE_TYPES: readonly SessionUpdate["type"][] = Object.keys(
  UPDATE_CLASS,
) as SessionUpdate["type"][];

/** The `blocking` types, derived from `UPDATE_CLASS` (each type is classified there, once). */
export const BLOCKING_UPDATE_TYPES: ReadonlySet<SessionUpdate["type"]> = new Set(
  KNOWN_UPDATE_TYPES.filter((type) => UPDATE_CLASS[type] === "blocking"),
);

/**
 * Does a client that declared `declared` at `initialize` understand `type`?
 * No list (a defensive case: every v10 client sends one) = the v10 base set,
 * i.e. every type this build knows.
 */
export function clientSupportsUpdate(
  declared: readonly string[] | undefined,
  type: string,
): boolean {
  return declared === undefined ? isKnownUpdateType(type) : declared.includes(type);
}

/** Own keys only: a frame with `type: "toString"` is unknown, not known. */
export function isKnownUpdateType(type: string): type is SessionUpdate["type"] {
  return Object.hasOwn(UPDATE_CLASS, type);
}

/** Catch-all for an update type this peer does not know (a newer daemon's). */
export const UnknownSessionUpdateSchema = z
  .object({ type: z.string().min(1) })
  .describe(
    "An update type this client does not know. Client rule: a frame whose `type` is a known " +
      "SessionUpdate tag but that fails its member is malformed (error); otherwise skip it unless " +
      "the frame's `mandatory` is true (error: the daemon is newer than this client).",
  );
export type UnknownSessionUpdate = z.infer<typeof UnknownSessionUpdateSchema>;

/**
 * Known updates first (zod returns the first match), then the catch-all. Exported
 * as `anyOf`, not `oneOf`: a catch-all that excludes the known tags needs `not`,
 * which Swift codegen drops (docs/feat/session-wire-classes.md, experiment).
 */
export const SessionUpdateOrUnknownSchema = z
  .union([SessionUpdateSchema, UnknownSessionUpdateSchema])
  .describe("A known SessionUpdate, or an UnknownSessionUpdate (see its client rule).");

/** Params of the `session/update` notification. */
export const SessionUpdateParamsSchema = z.object({
  sessionId: SessionIdSchema,
  /** Monotonic per-session sequence number; counts unknown (skipped) events too. */
  seq: z.number().int().nonnegative(),
  /** Present (always `true`) iff the update's class is `mandatory`; never `false`. */
  mandatory: z.literal(true).optional(),
  update: SessionUpdateOrUnknownSchema,
});
export type SessionUpdateParams = z.infer<typeof SessionUpdateParamsSchema>;
/** A frame whose update is a known type — what an emitter (the daemon) builds. */
export type KnownSessionUpdateParams = Omit<SessionUpdateParams, "update"> & {
  update: SessionUpdate;
};
