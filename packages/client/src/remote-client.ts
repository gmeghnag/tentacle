/**
 * The client runtime: an `RpcPeer` over the control channel that performs the
 * handshake, opens (and, when done with them, closes) sessions, turns the
 * streamed permission requests into prompts on the local `PermissionBroker` (the
 * TUI's dialog) and the user's answers into `session/resolve_permission` — via
 * the pure `PermissionRouter` — and routes the other `session/update`s to the
 * right `RemoteSession`, in `seq` order (the pure `session-reducer`).
 *
 * Re-attach (docs/feat/client-reattach.md): given a `channelFactory`, a dropped
 * link is not the end. The client dials again (backoff from the pure
 * `link-machine`), builds a new peer — a new GENERATION; frames of an old one
 * are ignored — handshakes, and re-opens every session with the `since` it
 * applied (or resyncs from a snapshot), so a turn, its permission prompt and
 * its stream continue where they were. Session commands wait for their session
 * to be live again; keyed ones (`prompt{turnId}`, `enqueue{id}`, a permission
 * answer) are re-sent, the daemon dedupes. The broker is never rebuilt
 * (AGENTS §7 single-broker invariant). Without a factory a drop is terminal,
 * exactly as before.
 */
import {
  type AnswerLostCause,
  type AttachmentRef,
  type ChatMessage,
  type ChatRequest,
  DISMISSED,
  type ModelProvider,
  PDF_HEAD_BYTES,
  type PermissionBroker,
  attachedPdfText,
  checkAttachmentRefs,
  countTokensBounded,
  extractAttachedPdf,
  formatBytes,
  isPdf,
} from "@tentacle/core";
import type { AutoAcceptMode, PermissionResponse, ToolArgumentsNeed } from "@tentacle/core";
import {
  ATTACHMENT_CHUNK_BYTES,
  type AgentCapabilities,
  type AppRecord,
  type AppRepublishResult,
  type AppRow,
  type AppSyncResult,
  type AppUnpublishResult,
  type AppsProxyResult,
  type AppsPublishParams,
  type AppsUnpublishParams,
  type ArtifactListResult,
  type ArtifactMeta,
  type ArtifactReadResult,
  type BlobHaveParams,
  type BlobOpenParams,
  type BlobOpenResult,
  type BrowserStatusResult,
  type ClearResult,
  type ClientInfo,
  type CompactResult,
  type DaemonDiscovery,
  type DesktopLeaseExtendResult,
  type DesktopLeaseState,
  type DesktopLeaseStopResult,
  type DesktopLiveIceResult,
  type DesktopLiveReport,
  type DesktopLiveReportResult,
  type DesktopLiveStartResult,
  type DesktopLiveStopReason,
  type DesktopLiveStopResult,
  type DesktopPauseAnswerResult,
  type DesktopThumbnailParams,
  type DesktopThumbnailResult,
  type DesktopViewOpenResult,
  type DesktopWindowsResult,
  type DevicePushRegisterParams,
  type DevicePushRegisterResult,
  type DeviceWebGrantAutoAcceptResult,
  type DeviceWebGrantParams,
  type DeviceWebGrantResult,
  type DeviceWebGrantsResult,
  type DeviceWebRevokeResult,
  type DocumentContent,
  DomainErrorCode,
  type GuardVerdictBody,
  type HandoverCarry,
  type HistoryCut,
  type HooksTrustParams,
  type HooksTrustResult,
  type InitializeResult,
  type JobOutputResult,
  type JobRow,
  JsonRpcErrorCode,
  KNOWN_UPDATE_TYPES,
  type KnownLogEntry,
  type LogCursor,
  type LogResult,
  MAX_IMAGE_BYTES,
  type McpServerStatus,
  type McpStatusResult,
  type MessageAttachmentBlocks,
  Method,
  type ModelCountTokensParams,
  type ModelCountTokensResult,
  type ModelPurpose,
  type ModelStreamChunkedParams,
  type ModelStreamChunkedResult,
  type ModelStreamParams,
  type ModelStreamResult,
  type ModelsResult,
  Notification,
  type OpenResult,
  PROTOCOL_VERSION,
  type PinResult,
  type PreviewLinkResult,
  type PreviewRow,
  type PreviewStopResult,
  type ProfilesResult,
  type PromptContentBlock,
  type PromptResult,
  type QueueState,
  type RenameResult,
  type ScheduleDeleteResult,
  type ScheduleRow,
  type ScheduledJobWire,
  type SeedTitle,
  type SendNowMessage,
  type SendNowTarget,
  type SensorPushParams,
  type SensorPushResult,
  type SensorStateResult,
  type SessionCapabilitiesWire,
  type SessionContextResult,
  type SessionListParams,
  type SessionListResult,
  type SessionSettings,
  type SessionSettingsReport,
  type SessionSkillsResult,
  type SessionTitle,
  type SessionToolsResult,
  type SessionTtlResult,
  type SessionUpdateParams,
  type SetAutoAcceptResult,
  type SetCapabilityResult,
  type SetModelParams,
  type SetModelResult,
  type SetProfileResult,
  type Sha256,
  type SnapshotResult,
  type SubagentRow,
  type UnarchiveResult,
  type UnqueueResult,
  type UpdateSettingsResult,
  type VoiceTurn,
  type WireStreamEvent,
  type WorkflowApproveParams,
  type WorkflowApproveResult,
  type WorkflowCatalogueParams,
  type WorkflowCatalogueResult,
  type WorkflowDeleteParams,
  type WorkflowDeleteResult,
  type WorkflowListResult,
  type WorkflowParams,
  type WorkflowResult,
  type WorkflowRow,
  type WorkflowSaveParams,
  type WorkflowSaveResult,
  type WorkflowSourceParams,
  type WorkflowSourceResult,
  type WorkflowStepParams,
  type WorkflowStepResult,
  codecFor,
  encodeBlobChunk,
  text,
} from "@tentacle/protocol";
import {
  type DuplexChannel,
  MAX_STREAM_LINE_BYTES,
  type RequestContext,
  RpcError,
  RpcPeer,
} from "@tentacle/transport";
import {
  APPS_OLD_DAEMON,
  APPS_OLD_DAEMON_REPUBLISH,
  APPS_OLD_DAEMON_SYNC,
  boundApps,
} from "./apps.ts";
import { ATTACH_TIMEOUT_MS, UPLOAD_RECONNECT_MS } from "./constants.ts";
import { type DiscoveryState, foldDiscovery } from "./discovery.ts";
import { type DocumentsInput, type ExtractDocumentHere, documentsInput } from "./document-input.ts";
import { type ImageInput, type ImageModelScope, imageInput } from "./image-input.ts";
import { boundJobOutput, boundJobs, jobsFromSnapshot } from "./jobs.ts";
import { type LaptopImageFallback, LaptopImages } from "./laptop-images.ts";
import {
  ChannelError,
  LIVENESS_MS,
  type LinkState,
  type LinkStatus,
  type LinkStep,
  dialFailed,
  initialLink,
  linkDropped,
  linkResumed,
  linkUp,
  liveness,
  stopped,
} from "./link-machine.ts";
import { exitNoticeOf } from "./mapping.ts";
import {
  answerLostCause,
  normalizePermissionReply,
  notificationAnswerOutcome,
} from "./permission-map.ts";
import {
  type NotificationAnswerOutcome,
  PermissionRouter,
  type PermissionSendAction,
  type RouterAction,
} from "./permission-router.ts";
import { PREVIEWS_BAD_LINK, PREVIEWS_OLD_DAEMON, boundPreviews, copyableLink } from "./previews.ts";
import {
  ArtifactCorruptError,
  ArtifactLinkLostError,
  ArtifactReadAbortedError,
  ReadWindow,
} from "./read-window.ts";
import { RemoteSession } from "./remote-session.ts";
import { SCHEDULE_OLD_DAEMON, boundSchedules, schedulesFromSnapshot } from "./schedules.ts";
import { type LogOutcome, type LogState, applyLogRead } from "./session-log-reader.ts";
import { SessionLostError } from "./session-lost.ts";
import {
  type StreamEffect,
  type StreamInput,
  type StreamOutput,
  type StreamState,
  initialStream,
  reduceStream,
  sinceOf,
} from "./session-reducer.ts";
import {
  type SubagentMessageView,
  type SubagentNotify,
  boundSubagentMessage,
  boundSubagentNotify,
  boundSubagents,
  subagentsFromSnapshot,
} from "./subagents.ts";
import {
  type BlobStreamOwner,
  BlobStreams,
  UploadAbortedError,
  UploadLinkLostError,
  UploadProtocolError,
  UploadWindow,
} from "./upload-window.ts";
import {
  type DaemonKind,
  explainVersionMismatch,
  olderServedProtocol,
} from "./version-mismatch.ts";
import { WORKFLOW_OLD_DAEMON, boundWorkflows, workflowsFromSnapshot } from "./workflows.ts";

/** A daemon that predates `session/subagent_message`: a typed refusal, never a throw at a UI. */
export const SUBAGENT_MESSAGE_OLD_DAEMON =
  "this daemon cannot message sub-agents (older version) — nothing was sent";

/**
 * `RemoteClient.unqueue`'s answer: the daemon's per-id facts, or
 * `"unsupported"` (a daemon that predates `session/unqueue`: nothing removed).
 */
export type UnqueueOutcome = UnqueueResult | "unsupported";

/** A daemon that predates `session/unqueue`: shown as a notice; the row stays queued. */
export const UNQUEUE_OLD_DAEMON = "this daemon can't cancel queued messages (older version)";

/** A daemon that predates `session/job_output`: a typed refusal, shown as a notice. */
export const JOB_OUTPUT_OLD_DAEMON = "this daemon cannot show a job's output (older version)";

/** A daemon that predates `artifact/list` / `artifact/read`: the UI says "needs a newer tentacle on <computer>". */
export const ARTIFACTS_OLD_DAEMON = "this daemon cannot show artifacts (older version)";

/** `artifact/*` on a daemon that does not know it (docs/feat/model-artifacts.md D6): no retry. */
export class ArtifactsUnsupportedError extends RpcError {
  constructor(cause: unknown) {
    super(
      JsonRpcErrorCode.MethodNotFound,
      ARTIFACTS_OLD_DAEMON,
      cause instanceof RpcError ? { code: cause.code } : undefined,
    );
    this.name = "ArtifactsUnsupportedError";
  }
}

/** `RemoteClient.readArtifact()`'s options. */
export interface ArtifactReadOptions {
  readonly signal?: AbortSignal;
  /** Called as verified-length chunks arrive: `(have, size)`, `size` the META's. */
  readonly onProgress?: (have: number, size: number) => void;
}

/** Which errors a drop-wait raises: an upload's, or an artifact read's (same wait, honest words). */
interface LinkErrors {
  lost(waitedMs?: number): Error;
  aborted(): Error;
}
const UPLOAD_ERRORS: LinkErrors = {
  lost: (ms) => new UploadLinkLostError(ms),
  aborted: () => new UploadAbortedError(),
};
const ARTIFACT_ERRORS: LinkErrors = {
  lost: (ms) => new ArtifactLinkLostError(ms),
  aborted: () => new ArtifactReadAbortedError(),
};

/** `RemoteClient.upload()`'s options. */
export interface UploadOptions {
  readonly signal?: AbortSignal;
  /** Called as the daemon confirms bytes: `(have, size)`. */
  readonly onProgress?: (have: number, size: number) => void;
}

/**
 * This client may not send an image to this daemon at all
 * (docs/feat/attachments-prompt.md D5): no `images` capability, a `client` mode
 * on a laptop that serves no model, its model without vision, or an `input`
 * this build does not know. Raised BEFORE any frame — nothing is uploaded, and
 * the message is the sentence a user reads.
 */
export class ImagesUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "ImagesUnavailableError";
  }
}

/**
 * This client may not upload a PDF to this daemon (docs/feat/pdf-read.md D6):
 * no `documents` capability, a `client` mode (a pod — the laptop extracts and
 * sends TEXT, AGENTS §7), or an `input` this build does not know. Raised BEFORE
 * any frame; the message is the sentence a user reads.
 */
export class DocumentsUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "DocumentsUnavailableError";
  }
}

/** The refusal `attachDocument` gives a `client`-mode daemon: it takes text, never bytes. */
export const CLIENT_EXTRACTS_DOCUMENTS =
  "this session takes PDF text only (the laptop extracts it) — nothing is uploaded";

/**
 * The extraction of an attached PDF failed (docs/feat/pdf-read.md D6): encrypted,
 * a scan, corrupt, too large. Its `message` is the sentence a user reads, built
 * by the same pure verdicts the daemon uses, so a pod session and a `serve` one
 * word a failure the same way.
 */
export class DocumentExtractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentExtractError";
  }
}

/** A `once` session command whose link dropped before the daemon answered (its outcome is unknown). */
export const DROPPED_NOT_RETRIED = "the connection dropped before the daemon answered; not retried";

/** A daemon's refusal of a `session/update_settings`: it emitted no update. */
const REFUSALS: ReadonlySet<number> = new Set([
  DomainErrorCode.TurnInProgress,
  DomainErrorCode.CompactInProgress,
  DomainErrorCode.UnknownSession,
  JsonRpcErrorCode.MethodNotFound,
  JsonRpcErrorCode.InvalidParams,
]);

/** How long the exit path waits for the daemon to acknowledge `session/close`s. */
export const CLOSE_SESSIONS_TIMEOUT_MS = 1000;
/** Page size `snapshot` reads the history with (bounded frames for long sessions). */
const SNAPSHOT_PAGE = 200;
/** Restarts of a paged `snapshot` after a compaction raced it, before giving up. */
const SNAPSHOT_ATTEMPTS = 3;
/**
 * Pages one `snapshot` may read (10 000 × 200 messages): a daemon — a pod is
 * not trusted — that never stops returning a cursor fails loudly here instead
 * of growing the laptop's memory without bound.
 */
const SNAPSHOT_MAX_PAGES = 10_000;

/**
 * A session's consumer (`RemoteSession`, a mobile view): its ordered stream
 * outputs, and notices about the link.
 */
export interface SessionStreamListener {
  output(out: StreamOutput): void;
  /** The session is live again after a drop or a forced reopen; `recreated`: the daemon had lost it. */
  recovered(info: { readonly recreated: boolean }): void;
  /** The link is gone for good (no factory, a terminal failure, `close()`). */
  linkClosed(error: Error): void;
  /**
   * The daemon refused to re-attach after a drop because the session ended
   * (`SessionArchived` → `closed`) or was deleted (`SessionDeleted` →
   * `deleted`) while the link was down — told by error CODE, before its turns fail.
   */
  ended?(reason: "closed" | "deleted" | "gone"): void;
  /**
   * Other clients share this session (`closeIfLast`): when the daemon no longer
   * has it after a drop, it was closed for everyone while this one was away —
   * it is told so, never recreated from its own copy (docs/fix/detach-live.md R7).
   */
  readonly shared?: boolean;
  /**
   * The session's auto-accept: the daemon's snapshot on every open/re-attach
   * (`OpenResult.autoAccept`), and every change from any client (the
   * `auto_accept` update). Absent from an older daemon → never called, and the
   * session keeps a local-only value (docs/feat/session-auto-accept.md D4).
   */
  autoAcceptSnapshot?(snapshot: AutoAcceptMode, guard: boolean): void;
  /** An `auto_accept` update: its value and the setter's label (display only, untrusted). */
  autoAcceptChanged?(mode: AutoAcceptMode, by?: string): void;
  /**
   * The session's MCP/skill switches (docs/feat/session-capabilities.md): the
   * daemon's snapshot on every open/re-attach (`OpenResult.capabilities`; absent
   * from an older daemon → never called). No trust bit: a pod's switches only
   * hide what its own model sees, so its report is taken as display.
   */
  capabilitiesSnapshot?(state: SessionCapabilitiesWire): void;
  /** A `capabilities` update: the state after, and the setter's label (display only, untrusted). */
  capabilitiesChanged?(state: SessionCapabilitiesWire, by?: string): void;
}

/** Exits kept for a first `onBackgroundExit` subscriber (the count in the open result still says more are owed). */
const EXIT_BACKLOG_MAX = 64;

/** A background-job exit surfaced by the daemon, outside any turn. */
export interface BackgroundExitNotice {
  readonly jobId: string;
  readonly command: string;
  readonly status: string;
  readonly exitCode: number | null;
  /**
   * The launch metadata the exit carries (docs/feat/job-rows-s1.md): the job's
   * intent and the id of the call that launched it. Gated like `command`, and
   * absent when the daemon sent none (an older daemon).
   */
  readonly description?: string;
  readonly callId?: string;
  /**
   * The job's name (docs/feat/job-rows-s3.md D5), gated like the other two:
   * absent when the daemon sent none or sent one outside the grammar.
   */
  readonly name?: string;
  /** Set when a sub-agent exited (`jobId` is its `sa-N`); absent for a shell job. */
  readonly agent?: {
    readonly stopReason: string;
    readonly toolUses: number;
    /** Why it failed (`stopReason: "error"`), gated like the rest. */
    readonly error?: string;
  };
}

/**
 * The daemon's chosen title of a session changed (generated, or renamed by
 * any client) — or a resync showed one this client had missed. Not
 * turn-scoped: it arrives while idle too. The daemon's fact, never derived.
 */
export interface SessionTitleNotice {
  readonly sessionId: string;
  readonly title: string;
  readonly source: "model" | "user";
}

/**
 * The session's queue as the daemon reports it (a `queued` update, or the
 * snapshot of a resync): the full state, every writer's rows. Not
 * turn-scoped. The daemon's fact, never derived (docs/feat/queued-broadcast.md).
 */
export interface SessionQueueNotice {
  readonly sessionId: string;
  readonly state: QueueState;
}

/**
 * The session's background sub-agents as the daemon reports them (a `subagents`
 * update, or the snapshot of a resync): the full list, already bounded and
 * sanitized here. Not turn-scoped. Display only.
 */
export interface SessionSubagentsNotice {
  readonly sessionId: string;
  readonly rows: readonly SubagentRow[];
}

/**
 * The session's running background SHELL jobs as the daemon reports them (a
 * `jobs` update, or the snapshot of a resync): the full list, already bounded
 * and sanitized here. Not turn-scoped. Display only. `count` is the DAEMON's own
 * running number, taken before the bound above — a dock paints the rows, a relay
 * reports the truth (H1: the client's capped list is not the count).
 */
export interface SessionJobsNotice {
  readonly sessionId: string;
  readonly rows: readonly JobRow[];
  readonly count: number;
}

/**
 * The session's scheduled wakes as the daemon reports them (a `schedules`
 * update, or the snapshot of a resync): the FULL table, already bounded and
 * sanitized here. Not turn-scoped — a wake fires between turns. Display only,
 * and read only by a client whose daemon is trusted to start its own turns
 * (`daemonWakes`, AGENTS §7: a pod's claim is dropped). `count` is the DAEMON's
 * own number, taken before the bound above (the daemon caps 10, the client 32).
 */
export interface SessionSchedulesNotice {
  readonly sessionId: string;
  readonly rows: readonly ScheduleRow[];
  readonly count: number;
}

/**
 * The session's published apps as the daemon reports them (an `apps` update, or
 * the snapshot of a resync): the FULL list, bounded here. Not turn-scoped (a
 * lease renews between turns), and read only by a client whose daemon is trusted
 * (`daemonWakes`, AGENTS §7: a pod's list is a pod-supplied claim about public
 * pages of the laptop's).
 */
export interface SessionAppsNotice {
  readonly sessionId: string;
  readonly rows: readonly AppRow[];
}

/**
 * The session's container previews as the daemon reports them (the FULL list,
 * bounded here), read only by a client that trusts its daemon (as `apps`).
 */
export interface SessionPreviewsNotice {
  readonly sessionId: string;
  readonly rows: readonly PreviewRow[];
}

/**
 * A session's desktop control lease (docs/feat/desktop-control-d4.md), read only
 * by a client that trusts its daemon. `receivedAt` is THIS client's clock when
 * the state arrived: the deadline is it plus `expiresInMs` (O5).
 */
export interface SessionDesktopLeaseNotice {
  readonly sessionId: string;
  readonly state: DesktopLeaseState;
  readonly receivedAt: number;
}

/** What a daemon without the desktop methods (`MethodNotFound`) reads as. */
export const DESKTOP_OLD_DAEMON = "update tentacle on the computer";

/** What asking for a shared port's link came to. */
export type PreviewLinkOutcome =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: string };

/**
 * The session's workflow runs as the daemon reports them (a `workflows` update,
 * or the snapshot of a resync): the FULL list — the current run plus the last
 * few ended ones — already bounded and sanitized here. Not turn-scoped: a run
 * lives between turns. Display only, and read only by a client whose daemon is
 * trusted to run workflows of its own (`daemonWakes`, AGENTS §7: a pod's list
 * is a pod-supplied claim about the laptop's runs).
 */
export interface SessionWorkflowsNotice {
  readonly sessionId: string;
  readonly rows: readonly WorkflowRow[];
}

/**
 * A running background child messaged its agent (a `subagent_notify` update,
 * docs/feat/agent-message-two-way.md): the text already reached the parent's
 * conversation; this is only the live notice (and the wake's cue). Not
 * turn-scoped: a child runs between turns. Display only.
 */
export interface SessionSubagentNotifyNotice {
  readonly sessionId: string;
  readonly notify: SubagentNotify;
}

/**
 * The USER wrote to a background child (a `subagent_message` update,
 * docs/feat/subagent-panel.md): one notice per attached client, the sender's
 * own included (one render path, no local echo). Not turn-scoped: a child runs
 * between turns. Display only.
 */
export interface SessionSubagentMessageNotice {
  readonly sessionId: string;
  readonly agentId: string;
  readonly text: string;
  /** Its place among the user's messages to this child (absent from an older daemon). */
  readonly n?: number;
}

/**
 * A session's history read back through `session/log` (docs/feat/session-log.md),
 * with the daemon's title (absent: none logged in this read nor before).
 */
export interface ReadBack {
  readonly messages: readonly ChatMessage[];
  readonly title?: SessionTitle;
  /** The validated, re-serialized known entries of this read (F4): what the disk log appends (task 2). */
  readonly entries: readonly KnownLogEntry[];
  /**
   * The daemon's lineage diverged from this client's (F1: a restarted daemon
   * reseeded from another copy): the copy this client held, to be SET ASIDE —
   * `messages` is the daemon's.
   */
  readonly aside?: readonly ChatMessage[];
  /** Entries between this client's head and the daemon's last `base` were not available. */
  readonly gap?: true;
  /**
   * Where this read stood (docs/feat/session-log-laptop-store.md): `from` = the
   * head the read continued (absent: a cold read, or a refused one retried
   * cold), `head` = this client's head after it, `outcome` its classification.
   * The disk writer appends only when a read continues exactly what it wrote.
   */
  readonly read: {
    readonly from?: LogCursor;
    readonly head: LogCursor;
    readonly outcome: LogOutcome;
  };
}

/** Timers, injectable so tests drive reconnects deterministically. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * The named models a laptop serves to a pod (docs/feat/models-map-pod.md).
 * Built from the laptop's OWN config: this is the allowlist (AGENTS §7).
 */
export interface NamedModels {
  /** A provider; `"unavailable"`: published, but no key here; `undefined`: not published. */
  resolve(name: string): ModelProvider | "unavailable" | undefined;
}

/** What a container session's `/model` switch resolved to (docs/fix/model-switch-in-pod.md D1). */
export interface PodSwitchTarget {
  /** The model id the next turn goes to, and its window. */
  readonly model: string;
  readonly contextWindow: number;
  /** The settings to send with `session/update_settings` (carried keys + the pick's window). */
  readonly settings: SessionSettings;
}

/** A container session's `/profile` target (D5). */
export interface PodProfileTarget extends PodSwitchTarget {
  /** Fields this profile cannot reach a pod session: kept from the run's start. */
  readonly kept: readonly string[];
}

/**
 * A container session's `/model` and `/profile`, decided and applied ON THIS
 * LAPTOP (docs/fix/model-switch-in-pod.md D1): `run`/`attach` inject it beside
 * the model provider; nothing else does. The pod learns only the window, and a
 * model name never reaches this interface (AGENTS §7: the pod cannot select).
 */
export interface PodModelSwitches {
  catalogue(sessionId: string | undefined, wait: boolean): Promise<ModelsResult>;
  prepare(sessionId: string, pick: ModelPick): Promise<PodSwitchTarget>;
  commit(sessionId: string, pick: ModelPick): SetModelResult;
  provider(sessionId: string | undefined): ModelProvider | undefined;
  profiles(sessionId: string | undefined, wait: boolean): Promise<ProfilesResult>;
  prepareProfile(sessionId: string, name: string | null): Promise<PodProfileTarget>;
  commitProfile(sessionId: string, name: string | null): SetProfileResult;
}

/** Refused names reported to the laptop's log, so a hostile pod cannot flood it. */
const MAX_REFUSED_NAMES_LOGGED = 16;

/**
 * What serves a pod's publish requests on the laptop (docs/feat/app-publish-in-pod.md).
 * The pod's params are untrusted input; the handler decides, the client only
 * guards (unknown / closing session, one in flight per session).
 */
export interface AppsProxyHandler {
  publish(params: AppsPublishParams, signal?: AbortSignal): Promise<AppsProxyResult>;
  unpublish(params: AppsUnpublishParams, signal?: AbortSignal): Promise<AppsProxyResult>;
  /** The laptop owns this session's apps (its own publisher made them). */
  owns(sessionId: string): boolean;
  /** The user's own Stop / Republish / stop-sync from `/apps`: a laptop action, no ask. */
  stop(sessionId: string, app: string): Promise<AppUnpublishResult>;
  republish(sessionId: string, app: string): Promise<AppRepublishResult>;
  stopSync(sessionId: string, app: string): Promise<AppSyncResult>;
  /** The session ended on this client: take its apps offline. */
  sessionEnded(sessionId: string): void;
}

export interface RemoteClientOptions {
  readonly onError?: (error: Error) => void;
  /**
   * Opens a fresh channel to the same daemon. Present → a dropped link is
   * re-dialled and every session resumes; absent → a drop is terminal. Reject
   * with a `ChannelError{kind: "unauthorized"}` to stop retrying.
   */
  readonly channelFactory?: () => Promise<DuplexChannel>;
  readonly clock?: Clock;
  /** Jitter source for the backoff, in [0, 1). */
  readonly random?: () => number;
  /**
   * Answers the daemon's `hooks/trust` (docs/feat/hooks-project-trust.md):
   * the laptop decides, through the single broker. `signal` aborts when the
   * link drops (the prompt is withdrawn). Absent → `{ trusted: false }`.
   */
  readonly hooksTrust?: (
    params: HooksTrustParams,
    signal?: AbortSignal,
  ) => Promise<HooksTrustResult>;
  /**
   * Serves a POD session's `apps/publish` / `apps/unpublish`
   * (docs/feat/app-publish-in-pod.md): the laptop re-checks, asks its owner on
   * the ONE broker and uploads with its own key. Present → `initialize` declares
   * `clientCapabilities.appsProxy`. Absent → the pod is never offered the tool,
   * and a request anyway answers `MethodNotFound`.
   */
  readonly appsProxy?: AppsProxyHandler;
  /** Who this client is, sent in `initialize` (a daemon words a version skew with it). */
  readonly clientInfo?: ClientInfo;
  /** Where the daemon runs (default `serve`): picks the advice for a daemon too old to give its own. */
  readonly daemonKind?: DaemonKind;
  /**
   * The daemon is a TRUSTED `serve` host that starts its OWN wake turns
   * (`wake-<uuid>`, docs/fix/autoaccept-wake-turns.md): their asks are this
   * session's, so auto-accept may answer them. Defaults to OFF, and must: this
   * is a TRUST bit (AGENTS §7), so it fails closed — never keyed on
   * `daemonKind`, which defaults to `"serve"`. Set only by `connect` and the
   * local worker (laptop code that fires the session's scheduled wakes,
   * docs/feat/cron-tool.md D1); pod `run`/`attach` and the relay never say it.
   */
  readonly daemonWakes?: boolean;
  /**
   * This daemon SHARES the session's auto-accept (`session/set_auto_accept`,
   * `OpenResult.autoAccept`, the `auto_accept` update; docs/feat/session-auto-accept.md
   * D4). Defaults to OFF, and must: this is a TRUST bit (AGENTS §7) of the same
   * kind as `daemonWakes`, so it fails closed — never keyed on `daemonKind`,
   * which defaults to `"serve"`. Set only by a client that can name its daemon
   * as trusted: the worker (`local-runtime.ts`), `connect`, and the phone (it
   * reaches only a `serve`). NEVER by a pod `run`/`attach` client or the relay:
   * with the bit off the client never sends the method, ignores
   * `OpenResult.autoAccept` and drops every `auto_accept` update, so a pod can
   * neither turn auto-accept on nor report it.
   */
  readonly sharedAutoAccept?: boolean;
  /**
   * Speak to a `serve` one protocol version back (docs/feat/protocol-n-minus-1.md
   * D7): on a `VersionMismatch` whose report names a daemon protocol within
   * `[MIN_PROTOCOL_VERSION, PROTOCOL_VERSION)`, retry `initialize` at that number
   * on the same socket and translate this link through the `compat/` steps.
   * Defaults to OFF, and must: a TRUST bit of the same fail-closed kind as
   * `sharedAutoAccept`, never keyed on `daemonKind`. Set ONLY by the phone and
   * `connect`. Never by the worker (same build), the hop (hand-over is same-build
   * only), a pod `run`/`attach` (a pod is not trusted: it must not pick the
   * version the laptop speaks) or the relay — `createLocalRuntime` does not even
   * take it.
   */
  readonly acceptOlderDaemon?: boolean;
  /**
   * Whether a plain tool needs arguments, from the tool schemas this laptop
   * knows (docs/fix/guard-sees-full-action.md, code review round 2): an ask
   * from an older daemon carries no `args`, and for a tool that needs them the
   * guard would decide on the title alone — such an ask is the person's. Not
   * set (the phone) → every tool `"unknown"`: the person (fail closed).
   */
  readonly toolArguments?: (tool: string) => ToolArgumentsNeed;
  /**
   * This daemon controls the PERSON's own desktop — a desktop lease it opens
   * lives on this laptop, where the person who granted it is (docs/feat/
   * desktop-control-d4c.md OD2). Defaults to OFF, and must: this is a TRUST bit
   * (AGENTS §7) of the same fail-closed kind as `daemonWakes`, never keyed on
   * `daemonKind` (which defaults to `"serve"`). Set only by a client that dials
   * its OWN host's daemon (`connect`, the worker's `WORKER_TRUST`, the hop to
   * the project's `serve`, the phone); NEVER by a pod `run`/`attach` client or
   * the relay, because a pod holds no desktop and a pod-originated ask may never
   * buy a longer lease than the default.
   *
   * With it off the surface offers the plain «Allow 10 min» — no minutes field —
   * and this client NEVER puts a `value` on the wire, whatever a surface
   * returned. Clamping on the laptop is the whole enforcement: the daemon side
   * is UX, never security (§7 "a pod is not trusted").
   */
  readonly hostDesktop?: boolean;
  /**
   * This machine's name, sent as `ClientInfo.host` when this client shares the
   * session's auto-accept (docs/feat/session-auto-accept.md D7): the daemon
   * echoes it as an ask's `askedOn` and an `auto_accept` update's `by`. A SEAM,
   * not `os.hostname()` read here: this module is in the PHONE's import graph
   * (`apps/mobile` → `@tentacle/client`), where a Node built-in does not
   * resolve at all (Expo/Metro answers `null` for a `node:` specifier, so the
   * bundle fails to build — Review round 1, HIGH 2). The CLI passes
   * `os.hostname`; the phone passes its device name; a caller that names none
   * sends no `host`, and only "also asked on" loses a label.
   */
  readonly hostLabel?: () => string | undefined;
  /**
   * Serves the daemon's TITLE calls on the model tunnel (`purpose: "title"`):
   * `model.titleModel`, else the main model. Absent → this laptop's
   * `model.autoTitle` is off and a title call is refused — the gate is here,
   * on the laptop; the pod never names a model (docs/feat/session-titles.md).
   */
  readonly titleModelProvider?: ModelProvider;
  /** The named models this laptop serves to a pod; absent → every name is refused. */
  readonly namedModels?: NamedModels;
  /**
   * The laptop's settings for a pod (docs/feat/config-carry.md), sent wherever a
   * session may be created or described as new; never on an attach. Absent →
   * never sent: `connect` and the worker do not carry anything.
   */
  readonly sessionSettings?: SessionSettings;
  /** A container session's `/model` and `/profile`, decided on this laptop (D1). */
  readonly podModels?: PodModelSwitches;
  /**
   * This laptop's `tools.enabled` off set (docs/feat/tool-toggles.md D5),
   * unioned into every session this client CREATES (`OpenParams.capabilities`):
   * a new session, a resume from the laptop's copy, a `/clear` fork, a hop. A
   * SEED, never a setting: the daemon unions it with its own config's set (off
   * wins), so a pod's file cannot re-enable it. Absent/empty → nothing added.
   */
  readonly baseDisabledTools?: readonly string[];
  /**
   * This client can put a session's `move_session` PROPOSAL to its owner, so the
   * daemon should offer the tool (docs/feat/session-hop.md D8/D9). Declared in
   * `initialize` as `clientCapabilities.hop`, PER CLIENT: a pod daemon serves
   * `run`, `attach` and a hop target alike, and only a hop-capable TUI has the
   * feed + broker prompt a proposal needs. Absent → the tool is never offered,
   * and the model cannot propose a move nobody would be asked about.
   */
  readonly hop?: true;
  /**
   * This laptop holds a decision-guard client (docs/feat/decision-guard.md D7):
   * declared as `clientCapabilities.guard`, so the worker may take `guarded`
   * from it. Absent → never declared (a pod is never told either way: it only
   * matters on a host that shares the switch).
   */
  readonly guard?: true;
  /**
   * SHA-256 (hex) for the `session/log` checkpoints `readBack` verifies.
   * Absent → `Bun.CryptoHasher` when running on Bun; elsewhere (mobile, which
   * never reads back) `readBack` refuses. Injected: this package stays node-free.
   */
  readonly sha256?: Sha256;
  /**
   * SHA-256 (hex) over BINARY bytes: the `sha256` seam above takes text, and
   * UTF-8 re-encodes anything above 0x7f, so an image's digest cannot go
   * through it. Absent → Bun's `CryptoHasher` when running on Bun; elsewhere
   * (mobile, which uploads nothing yet) `upload` refuses. Injected: this
   * package stays node-free.
   */
  readonly sha256Bytes?: (bytes: Uint8Array) => string;
  /**
   * This LAPTOP's own vision config, from `imageLimits()`: it decides whether a
   * `client`-mode daemon may send images through this laptop at all, and the
   * cap it advertises (docs/feat/attachments-prompt.md D5). Only meaningful
   * beside a `modelProvider` (the client that serves the model); absent → this
   * client takes no images even when the daemon says `client`.
   */
  readonly localImages?: { readonly vision: boolean; readonly maxBytes: number };
  /**
   * A PDF extractor THIS client may run, for a `client`-mode daemon (a pod:
   * the laptop extracts and only text crosses, docs/feat/pdf-read.md D6,
   * AGENTS §7). Injected by the CLI — `@tentacle/tools` is not a dependency of
   * this package (it is in the phone's bundle, where the parser must not be).
   * Absent → `client` mode is OFF with a reason, never an upload.
   */
  readonly extractDocument?: ExtractDocumentHere;
  /**
   * THIS laptop's model id (`config.model`), display-only: the name a "config
   * has images off" reason repeats when the turns run on OUR model (a
   * `modelScope: "laptop"` daemon — the worker, a `--model-proxy` pod,
   * docs/feat/images-off-reason.md). Never used to name a daemon's own model.
   */
  readonly modelName?: string;
  /**
   * Whose model runs the turns on THIS daemon, and so whose config the "images
   * are off" advice is about (docs/feat/images-off-reason.md, fix round 1
   * finding 1): `laptop` for the in-process worker and a `--model-proxy` pod
   * (this laptop's model, this laptop's `model.images`); `daemon` for a daemon
   * that runs its OWN model from its OWN config — a `serve` host, and a pod
   * daemon started without `--model-proxy`, where a `tentacle config set` on the
   * laptop changes nothing. Default `daemon`: the honest answer when the caller
   * did not say, because it never names another machine's model as its own.
   */
  readonly modelScope?: ImageModelScope;
  /**
   * Where `images` (the pod's byte source) falls back on a miss: this laptop's
   * blob dir of a session this client built (`images.allowSession`;
   * docs/feat/attachments-durable.md D6). Absent → memory only.
   */
  readonly imageFallback?: LaptopImageFallback;
}

/** A sha-256 hex hasher from Bun's runtime, when there is one. */
function bunSha256(): Sha256 | undefined {
  const bun = (
    globalThis as {
      Bun?: {
        CryptoHasher: new (
          algorithm: string,
        ) => { update(text: string): unknown; digest(encoding: "hex"): string };
      };
    }
  ).Bun;
  if (bun === undefined) {
    return undefined;
  }
  return (text) => {
    const hasher = new bun.CryptoHasher("sha256");
    hasher.update(text);
    return hasher.digest("hex");
  };
}

/**
 * The sha256 (hex) of BINARY bytes, from Bun's runtime when there is one.
 * `CryptoHasher.update` takes a `Uint8Array` directly, so no encoding is in the
 * way — unlike the text `Sha256` seam, whose UTF-8 would change any byte above
 * 0x7f.
 */
function bunSha256Bytes(): ((bytes: Uint8Array) => string) | undefined {
  const bun = (
    globalThis as {
      Bun?: {
        CryptoHasher: new (
          algorithm: string,
        ) => {
          update(bytes: Uint8Array): unknown;
          digest(encoding: "hex"): string;
        };
      };
    }
  ).Bun;
  if (bun === undefined) {
    return undefined;
  }
  return (bytes) => {
    const hasher = new bun.CryptoHasher("sha256");
    hasher.update(bytes);
    return hasher.digest("hex");
  };
}

/** An older daemon's answer to a method it does not have (AGENTS §7: additive methods). */
function isMethodNotFound(error: unknown): boolean {
  return error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound;
}

/** What `session/set_model` takes: an entry name, null (the start model), or a discovered pair. */
export type ModelPick = SetModelParams["name"];

/** An older daemon refused a discovered `{provider, id}` pick (S2-OD3). */
export const MODEL_PICK_OLD_DAEMON =
  "this computer's tentacle predates picking a server model — update it";

/**
 * An older daemon validates `name` as a string, so an object pick is ITS
 * `InvalidParams` (the transport's schema text) — say "update it". This
 * daemon's own refusal of an unlisted pair names `/model` and is kept.
 */
function oldDaemonPick(name: ModelPick, error: unknown): unknown {
  if (
    name !== null &&
    typeof name === "object" &&
    error instanceof RpcError &&
    error.code === JsonRpcErrorCode.InvalidParams &&
    !error.message.includes("/model")
  ) {
    return new RpcError(JsonRpcErrorCode.InvalidParams, MODEL_PICK_OLD_DAEMON);
  }
  return error;
}

/** `session/models` / `session/set_model` on a daemon that has neither: say what to do. */
function modelsOldDaemon(error: unknown): never {
  if (isMethodNotFound(error)) {
    throw new RpcError(
      JsonRpcErrorCode.MethodNotFound,
      "this daemon's tentacle predates /model switching — update it",
    );
  }
  throw error;
}

function profilesOldDaemon(error: unknown): never {
  if (isMethodNotFound(error)) {
    throw new RpcError(
      JsonRpcErrorCode.MethodNotFound,
      "this computer's tentacle predates profiles — update it",
    );
  }
  throw error;
}

/**
 * A model name from the wire (a pod's daemon is not trusted, AGENTS §7), or
 * `undefined`: a bounded single display line, never an id used for a call. The
 * pure reason builder sanitizes again — this only stops a non-string.
 */
function nameOfModel(raw: unknown): string | undefined {
  return typeof raw === "string" && raw !== "" ? raw : undefined;
}

/** Restarts of one `readBack` (a rebase between pages, a refused read retried cold, a drifted checkpoint re-read cold). */
const LOG_ATTEMPTS = 3;
/** Pages one `readBack` may read: a daemon (a pod is not trusted) that never ends fails loudly. */
const LOG_MAX_PAGES = 10_000;

/** What a session did with the settings it was created from (`onSessionSettings`). */
export interface SessionSettingsNotice {
  readonly sessionId: string;
  /** From the daemon, which may be a pod (not trusted): a frontend filters and never prints it raw. */
  readonly report: SessionSettingsReport;
}

/**
 * Another client applied its settings to a session this client has open
 * (`session_settings`, docs/feat/session-settings-apply.md). `previous`: the
 * report this client knew before (absent: none yet). From the daemon, which
 * may be a pod (not trusted): a frontend filters and never prints it raw.
 */
export interface SessionSettingsChange {
  readonly sessionId: string;
  readonly previous?: SessionSettingsReport;
  readonly report: SessionSettingsReport;
}

/** The daemon answered no attach in `ATTACH_TIMEOUT_MS` (docs/feat/session-settings-apply.md S3). */
export class AttachTimeoutError extends Error {
  constructor(ms: number) {
    super(`no answer from the daemon within ${Math.round(ms / 1000)}s (session/open)`);
    this.name = "AttachTimeoutError";
  }
}

/** A snapshot read in full: the history, the cut and turn of its first page, the title. */
interface Snap {
  readonly messages: readonly ChatMessage[];
  readonly since?: HistoryCut;
  readonly turn?: string;
  /** The running turn's age at the cut, by the daemon (absent: unknown or an older daemon). */
  readonly turnElapsedMs?: number;
  readonly title?: SessionTitle;
  /** The queue at the cut (absent: an older daemon does not report it). */
  readonly queued?: QueueState;
  /** The background sub-agents at the cut (absent: an older daemon does not report them). */
  readonly subagents?: readonly SubagentRow[];
  /** The running shell jobs at the cut (absent: an older daemon does not report them). */
  readonly jobs?: readonly JobRow[];
  /** The scheduled wakes at the cut (absent: an older daemon, or one that never holds any). */
  readonly schedules?: readonly ScheduleRow[];
  /** The published apps at the cut (absent: not reported — older, apps off, or a pod). */
  readonly apps?: readonly AppRow[];
  /** The container previews at the cut (absent: not reported — none are possible there). */
  readonly previews?: readonly PreviewRow[];
  /** The desktop lease at the snapshot (absent: not reported). */
  readonly desktopLease?: DesktopLeaseState;
  /** The workflow runs at the cut (absent: an older daemon, or a pod daemon). */
  readonly workflows?: readonly WorkflowRow[];
  /**
   * Each message's arrival time, index-aligned with `messages`
   * (docs/fix/mobile-open-at-end.md, slice B). Absent when the daemon does not
   * report it, or when ANY page's array was missing or misaligned: a pairing the
   * caller cannot trust is dropped whole, never half-applied (a row labelled with
   * another message's time is worse than a row with no time).
   */
  readonly times?: readonly number[];
}

/** The error of a session the reducer gave up on, WITH its cause (docs/fix/detach-live.md KO 3). */
function notResumed(entry: SessionEntry): string {
  const why = entry.failReason !== undefined ? `: ${entry.failReason}` : "";
  return `session ${entry.id} could not be resumed${why}`;
}

/** One link generation's upload side: `blob/open` on its peer, frames on its channel. */
interface BlobLink {
  readonly peer: RpcPeer;
  readonly channel: DuplexChannel;
  readonly streams: BlobStreams;
}

/** One session this client opened (or is opening) and has not closed. */
interface SessionEntry {
  readonly id: string;
  state: StreamState;
  listener: SessionStreamListener | null;
  /** The newest history this client read: what a recreate seeds the daemon with. */
  history: readonly ChatMessage[];
  /** The `session/log` this client holds (its last committed `readBack`); null before the first. */
  log: LogState | null;
  /** The newest title a `session/log` read carried (a title entry comes only when it changes). */
  logTitle: SessionTitle | undefined;
  /** A checkpoint drift was reported for this session (once; never a loop). */
  driftReported: boolean;
  /** It was live once: a recovery re-attaches (vs. creates). */
  everLive: boolean;
  /** Times the daemon lost it and it was recreated; keyed commands never cross one. */
  recreates: number;
  /** `recreates` when the listener was last told it recovered. */
  noticedRecreates: number;
  /** The generation on which it is live, or -1. */
  liveGen: number;
  /** A drop or forced reopen happened: tell the listener once it is live again. */
  owesNotice: boolean;
  /** `closeSession` was called: no recovery, no new commands; forgotten once the daemon answers. */
  closing: boolean;
  /** Its `session_closed` arrived: the daemon ended it (for any client). */
  closedSeen: boolean;
  /** Why the reducer gave up on it (`failed`): carried by the "could not be resumed" error. */
  failReason?: string;
  /** `turn_end`s applied from the stream. */
  turnEndsApplied: number;
  /** `turn_end`s already applied when `history` was read: fewer than applied ⇒ `history` lags. */
  turnEndsInHistory: number;
  /**
   * The newest CHOSEN title this client knows (its seed, a `session_title`, a
   * read-back): what a recreate seeds the daemon with, so a lost session is
   * never regenerated over a rename.
   */
  title: SeedTitle | undefined;
  /**
   * The session's MCP/skill switches as this client last knew them (its seed,
   * the open's snapshot, a `capabilities` update): what a create that may not
   * have landed and a recreate seed the daemon with
   * (docs/feat/session-capabilities.md S3b). Undefined: none known.
   */
  capabilities: SessionCapabilitiesWire | undefined;
  /** The daemon's last reported queue; undefined until it reports one (an older daemon never does). */
  queued: QueueState | undefined;
  /** The daemon's last reported background sub-agents; undefined until it reports one. */
  subagents: readonly SubagentRow[] | undefined;
  /** The daemon's last reported running shell jobs; undefined until it reports one. */
  jobs: readonly JobRow[] | undefined;
  /** The daemon's last reported scheduled wakes; undefined until it reports one. */
  schedules: readonly ScheduleRow[] | undefined;
  /** The daemon's last reported published apps; undefined until it reports a list. */
  apps: readonly AppRow[] | undefined;
  /** The daemon's last reported container previews; undefined until it reports a list. */
  previews: readonly PreviewRow[] | undefined;
  /** The daemon's last reported desktop lease; undefined until it reports one. */
  desktopLease: SessionDesktopLeaseNotice | undefined;
  /** The daemon's last reported workflow runs; undefined until it reports one. */
  workflows: readonly WorkflowRow[] | undefined;
  /** The session's newest settings report (an open's, an own sync's, a `session_settings`). */
  settings: SessionSettingsReport | undefined;
  /** The exits no turn had flushed when the newest open answered (an older daemon: 0). */
  unflushedExits: number;
  /** How far the attach got: 1 once an open answered, 1 + n once a read reached page n. */
  attachMark: number;
  /** When `attachMark` last rose: the attach bound counts from it. */
  attachProgressAt: number;
  /**
   * Opened by `attachSession`: an existing session, never created. Until it
   * is live once, a recovery re-sends the attach (no `create`), and an
   * `UnknownSession` fails it instead of recreating an empty session under an
   * id another device owns (docs/feat/tui-foreign-turns.md B7).
   */
  attach: { readonly reopen: boolean } | undefined;
  /**
   * Opened by `adoptSession`: a hand-over of an id the laptop gave this daemon.
   * Until it is live once, a recovery re-sends the adopt — never a `create`,
   * which the daemon would have to refuse (a `host: "daemon"` marker) or, worse,
   * accept as an EMPTY session over the handed-over uid
   * (docs/feat/remote-access-u0c.md R1).
   */
  adopt: true | undefined;
}

/**
 * The daemon lost a session (a pod's new exec) and the history this client
 * could recreate it from lagged its stream: `turns` finished turns are gone —
 * from the daemon's history, so from the model's context and from the next save.
 */
export interface HistoryLostNotice {
  readonly sessionId: string;
  readonly turns: number;
}

/**
 * The daemon answered `SessionDeleted` for a session this client opened: it
 * was removed with `session/delete` (another device, while this one was
 * away). The client never recreates it; a frontend drops its own copy.
 */
export interface SessionDeletedNotice {
  readonly sessionId: string;
}

/**
 * A pod asked for a model name this laptop does not serve (`refusedName`). Its
 * message holds only the schema-shaped name, so it alone is safe for an unattended
 * log (the detached relay's): `onError` also carries endpoint bodies and junk.
 */
export class ModelNameRefusedError extends Error {
  constructor(text: string) {
    super(`refused a model call from the pod: ${text}`);
    this.name = "ModelNameRefusedError";
  }
}

/** A shared session the daemon no longer has after a drop: it ended while this client was away (R7). */
class VanishedError extends RpcError {
  constructor() {
    super(DomainErrorCode.SessionArchived, "the session ended while the link was down");
  }
}

/**
 * `model/streamChunked` coalescing (a leading-edge throttle): after a quiet
 * period an event goes out AT ONCE (no added first-token latency); events that
 * arrive within the next window ride one `$/progress` frame as a batch, so a
 * fast model (or a slow link: k8s exec through the API server, a WAN
 * `connect`) pays per-frame overhead at most once per window, not per event.
 */
export const MODEL_STREAM_COALESCE_MS = 30;
/**
 * Upper bound on one batch's serialized size (UTF-16 units). A batch is closed
 * before it would exceed this, far below a receiver's `maxFrameBytes` (8 MiB on
 * the ws-server); a single event larger than it travels alone.
 */
export const MODEL_STREAM_BATCH_MAX_CHARS = 64 * 1024;

/** Reason words for the statuses a user can act on: ours, never the response's. */
const MODEL_STATUS_REASON: Record<number, string> = {
  401: "unauthorized",
  403: "forbidden",
  404: "not found",
  429: "rate limited",
};

export class RemoteClient {
  /** The current generation's peer. */
  private peer: RpcPeer;
  /** The current generation's upload side, set with `peer` by `makePeer`. */
  private blobLink!: BlobLink;
  /** Bumped per channel; callbacks of an older one are ignored. */
  private gen = 0;
  /** The current generation is handshaken (or is the caller's gen 0) and open. */
  private up = true;
  private link: LinkState;
  private dialTimer: unknown = null;
  private disposed = false;
  /** When the current generation last received a frame (liveness; factory only). */
  private lastInboundAt: number;
  /** Outstanding watched requests (issue time), see `call`. */
  private readonly watched = new Map<object, number>();
  private livenessTimer: unknown = null;
  /** The bound on the factory call in flight (`dialChannel`). */
  private dialDeadline: unknown = null;
  /** Set when the link is gone for good: every wait rejects with it. */
  private stopError: Error | null = null;

  private readonly permissions: PermissionBroker;
  private readonly sessions = new Map<string, SessionEntry>();
  /** Session-independent listeners for background-job exits (idle or mid-turn). */
  private readonly exitListeners = new Set<(notice: BackgroundExitNotice) => void>();
  /** Exits that arrived while `exitListeners` was empty: the first subscriber gets them. */
  private readonly exitBacklog: BackgroundExitNotice[] = [];
  /**
   * A SUB-AGENT's exit, by session: kept apart from `exitListeners` on purpose
   * (a saver subscribing there would drain the backlog the TUI that mounts
   * later is owed — docs/feat/subagent-background.md, Context 5).
   */
  private readonly agentExitListeners = new Set<(sessionId: string) => void>();
  /** Session-independent listeners for title changes (idle or mid-turn). */
  private readonly titleListeners = new Set<(notice: SessionTitleNotice) => void>();
  /** Session-independent listeners for queue changes (idle or mid-turn). */
  private readonly queueListeners = new Set<(notice: SessionQueueNotice) => void>();
  private readonly subagentListeners = new Set<(notice: SessionSubagentsNotice) => void>();
  private readonly jobListeners = new Set<(notice: SessionJobsNotice) => void>();
  private readonly scheduleListeners = new Set<(notice: SessionSchedulesNotice) => void>();
  private readonly appListeners = new Set<(notice: SessionAppsNotice) => void>();
  private readonly previewListeners = new Set<(notice: SessionPreviewsNotice) => void>();
  private readonly desktopLeaseListeners = new Set<(notice: SessionDesktopLeaseNotice) => void>();
  private readonly workflowListeners = new Set<(notice: SessionWorkflowsNotice) => void>();
  private readonly subagentNotifyListeners = new Set<
    (notice: SessionSubagentNotifyNotice) => void
  >();
  private readonly subagentMessageListeners = new Set<
    (notice: SessionSubagentMessageNotice) => void
  >();
  private readonly statusListeners = new Set<(status: LinkStatus) => void>();
  /**
   * The sibling-discovery listener (`daemon/discover`), if one was set. Kept
   * across reconnects: the subscription is PER CONNECTION, so `linkUp` asks
   * again after every re-dial — else a Wi-Fi blip would silently end discovery
   * (docs/feat/sibling-discovery.md F7).
   */
  private discoveryListener: ((discovery: DaemonDiscovery) => void) | undefined;
  /** The highest `rev` delivered for the CURRENT daemon process (the F12 guard). */
  private discoveryState: DiscoveryState | undefined;
  private readonly historyLostListeners = new Set<(notice: HistoryLostNotice) => void>();
  private readonly sessionDeletedListeners = new Set<(notice: SessionDeletedNotice) => void>();
  /** Conditions re-checked after every state change (session live, link stopped, …). */
  private readonly waiters = new Set<() => boolean>();
  /** Closes / deletes / detaches in flight (settled, never rejecting): what `drain` awaits. */
  private readonly ending = new Set<Promise<void>>();
  /** Session id → how many of this client's own ends of it are in flight (`closingByMe`). */
  private readonly ownCloses = new Map<string, number>();
  /** Served model calls in flight (`modelIdle`). */
  private modelCalls = 0;
  private readonly modelIdleWaiters = new Set<() => void>();
  /** Which permission request is prompted / answered (pure; see its module). */
  private readonly router: PermissionRouter;
  /** The on-screen prompt's abort handle, by `sessionId` + `requestId`. */
  private readonly prompts = new Map<string, AbortController>();

  private readonly modelProvider?: ModelProvider;
  /** pod-safe model-error text → its full laptop-side message (display only). */
  private readonly laptopTexts = new Map<string, string>();
  private readonly titleModelProvider?: ModelProvider;
  private readonly namedModels?: NamedModels;
  /**
   * A container session's `/model` + `/profile` (docs/fix/model-switch-in-pod.md
   * D1): absent on every runtime but `run`/`attach`. Public — `RemoteSession`
   * drives it.
   */
  readonly podModels?: PodModelSwitches;
  /** The settings this client last sent per session, so its own pick is not read as drift (D3). */
  private readonly sentSettings = new Map<string, SessionSettings>();
  /** The refused names already told to `onError` (bounded). */
  private readonly refusalsLogged = new Set<string>();
  /** `{ settings }`, or nothing: spread into each frame that may create a session. */
  private readonly carried: { readonly settings?: SessionSettings };
  /** `RemoteClientOptions.baseDisabledTools`, unioned into every create (D5). */
  private readonly baseDisabledTools: readonly string[];
  /**
   * The value a session this client CREATES should start with
   * (`OpenParams.autoAccept`, docs/feat/session-auto-accept.md D2): the TUI's
   * current switch, carried into a `/clear` fork, a new session and a hop
   * target. Read at each open and cleared by it — a re-attach never seeds.
   */
  private seedAutoAccept: AutoAcceptMode | undefined;
  /** `seedCapabilitiesOnCreate`'s value: read by the next creating open, and cleared by it. */
  private seedCaps: SessionCapabilitiesWire | undefined;
  private readonly settingsListeners = new Set<(notice: SessionSettingsNotice) => void>();
  private readonly settingsChangeListeners = new Set<(change: SessionSettingsChange) => void>();
  /**
   * The ids of this client's own `session/update_settings`: its `session_settings`
   * update is not "another terminal". Removed when that update arrives or the
   * daemon refuses; a drop keeps it (the update may still come).
   */
  private readonly ownSettingsIds = new Set<string>();
  private readonly onError?: (error: Error) => void;
  private readonly channelFactory?: () => Promise<DuplexChannel>;
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly hooksTrust?: RemoteClientOptions["hooksTrust"];
  private readonly appsProxy?: AppsProxyHandler;
  /** Sessions with an `apps/publish` or `apps/unpublish` in flight (at most one each). */
  private readonly appsAsking = new Set<string>();
  private readonly clientInfo?: ClientInfo;
  private readonly daemonKind: DaemonKind;
  /** The daemon wakes on its own (`serve`, trusted): `RemoteSession.autoAcceptsTurn` reads it. */
  private readonly daemonWakes: boolean;
  /** The daemon controls this laptop's desktop (a §7 TRUST bit; `RemoteClientOptions.hostDesktop`). */
  private readonly hostDesktop: boolean;
  /** This daemon shares the session's auto-accept (`RemoteClientOptions.sharedAutoAccept`). */
  readonly sharedAutoAccept: boolean;
  /** May retry `initialize` one version back (`RemoteClientOptions.acceptOlderDaemon`). */
  private readonly acceptOlderDaemon: boolean;
  /** This machine's name (`RemoteClientOptions.hostLabel`): `ClientInfo.host` when sharing. */
  private readonly hostLabel?: () => string | undefined;
  /** This client can put a `move_session` proposal to its owner (declared in `initialize`). */
  private readonly hop: boolean;
  private readonly declaresGuard: boolean;
  /** Sessions with a `hooks/trust` prompt in flight (at most one each). */
  private readonly trustAsking = new Set<string>();
  /** Hashes `session/log` checkpoints (`readBack`); absent → `readBack` refuses. */
  private readonly sha256: Sha256 | undefined;
  /** SHA-256 over binary bytes (an image's id); Bun's, unless injected. */
  private readonly sha256Bytes: ((bytes: Uint8Array) => string) | undefined;
  /** This laptop's own vision config (see the option): the `client`-mode gate. */
  private readonly localImages?: { readonly vision: boolean; readonly maxBytes: number };
  /** The injected PDF extractor (see the option): the `laptop`-mode document path. */
  private readonly extractDocument?: ExtractDocumentHere;
  /** This laptop's model id, for a display-only "images are off" reason. */
  private readonly modelName?: string;
  /** Whose model/config that reason is about (`"daemon"` unless told). */
  private readonly modelScope: ImageModelScope;
  /**
   * The laptop's own image bytes (`docs/feat/attachments-prompt.md` D5/D6):
   * what a pod's refs resolve against. Always present, so a caller needs no
   * null check; empty until `attachImage` adds one (its disk fallback, when
   * given, reads only the sessions `allowSession` named).
   */
  readonly images: LaptopImages;
  /**
   * The LAST handshake's `agentCapabilities` (re-read on every reconnect: a
   * replaced pod binary may change what its daemon does with images).
   * `undefined` until the first handshake answers.
   */
  private capabilities: AgentCapabilities | undefined;
  /**
   * The last handshake's `protocolVersion` and the model that runs the turns
   * (`agentInfo.model`), kept ONLY to say WHY images are off (docs/feat/
   * images-off-reason.md): a daemon of our own protocol is never "old".
   */
  private daemonImages: { readonly protocol?: number; readonly model?: string } = {};
  /**
   * The last handshake's whole `agentInfo` — the daemon's own build, model and
   * the window that model counts against — kept for a client that must SHOW them
   * (the phone's Session info). Re-read on every handshake, like
   * `daemonImages`: a `serve` restarted with another model is right after the
   * reconnect, not just after the first pair.
   */
  private daemonHandshake: InitializeResult["agentInfo"] | undefined;

  constructor(
    channel: DuplexChannel,
    permissions: PermissionBroker,
    modelProvider?: ModelProvider,
    options: RemoteClientOptions = {},
  ) {
    this.permissions = permissions;
    if (modelProvider) {
      this.modelProvider = modelProvider;
    }
    if (options.onError) {
      this.onError = options.onError;
    }
    if (options.channelFactory) {
      this.channelFactory = options.channelFactory;
    }
    this.clock = options.clock ?? systemClock;
    this.random = options.random ?? Math.random;
    if (options.hooksTrust) {
      this.hooksTrust = options.hooksTrust;
    }
    if (options.appsProxy) {
      this.appsProxy = options.appsProxy;
    }
    if (options.clientInfo) {
      this.clientInfo = options.clientInfo;
    }
    this.daemonKind = options.daemonKind ?? "serve";
    this.daemonWakes = options.daemonWakes === true;
    this.hostDesktop = options.hostDesktop === true;
    // The router decides what is OFFERED and what goes on the wire, so the trust
    // bit is handed to it here, once (AGENTS §7: a pod's client never carries it).
    this.sharedAutoAccept = options.sharedAutoAccept === true;
    this.acceptOlderDaemon = options.acceptOlderDaemon === true;
    this.router = new PermissionRouter({
      hostDesktop: this.hostDesktop,
      ...(this.sharedAutoAccept ? { trustedHostGuard: true } : {}),
      ...(options.toolArguments !== undefined ? { toolArguments: options.toolArguments } : {}),
    });
    this.hostLabel = options.hostLabel;
    // The handle is built in `RemoteSession`, not here: the listener API above
    // is the wire half (`autoAccept(snapshot)`), and a session owns its value.
    this.hop = options.hop === true;
    this.declaresGuard = options.guard === true;
    if (options.titleModelProvider) {
      this.titleModelProvider = options.titleModelProvider;
    }
    if (options.namedModels) {
      this.namedModels = options.namedModels;
    }
    if (options.podModels) {
      this.podModels = options.podModels;
    }
    this.carried = options.sessionSettings ? { settings: options.sessionSettings } : {};
    this.baseDisabledTools = options.baseDisabledTools ?? [];
    this.sha256 = options.sha256 ?? bunSha256();
    this.sha256Bytes = options.sha256Bytes ?? bunSha256Bytes();
    if (options.localImages) {
      this.localImages = options.localImages;
    }
    if (options.extractDocument) {
      this.extractDocument = options.extractDocument;
    }
    if (options.modelName) {
      this.modelName = options.modelName;
    }
    this.modelScope = options.modelScope ?? "daemon";
    this.images = new LaptopImages(
      options.imageFallback ? { fallback: options.imageFallback } : {},
    );
    this.link = { ...initialLink, upSince: this.clock.now() };
    this.lastInboundAt = this.clock.now();
    this.peer = this.makePeer(channel, 0);
  }

  /** Handshake; rejects on an incompatible daemon version. */
  async initialize(): Promise<InitializeResult> {
    return this.handshake(this.peer);
  }

  /**
   * What the daemon said about ITSELF at the last handshake (`agentInfo`): its
   * build, the model that runs the turns and the window that model counts
   * against. `undefined` before the first handshake, or from an older daemon /
   * a pod, which report nothing. Display only — never an id, a URL or a key.
   */
  daemonInfo():
    | {
        readonly version?: string;
        readonly model?: string;
        readonly contextWindow?: number;
      }
    | undefined {
    const info = this.daemonHandshake;
    if (info === undefined) {
      return undefined;
    }
    return {
      version: info.version,
      ...(info.model === undefined ? {} : { model: info.model }),
      ...(info.contextWindow === undefined ? {} : { contextWindow: info.contextWindow }),
    };
  }

  /**
   * The daemon's MCP servers and whether each is reachable now (`/mcp`). Not
   * re-sent after a drop: it is a fresh probe, the user just asks again. An
   * older daemon rejects with `MethodNotFound`. Schema-validated by the peer.
   */
  mcpStatus(): Promise<readonly McpServerStatus[]> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.McpStatus, {}).then(
      (result) => (result as McpStatusResult).servers,
    );
  }

  /**
   * The context a session would send now (`session/context`,
   * docs/feat/tui-target-badge.md): exact when the daemon's provider counts it,
   * else its estimate. `sessionId` absent → the fresh conversation a session
   * created now would send. Not re-sent after a drop; the caller treats a
   * rejection as "unknown".
   */
  sessionContext(sessionId?: string, seed?: readonly ChatMessage[]): Promise<SessionContextResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.onceAttached(sessionId, () =>
      this.call(
        this.peer,
        Method.SessionContext,
        sessionId !== undefined
          ? { sessionId }
          : { ...(seed && seed.length > 0 ? { messages: seed } : {}), ...this.carried },
      ).then((result) => result as SessionContextResult),
    );
  }

  /**
   * A session's skills, read again from disk by the daemon (`session/skills`,
   * docs/feat/skills-hot-reload.md): its `/name` list, every skill found and
   * the discovery problems. `sessionId` absent → the skills a session the
   * daemon creates now would have (a session is opened at its first prompt).
   * Not re-sent after a drop: the user just asks again. Schema-validated by
   * the peer (a hostile pod's list is rejected whole).
   */
  sessionSkills(sessionId?: string): Promise<SessionSkillsResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.onceAttached(sessionId, () =>
      this.call(
        this.peer,
        Method.SessionSkills,
        sessionId !== undefined ? { sessionId } : this.carried,
      ).then((result) => result as SessionSkillsResult),
    );
  }

  /**
   * A session's built-in tools (`session/tools`, docs/feat/tool-toggles.md D6):
   * each registered built-in with its group, heuristic token cost and switch.
   * `sessionId` absent → the tools a session the daemon creates now would have.
   * An older daemon rejects with `MethodNotFound`. Schema-validated by the peer
   * (a hostile pod's list is rejected whole).
   */
  sessionTools(sessionId?: string): Promise<SessionToolsResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.onceAttached(sessionId, () =>
      this.call(
        this.peer,
        Method.SessionTools,
        sessionId !== undefined ? { sessionId } : this.carried,
      ).then((result) => result as SessionToolsResult),
    );
  }

  /**
   * Register this phone for push (`device/push_register`, docs/feat/mobile-push.md
   * Design 7): the raw APNs token, the environment the build is signed for,
   * this phone's per-device push key, and the 32-byte secret it makes for THIS
   * computer (`psk`, docs/feat/push-psk.md) — the params pass through unchanged,
   * so a widened `DevicePushRegisterParams` needs nothing here. Resolves the
   * daemon's status, so Settings
   * can say WHY notifications will not arrive (`off` / `relay-off` /
   * `relay-no-push`). Not re-sent after a drop (a fresh registration is the
   * caller's call: it re-registers on every connect anyway). An older daemon
   * rejects with `MethodNotFound` — the caller shows "daemon too old" and never
   * loops on it. Schema-validated by the peer.
   */
  pushRegister(params: DevicePushRegisterParams): Promise<DevicePushRegisterResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.DevicePushRegister, params).then(
      (result) => result as DevicePushRegisterResult,
    );
  }

  /**
   * Send one batch of sensor samples (`sensor/push`, docs/feat/mobile-sensors.md
   * S5 Design 2), shaped like `pushRegister`: rejects while the link is down,
   * an older daemon rejects with `MethodNotFound`, params go verbatim. Never
   * re-sent after a drop — the phone's uploader owns retry, and a resend is a
   * NEW push of the same seqs, which the daemon's dedup makes idempotent.
   */
  sensorPush(params: SensorPushParams): Promise<SensorPushResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.SensorPush, params).then(
      (result) => result as SensorPushResult,
    );
  }

  /** The daemon's high-water seqs for this device (`sensor/state`), after every (re)connect. */
  sensorState(): Promise<SensorStateResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.SensorState, {}).then(
      (result) => result as SensorStateResult,
    );
  }

  /**
   * Stop every notification from this computer to this phone
   * (`device/push_unregister`): the daemon deletes THIS device's registration,
   * so a later ask reaches no banner here. Not re-sent after a drop (the phone
   * unregisters again on the next toggle, or on the next connect's own check).
   */
  pushUnregister(): Promise<void> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.DevicePushUnregister, {}).then(() => {});
  }

  /**
   * Mint a browser grant on this computer (`device/web_grant`,
   * docs/feat/web-grant-pairing.md §4). A refusal RESOLVES
   * (`status: "refused"`); an older daemon rejects with `MethodNotFound` — the
   * caller shows "update tentacle on <computer>" and never loops. Not re-sent
   * after a drop: if the daemon did issue, the grant shows in the next list.
   */
  webGrant(params: DeviceWebGrantParams): Promise<DeviceWebGrantResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.DeviceWebGrant, params).then(
      (result) => result as DeviceWebGrantResult,
    );
  }

  /** Revoke one browser grant (`device/web_revoke`); its browser is disconnected at once. */
  webRevoke(grantId: string): Promise<DeviceWebRevokeResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.DeviceWebRevoke, { grantId }).then(
      (result) => result as DeviceWebRevokeResult,
    );
  }

  /** The live browser grants on this computer (`device/web_grants`). */
  webGrants(): Promise<DeviceWebGrantsResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.DeviceWebGrants, {}).then(
      (result) => result as DeviceWebGrantsResult,
    );
  }

  /**
   * Switch one live browser grant's auto-accept
   * (`device/web_grant_auto_accept`, docs/feat/web-grant-auto-accept.md): its
   * turns then follow the session's auto-accept, like this computer's. ON only
   * by the issuing phone, OFF by any device of the project. A refusal RESOLVES
   * (`status: "refused"`); an older daemon rejects with `MethodNotFound` — the
   * caller shows "update tentacle on <computer>". Not re-sent after a drop.
   */
  webGrantAutoAccept(
    grantId: string,
    autoAccept: boolean,
  ): Promise<DeviceWebGrantAutoAcceptResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.DeviceWebGrantAutoAccept, { grantId, autoAccept }).then(
      (result) => result as DeviceWebGrantAutoAcceptResult,
    );
  }

  /**
   * Read (no argument) or change this daemon's idle TTL (`daemon/session_ttl`);
   * `"never"` = never. Resolves to the value now in force. A change lasts until
   * the daemon restarts (`persisted: false`). An older daemon, a pod or the
   * worker (no idle reaper) rejects with `MethodNotFound`. Not re-sent after a
   * drop (a fresh read or set is the caller's call). Schema-validated by the peer.
   */
  sessionTtl(idleTtlMs?: number | "never"): Promise<SessionTtlResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(
      this.peer,
      Method.SessionTtl,
      idleTtlMs === undefined ? {} : { idleTtlMs },
    ).then((result) => result as SessionTtlResult);
  }

  /**
   * One page of the daemon's sessions (`session/list`), most recent first; pass
   * `cursor` back for the next. Not re-sent after a drop (a fresh read: ask
   * again). An older daemon rejects with `MethodNotFound`. Schema-validated by
   * the peer.
   */
  sessionList(params: SessionListParams = {}): Promise<SessionListResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.SessionList, params).then(
      (result) => result as SessionListResult,
    );
  }

  /**
   * `daemon/discover` (docs/feat/sibling-discovery.md): this computer's live
   * sibling daemons and the addresses each is reachable on. Resolves the
   * current snapshot AND subscribes `listener` to later changes; set `listener`
   * once (a second call replaces it, and the daemon keeps one subscription per
   * connection). It is re-issued automatically after a reconnect — the
   * subscription is per connection, so a link drop would otherwise end
   * discovery for good.
   *
   * Resolves `undefined` when the daemon cannot answer: an older build or a pod
   * daemon answers `MethodNotFound` = "no discovery", and a client keeps what
   * pairing gave it. Any other error is rethrown.
   */
  discover(listener: (discovery: DaemonDiscovery) => void): Promise<DaemonDiscovery | undefined> {
    this.discoveryListener = listener;
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.DaemonDiscover, {})
      .then((result) => {
        const snapshot = result as DaemonDiscovery;
        this.discoveryState = foldDiscovery(this.discoveryState, snapshot, this.clock.now());
        return snapshot;
      })
      .catch((error: unknown) => {
        if (isMethodNotFound(error)) {
          return undefined;
        }
        throw error;
      });
  }

  /**
   * A `daemon/discovery` frame: the daemon's siblings changed. Routed through
   * `foldDiscovery`, so a frame that overtook the subscribing response is
   * dropped (F12) and a restarted daemon's `rev` restart is honoured (F7).
   */
  private onDiscovery(params: DaemonDiscovery): void {
    const next = foldDiscovery(this.discoveryState, params, this.clock.now());
    this.discoveryState = next;
    if (next.changed) {
      this.discoveryListener?.(params);
    }
  }

  /**
   * Re-issue `daemon/discover` on the NEW connection after a re-dial: the
   * daemon's subscription is per connection, so nothing arrives until we ask
   * again. Non-fatal — a daemon without discovery, or one that answers a moment
   * later, changes nothing here. A result that CHANGED the snapshot IS
   * delivered to the listener (a change made while the link was down is only
   * visible here, F7); one that changed nothing is silent.
   */
  private resubscribeDiscovery(): void {
    const listener = this.discoveryListener;
    if (!listener || !this.up) {
      return;
    }
    this.call(this.peer, Method.DaemonDiscover, {})
      .then((result) => {
        const snapshot = result as DaemonDiscovery;
        const next = foldDiscovery(this.discoveryState, snapshot, this.clock.now());
        this.discoveryState = next;
        // DELIVER it: a change made while the link was down arrives only as
        // this result, and folding it silently would swallow it for good — the
        // folded rev becomes the guard, so no later frame re-delivers it
        // (F7: no re-pairing, the phone just learns). A resync that changed
        // nothing stays silent (`changed`), so a reconnect causes no redraw.
        if (next.changed) {
          listener(snapshot);
        }
      })
      .catch(() => {
        // An older daemon (MethodNotFound) or a link already gone: discovery
        // stays off; `discover` is the caller's explicit retry.
      });
  }
  /**
   * Rename a session (`session/rename`): resolves with the title the daemon
   * stored (one line, its rules). Not re-sent after a drop (the user asks
   * again). Needs no `open`. An older daemon → rejects `MethodNotFound`
   * with "this daemon is too old to rename sessions — update tentacle".
   */
  rename(sessionId: string, title: string): Promise<SessionTitle> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.Rename, { sessionId, title }).then(
      (result) => (result as RenameResult).title,
      (error: unknown) => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          throw new RpcError(
            JsonRpcErrorCode.MethodNotFound,
            "this daemon is too old to rename sessions — update tentacle",
          );
        }
        throw error;
      },
    );
  }

  /**
   * Pin or unpin a session (`session/pin`, a SET): resolves with the state
   * after applying. Needs no `open`; live or archived. Not re-sent after a
   * drop (the user asks again). An older daemon → rejects `MethodNotFound`
   * with "this daemon is too old to pin sessions — update tentacle".
   */
  pinSession(sessionId: string, pinned: boolean): Promise<boolean> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.Pin, { sessionId, pinned }).then(
      (result) => (result as PinResult).pinned,
      (error: unknown) => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          throw new RpcError(
            JsonRpcErrorCode.MethodNotFound,
            "this daemon is too old to pin sessions — update tentacle",
          );
        }
        throw error;
      },
    );
  }

  /**
   * A controller the Ink App drives exactly like a local `Session`. `seedTitle`:
   * the chosen title of the record it resumes (sent with the open that
   * recreates it; a daemon that has it keeps its own). `closeIfLast`: its
   * `close()` is `session/close{ifLast}` (a session other clients share).
   */
  newSession(
    seedMessages?: readonly ChatMessage[],
    sessionId?: string,
    seedTitle?: SeedTitle,
    opts: {
      /**
       * `adopt`: the open CLAIMS a uid this laptop handed to the daemon
       * (`session/open{adopt}`, docs/feat/remote-access-ra3.md design 3); a
       * plain attach otherwise. A live id attaches either way.
       */
      readonly attach?: { readonly reopen?: boolean; readonly adopt?: boolean };
      readonly closeIfLast?: boolean;
      /** The resumed record's switches (S3b): seed the open that creates it; ignored on an attach. */
      readonly capabilities?: SessionCapabilitiesWire;
      /**
       * The resumed record's published apps (docs/fix/apps-down-on-exit.md): the
       * open that creates it brings them back offline. ONLY for the in-process
       * worker — a laptop's history never goes to another daemon.
       */
      readonly apps?: readonly AppRecord[];
      /** The wakes a hand-over carried in (docs/feat/hop-carry-schedules.md D5). */
      readonly schedules?: readonly ScheduledJobWire[];
    } = {},
  ): RemoteSession {
    return new RemoteSession(
      this,
      seedMessages,
      sessionId,
      seedTitle,
      opts.attach,
      opts.closeIfLast === true,
      this.daemonWakes,
      opts.capabilities,
      opts.apps,
      opts.schedules,
    );
  }

  /**
   * Attach to an EXISTING session (`session/open{sessionId, reopen?}`, never
   * `create`, never `messages`) and resolve once it is live: its full history
   * arrives as the listener's first `reset` (a paged snapshot). Rejects —
   * creating nothing — on `SessionArchived` (unless `reopen`),
   * `SessionDeleted` (`onSessionDeleted` fires) or `UnknownSession`
   * (docs/feat/tui-foreign-turns.md B7). Bounded: no progress for
   * `ATTACH_TIMEOUT_MS` (`noteAttachProgress`: no answer, a link that never comes
   * back) → `AttachTimeoutError`. The never-live entry is forgotten, so a late
   * answer is ignored, and nothing is sent to the daemon
   * (docs/feat/session-settings-apply.md S3).
   */
  async attachSession(
    sessionId: string,
    listener: SessionStreamListener,
    opts: { readonly reopen?: boolean } = {},
  ): Promise<string> {
    const entry = this.register(sessionId, [], listener);
    entry.attach ??= { reopen: opts.reopen === true };
    const forget = (): void => {
      if (!entry.everLive && this.sessions.get(sessionId) === entry) {
        this.sessions.delete(sessionId);
        entry.listener = null;
      }
    };
    // Waits for an answer, not for the transfer: the bound counts from the
    // attach's last progress (`noteAttachProgress`).
    entry.attachMark = 0;
    entry.attachProgressAt = this.clock.now();
    let timer: unknown = null;
    const deadline = new Promise<never>((_, reject) => {
      const arm = (ms: number): void => {
        timer = this.clock.setTimeout(() => {
          timer = null;
          const left = entry.attachProgressAt + ATTACH_TIMEOUT_MS - this.clock.now();
          if (left > 0) {
            arm(left);
            return;
          }
          forget();
          reject(new AttachTimeoutError(ATTACH_TIMEOUT_MS));
        }, ms);
      };
      arm(ATTACH_TIMEOUT_MS);
    });
    const attached = (async () => {
      await this.openOn(entry, this.gen, {
        sessionId,
        ...(opts.reopen === true ? { reopen: true } : {}),
      });
      await this.whenLive(entry);
    })();
    try {
      await Promise.race([attached, deadline]);
    } catch (error) {
      forget();
      throw error;
    } finally {
      if (timer !== null) {
        this.clock.clearTimeout(timer);
      }
      // The loser of the race settles unobserved: never an unhandled rejection.
      attached.catch(() => {});
      deadline.catch(() => {});
    }
    return sessionId;
  }

  /** Subscribe to title changes across all sessions (see `SessionTitleNotice`); returns an unsubscribe. */
  onSessionTitle(listener: (notice: SessionTitleNotice) => void): () => void {
    this.titleListeners.add(listener);
    return () => this.titleListeners.delete(listener);
  }

  /** Subscribe to queue changes across all sessions (see `SessionQueueNotice`); returns an unsubscribe. */
  onSessionQueued(listener: (notice: SessionQueueNotice) => void): () => void {
    this.queueListeners.add(listener);
    return () => this.queueListeners.delete(listener);
  }

  /** The session's queue as last reported; undefined if the daemon has not reported one. */
  queuedOf(sessionId: string): QueueState | undefined {
    return this.sessions.get(sessionId)?.queued;
  }

  /** Subscribe to background sub-agent changes across all sessions (see the notice type). */
  onSessionSubagents(listener: (notice: SessionSubagentsNotice) => void): () => void {
    this.subagentListeners.add(listener);
    return () => this.subagentListeners.delete(listener);
  }

  /** The session's background sub-agents as last reported; undefined if never reported. */
  subagentsOf(sessionId: string): readonly SubagentRow[] | undefined {
    return this.sessions.get(sessionId)?.subagents;
  }

  /** Subscribe to running shell-job changes across all sessions (see the notice type). */
  onSessionJobs(listener: (notice: SessionJobsNotice) => void): () => void {
    this.jobListeners.add(listener);
    return () => this.jobListeners.delete(listener);
  }

  /** The session's running shell jobs as last reported; undefined if never reported. */
  jobsOf(sessionId: string): readonly JobRow[] | undefined {
    return this.sessions.get(sessionId)?.jobs;
  }

  /** Subscribe to scheduled-wake changes across all sessions (see the notice type). */
  onSessionSchedules(listener: (notice: SessionSchedulesNotice) => void): () => void {
    this.scheduleListeners.add(listener);
    return () => this.scheduleListeners.delete(listener);
  }

  /** The session's scheduled wakes as last reported; undefined if never reported. */
  schedulesOf(sessionId: string): readonly ScheduleRow[] | undefined {
    return this.sessions.get(sessionId)?.schedules;
  }

  /** Subscribe to published-app changes across all sessions (see the notice type). */
  onSessionApps(listener: (notice: SessionAppsNotice) => void): () => void {
    this.appListeners.add(listener);
    return () => this.appListeners.delete(listener);
  }

  /** The session's published apps as last reported; undefined if never reported. */
  appsOf(sessionId: string): readonly AppRow[] | undefined {
    return this.sessions.get(sessionId)?.apps;
  }

  /**
   * `session/models` (docs/feat/model-switch.md): the daemon's catalogue, with
   * `sessionId`'s selection. No id (nothing opened yet) → the catalogue alone.
   * An older daemon's `MethodNotFound` says to update it. The caller must hold
   * the trust bit.
   */
  models(sessionId?: string, options: { readonly wait?: boolean } = {}): Promise<ModelsResult> {
    if (sessionId === undefined && !this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    // `wait` (docs/feat/model-providers-s2.md S2-OD2): sent only when asked, so
    // an older daemon sees today's params.
    const wait = options.wait === true ? { wait: true } : {};
    const call =
      sessionId === undefined
        ? this.call(this.peer, Method.Models, wait)
        : this.sessionCall(sessionId, Method.Models, { sessionId, ...wait }, "once");
    return call.then((result) => result as ModelsResult, modelsOldDaemon);
  }

  /**
   * `session/set_model`: switch the session's main model, between turns. Not
   * re-sent after a drop (idempotent by value: the user runs it again).
   */
  setModel(sessionId: string, name: ModelPick): Promise<SetModelResult> {
    return this.sessionCall(sessionId, Method.SetModel, { sessionId, name }, "once").then(
      (result) => result as SetModelResult,
      (error: unknown) => modelsOldDaemon(oldDaemonPick(name, error)),
    );
  }

  /**
   * `session/profiles` (docs/feat/model-providers-s4.md D4): the config's
   * profiles, the run's start one and `sessionId`'s. No id (nothing opened
   * yet) → the host's list. An older daemon's `MethodNotFound` says to update
   * it. The caller must hold the trust bit.
   */
  profiles(sessionId?: string, options: { readonly wait?: boolean } = {}): Promise<ProfilesResult> {
    if (sessionId === undefined && !this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    const wait = options.wait === true ? { wait: true } : {};
    const call =
      sessionId === undefined
        ? this.call(this.peer, Method.Profiles, wait)
        : this.sessionCall(sessionId, Method.Profiles, { sessionId, ...wait }, "once");
    return call.then((result) => result as ProfilesResult, profilesOldDaemon);
  }

  /**
   * `session/set_profile`: switch the session's profile from the next turn. Not
   * re-sent after a drop (idempotent by value: the user runs it again).
   */
  setProfile(sessionId: string, name: string | null): Promise<SetProfileResult> {
    return this.sessionCall(sessionId, Method.SetProfile, { sessionId, name }, "once").then(
      (result) => result as SetProfileResult,
      profilesOldDaemon,
    );
  }

  /**
   * `session/app_unpublish` (docs/feat/session-apps-publish.md): take one app
   * offline. A refusal is a result, and an older daemon's `MethodNotFound`
   * becomes one. The caller must hold the trust bit.
   */
  unpublishApp(sessionId: string, app: string): Promise<AppUnpublishResult> {
    // A pod session whose apps THIS laptop published: its own action, no ask.
    if (this.appsProxy?.owns(sessionId)) return this.appsProxy.stop(sessionId, app);
    return this.sessionCall(sessionId, Method.AppUnpublish, { sessionId, app }, "once").then(
      (result) => result as AppUnpublishResult,
      (error: unknown): AppUnpublishResult => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { ok: false, reason: APPS_OLD_DAEMON };
        }
        throw error;
      },
    );
  }

  /**
   * `session/app_republish` (docs/fix/apps-down-on-exit.md): publish an offline
   * app again at its address. The caller has the owner's confirmation and holds
   * the trust bit. A refusal is a result; an older daemon's `MethodNotFound`
   * becomes one.
   */
  republishApp(sessionId: string, app: string): Promise<AppRepublishResult> {
    if (this.appsProxy?.owns(sessionId)) return this.appsProxy.republish(sessionId, app);
    return this.sessionCall(sessionId, Method.AppRepublish, { sessionId, app }, "once").then(
      (result) => result as AppRepublishResult,
      (error: unknown): AppRepublishResult => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { ok: false, reason: APPS_OLD_DAEMON_REPUBLISH };
        }
        throw error;
      },
    );
  }

  /** `session/app_sync`: stop keeping an app updated; a refusal is a result. */
  stopAppSync(sessionId: string, app: string): Promise<AppSyncResult> {
    if (this.appsProxy?.owns(sessionId)) return this.appsProxy.stopSync(sessionId, app);
    const params = { sessionId, app, sync: false as const };
    return this.sessionCall(sessionId, Method.AppSync, params, "once").then(
      (result) => result as AppSyncResult,
      (error: unknown): AppSyncResult => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { ok: false, reason: APPS_OLD_DAEMON_SYNC };
        }
        throw error;
      },
    );
  }

  /** Subscribe to container-preview changes across all sessions. */
  onSessionPreviews(listener: (notice: SessionPreviewsNotice) => void): () => void {
    this.previewListeners.add(listener);
    return () => this.previewListeners.delete(listener);
  }

  /** The session's container previews as last reported; undefined if never reported. */
  previewsOf(sessionId: string): readonly PreviewRow[] | undefined {
    return this.sessions.get(sessionId)?.previews;
  }

  /**
   * `session/preview_link` (docs/feat/session-apps-container-ports.md): the link
   * of a shared port, secret included — for the person's clipboard, never kept.
   * The caller must hold the trust bit.
   */
  previewLink(sessionId: string, previewId: string): Promise<PreviewLinkOutcome> {
    return this.sessionCall(sessionId, Method.PreviewLink, { sessionId, previewId }, "once").then(
      (result): PreviewLinkOutcome => {
        const url = copyableLink((result as PreviewLinkResult).url);
        return url === undefined ? { ok: false, reason: PREVIEWS_BAD_LINK } : { ok: true, url };
      },
      (error: unknown): PreviewLinkOutcome => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { ok: false, reason: PREVIEWS_OLD_DAEMON };
        }
        if (error instanceof RpcError && error.code === DomainErrorCode.PreviewGone) {
          return { ok: false, reason: "it is no longer shared" };
        }
        throw error;
      },
    );
  }

  /** Subscribe to desktop-lease changes across all sessions. */
  onSessionDesktopLease(listener: (notice: SessionDesktopLeaseNotice) => void): () => void {
    this.desktopLeaseListeners.add(listener);
    return () => this.desktopLeaseListeners.delete(listener);
  }

  /** The session's desktop lease as last reported; undefined if never reported. */
  desktopLeaseOf(sessionId: string): SessionDesktopLeaseNotice | undefined {
    return this.sessions.get(sessionId)?.desktopLease;
  }

  /** The lease now (a `desktop_lease` update, or a resync's snapshot). */
  private desktopLeaseChanged(entry: SessionEntry, state: DesktopLeaseState): void {
    const notice = { sessionId: entry.id, state, receivedAt: Date.now() };
    entry.desktopLease = notice;
    for (const listener of this.desktopLeaseListeners) {
      listener(notice);
    }
  }

  desktopLeaseStop(sessionId: string, leaseId: string): Promise<DesktopLeaseStopResult> {
    return this.desktopRequest(sessionId, Method.DesktopLeaseStop, { sessionId, leaseId });
  }

  /** feat/desktop-person-pause: answer the pause shown. Sent ONCE (a replay is `stale`). */
  desktopPauseAnswer(
    sessionId: string,
    pauseId: string,
    answer: "resume" | "stop",
  ): Promise<DesktopPauseAnswerResult> {
    return this.desktopRequest(sessionId, Method.DesktopPauseAnswer, {
      sessionId,
      pauseId,
      answer,
    });
  }

  /**
   * Sent ONCE (never replayed on a reconnect): one tap is one extend (O4).
   * `minutes`: what the person typed, and only where this daemon controls THIS
   * laptop's desktop — a pod's daemon is never told a duration of its choosing
   * (docs/feat/desktop-control-d4c.md OD2).
   */
  desktopLeaseExtend(
    sessionId: string,
    leaseId: string,
    seen: number,
    minutes?: number,
  ): Promise<DesktopLeaseExtendResult> {
    return this.desktopRequest(sessionId, Method.DesktopLeaseExtend, {
      sessionId,
      leaseId,
      seen,
      ...(this.hostDesktop && minutes !== undefined ? { minutes } : {}),
    });
  }

  desktopThumbnail(
    sessionId: string,
    of: DesktopThumbnailParams["of"],
    have?: string,
  ): Promise<DesktopThumbnailResult> {
    return this.desktopRequest(sessionId, Method.DesktopThumbnail, {
      sessionId,
      of,
      ...(have !== undefined ? { have } : {}),
    });
  }

  /** `session/desktop_live_start` (docs/feat/live-lv1c.md): a lease id and an SDP offer. */
  desktopLiveStart(
    sessionId: string,
    leaseId: string,
    offer: string,
    quality?: "auto" | "hd",
  ): Promise<DesktopLiveStartResult | { ok: false; reason: string }> {
    return this.desktopRequest(sessionId, Method.DesktopLiveStart, {
      sessionId,
      leaseId,
      offer,
      // Only HD is named: auto is the request an older daemon already knows.
      ...(quality === "hd" ? { quality } : {}),
    });
  }

  /**
   * `session/desktop_live_ice` (docs/feat/live-lv4.md): the live view's ICE
   * servers, asked before the offer. An older daemon → the `DESKTOP_OLD_DAEMON` refusal.
   */
  desktopLiveIce(
    sessionId: string,
    leaseId: string,
  ): Promise<DesktopLiveIceResult | { ok: false; reason: string }> {
    return this.desktopRequest(sessionId, Method.DesktopLiveIce, { sessionId, leaseId });
  }

  /**
   * `session/desktop_windows` (feat/desktop-live-view-manual): the windows a
   * paired person may watch. An older daemon → the `DESKTOP_OLD_DAEMON` refusal.
   */
  desktopWindows(sessionId: string): Promise<DesktopWindowsResult | { ok: false; reason: string }> {
    return this.desktopRequest(sessionId, Method.DesktopWindows, { sessionId });
  }

  /** `session/desktop_view_open`: a person's VIEW-ONLY live view of one window. */
  desktopViewOpen(
    sessionId: string,
    windowId: string,
    app: string,
  ): Promise<DesktopViewOpenResult | { ok: false; reason: string }> {
    return this.desktopRequest(sessionId, Method.DesktopViewOpen, { sessionId, windowId, app });
  }

  /** `session/desktop_live_stop`: stops this connection's stream on the lease; `report` = last numbers. */
  desktopLiveStop(
    sessionId: string,
    leaseId: string,
    reason?: DesktopLiveStopReason,
    report?: DesktopLiveReport,
  ): Promise<DesktopLiveStopResult | { ok: false; reason: string }> {
    return this.desktopRequest(sessionId, Method.DesktopLiveStop, {
      sessionId,
      leaseId,
      ...(reason === undefined ? {} : { reason }),
      ...(report === undefined ? {} : { report }),
    });
  }

  /** `session/desktop_live_report`: what this device's player sees, for the daemon's log. */
  desktopLiveReport(
    sessionId: string,
    leaseId: string,
    report: DesktopLiveReport,
  ): Promise<DesktopLiveReportResult | { ok: false; reason: string }> {
    return this.desktopRequest(sessionId, Method.DesktopLiveReport, { sessionId, leaseId, report });
  }

  private desktopRequest<T>(
    sessionId: string,
    method: string,
    params: unknown,
  ): Promise<T | { ok: false; reason: string }> {
    return this.sessionCall(sessionId, method, params, "once").then(
      (result) => result as T,
      (error: unknown) => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { ok: false as const, reason: DESKTOP_OLD_DAEMON };
        }
        throw error;
      },
    );
  }

  /** `session/preview_stop`: take one preview (and its public link) down. */
  previewStop(sessionId: string, previewId: string): Promise<PreviewStopResult> {
    return this.sessionCall(sessionId, Method.PreviewStop, { sessionId, previewId }, "once").then(
      (result) => result as PreviewStopResult,
      (error: unknown): PreviewStopResult => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { ok: false, reason: PREVIEWS_OLD_DAEMON };
        }
        throw error;
      },
    );
  }

  /** Subscribe to workflow-run changes across all sessions (see the notice type). */
  onSessionWorkflows(listener: (notice: SessionWorkflowsNotice) => void): () => void {
    this.workflowListeners.add(listener);
    return () => this.workflowListeners.delete(listener);
  }

  /** The session's workflow runs as last reported; undefined if never reported. */
  workflowsOf(sessionId: string): readonly WorkflowRow[] | undefined {
    return this.sessions.get(sessionId)?.workflows;
  }

  /**
   * `session/workflow` (docs/feat/agent-workflows.md D3): the user starts,
   * stops or resumes a run, or re-runs one step. Never a throw for a refusal:
   * `{ok: false, reason}` is a VALUE a notice paints — and an older daemon's
   * `MethodNotFound` becomes the same typed refusal. Not re-sent after a drop
   * (`"once"`): a lost answer converges through the `workflows` frame the daemon
   * broadcasts, and a repeat could start a run twice.
   */
  workflow(sessionId: string, params: WorkflowParams): Promise<WorkflowResult> {
    return this.sessionCall(sessionId, Method.Workflow, params, "once").then(
      (result) => result as WorkflowResult,
      (error: unknown): WorkflowResult => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { ok: false, reason: WORKFLOW_OLD_DAEMON };
        }
        throw error;
      },
    );
  }

  /**
   * `workflow/list` (a daemon-wide read, serve only: the phone's run list).
   * `{unsupported: true}` from an older daemon (or one that runs no workflows),
   * never a throw: the caller dims its entry instead of showing an error. Not
   * re-sent after a drop (a fresh read: ask again).
   */
  workflowList(): Promise<WorkflowListResult | { unsupported: true }> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.WorkflowList, {}).then(
      (result) => result as WorkflowListResult,
      (error: unknown): WorkflowListResult | { unsupported: true } => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { unsupported: true };
        }
        throw error;
      },
    );
  }

  /**
   * `session/workflow_catalogue` (docs/feat/workflows-ui.md slice 5a / D6): the
   * project's workflow files, validated and hashed against THAT session's models,
   * with whether each hash is approved. A read: nothing is asked, nothing runs.
   * An older daemon's `MethodNotFound` is `{unsupported: true}` — never a throw,
   * and never the `unavailable` a tunnelled session answers (they read
   * differently on screen: "update tentacle" vs "workflows only on a laptop").
   */
  workflowCatalogue(
    sessionId: string | undefined,
    params: WorkflowCatalogueParams,
  ): Promise<WorkflowCatalogueResult | { unsupported: true }> {
    const call =
      sessionId === undefined
        ? // No session (a client opens its lazily, at the first prompt): a plain
          // request, the `session/skills`/`session/tools` shape
          // (docs/fix/workflows-ux.md S8b).
          this.call(this.peer, Method.WorkflowCatalogue, params)
        : this.sessionCall(sessionId, Method.WorkflowCatalogue, params, "once");
    return call.then(
      (result) => result as WorkflowCatalogueResult,
      (error: unknown): WorkflowCatalogueResult | { unsupported: true } => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { unsupported: true };
        }
        throw error;
      },
    );
  }

  /**
   * `session/workflow_step` (docs/feat/workflows-ui.md D1): ONE step execution's
   * `prompt`/`report` — the detail a `workflows` row does not carry. `detail`
   * absent is the honest "not available" (never ran, or its entry left the
   * retained log). An older daemon's `MethodNotFound` is `{unsupported: true}`.
   * Read-only and synchronous daemon-side, so it never awaits the peer (§7).
   */
  workflowStep(
    sessionId: string,
    params: WorkflowStepParams,
  ): Promise<WorkflowStepResult | { unsupported: true }> {
    return this.sessionCall(sessionId, Method.WorkflowStep, params, "once").then(
      (result) => result as WorkflowStepResult,
      (error: unknown): WorkflowStepResult | { unsupported: true } => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { unsupported: true };
        }
        throw error;
      },
    );
  }

  /**
   * `session/workflow_source` (docs/feat/workflow-editor.md D5/D3): what the
   * editor opens — the file's bytes, its draft, its prompts, the hash or the
   * errors. A READ: it raises no ask and writes nothing. An older daemon's
   * `MethodNotFound` is `{unsupported: true}` — the phone then hides Edit/New
   * and says "update tentacle on this computer"; never a throw at a screen, and
   * never an empty file that blames the folder.
   */
  workflowSource(
    sessionId: string,
    params: WorkflowSourceParams,
  ): Promise<WorkflowSourceResult | { unsupported: true }> {
    return this.sessionCall(sessionId, Method.WorkflowSource, params, "once").then(
      (result) => result as WorkflowSourceResult,
      (error: unknown): WorkflowSourceResult | { unsupported: true } => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { unsupported: true };
        }
        throw error;
      },
    );
  }

  /**
   * `session/workflow_save` (docs/feat/workflow-editor.md D5/D3): `dryRun: true`
   * IS the Review screen (every check, nothing written); `false` re-does them and
   * writes, refusing `changed` unless `baseHash` is still the file's.
   *
   * Not re-sent after a drop (`"once"`): a write is not idempotent from here —
   * the caller re-reads the file (`workflowSource`) and decides from its hash
   * (D7). A refusal is a RESULT with a `refusal` word and a `reason`, never a
   * throw; an older daemon is `{unsupported: true}`.
   */
  workflowSave(
    sessionId: string,
    params: WorkflowSaveParams,
  ): Promise<WorkflowSaveResult | { unsupported: true }> {
    return this.sessionCall(sessionId, Method.WorkflowSave, params, "once").then(
      (result) => result as WorkflowSaveResult,
      (error: unknown): WorkflowSaveResult | { unsupported: true } => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { unsupported: true };
        }
        throw error;
      },
    );
  }

  /**
   * `session/workflow_approve` (docs/feat/mobile-workflows-landing.md D5): ask
   * the daemon to RAISE one file's hash approval. It answers at once; the ask
   * arrives on the broker like any other.
   *
   * Not re-sent after a drop (`"once"`): an open ask is re-offered on re-attach,
   * and the catalogue re-read is the truth. A refusal is a RESULT; an older
   * daemon is `{unsupported: true}`.
   */
  workflowApprove(
    sessionId: string,
    params: WorkflowApproveParams,
  ): Promise<WorkflowApproveResult | { unsupported: true }> {
    return this.sessionCall(sessionId, Method.WorkflowApprove, params, "once").then(
      (result) => result as WorkflowApproveResult,
      (error: unknown): WorkflowApproveResult | { unsupported: true } => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { unsupported: true };
        }
        throw error;
      },
    );
  }

  /**
   * `session/workflow_delete` (D5): remove one workflow file, pinned to what was
   * seen. `"once"` for the same reason as a save: a delete is not re-sent from
   * here — the caller re-reads the catalogue and decides.
   */
  workflowDelete(
    sessionId: string,
    params: WorkflowDeleteParams,
  ): Promise<WorkflowDeleteResult | { unsupported: true }> {
    return this.sessionCall(sessionId, Method.WorkflowDelete, params, "once").then(
      (result) => result as WorkflowDeleteResult,
      (error: unknown): WorkflowDeleteResult | { unsupported: true } => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { unsupported: true };
        }
        throw error;
      },
    );
  }

  /**
   * `session/schedule_delete` (docs/feat/cron-tool.md D5): drop one scheduled
   * wake. Never a throw for a refusal: `{deleted: false}` — and an older
   * daemon's `MethodNotFound` becomes the same typed refusal, with the reason
   * the caller shows as a notice. The caller must hold the trust bit (only a
   * daemon that schedules its own turns has a table to delete from).
   */
  deleteSchedule(sessionId: string, scheduleId: string): Promise<ScheduleDeleteResult> {
    return this.sessionCall(
      sessionId,
      Method.ScheduleDelete,
      { sessionId, scheduleId },
      "once",
    ).then(
      (result) => result as ScheduleDeleteResult,
      (error: unknown): ScheduleDeleteResult => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { deleted: false, reason: SCHEDULE_OLD_DAEMON };
        }
        throw error;
      },
    );
  }

  /**
   * Subscribe to a running child's messages to its agent, across all sessions
   * (see `SessionSubagentNotifyNotice`); returns an unsubscribe.
   */
  onSessionSubagentNotify(listener: (notice: SessionSubagentNotifyNotice) => void): () => void {
    this.subagentNotifyListeners.add(listener);
    return () => this.subagentNotifyListeners.delete(listener);
  }

  /**
   * Subscribe to the USER's own messages to background children, across all
   * sessions (see `SessionSubagentMessageNotice`); returns an unsubscribe.
   * Never given a backlog: a notice is a moment, not state.
   */
  onSessionSubagentMessage(listener: (notice: SessionSubagentMessageNotice) => void): () => void {
    this.subagentMessageListeners.add(listener);
    return () => this.subagentMessageListeners.delete(listener);
  }

  /**
   * `session/subagent_message` (docs/feat/subagent-panel.md): write the user's
   * text into a running background child. Resolves `{ok, reason?}` — a refusal
   * is a RESULT, never thrown at a UI — and an older daemon's `MethodNotFound`
   * becomes the same typed refusal ("older version"). Not re-sent after a drop
   * (a user re-types it): `"once"`.
   */
  messageSubagent(
    sessionId: string,
    agentId: string,
    text: string,
  ): Promise<{ ok: boolean; reason?: string }> {
    return this.sessionCall(
      sessionId,
      Method.SubagentMessage,
      { sessionId, agentId, text },
      "once",
    ).then(
      (result) => result as { ok: boolean; reason?: string },
      (error: unknown): { ok: boolean; reason?: string } => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { ok: false, reason: SUBAGENT_MESSAGE_OLD_DAEMON };
        }
        throw error;
      },
    );
  }

  /**
   * `session/agent_kill` (docs/feat/subagent-panel.md): stop one background
   * child. Never a throw for a refusal: `{killed: false}`.
   */
  killSubagent(sessionId: string, agentId: string): Promise<{ killed: boolean }> {
    return this.sessionCall(sessionId, Method.AgentKill, { sessionId, agentId }, "once").then(
      (result) => result as { killed: boolean },
      (error: unknown): { killed: boolean } => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { killed: false };
        }
        throw error;
      },
    );
  }

  /**
   * `session/job_output` (docs/feat/shell-jobs-panel.md): the tail of one
   * background shell job, **bounded and sanitized here** — this is the gate
   * (AGENTS §7: a pod's daemon is not trusted, so nothing upstream counts as
   * sanitized). Never a throw for a refusal: `{found: false, reason}` — and an
   * older daemon's `MethodNotFound` becomes the same typed refusal.
   */
  jobOutput(
    sessionId: string,
    jobId: string,
    opts?: { readonly lines?: number; readonly maxChars?: number },
  ): Promise<JobOutputResult> {
    return this.sessionCall(
      sessionId,
      Method.JobOutput,
      { sessionId, jobId, ...(opts ?? {}) },
      "once",
    ).then(
      (result) => boundJobOutput(result as JobOutputResult),
      (error: unknown): JobOutputResult => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { found: false, jobId, reason: JOB_OUTPUT_OLD_DAEMON };
        }
        throw error;
      },
    );
  }

  /**
   * `session/job_kill` (docs/feat/shell-jobs-panel.md): stop one background
   * SHELL job. Never a throw for a refusal: `{killed: false}`.
   */
  killJob(sessionId: string, jobId: string): Promise<{ killed: boolean }> {
    return this.sessionCall(sessionId, Method.JobKill, { sessionId, jobId }, "once").then(
      (result) => result as { killed: boolean },
      (error: unknown): { killed: boolean } => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return { killed: false };
        }
        throw error;
      },
    );
  }

  /**
   * `session/reclaim`: these returned rows are back with their writer (this
   * client). Idempotent daemon-side, so re-sent after a drop. The caller
   * reclaims only ids it sent itself (docs/feat/queued-broadcast.md).
   */
  reclaim(sessionId: string, ids: readonly string[]): Promise<void> {
    return this.sessionCall(sessionId, Method.Reclaim, { sessionId, ids: [...ids] }, "keyed").then(
      () => undefined,
    );
  }

  /**
   * `session/unqueue`: take queued rows back before the model reads them
   * (docs/feat/queue-unqueue.md). Idempotent daemon-side (a retry of a removed
   * id answers `removed` again), so re-sent after a drop. An older daemon
   * (`MethodNotFound`) → `"unsupported"`: never a silent success — the row
   * stays queued and the caller says so.
   */
  unqueue(sessionId: string, ids: readonly string[]): Promise<UnqueueOutcome> {
    return this.sessionCall(sessionId, Method.Unqueue, { sessionId, ids: [...ids] }, "keyed").then(
      (result) => result as UnqueueResult,
      (error: unknown): UnqueueOutcome => {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          return "unsupported";
        }
        throw error;
      },
    );
  }

  /**
   * Subscribe to "a recreate could not restore the latest turns" (see
   * `HistoryLostNotice`); returns an unsubscribe. Never silent: a frontend
   * shows it.
   */
  onHistoryLost(listener: (notice: HistoryLostNotice) => void): () => void {
    this.historyLostListeners.add(listener);
    return () => this.historyLostListeners.delete(listener);
  }

  /**
   * Subscribe to the daemon's report of what a session did with its settings
   * (see `SessionSettingsNotice`), on every open that carries one, a re-attach
   * included; returns an unsubscribe.
   */
  onSessionSettings(listener: (notice: SessionSettingsNotice) => void): () => void {
    this.settingsListeners.add(listener);
    return () => this.settingsListeners.delete(listener);
  }

  /**
   * Subscribe to "another client applied its settings to a session open here"
   * (see `SessionSettingsChange`); this client's own applies are not told.
   * Returns an unsubscribe.
   */
  onSessionSettingsChanged(listener: (change: SessionSettingsChange) => void): () => void {
    this.settingsChangeListeners.add(listener);
    return () => this.settingsChangeListeners.delete(listener);
  }

  /** The session's newest settings report; undefined before one (or from a daemon that sends none). */
  settingsOf(sessionId: string): SessionSettingsReport | undefined {
    return this.sessions.get(sessionId)?.settings;
  }

  /**
   * `session/update_settings` (docs/feat/session-settings-apply.md): apply the
   * settings this client carries (`RemoteClientOptions.sessionSettings`, the
   * same values the drift notice compares) to the live session. Not re-sent
   * after a drop (`once`): the result of a dropped call is unknown, and the
   * call is idempotent by value, so the user runs it again. Rejects locally,
   * sending nothing, when this client carries nothing (`connect`, the worker).
   * An older daemon → `MethodNotFound`, worded.
   */
  updateSettings(
    sessionId: string,
    settingsOverride?: SessionSettings,
  ): Promise<UpdateSettingsResult> {
    const settings = settingsOverride ?? this.settingsFor(sessionId).settings;
    if (!settings) {
      return Promise.reject(new Error("this client carries no settings to apply"));
    }
    const id = crypto.randomUUID();
    this.ownSettingsIds.add(id);
    // Recorded before the call, so the sync it triggers compares against it (D3).
    // Rolled back unless the pod took it: an expected setting the pod never
    // applied would hide the drift (a dropped call may still have landed — then
    // the report differs from this and the notice surfaces it).
    const previous = this.sentSettings.get(sessionId);
    this.sentSettings.set(sessionId, settings);
    const rollback = (): void => {
      // A later call may have recorded its own in the meantime: keep that one.
      if (this.sentSettings.get(sessionId) !== settings) {
        return;
      }
      if (previous === undefined) {
        this.sentSettings.delete(sessionId);
      } else {
        this.sentSettings.set(sessionId, previous);
      }
    };
    return this.sessionCall(
      sessionId,
      Method.UpdateSettings,
      { sessionId, id, settings },
      "once",
    ).then(
      (raw) => {
        const result = raw as UpdateSettingsResult;
        const entry = this.sessions.get(sessionId);
        // Its update arrived already (the id left the set): the stream, which
        // may hold a newer sync by now, is the truth.
        if (entry && result.settings && this.ownSettingsIds.has(id)) {
          entry.settings = result.settings;
        }
        if (!result.applied) {
          this.ownSettingsIds.delete(id); // nothing was emitted
          rollback();
        }
        return result;
      },
      (error: unknown) => {
        rollback();
        // The daemon's own refusal: no update will carry this id.
        if (error instanceof RpcError && REFUSALS.has(error.code)) {
          this.ownSettingsIds.delete(id);
        }
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          throw new RpcError(
            JsonRpcErrorCode.MethodNotFound,
            "this container's tentacle predates /settings sync: quit and attach again to update it",
          );
        }
        throw error;
      },
    );
  }

  /** The settings this client last applied to `sessionId` (a pod switch's window included). */
  settingsSentTo(sessionId: string): SessionSettings | undefined {
    return this.sentSettings.get(sessionId);
  }

  /** What a session this client re-creates should be built with: what it last applied, else what it carries. */
  private settingsFor(sessionId: string): { readonly settings?: SessionSettings } {
    const settings = this.sentSettings.get(sessionId) ?? this.carried.settings;
    return settings === undefined ? {} : { settings };
  }

  /**
   * Subscribe to "the daemon says this session was deleted" (see
   * `SessionDeletedNotice`); returns an unsubscribe. Decided by the error
   * CODE, never its text.
   */
  onSessionDeleted(listener: (notice: SessionDeletedNotice) => void): () => void {
    this.sessionDeletedListeners.add(listener);
    return () => this.sessionDeletedListeners.delete(listener);
  }

  /** Subscribe to the link's status (for a frontend's "reconnecting…"); returns an unsubscribe. */
  onLinkStatus(listener: (status: LinkStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /**
   * Open the remote session and resolve its id once it is live (attached and,
   * if it was live elsewhere, resynced). `create: true`: a daemon that already
   * has a live one under `sessionId` attaches instead. With a `sessionId` the
   * session's updates are routed (buffered) from before `open` is sent, so
   * nothing a replay sends ahead of the response is lost; without one the
   * daemon picks it (a new session has no updates yet). `listener` receives
   * the session's ordered stream from the first update on.
   */
  async openSession(
    cwd?: string,
    messages?: readonly ChatMessage[],
    sessionId?: string,
    listener?: SessionStreamListener,
    title?: SeedTitle,
    capabilities?: SessionCapabilitiesWire,
    /** The resumed record's published apps: the worker's create takes them. */
    apps?: readonly AppRecord[],
    /** The wakes a hand-over carried in (docs/feat/hop-carry-schedules.md D5). */
    schedules?: readonly ScheduledJobWire[],
  ): Promise<string> {
    const seed = messages ?? [];
    // The switches it starts with (docs/feat/session-capabilities.md S3b): the
    // resumed record's, else the ones the person has now (a `/clear`
    // close-and-replace); the one-shot seed is consumed either way.
    const carried = this.takeSeedCapabilities();
    const caps = withBaseTools(capabilities ?? carried, this.baseDisabledTools);
    const params = {
      create: true,
      ...(cwd ? { cwd } : {}),
      ...(seed.length > 0 ? { messages: seed } : {}),
      ...(title ? { title } : {}),
      ...this.carried,
      // The switch the person has now: a `/clear` fork and a new session start
      // with it (docs/feat/session-auto-accept.md D5).
      ...this.takeSeedAutoAccept(),
      ...(caps ? { capabilities: caps } : {}),
      ...(apps !== undefined && apps.length > 0 ? { apps: [...apps] } : {}),
      ...(schedules !== undefined && schedules.length > 0 ? { schedules: [...schedules] } : {}),
    };
    if (sessionId === undefined) {
      const gen = this.gen;
      const result = (await this.call(this.peer, Method.Open, params)) as OpenResult;
      const entry = this.register(result.sessionId, seed, listener, title, caps);
      this.step(entry, { kind: "open_sent" });
      this.applyOpenResult(entry, gen, result);
      await this.whenLive(entry);
      return result.sessionId;
    }
    const entry = this.register(sessionId, seed, listener, title, caps);
    try {
      await this.openOn(entry, this.gen, { ...params, sessionId });
      await this.whenLive(entry);
    } catch (error) {
      if (!entry.everLive && this.sessions.get(sessionId) === entry) {
        this.sessions.delete(sessionId);
      }
      throw error;
    }
    return sessionId;
  }

  /**
   * Take over `sessionId`, which the LAPTOP handed to this daemon
   * (docs/feat/remote-access-u0c.md design 6): the SAME file changes owner, so
   * no history crosses the wire — the request carries only the id and `adopt`
   * (no `create`, no `messages`, no title, no switches: the log is the truth).
   * A live one attaches (a retried adopt is idempotent); an id the laptop
   * never handed over is refused, and the entry is dropped. A reconnect
   * re-opens it as a plain attach — `adopt` is not sticky, and after a daemon
   * restart the claim is a unit the reload already made live. Until it is live
   * ONCE, a recovery re-sends the adopt itself: never a `create`, which would
   * build an empty session over the uid the laptop handed over (R1).
   */
  async adoptSession(sessionId: string, listener?: SessionStreamListener): Promise<string> {
    const entry = this.register(sessionId, [], listener, undefined, undefined);
    if (!entry.everLive) {
      entry.adopt = true;
    }
    try {
      await this.openOn(entry, this.gen, { sessionId, adopt: true });
      await this.whenLive(entry);
    } catch (error) {
      if (!entry.everLive && this.sessions.get(sessionId) === entry) {
        this.sessions.delete(sessionId);
      }
      throw error;
    }
    return sessionId;
  }

  /**
   * Hand `sessionId` back to the laptop (`session/release`): the daemon writes
   * its last entry and flips the file's owner, then answers. Unlike
   * `closeSession` it REJECTS: a `ReleaseRefused` (its `data.reason` says what
   * is still running) means the session is still the daemon's and nothing
   * changed; a link error means the answer was lost, so the caller re-reads
   * the sidecar to find out who owns it now. The daemon's `session_closed`
   * precedes the answer (a release closes what this client had open), and the
   * entry is gone once it landed.
   */
  async releaseSession(sessionId: string): Promise<void> {
    const entry = this.sessions.get(sessionId);
    if (entry) {
      entry.closing = true;
      this.kick();
    }
    if (!this.up && this.channelFactory) {
      if (entry && this.sessions.get(sessionId) === entry) {
        this.sessions.delete(sessionId);
        this.kick();
      }
      throw new Error("the link is down: the session was not handed back");
    }
    // This client's own close of it: its `session_closed` is no news.
    this.ownCloses.set(sessionId, (this.ownCloses.get(sessionId) ?? 0) + 1);
    try {
      await this.call(this.peer, Method.Release, { sessionId });
    } catch (error) {
      // Refused: nothing changed daemon-side, so this client goes on following it.
      const refused =
        error instanceof RpcError &&
        (error.code === DomainErrorCode.ReleaseRefused ||
          error.code === DomainErrorCode.UnknownSession ||
          error.code === JsonRpcErrorCode.InvalidParams);
      if (refused && entry && this.sessions.get(sessionId) === entry) {
        entry.closing = false;
      }
      throw error;
    } finally {
      const left = (this.ownCloses.get(sessionId) ?? 1) - 1;
      if (left > 0) this.ownCloses.set(sessionId, left);
      else this.ownCloses.delete(sessionId);
    }
    if (entry && this.sessions.get(sessionId) === entry) {
      this.sessions.delete(sessionId);
      this.kick();
    }
  }

  /**
   * Pause (`on`) or resume this session's armed scheduled wakes
   * (docs/feat/hop-carry-schedules.md D3): `on` answers the carry AS OF the
   * hold — the wakes and auto-accept a hand-over moves — and `off` re-arms the
   * same table. Honoured by the in-process worker's host only; a refused / absent
   * session rejects (`UnknownSession`).
   */
  async holdSession(sessionId: string, on: boolean): Promise<HandoverCarry> {
    return (await this.call(this.peer, Method.Hold, { sessionId, on })) as HandoverCarry;
  }

  /**
   * End a session daemon-side (its turn, its background jobs) — sessions
   * outlive connections, so a client that is done with one says so. A daemon
   * that persists (`serve`) keeps it ARCHIVED (listed, reopenable); elsewhere
   * it is gone. Resolves when the daemon answered — or the request failed
   * (peer closed: moot); never rejects. While the link is down it resolves at
   * once (the daemon reaps a detached idle session).
   *
   * Resolves the daemon's ANSWER (`CloseResult.closed`): true only when this
   * request ended a live session, false on an `ifLast` detach and on an id that
   * was already gone. A caller that reports what its quit did (main's exit line)
   * must say this, never assume it.
   */
  closeSession(sessionId: string, opts: { readonly ifLast?: boolean } = {}): Promise<boolean> {
    return this.endSession(Method.Close, sessionId, opts.ifLast === true);
  }

  /**
   * Remove a session daemon-side for good (`session/delete`): a live one is
   * ended first (`session_closed{deleted}` to every client), then the
   * DAEMON's record is removed (this client's own store is its caller's to
   * clean). Same guarantees as `closeSession`; needs no `open`.
   */
  deleteSession(sessionId: string): Promise<void> {
    return this.endSession(Method.SessionDelete, sessionId).then(() => undefined);
  }

  /**
   * Stop following a session on this connection (`session/detach`): it keeps
   * running daemon-side (turn, jobs, pending asks) for any client. Forgotten
   * here, and its open prompts withdrawn, once the daemon answers — or the
   * link drops (the dropped socket detached it daemon-side already); while
   * the link is down it resolves at once. Rejects only on `MethodNotFound`
   * (an older daemon): nothing changed, the session stays followed.
   */
  detachSession(sessionId: string): Promise<void> {
    return this.endSession(Method.Detach, sessionId).then(() => undefined);
  }

  /**
   * A person's explicit «Archive» of one session (docs/feat/sessions-swipe.md
   * D1/D5): `session/close`, STRICT — unlike `closeSession` it rejects with
   * «not connected to the daemon» while the link is down (nothing sent,
   * nothing queued, never retried) and propagates the daemon's error. Resolves
   * the daemon's `closed` (false: it was already archived or gone).
   */
  archiveSession(sessionId: string): Promise<boolean> {
    return this.endSession(Method.Close, sessionId, false, true);
  }

  /**
   * `session/delete`, STRICT (docs/feat/sessions-swipe.md D5): `deleteSession`'s
   * bookkeeping, but an offline tap rejects at once and a daemon error propagates.
   */
  removeSession(sessionId: string): Promise<void> {
    return this.endSession(Method.SessionDelete, sessionId, false, true).then(() => undefined);
  }

  /**
   * `session/unarchive` (docs/feat/sessions-swipe.md D3): bring an ARCHIVED
   * session back live and detached — this client does not attach. Strict like
   * `mcpStatus`: rejects while the link is down (never queued, never retried);
   * an older daemon rejects with `MethodNotFound`. Resolves the daemon's
   * `unarchived` (false: it was already live).
   */
  unarchiveSession(sessionId: string): Promise<boolean> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.call(this.peer, Method.Unarchive, { sessionId }).then(
      (result) => (result as UnarchiveResult).unarchived,
    );
  }

  /**
   * Resolves true only when the daemon answered `closed: true` (a close it ended).
   * `strict` (a person's explicit act): rejects while the link is down without
   * touching anything, and a daemon error propagates (the session stays
   * followed) instead of resolving false.
   */
  private endSession(
    method: typeof Method.Close | typeof Method.SessionDelete | typeof Method.Detach,
    sessionId: string,
    ifLast = false,
    strict = false,
  ): Promise<boolean> {
    if (strict && !this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    const entry = this.sessions.get(sessionId);
    // Routed until the daemon answers: the turn it cancels ends in the stream
    // (`turn_end`, `session_closed`), and those frames precede the response.
    const forget = (): void => {
      if (entry && this.sessions.get(sessionId) === entry) {
        this.sessions.delete(sessionId);
        this.kick();
      }
      // A detach gets no `session_closed`: its prompts are withdrawn here (an
      // `ifLast` close may have been one).
      if (method === Method.Detach || ifLast) {
        this.runPermissionActions(this.router.sessionClosed(sessionId));
      }
    };
    if (entry) {
      entry.closing = true;
      this.kick();
    }
    if (!this.up && this.channelFactory) {
      forget();
      return Promise.resolve(false);
    }
    const params = ifLast ? { sessionId, ifLast } : { sessionId };
    // In flight until the daemon answers — its `session_closed` precedes the answer.
    this.ownCloses.set(sessionId, (this.ownCloses.get(sessionId) ?? 0) + 1);
    const ending = this.call(this.peer, method, params).then(
      (result) => {
        forget();
        const closed = (result as { closed?: unknown } | undefined)?.closed === true;
        // The session ended: the apps this laptop published for it go offline.
        if (closed) this.appsProxy?.sessionEnded(sessionId);
        return closed;
      },
      (error: unknown) => {
        if (
          strict ||
          (method === Method.Detach &&
            error instanceof RpcError &&
            error.code === JsonRpcErrorCode.MethodNotFound)
        ) {
          // An older daemon: nothing changed — keep following the session.
          if (entry && this.sessions.get(sessionId) === entry) {
            entry.closing = false;
          }
          throw error;
        }
        forget();
        return false;
      },
    );
    const tracked = ending.then(
      () => {},
      () => {},
    );
    this.ending.add(tracked);
    void tracked.then(() => {
      this.ending.delete(tracked);
      const left = (this.ownCloses.get(sessionId) ?? 1) - 1;
      if (left > 0) this.ownCloses.set(sessionId, left);
      else this.ownCloses.delete(sessionId);
    });
    return ending;
  }

  /**
   * True while THIS client's own close / delete / detach of `sessionId` is in
   * flight (`closeSession`, `deleteSession`, `closeSessions` — a runtime's
   * `dispose`/quit). The `session_closed` it causes is no news from another
   * device (docs/fix/session-hop-live.md F1).
   */
  closingByMe(sessionId: string): boolean {
    return this.ownCloses.has(sessionId);
  }

  /**
   * Await every close / delete / detach still in flight — the exit path of a
   * client whose sessions outlive it (`connect`): a `/clear` or `/close` just
   * before quitting still reaches the daemon. AWAIT it before `close()` (the
   * in-memory pair drops a frame written just before closing). Bounded by
   * `timeoutMs`; never rejects.
   */
  async drain(timeoutMs: number = CLOSE_SESSIONS_TIMEOUT_MS): Promise<void> {
    if (this.ending.size === 0) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all([...this.ending]),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    clearTimeout(timer);
  }

  /** Ids of the sessions this client followed live and has not closed, deleted or detached. */
  liveSessionIds(): string[] {
    return [...this.sessions.values()]
      .filter((entry) => entry.everLive && !entry.closing)
      .map((entry) => entry.id);
  }

  /**
   * The permission asks this client is holding for a session — the one prompted
   * and any queued behind it, oldest first (a read of the router; display and
   * routing only, since `answerById` re-validates). The notification path names
   * an ask with it before sealing an answer about it (mobile-notifications N8).
   */
  pendingPermissionsOf(sessionId: string): readonly string[] {
    return this.router.heldIds(sessionId);
  }

  /**
   * Is this session attached (live) on THIS client right now? What the
   * notification path asks before attaching, so it never attaches (or
   * detaches) a session a screen is already showing (docs/feat/mobile-notifications.md
   * Design 4/F19). A screen attaches through `attachSession`, so its entry
   * carries `attach`: that is no reason to call it detached
   * (docs/fix/browser-ask-banner.md — the path detached the screen's session).
   */
  isAttached(sessionId: string): boolean {
    const entry = this.sessions.get(sessionId);
    return entry?.everLive === true && !entry.closing;
  }

  /**
   * Answer a permission request BY ID, for a decision made outside the prompt —
   * a notification's Approve / Deny / Reply (docs/feat/mobile-notifications.md
   * Design 5). Same keyed `session/resolve_permission` as the sheet, same
   * error mapping, no broker requester and no new frame: the router's
   * `answerById` settles a held ask whether or not it is the one on screen.
   *
   * Says what became of it, so the phone can be truthful (an outcome the person
   * sees, never a silent drop): `sent`, `not-pending` (another answer won, the
   * ask is gone, or it was already answered here), `unoffered`, `unreplyable`,
   * `session-lost` (may have arrived) or `failed` (not delivered — a later
   * replay offers the ask again).
   */
  async answerPermission(
    sessionId: string,
    requestId: string,
    response: PermissionResponse,
  ): Promise<NotificationAnswerOutcome> {
    const actions = this.router.answerById(sessionId, requestId, response);
    // Everything EXCEPT the send runs here — the `abort` for the answered
    // prompt AND the `prompt` that `next()` returns for the ask that becomes
    // current. Dropping the latter leaves the next ask held-but-unprompted: the
    // sheet never shows it and every later ask queues behind it (fix round 1,
    // finding #2). The `send` is awaited below instead, so its outcome (not a
    // fire-and-forget) is what the person is told.
    this.runPermissionActions(actions.filter((a) => a.kind !== "send"));
    const send = actions.find((a): a is PermissionSendAction => a.kind === "send");
    if (actions.some((a) => a.kind === "unoffered")) {
      return "unoffered";
    }
    if (actions.some((a) => a.kind === "unreplyable")) {
      return "unreplyable";
    }
    if (!send) {
      return "not-pending";
    }
    try {
      await this.sendAnswer(send);
      return "sent";
    } catch (error) {
      const outcome = notificationAnswerOutcome(error);
      if (outcome === "not-pending") {
        // Answered elsewhere (or gone): expected, not an error, nothing to undo.
        return outcome;
      }
      // Not delivered (or maybe not): a later replay must offer it again.
      this.router.answerFailed(sessionId, requestId);
      return outcome;
    }
  }

  /**
   * Close every session this client opened and has not closed yet — the exit
   * path. `session/close{ifLast}` by default: a session another client is
   * still attached to is only detached, so a quit never ends it under them;
   * `ifLast: false` ends it for every client (a confirmed `/quit` of a shared
   * session, docs/fix/detach-live.md D1). AWAIT it before `close()`: a frame written just before closing is not
   * guaranteed to be delivered on every transport (the in-memory pair drops
   * it). Bounded by `timeoutMs` so a hung daemon never blocks the exit; never
   * rejects. Resolves with how many of them the daemon did NOT confirm it
   * closed (`closed: true`, or its `session_closed` seen: another client's
   * close won the race): a detach, a timeout, a dropped link and an older
   * daemon all count — the side a quit deciding a delete must take.
   */
  async closeSessions(
    timeoutMs: number = CLOSE_SESSIONS_TIMEOUT_MS,
    opts: { readonly ifLast?: boolean } = {},
  ): Promise<number> {
    const ifLast = opts.ifLast ?? true;
    let confirmed = 0;
    const pending = [...this.sessions.values()]
      .filter((entry) => !entry.closing)
      .map((entry) =>
        this.endSession(Method.Close, entry.id, ifLast).then((closed) => {
          if (closed || entry.closedSeen) confirmed += 1;
        }),
      );
    if (pending.length === 0) {
      return 0;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(pending),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    // Read now: a confirmation landing after the bound does not count.
    return pending.length - confirmed;
  }

  /**
   * `session/apps_offline` for every session this client holds: its process is
   * leaving without closing them, so their apps go offline now. Bounded by
   * `timeoutMs`; never rejects (an older daemon, a session already gone and a
   * dropped link all leave nothing to do — the lease covers the rest).
   */
  async appsOffline(timeoutMs: number): Promise<void> {
    const pending = [...this.sessions.values()]
      .filter((entry) => !entry.closing)
      .map((entry) =>
        this.sessionCall(entry.id, Method.AppsOffline, { sessionId: entry.id }, "once").then(
          () => {},
          () => {},
        ),
      );
    if (pending.length === 0) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(pending),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    clearTimeout(timer);
  }

  /**
   * Resolve once no `model/stream` / `model/streamChunked` (titles included)
   * this client serves is in flight, or after `timeoutMs`; never rejects. A
   * client leaving a session someone else goes on with drains first: its
   * in-flight call would otherwise reject and fail THEIR turn
   * (docs/feat/detached-handover.md, probes C and I).
   */
  async modelIdle(timeoutMs: number): Promise<void> {
    if (this.modelCalls === 0) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((resolve) => {
      const done = (): void => {
        this.modelIdleWaiters.delete(done);
        resolve();
      };
      this.modelIdleWaiters.add(done);
      timer = setTimeout(done, timeoutMs);
    });
    clearTimeout(timer);
  }

  /** Count a served model call until it settles (`modelIdle`). */
  private servingCall<T>(call: () => Promise<T>): Promise<T> {
    this.modelCalls += 1;
    const settled = (): void => {
      // A macrotask later: the peer writes the call's response only after this
      // handler's promise settles, and a `close()` before that write drops it.
      setTimeout(() => {
        this.modelCalls -= 1;
        if (this.modelCalls === 0) {
          for (const waiter of [...this.modelIdleWaiters]) waiter();
        }
      }, 0);
    };
    let running: Promise<T>;
    try {
      running = call();
    } catch (error) {
      settled();
      throw error;
    }
    return running.finally(settled);
  }

  /**
   * Send one image's bytes into the session's daemon store as blob frames
   * (`blob/open`, docs/feat/blob-upload.md). Resolves with the ref's identity —
   * `{id, size}` from the LAPTOP's own bytes, never from a daemon answer — and
   * the bytes are readable daemon-side only once the whole blob is
   * sha256-verified there.
   *
   * Two chunks are in flight at once (`UploadWindow`); the steps that decide
   * what to send live in that pure module. A drop mid-upload resumes: the store
   * belongs to the session, so a new `blob/open` reads back the `have` it kept
   * and only the missing chunks are resent. An ack that is not where the stream
   * expected re-opens a stream the same way. Any other failure rejects — a
   * refusal, a closed session, a daemon that lies about its acks — because
   * retrying none of those can succeed.
   *
   * A drop is retried ONLY where a reconnect can happen: with a factory and a
   * session this client opened. The wait for the link back is bounded
   * (`UPLOAD_RECONNECT_MS`), and its absence rejects at once with
   * `UploadLinkLostError` — a retry with no link in sight would re-run a closed
   * peer's rejection in a microtask loop, starving timers and never settling
   * (review round 1, finding 1).
   */
  async upload(
    sessionId: string,
    bytes: Uint8Array,
    options: UploadOptions = {},
  ): Promise<{ id: string; size: number }> {
    const size = bytes.length;
    if (size === 0) {
      throw new RangeError("an image has no bytes to upload");
    }
    if (size > MAX_IMAGE_BYTES) {
      throw new RangeError(`an image is at most ${MAX_IMAGE_BYTES} bytes (this one is ${size})`);
    }
    const hasher = this.sha256Bytes;
    if (hasher === undefined) {
      throw new Error("upload needs a binary sha-256 hasher (RemoteClientOptions.sha256Bytes)");
    }
    // From OUR bytes: a daemon answer never names what was stored.
    const id = hasher(bytes);
    const entry = this.sessions.get(sessionId);
    // A drop is retryable ONLY where something can bring the link back: a
    // factory AND a session this client opened (its `session/open` is replayed
    // on the new link). Without both, a retry can only re-run a closed peer's
    // rejection, which is a microtask loop that starves every timer and never
    // settles (review round 1, finding 1).
    const reconnectable = this.channelFactory !== undefined && entry !== undefined;
    // `wait.deadline`: when the CURRENT drop's reconnect wait gives up. Set at
    // the first drop of an attempt and cleared once a probe is answered (the
    // link is demonstrably back), so a flapping link gets a fresh window per
    // real reconnect while a link that never returns cannot be waited on for
    // ever.
    const wait = { deadline: null as number | null };
    const window = new UploadWindow(size);
    const progress = (): void => options.onProgress?.(window.have, size);

    for (;;) {
      this.throwIfAborted(options.signal);
      const gen = await this.liveGeneration(entry, options.signal, wait);
      const link = this.blobLink;
      try {
        for (;;) {
          const outcome = await this.uploadStream(
            link,
            { sessionId, id, size },
            bytes,
            window,
            options.signal,
            progress,
            // Answered: the link really is back (a later drop gets its own window).
            () => {
              wait.deadline = null;
            },
          );
          if (outcome === "done") {
            return { id, size };
          }
          this.throwIfAborted(options.signal);
        }
      } catch (error) {
        // A dropped link is the ONLY retryable case, and only where something
        // can bring it back: the store belongs to the session, so a fresh open
        // reads back what landed and the missing chunks are resent. Anything
        // else — a refusal, a closed session, a lying daemon — is the daemon's
        // own answer and belongs to the caller.
        if (gen === this.gen && this.up) {
          throw error;
        }
        if (!reconnectable) {
          throw new UploadLinkLostError();
        }
        // Else: loop. The `await liveGeneration` at the top waits out the drop.
      }
    }
  }

  /**
   * What this client may do with an image on THIS daemon right now
   * (docs/feat/attachments-prompt.md D5): the one entry point 3b calls before
   * it offers `/attach`. Pure — it reads the last handshake, nothing else.
   */
  imageInput(): ImageInput {
    // WHOSE "config has images off" this is (docs/feat/images-off-reason.md):
    // the caller's `modelScope` says which model runs the turns, and each side
    // is named from its OWN fact — the daemon from `agentInfo.model`, this
    // laptop from `modelName`. A pod daemon without `--model-proxy` runs its
    // OWN model from its OWN config, so naming ours there would be confident,
    // wrong, actionable advice (fix round 1, finding 1).
    //
    // A daemon that REPORTS a model is one that runs it (only `serve` passes
    // `modelInfo`; a proxy pod and the worker pass none), so that fact wins over
    // a caller's claim: the advice then points where the model really is.
    const daemonModel = this.daemonImages.model;
    const onLaptop = this.modelScope === "laptop" && daemonModel === undefined;
    const laptopModel = nameOfModel(this.modelName);
    return imageInput(
      this.capabilities?.images,
      {
        servesModel: this.modelProvider !== undefined,
        ...(this.localImages?.vision !== undefined ? { vision: this.localImages.vision } : {}),
        ...(this.localImages?.maxBytes !== undefined
          ? { maxBytes: this.localImages.maxBytes }
          : {}),
      },
      {
        ...(this.daemonImages.protocol !== undefined
          ? { protocol: this.daemonImages.protocol }
          : {}),
        ...(daemonModel !== undefined ? { daemonModel } : {}),
        ...(laptopModel !== undefined ? { laptopModel } : {}),
        scope: onLaptop ? "laptop" : "daemon",
      },
    );
  }

  /**
   * Attach one image to a session (docs/feat/attachments-prompt.md D5): the
   * ref 3b then names in a prompt, or refuses to send.
   *
   * Two paths, decided by `imageInput()` — never guessed:
   * - `upload` (the daemon runs the model): the bytes go by `blob/open`,
   *   and the ref is built from THIS laptop's bytes, never from a daemon answer;
   * - `laptop` (this laptop runs the model for a pod): the bytes stay here, in
   *   `this.images`, and a BEST-EFFORT copy goes up so the pod can write the
   *   photo as a file in its workspace (docs/fix/image-attachment-pod.md, owner
   *   2026-12-02). A failed copy is silent: the ref is returned anyway and only
   *   the file is missing (never a line the model would read). An aborted
   *   `options.signal` still rejects.
   *
   * Everything checkable without a daemon is checked first and sends zero
   * frames: the mode (`ImagesUnavailableError`), the size against the mode's cap
   * and `MAX_IMAGE_BYTES`, and the ref's own validity (`checkAttachmentRefs`).
   */
  async attachImage(
    sessionId: string,
    bytes: Uint8Array,
    meta: { readonly mimeType: string; readonly name?: string },
    options: UploadOptions = {},
  ): Promise<AttachmentRef> {
    const mode = this.imageInput();
    if (mode.kind === "off") {
      throw new ImagesUnavailableError(mode.reason);
    }
    const size = bytes.length;
    if (size === 0) {
      throw new RangeError("an image has no bytes to attach");
    }
    if (size > mode.maxBytes) {
      throw new RangeError(
        `image ${meta.name ?? meta.mimeType} is ${formatBytes(size)}, over the ${formatBytes(mode.maxBytes)} limit`,
      );
    }
    const label = meta.name !== undefined ? { name: meta.name } : {};
    const hasher = this.sha256Bytes;
    if (hasher === undefined) {
      throw new Error(
        "attachImage needs a binary sha-256 hasher (RemoteClientOptions.sha256Bytes)",
      );
    }
    // The ref is built from THIS laptop's bytes (never a daemon answer), and
    // validated BEFORE any frame goes out: an unsupported type or a bad name
    // must not cost an upload the daemon would then keep.
    const id = hasher(bytes);
    const ref: AttachmentRef = { id, mimeType: meta.mimeType, size, ...label };
    checkAttachmentRefs([ref]);
    if (mode.kind === "upload") {
      await this.upload(sessionId, bytes, options);
      return ref;
    }
    // Held BEFORE the ref can be named: a prompt that raced ahead of this would
    // otherwise reach the provider as a placeholder for a real image.
    this.images.add(id, bytes);
    // The pod's own copy, for the file slice A writes in its workspace
    // (docs/fix/image-attachment-pod.md): pushed from HERE, never pulled by it.
    // Refused (budget, hash, size), or the link dropped: no file, and no word
    // to the model — the photo itself still reaches it from this laptop.
    try {
      await this.upload(sessionId, bytes, options);
    } catch {
      // Deliberately silent: see above.
    }
    // A CANCEL is not a failed copy: the caller sends the prompt on a resolve,
    // so an abort rejects here, whether it broke the copy or landed after it.
    this.throwIfAborted(options.signal);
    options.onProgress?.(size, size);
    return ref;
  }

  /**
   * What this client may do with an attached PDF on THIS daemon right now
   * (docs/feat/pdf-read.md D6): the one entry point the TUI/mobile call before
   * they offer a PDF. Pure — it reads the last handshake, nothing else.
   */
  documentsInput(): DocumentsInput {
    return documentsInput(this.capabilities?.documents, {
      // A client with a model provider is a `--model-proxy` pod's laptop, so
      // the daemon that may not hold bytes is the one it talks to.
      servesModel: this.modelProvider !== undefined,
      // Injected (the CLI passes the extractor): this package is in the phone's
      // bundle, where the PDF parser must not be.
      extracts: this.extractDocument !== undefined,
    });
  }

  /**
   * Turn ONE attached PDF into the wire block a prompt names
   * (docs/feat/pdf-read.md D6) — exactly one `document`, never both sources.
   *
   * The MODE decides where the bytes go, never the caller:
   * - `upload` (the daemon runs the model): the bytes go by `blob/open`,
   *   and the block names a `ref` (`{id, size}` from THIS laptop's bytes). The
   *   daemon extracts them.
   * - `laptop` (a pod): the bytes NEVER leave this machine (AGENTS §7) — the
   *   injected extractor reads them here and the block carries `text`, built by
   *   the same pure `attachedPdfText` the daemon uses for a `ref`, so the model
   *   reads the same markers either way.
   *
   * Everything checkable without a daemon is checked FIRST and sends zero
   * frames: the mode (`DocumentsUnavailableError`), the size against the mode's
   * cap, and the PDF's own `%PDF-` header (a `.pdf` that is not one is refused
   * before an upload the daemon would then refuse).
   */
  async attachDocument(
    sessionId: string,
    bytes: Uint8Array,
    meta: { readonly name: string },
    options: UploadOptions = {},
  ): Promise<DocumentContent> {
    const mode = this.documentsInput();
    if (mode.kind === "off") {
      throw new DocumentsUnavailableError(mode.reason);
    }
    const size = bytes.length;
    if (size === 0) {
      throw new RangeError(`document ${meta.name} has no bytes to attach`);
    }
    if (size > mode.maxBytes) {
      throw new RangeError(
        `document ${meta.name} is ${formatBytes(size)}, over the ${formatBytes(mode.maxBytes)} limit`,
      );
    }
    // The bytes decide, never the extension (the daemon re-checks a ref, and a
    // text source cannot be re-read at all: this is the only check it gets).
    if (!isPdf(bytes.subarray(0, PDF_HEAD_BYTES))) {
      throw new RangeError(`document ${meta.name} is not a PDF`);
    }
    const name = meta.name;
    if (mode.kind === "upload") {
      const { id, size: uploaded } = await this.upload(sessionId, bytes, options);
      return { type: "document", kind: "pdf", name, source: { type: "ref", id, size: uploaded } };
    }
    const extract = this.extractDocument;
    if (extract === undefined) {
      // `documentsInput` already refused this; kept for the type narrowing.
      throw new DocumentsUnavailableError(CLIENT_EXTRACTS_DOCUMENTS);
    }
    const signal = options.signal;
    const extraction = await extractAttachedPdf((request) => extract(bytes, request), {
      ...(signal ? { signal } : {}),
    });
    if (!extraction.ok) {
      throw new DocumentExtractError(`${name}: ${extraction.message}`);
    }
    const text = attachedPdfText({
      name,
      numPages: extraction.numPages,
      pages: extraction.pages,
    });
    if (!text.ok) {
      throw new DocumentExtractError(text.message);
    }
    options.onProgress?.(size, size);
    return {
      type: "document",
      kind: "pdf",
      name,
      source: { type: "text", text: text.text, pages: text.pages },
    };
  }

  /**
   * A pod's `model/stream*` request, plus THIS laptop's own byte source
   * (docs/feat/attachments-prompt.md D6 — the AGENTS §7 rule, "a pod is not
   * trusted").
   *
   * The pod chooses only which refs to name. This laptop reads only ids IT
   * added itself, in this process, through `attachImage`; the provider then
   * re-verifies each byte string's sha256 and size, so a pod that names a
   * stranger's id (or the right id at the wrong size) gets `null` → a visible
   * placeholder, never bytes. No path comes from the pod: `LaptopImages`
   * holds bytes, and its disk fallback (docs/feat/attachments-durable.md D6)
   * opens only `<uid>.attachments/<id>` for uids this client built and ids
   * matching `ATTACHMENT_ID_RE`. And the bytes go only to this laptop's own
   * provider — `model/stream*` returns model EVENTS, never bytes.
   *
   * ONE helper, used at ALL THREE serving casts (`model/stream`,
   * `model/streamChunked`, `model/countTokens`): wiring two of them would
   * silently turn the third path's images into placeholders.
   */
  private laptopRequest(request: ChatRequest, purpose?: ModelPurpose): ChatRequest {
    // The LAPTOP decides the queue priority (model-providers S3-B): whatever a pod
    // sent is dropped; `low` only for the title path (a pod that says "title" can
    // only lower itself).
    const { priority: _podPriority, ...own } = request;
    return {
      ...own,
      attachments: this.images,
      ...(purpose === "title" ? { priority: "low" as const } : {}),
    };
  }

  /**
   * One stream's worth of an upload: a slot, `blob/open` (the probe), then
   * chunks until the blob is `"done"` or the daemon holds something else than
   * this stream expects (`"resync"`). The stream is closed and its slot given
   * back however it ends.
   */
  private async uploadStream(
    link: BlobLink,
    blob: BlobOpenParams,
    bytes: Uint8Array,
    window: UploadWindow,
    signal: AbortSignal | undefined,
    progress: () => void,
    answered: () => void,
  ): Promise<"done" | "resync"> {
    const release = await link.streams.slots.acquire(signal);
    try {
      this.throwIfAborted(signal);
      // The probe: how much of this blob does the daemon already hold? It also
      // dedupes a re-attached image (complete → no stream, nothing to send).
      const at = (await this.call(link.peer, Method.BlobOpen, blob)) as BlobOpenResult;
      answered();
      const { stream } = at;
      try {
        if (window.probe(at.have, at.complete) === "complete") {
          progress();
          return "done";
        }
        if (stream === undefined) {
          throw new UploadProtocolError("the daemon opened no stream for an incomplete blob");
        }
        progress();
        return await this.pump(link, stream, bytes, window, signal, progress);
      } finally {
        if (stream !== undefined) {
          link.peer.notify(Notification.BlobClose, { stream });
        }
      }
    } finally {
      release();
    }
  }

  /**
   * Send chunk after chunk on `stream` until the window says done,
   * `UPLOAD_WINDOW` at a time; each `blob/have` folds into the window and sends
   * what it freed. Rejects once, on the first of: a refusal, a daemon that
   * lies, an abort, or the link dropping.
   */
  private pump(
    link: BlobLink,
    stream: number,
    bytes: Uint8Array,
    window: UploadWindow,
    signal: AbortSignal | undefined,
    progress: () => void,
  ): Promise<"done" | "resync"> {
    return new Promise((resolve, reject) => {
      const cleanups: (() => void)[] = [];
      let settled = false;
      const finish = (settle: () => void): void => {
        if (settled) return;
        settled = true;
        for (const cleanup of cleanups) cleanup();
        settle();
      };
      const fail = (error: unknown): void => finish(() => reject(error));
      const send = (): void => {
        for (;;) {
          this.throwIfAborted(signal);
          const step = window.next();
          if (step.kind === "done") {
            if (window.have !== window.size) {
              throw new UploadProtocolError(
                `the upload stopped at ${window.have} of ${window.size} bytes`,
              );
            }
            finish(() => resolve("done"));
            return;
          }
          if (step.kind === "wait") {
            if (window.outstanding === 0) {
              throw new UploadProtocolError(
                `nothing is in flight and ${window.have} of ${window.size} is in`,
              );
            }
            return;
          }
          const { offset, length } = step;
          link.channel.sendBytes(
            encodeBlobChunk({ stream, offset, payload: bytes.subarray(offset, offset + length) }),
          );
        }
      };
      const owner: BlobStreamOwner = {
        have: (ack) => {
          try {
            if (ack.error) {
              // The same `RpcError` a refused request raises, so callers branch as ever.
              const { code, message, reason } = ack.error;
              throw new RpcError(code, message, reason !== undefined ? { reason } : undefined);
            }
            const verdict = window.ack(ack.offset, ack);
            progress();
            if (verdict === "resync") {
              // A stream never rewinds (D1): the next one starts at the daemon's `have`.
              finish(() => resolve("resync"));
              return;
            }
            send();
          } catch (error) {
            fail(error);
          }
        },
        fail,
      };
      try {
        cleanups.push(link.streams.register(stream, owner));
        const onAbort = (): void => fail(new UploadAbortedError());
        signal?.addEventListener("abort", onAbort, { once: true });
        cleanups.push(() => signal?.removeEventListener("abort", onAbort));
        // Watched like a pending request: a silent link is presumed dead.
        cleanups.push(this.watchLink());
        send();
      } catch (error) {
        fail(error);
      }
    });
  }

  /**
   * Every artifact version the model presented in a session, oldest first, and
   * whether the daemon cut the list (`truncated`, passed on — never dropped).
   * Read-only: with a factory it waits out a drop and asks again. An older
   * daemon → `ArtifactsUnsupportedError` (docs/feat/model-artifacts.md D6).
   */
  async listArtifacts(sessionId: string): Promise<ArtifactListResult> {
    const entry = this.sessions.get(sessionId);
    for (;;) {
      const gen = this.channelFactory && entry ? await this.whenLive(entry) : this.gen;
      try {
        return (await this.call(this.peer, Method.ArtifactList, {
          sessionId,
        })) as ArtifactListResult;
      } catch (error) {
        if (isMethodNotFound(error)) {
          throw new ArtifactsUnsupportedError(error);
        }
        if (!this.channelFactory || !entry || (gen === this.gen && this.up)) {
          throw error;
        }
      }
    }
  }

  /**
   * One artifact version's bytes, VERIFIED against `meta` (D6): every chunk is
   * exactly `min(C, size - offset)` bytes, the daemon's `size` is the meta's,
   * and the whole hashes to `meta.sha256` — else `ArtifactCorruptError`, never
   * retried (a pod is not trusted, AGENTS §7). The buffer is sized from the
   * META (schema-capped at 20 MiB), never from a daemon answer.
   *
   * Two chunks in flight (`ReadWindow`, the pure half). A drop resumes at the
   * first MISSING chunk on the new link (read-only, safe to repeat), bounded by
   * the upload's `UPLOAD_RECONNECT_MS`; with no reconnect possible it rejects
   * `ArtifactLinkLostError`. `signal` stops issuing reads
   * (`ArtifactReadAbortedError`). The daemon's own refusal
   * (`ArtifactUnavailable`, `UnknownSession`) reaches the caller as is; an
   * older daemon → `ArtifactsUnsupportedError`.
   */
  async readArtifact(
    sessionId: string,
    meta: ArtifactMeta,
    options: ArtifactReadOptions = {},
  ): Promise<Uint8Array> {
    const hasher = this.sha256Bytes;
    if (hasher === undefined) {
      throw new Error(
        "readArtifact needs a binary sha-256 hasher (RemoteClientOptions.sha256Bytes)",
      );
    }
    // Sized from the meta, bounded before any buffer or frame (RangeError).
    const window = new ReadWindow(meta.size);
    const entry = this.sessions.get(sessionId);
    const reconnectable = this.channelFactory !== undefined && entry !== undefined;
    const wait = { deadline: null as number | null };
    const progress = (): void => options.onProgress?.(window.have, meta.size);
    for (;;) {
      this.throwIfAborted(options.signal, ARTIFACT_ERRORS);
      const gen = await this.liveGeneration(entry, options.signal, wait, ARTIFACT_ERRORS);
      try {
        await this.pullArtifact(sessionId, meta.sha256, window, options.signal, () => {
          // An answer: the link really is back (a later drop gets its own window).
          wait.deadline = null;
          progress();
        });
        return window.finish(meta.sha256, hasher);
      } catch (error) {
        if (isMethodNotFound(error)) {
          throw new ArtifactsUnsupportedError(error);
        }
        // The daemon's bytes failed the check, or the caller stopped: final.
        if (error instanceof ArtifactCorruptError || error instanceof ArtifactReadAbortedError) {
          throw error;
        }
        if (gen === this.gen && this.up) {
          throw error;
        }
        if (!reconnectable) {
          throw new ArtifactLinkLostError();
        }
        // A drop: forget what was in flight; the next pass reads the first missing chunk.
        window.rewind();
      }
    }
  }

  /**
   * Issue `artifact/read`s until the window says done, `READ_WINDOW` at a time
   * (the `pump` idiom: a failing read is captured, then rethrown once here after
   * every sibling settled, so no task outlives this call's view of the window).
   */
  private async pullArtifact(
    sessionId: string,
    sha256: string,
    window: ReadWindow,
    signal: AbortSignal | undefined,
    answered: () => void,
  ): Promise<void> {
    const running = new Set<Promise<void>>();
    let failure: unknown;
    let failed = false;
    // An abort wakes a wait at once: a viewer closed on a slow chunk must not
    // linger. The tasks still out resolve on their own (failures are captured).
    let wake = (): void => {};
    const woken = new Promise<void>((resolve) => {
      wake = resolve;
    });
    signal?.addEventListener("abort", wake, { once: true });
    try {
      for (;;) {
        if (signal?.aborted) {
          throw new ArtifactReadAbortedError();
        }
        if (failed) {
          await Promise.allSettled(running);
          throw failure;
        }
        const step = window.next();
        if (step.kind === "done") {
          await Promise.all(running);
          return;
        }
        if (step.kind === "wait") {
          if (running.size === 0) {
            throw new Error("artifact read: waiting with nothing in flight");
          }
          // Every task RESOLVES (failures are captured), so the race cannot reject.
          await Promise.race([...running, woken]);
          continue;
        }
        this.issueArtifactRead(sessionId, sha256, step.offset, window, answered, running, (e) => {
          failed = true;
          failure = e;
        });
      }
    } finally {
      signal?.removeEventListener("abort", wake);
    }
  }

  /** One `artifact/read` as a task that always resolves; a failure goes to `fail`. */
  private issueArtifactRead(
    sessionId: string,
    sha256: string,
    offset: number,
    window: ReadWindow,
    answered: () => void,
    running: Set<Promise<void>>,
    fail: (error: unknown) => void,
  ): void {
    const settled = (async (): Promise<void> => {
      try {
        const reply = (await this.call(this.peer, Method.ArtifactRead, {
          sessionId,
          sha256,
          offset,
        })) as ArtifactReadResult;
        window.accept(offset, reply);
        answered();
      } catch (error) {
        fail(error);
      }
    })();
    running.add(settled);
    void settled.then(() => running.delete(settled));
  }

  /**
   * The generation to run on: waits out a drop when the session is known and a
   * reconnect is possible, else the current one. The wait is BOUNDED
   * (`UPLOAD_RECONNECT_MS` from the first drop of this attempt, `wait.deadline`
   * carrying it across iterations): `whenLive` rejects only when the link is
   * stopped for good or the session is gone, so a redial that keeps failing
   * would otherwise hold the caller's upload — and its spinner — for ever.
   * `signal` aborts the wait too, so an abort lands while the link is down.
   */
  private async liveGeneration(
    entry: SessionEntry | undefined,
    signal: AbortSignal | undefined,
    wait: { deadline: number | null },
    errors: LinkErrors = UPLOAD_ERRORS,
  ): Promise<number> {
    if (!this.channelFactory || !entry) {
      return this.gen;
    }
    if (wait.deadline === null) {
      wait.deadline = this.clock.now() + UPLOAD_RECONNECT_MS;
    }
    const deadline = wait.deadline;
    const left = deadline - this.clock.now();
    if (left <= 0) {
      throw errors.lost(UPLOAD_RECONNECT_MS);
    }
    return new Promise<number>((resolve, reject) => {
      let done = false;
      const finish = (settle: () => void): void => {
        if (done) {
          return;
        }
        done = true;
        this.clock.clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        settle();
      };
      const timer = this.clock.setTimeout(() => {
        finish(() => reject(errors.lost(UPLOAD_RECONNECT_MS)));
      }, left);
      const onAbort = (): void => {
        finish(() => reject(errors.aborted()));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      // The link's own answer: live (resolve); stopped for good or the session
      // gone (reject) — exactly the states `whenLive`'s other callers see. The
      // timer above is what bounds a redial that merely keeps failing.
      this.whenLive(entry).then(
        (gen) => finish(() => resolve(gen)),
        (error: unknown) => finish(() => reject(error)),
      );
    });
  }

  private throwIfAborted(
    signal: AbortSignal | undefined,
    errors: LinkErrors = UPLOAD_ERRORS,
  ): void {
    if (signal?.aborted) {
      throw errors.aborted();
    }
  }

  /**
   * Read the session's history back at its current cut (for the main thread to
   * persist), page by page, newest first, joined chronologically. A compaction
   * landing between two pages makes the cursor stale: start over. With a
   * factory it waits out a drop (read-only: safe to repeat).
   */
  async snapshot(sessionId: string): Promise<readonly ChatMessage[]> {
    const entry = this.sessions.get(sessionId);
    const result = (snap: Snap): readonly ChatMessage[] => {
      if (entry) this.titleRead(entry, snap.title);
      return snap.messages;
    };
    if (!this.channelFactory || !entry) {
      const mark = entry?.turnEndsApplied ?? 0;
      const snap = await this.readSnapshot(sessionId, this.peer);
      if (entry) this.historyRead(entry, snap.messages, mark);
      return result(snap);
    }
    for (;;) {
      const gen = await this.whenLive(entry);
      const mark = entry.turnEndsApplied;
      try {
        const snap = await this.readSnapshot(sessionId, this.peer);
        this.historyRead(entry, snap.messages, mark);
        return result(snap);
      } catch (error) {
        if (gen === this.gen && this.up) throw error;
      }
    }
  }

  /**
   * The session's committed history for the main thread to persist, read
   * through `session/log` (docs/feat/session-log.md): only the entries after
   * the last one this client holds, validated (a pod is not trusted) and
   * projected onto its copy. Committed only once the whole read is in and
   * valid (a drop or a refusal mid-read leaves the held copy as it was). With
   * a factory it waits out a drop and reads again (read-only: safe to repeat).
   * The title is the daemon's, as last logged (absent: none known yet).
   */
  async readBack(sessionId: string): Promise<ReadBack> {
    const entry = this.sessions.get(sessionId);
    if (!this.channelFactory || !entry) {
      return this.readLog(sessionId, this.peer, entry);
    }
    for (;;) {
      const gen = await this.whenLive(entry);
      try {
        return await this.readLog(sessionId, this.peer, entry);
      } catch (error) {
        if (gen === this.gen && this.up) throw error;
      }
    }
  }

  /**
   * One `readBack` on `peer`: page `session/log` into a staging list, apply it
   * (`applyLogRead`), commit. A rebase between two pages restarts the read; a
   * refused read is retried once COLD (from the daemon's last base, classified
   * against the held copy); a drifted checkpoint is re-read cold once, then the
   * cold projection is kept and the drift reported once — never a loop.
   */
  private async readLog(
    sessionId: string,
    peer: RpcPeer,
    entry: SessionEntry | undefined,
  ): Promise<ReadBack> {
    const sha256 = this.sha256;
    if (sha256 === undefined) {
      throw new Error("readBack needs a sha256 hasher (RemoteClientOptions.sha256)");
    }
    const mark = entry?.turnEndsApplied ?? 0;
    const held = entry?.log ?? null;
    let cold = false;
    let lastError = "";
    for (let attempt = 1; attempt <= LOG_ATTEMPTS; attempt++) {
      const pages: LogResult[] = [];
      let after = cold ? undefined : held?.head;
      for (;;) {
        if (pages.length >= LOG_MAX_PAGES) {
          throw new RpcError(JsonRpcErrorCode.InternalError, "session/log: too many pages");
        }
        const page = (await this.call(peer, Method.Log, {
          sessionId,
          ...(after ? { after } : {}),
        })) as LogResult;
        pages.push(page);
        const last = page.entries.at(-1);
        if (!page.more) break;
        if (last === undefined || (page.rebased === true && pages.length > 1)) break;
        after = { seq: last.seq, id: last.id };
      }
      const applied = applyLogRead(held, pages, sha256);
      if ("error" in applied) {
        lastError = applied.error;
        cold = true;
        continue;
      }
      // One cold read the FIRST time a session drifts (the daemon's derivation
      // from its last base); once reported, a persistently drifting daemon does
      // not turn every save into a full read (L3). A clean read re-arms it.
      if (applied.drift && !cold && !entry?.driftReported) {
        cold = true;
        continue;
      }
      if (entry && !applied.drift) {
        entry.driftReported = false;
      }
      if (applied.drift && entry && !entry.driftReported) {
        entry.driftReported = true;
        this.onError?.(
          new Error(
            `session ${sessionId}: the daemon's log failed its checkpoint at entry ${applied.drift.seq} (kept the daemon's projection)`,
          ),
        );
      }
      if (entry) {
        entry.log = applied.state;
        if (applied.title) entry.logTitle = applied.title;
        this.historyRead(entry, applied.state.messages, mark);
        this.titleRead(entry, entry.logTitle);
      }
      const title = entry ? entry.logTitle : applied.title;
      const from = cold ? undefined : held?.head;
      return {
        messages: applied.state.messages,
        entries: applied.entries,
        read: {
          ...(from ? { from } : {}),
          head: applied.state.head,
          outcome: applied.outcome,
        },
        ...(title ? { title } : {}),
        ...(applied.aside ? { aside: applied.aside } : {}),
        ...(applied.gap ? { gap: true as const } : {}),
      };
    }
    throw new RpcError(
      JsonRpcErrorCode.InternalError,
      `session/log: the daemon's log was refused: ${lastError}`,
    );
  }

  /**
   * Start a turn; resolves with the daemon's ack (the turn ends in the stream).
   * Re-sent after a drop (with the same params, `skill` and `voice` included).
   * `onSent` fires when the frame is first written to a channel: until then no
   * daemon can have run it. `skill`: the user's `/name` activation (structured —
   * the daemon never parses `prompt`). `voice`: this turn came from voice mode
   * (docs/feat/voice-conversation.md §4, C3) — sent ONLY when the caller asks,
   * so an ordinary turn's frame is byte-for-byte what it was.
   */
  prompt(
    sessionId: string,
    turnId: string,
    prompt: string,
    onSent?: () => void,
    skill?: string,
    attachments?: readonly AttachmentRef[],
    voice?: VoiceTurn,
    /**
     * Attached documents (docs/feat/pdf-read.md D4): `document{ref}` after an
     * upload, or `document{text}` for a pod. Send only when `initialize`
     * advertised `documents` — an older daemon refuses the block loudly.
     */
    documents?: readonly DocumentContent[],
  ): Promise<PromptResult> {
    // An image-only prompt is `[attachment, …]` with no text block at all: a
    // `{type:"text",text:""}` would read as an empty prompt daemon-side.
    const refs = attachments ?? [];
    const docs = documents ?? [];
    const content: PromptContentBlock[] =
      refs.length > 0 || docs.length > 0
        ? [
            ...(prompt !== "" ? [{ type: "text" as const, text: prompt }] : []),
            ...refs.map((ref) => ({ type: "attachment" as const, ref })),
            ...docs,
          ]
        : [text(prompt)];
    return this.sessionCall(
      sessionId,
      Method.Prompt,
      {
        sessionId,
        turnId,
        content,
        ...(skill !== undefined ? { skill } : {}),
        ...(voice !== undefined ? { voice } : {}),
      },
      "keyed",
      onSent,
    ).then((result) => result as PromptResult);
  }

  /**
   * `session/send_now`: cancel `interrupt` and start turn `turnId` whose prompt
   * is `messages` (contract: `protocol/src/session.ts`). Resolves with the new
   * turn's ack, keyed by `turnId` like `prompt` (re-sent after a drop, run
   * once); rejects with the daemon's refusal (`MethodNotFound` from an older
   * daemon, `TurnInProgress`, `NoTurnRunning`). `onSent` as for `prompt`.
   */
  sendNow(
    sessionId: string,
    turnId: string,
    interrupt: SendNowTarget,
    messages: readonly SendNowMessage[],
    onSent?: () => void,
  ): Promise<PromptResult> {
    return this.sessionCall(
      sessionId,
      Method.SendNow,
      { sessionId, turnId, interrupt, messages },
      "keyed",
      onSent,
    ).then((result) => result as PromptResult);
  }

  /**
   * Reset the conversation in place (`/clear`, docs/feat/clear-keeps-jobs.md).
   * Not re-sent after a drop: a lost answer converges through the resync (the
   * replay or snapshot shows the cleared chat if it landed); a repeat would
   * clear a chat the user has since typed into.
   */
  clear(sessionId: string): Promise<{ before: number; after: number }> {
    return this.sessionCall(sessionId, Method.Clear, { sessionId }, "once").then(
      (result) => result as ClearResult,
    );
  }

  /** Not re-sent after a drop (no idempotency key: a second compaction would summarise a summary). */
  compact(sessionId: string): Promise<CompactResult> {
    return this.sessionCall(sessionId, Method.Compact, { sessionId }, "once").then(
      (result) => result as CompactResult,
    );
  }

  /**
   * Queue a user message for the running turn `turnId` (steering, mid-turn
   * only). `id` is the idempotency key: resending it is a no-op success.
   * `voice`: a voice-mode steer (C3), sent only when the caller asks.
   */
  enqueue(
    sessionId: string,
    id: string,
    turnId: string,
    text: string,
    voice?: VoiceTurn,
    attachments?: MessageAttachmentBlocks,
  ): Promise<void> {
    return this.sessionCall(
      sessionId,
      Method.Enqueue,
      {
        sessionId,
        id,
        turnId,
        text,
        ...(voice !== undefined ? { voice } : {}),
        ...(attachments !== undefined ? { attachments } : {}),
      },
      "keyed",
    ).then(() => undefined);
  }

  /**
   * A notification: lost while the link is down (the caller re-sends it after
   * `recovered`). `turnId` names the turn meant (any other is left running);
   * absent → whatever runs.
   */
  cancel(sessionId: string, turnId?: string): void {
    if (this.up) {
      this.peer.notify(
        Notification.Cancel,
        turnId === undefined ? { sessionId } : { sessionId, turnId },
      );
    }
  }

  /** (Re)attach the consumer of a session's stream; `null` detaches it. */
  setListener(sessionId: string, listener: SessionStreamListener | null): void {
    const entry = this.sessions.get(sessionId);
    if (entry) {
      entry.listener = listener;
    }
  }

  /**
   * A background sub-agent exited in a session (`RemoteSession.onAgentExit`).
   * It does NOT touch the exit backlog: never a stand-in for `onBackgroundExit`.
   */
  onAgentExit(listener: (sessionId: string) => void): () => void {
    this.agentExitListeners.add(listener);
    return () => this.agentExitListeners.delete(listener);
  }

  /** Subscribe to background-job exits across all sessions; returns an unsubscribe. */
  onBackgroundExit(listener: (notice: BackgroundExitNotice) => void): () => void {
    // Exits nobody was listening to (a replay on open, a live one before the
    // TUI mounted) go to the first subscriber, once.
    const owed = this.exitBacklog.splice(0);
    this.exitListeners.add(listener);
    for (const notice of owed) {
      listener(notice);
    }
    return () => this.exitListeners.delete(listener);
  }

  /**
   * Exits no turn has flushed, summed over the open sessions, as the newest
   * opens reported them: the TUI starts a wake turn for them (`wakePending`).
   */
  unflushedExits(): number {
    let total = 0;
    for (const entry of this.sessions.values()) {
      total += entry.unflushedExits;
    }
    return total;
  }

  /** Close the link for good: no reconnect, every wait rejects. */
  close(): void {
    this.disposed = true;
    if (this.dialTimer !== null) {
      this.clock.clearTimeout(this.dialTimer);
      this.dialTimer = null;
    }
    this.armLiveness(); // disposed: clears it
    if (this.dialDeadline !== null) {
      this.clock.clearTimeout(this.dialDeadline);
      this.dialDeadline = null;
    }
    // Stop first: the peer's close callback then finds the link already down.
    this.stop(new RpcError(JsonRpcErrorCode.InternalError, "connection closed"), "closed");
    this.peer.close();
  }

  /**
   * `hooks/trust`: never trusted without a resolver, for a session this
   * client did not open (or is closing), or while one is already asked for
   * that session — a daemon (maybe a pod) cannot spam prompts.
   */
  private async onHooksTrust(
    params: HooksTrustParams,
    signal?: AbortSignal,
  ): Promise<HooksTrustResult> {
    const entry = this.sessions.get(params.sessionId);
    if (!this.hooksTrust || !entry || entry.closing || this.trustAsking.has(params.sessionId)) {
      return { trusted: false };
    }
    this.trustAsking.add(params.sessionId);
    try {
      return await this.hooksTrust(params, signal);
    } finally {
      this.trustAsking.delete(params.sessionId);
    }
  }

  /**
   * `apps/publish` / `apps/unpublish` from a pod (docs/feat/app-publish-in-pod.md):
   * a session this client did not open (or is closing), or one with a request
   * already in flight, is refused — a pod cannot spam prompts. The handler
   * decides (it asks the owner); nothing the pod sent stands in for the answer.
   */
  private async onAppsProxy(
    op: "publish",
    params: AppsPublishParams,
    signal?: AbortSignal,
  ): Promise<AppsProxyResult>;
  private async onAppsProxy(
    op: "unpublish",
    params: AppsUnpublishParams,
    signal?: AbortSignal,
  ): Promise<AppsProxyResult>;
  private async onAppsProxy(
    op: "publish" | "unpublish",
    params: AppsPublishParams | AppsUnpublishParams,
    signal?: AbortSignal,
  ): Promise<AppsProxyResult> {
    const entry = this.sessions.get(params.sessionId);
    if (!this.appsProxy || !entry || entry.closing) {
      return { ok: false, text: "not published: this session is not open here" };
    }
    if (this.appsAsking.has(params.sessionId)) {
      return { ok: false, text: "not published: another publish request is still being decided" };
    }
    this.appsAsking.add(params.sessionId);
    try {
      return op === "publish"
        ? await this.appsProxy.publish(params as AppsPublishParams, signal)
        : await this.appsProxy.unpublish(params as AppsUnpublishParams, signal);
    } finally {
      this.appsAsking.delete(params.sessionId);
    }
  }

  /** Rows made by the LAPTOP's own publisher for a pod session (trusted, unlike the pod's `apps`). */
  localAppsChanged(sessionId: string, rows: readonly AppRow[]): void {
    const entry = this.sessions.get(sessionId);
    if (entry) this.appsChanged(entry, rows);
  }

  /** The laptop's publisher owns this session's apps (the `/apps` actions route to it). */
  appsOwned(sessionId: string): boolean {
    return this.appsProxy?.owns(sessionId) === true;
  }

  // --- generations -------------------------------------------------------

  private makePeer(raw: DuplexChannel, gen: number): RpcPeer {
    const current = (): boolean => gen === this.gen;
    // With a factory, every inbound frame is a sign of life (see `call`).
    const channel: DuplexChannel = this.channelFactory
      ? {
          send: (data) => raw.send(data),
          sendBytes: (data) => raw.sendBytes(data),
          close: () => raw.close(),
          setOnClose: (handler) => raw.setOnClose(handler),
          setOnMessage: (handler) =>
            raw.setOnMessage((data) => {
              if (current()) this.lastInboundAt = this.clock.now();
              handler(data);
            }),
          setOnBytes: (handler) =>
            raw.setOnBytes((data) => {
              // A byte frame is a sign of life too (BF3).
              if (current()) this.lastInboundAt = this.clock.now();
              handler(data);
            }),
        }
      : raw;
    // This generation's uploads: byte frames go out on its channel, `blob/have`
    // comes back on its peer, and both die with it.
    const streams = new BlobStreams();
    const peer: RpcPeer = new RpcPeer(channel, {
      onNotification: (method, params) => {
        if (!current()) return;
        if (method === Notification.BlobHave) {
          streams.have(params as BlobHaveParams);
        } else if (method === Notification.SessionUpdate) {
          this.onUpdate(params as SessionUpdateParams);
        } else if (method === Notification.DaemonDiscovery) {
          // Only ever sent because THIS connection asked (daemon/discover), so
          // the TUI — which never asks — never sees one (docs/feat/sibling-discovery.md).
          this.onDiscovery(params as DaemonDiscovery);
        }
      },
      onRequest: async (method, params, context) => {
        if (method === Method.ModelStream) {
          return this.servingCall(() =>
            this.onModelStream(params as ModelStreamParams, context?.signal),
          );
        }
        if (method === Method.ModelStreamChunked) {
          return this.servingCall(() =>
            this.onModelStreamChunked(
              peer,
              params as ModelStreamChunkedParams,
              context as RequestContext,
            ),
          );
        }
        if (method === Method.ModelCountTokens) {
          return this.servingCall(() =>
            this.onModelCountTokens(params as ModelCountTokensParams, context?.signal),
          );
        }
        if (method === Method.HooksTrust) {
          return this.onHooksTrust(params as HooksTrustParams, context?.signal);
        }
        // Without a handler this laptop never declared `appsProxy`: an unknown method.
        if (this.appsProxy && method === Method.AppsPublish) {
          return this.onAppsProxy("publish", params as AppsPublishParams, context?.signal);
        }
        if (this.appsProxy && method === Method.AppsUnpublish) {
          return this.onAppsProxy("unpublish", params as AppsUnpublishParams, context?.signal);
        }
        throw new RpcError(JsonRpcErrorCode.MethodNotFound, `unexpected request: ${method}`);
      },
      // A `session/update` whose ENVELOPE failed the schema (no `seq`, a
      // non-object update, …) never reaches the reducer: fail its session's
      // turn here, or a broken `turn_end` would hang it. `onError` already got
      // the error from the peer. An unreadable `sessionId` cannot be routed.
      onInvalidNotification: (method, params) => {
        if (current() && method === Notification.BlobHave) {
          // Dropping it would leave its upload waiting for ever.
          streams.invalid(params);
          return;
        }
        if (!current() || method !== Notification.SessionUpdate) return;
        const sessionId =
          params && typeof params === "object" ? (params as { sessionId?: unknown }).sessionId : "";
        if (typeof sessionId === "string") {
          this.sessions.get(sessionId)?.listener?.output({
            kind: "error",
            error: new Error("malformed session/update frame from the daemon"),
          });
        }
      },
      onClose: () => {
        streams.fail(new RpcError(JsonRpcErrorCode.InternalError, "connection closed"));
        this.onLinkClosed(gen);
      },
      // A pod is not trusted (AGENTS §7): bound what one frame may make us parse.
      maxFrameBytes: MAX_STREAM_LINE_BYTES,
      // Log non-fatal peer errors (a stray/malformed notification, a bad frame)
      // instead of dropping them silently. Routed to the caller's sink, NEVER a
      // raw terminal write (§7): the laptop's stdout is the RPC channel/Ink's.
      ...(this.onError
        ? {
            onError: (error: Error) => {
              if (current()) this.onError?.(error);
            },
          }
        : {}),
    });
    this.blobLink = { peer, channel: raw, streams };
    return peer;
  }

  /**
   * `initialize`, and — behind `acceptOlderDaemon` only — the N-1 retry
   * (docs/feat/protocol-n-minus-1.md D7): a daemon one version back refuses our
   * number with its own in the report; we ask again at that number on the SAME
   * socket (a refused `initialize` leaves it uninitialized, every daemon since
   * the report) and translate THIS link through the steps above it. The codec
   * belongs to the handshake: a new link starts native and renegotiates, and a
   * command is encoded at send time, on the link it goes out on.
   */
  private async handshake(peer: RpcPeer): Promise<InitializeResult> {
    peer.setCodec(undefined);
    try {
      return await this.handshakeAt(peer, PROTOCOL_VERSION);
    } catch (error) {
      const older = this.acceptOlderDaemon ? olderServedProtocol(error) : undefined;
      if (older === undefined) {
        throw explainVersionMismatch(error, this.daemonKind) ?? error;
      }
      // Installed BEFORE the retry (`initialize` itself is never translated), so
      // no frame of the daemon's after its answer can arrive untranslated.
      peer.setCodec(codecFor(older));
      try {
        return await this.handshakeAt(peer, older);
      } catch (retryError) {
        peer.setCodec(undefined);
        throw explainVersionMismatch(retryError, this.daemonKind) ?? retryError;
      }
    }
  }

  private handshakeAt(peer: RpcPeer, protocolVersion: number): Promise<InitializeResult> {
    return this.call(peer, Method.Initialize, {
      protocolVersion,
      // Every update type this build understands: the daemon emits a
      // BLOCKING type only to a client that lists it (protocol 10).
      clientCapabilities: {
        streaming: true,
        updates: [...KNOWN_UPDATE_TYPES],
        // The LAPTOP's clock: the daemon renders the model's date stamp in it
        // (docs/fix/prompt-current-date.md), so a pod reads the user's time,
        // never its own UTC.
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        // This client can put a `move_session` proposal to its owner (a `/move`
        // feed + the one broker prompt): the daemon offers the tool only then
        // (docs/feat/session-hop.md D8/D9, H5 review finding 1). Absent → never
        // offered, which is what a `run`/`attach` TUI (no `hop` prop) needs.
        ...(this.hop ? { hop: true } : {}),
        // This laptop serves a pod session's `apps/publish` (its own publisher,
        // `apps.enabled`, the one broker): the pod offers the tool only then.
        ...(this.appsProxy ? { appsProxy: true } : {}),
        // decision-guard D7: this laptop can guard, so the worker may be `guarded`.
        ...(this.declaresGuard ? { guard: true } : {}),
      },
      ...(this.clientInfo ? { clientInfo: this.wireClientInfo(this.clientInfo) } : {}),
    }).then((raw) => {
      const result = raw as InitializeResult;
      // Re-read on EVERY handshake: a replaced pod binary may take images
      // differently now, and the client must follow the daemon it has.
      this.capabilities = result.agentCapabilities;
      this.daemonHandshake = result.agentInfo;
      this.daemonImages = {
        ...(typeof result.protocolVersion === "number" ? { protocol: result.protocolVersion } : {}),
        ...(nameOfModel(result.agentInfo?.model) !== undefined
          ? { model: nameOfModel(result.agentInfo?.model) }
          : {}),
      };
      return result;
    });
  }

  /**
   * Every request this client sends. With a factory it is WATCHED (except
   * `compact`, which runs a model call before it answers): a link with a
   * watched request outstanding and no inbound frame for `LIVENESS_MS` is
   * presumed dead (a half-open socket) and closed, so the normal drop path
   * reconnects and re-sends keyed commands. Without a factory: unchanged.
   */
  private call(peer: RpcPeer, method: string, params: unknown): Promise<unknown> {
    const sent = peer.request(method, params);
    if (method === Method.Compact) {
      return sent;
    }
    const settled = this.watchLink();
    sent.then(settled, settled);
    return sent;
  }

  /**
   * Count one thing as awaiting the daemon (a request, or an upload stream's
   * acks) until the returned release. Without a factory: nothing is watched.
   */
  private watchLink(): () => void {
    if (!this.channelFactory) {
      return () => {};
    }
    const token = {};
    this.watched.set(token, this.clock.now());
    this.armLiveness();
    return () => {
      this.watched.delete(token);
      this.armLiveness();
    };
  }

  /** Re-evaluate liveness and (re)arm its single timer. */
  private armLiveness(): void {
    if (this.livenessTimer !== null) {
      this.clock.clearTimeout(this.livenessTimer);
      this.livenessTimer = null;
    }
    if (this.disposed || this.stopError) {
      return;
    }
    let watchedSince: number | null = null;
    for (const at of this.watched.values()) {
      watchedSince = watchedSince === null ? at : Math.min(watchedSince, at);
    }
    const verdict = liveness({
      now: this.clock.now(),
      lastInboundAt: this.lastInboundAt,
      watchedSince,
    });
    if (verdict.kind === "alive") {
      this.livenessTimer = this.clock.setTimeout(() => {
        this.livenessTimer = null;
        this.armLiveness();
      }, verdict.checkInMs);
    } else if (verdict.kind === "dead") {
      this.onError?.(
        new Error(`no frame from the daemon for ${LIVENESS_MS / 1000}s: the link is presumed dead`),
      );
      // Its pending requests reject (→ settled); its close runs the drop path
      // (or, mid-handshake, the dial's own retry).
      this.peer.close();
    }
  }

  /**
   * The factory, bounded by `LIVENESS_MS`: a dial that never settles (a
   * black-holed SYN) counts as a failed one; its channel, if it ever arrives,
   * is closed (no orphan generation).
   */
  private dialChannel(factory: () => Promise<DuplexChannel>): Promise<DuplexChannel> {
    return new Promise((resolve, reject) => {
      let late = false;
      const timer = this.clock.setTimeout(() => {
        late = true;
        this.dialDeadline = null;
        reject(new ChannelError("unreachable", `no connection after ${LIVENESS_MS / 1000}s`));
      }, LIVENESS_MS);
      this.dialDeadline = timer;
      const settled = (): void => {
        this.clock.clearTimeout(timer);
        if (this.dialDeadline === timer) this.dialDeadline = null;
      };
      factory().then(
        (channel) => {
          // Too late, or `close()` cleared the deadline meanwhile: `dial`
          // closes a channel that arrives after `close()`.
          if (late) {
            channel.close();
            return;
          }
          settled();
          resolve(channel);
        },
        (error: unknown) => {
          if (late) return;
          settled();
          reject(error);
        },
      );
    });
  }

  /** The current generation's channel closed. */
  private onLinkClosed(gen: number): void {
    if (gen !== this.gen || !this.up) {
      return;
    }
    this.up = false;
    if (!this.channelFactory || this.disposed) {
      // No reconnect: the turn's outcome would never arrive, so end every open
      // turn explicitly (same error a pending request gets).
      this.stop(new RpcError(JsonRpcErrorCode.InternalError, "connection closed"), "disconnected");
      return;
    }
    for (const entry of this.sessions.values()) {
      entry.owesNotice = true;
      this.step(entry, { kind: "link_down" });
    }
    this.schedule(linkDropped(this.link, this.clock.now(), this.random));
  }

  /** The link is gone for good. */
  private stop(error: Error, reason: string): void {
    if (this.stopError) {
      return;
    }
    this.stopError = error;
    this.up = false;
    this.link = stopped(this.link, reason).state;
    this.emitStatus({ state: "stopped", reason });
    this.runPermissionActions(this.router.connectionClosed());
    for (const entry of [...this.sessions.values()]) {
      entry.listener?.linkClosed(error);
    }
    this.kick();
  }

  private schedule(step: LinkStep): void {
    this.link = step.state;
    if (step.status.state === "stopped") {
      this.stop(
        new RpcError(JsonRpcErrorCode.InternalError, step.status.reason),
        step.status.reason,
      );
      return;
    }
    this.emitStatus(step.status);
    if (step.dialInMs !== undefined) {
      this.dialTimer = this.clock.setTimeout(() => {
        this.dialTimer = null;
        void this.dial();
      }, step.dialInMs);
    }
  }

  /** Open a new generation: channel, peer, handshake, then re-open every session. */
  private async dial(): Promise<void> {
    if (this.disposed || this.stopError || !this.channelFactory) {
      return;
    }
    this.link = { ...this.link, kind: "dialing" };
    let channel: DuplexChannel;
    try {
      channel = await this.dialChannel(this.channelFactory);
    } catch (error) {
      this.redial(error);
      return;
    }
    if (this.disposed) {
      channel.close();
      return;
    }
    const gen = ++this.gen;
    this.lastInboundAt = this.clock.now();
    const peer = this.makePeer(channel, gen);
    this.peer = peer;
    try {
      await this.handshake(peer);
    } catch (error) {
      if (gen !== this.gen) return;
      peer.close(); // its onClose finds `up` false: no double schedule
      this.redial(error);
      return;
    }
    if (gen !== this.gen || this.disposed) {
      return;
    }
    this.up = true;
    const step = linkUp(this.link, this.clock.now());
    this.link = step.state;
    this.emitStatus(step.status);
    for (const entry of [...this.sessions.values()]) {
      void this.recover(entry, gen);
    }
    // The discovery subscription belongs to the OLD connection: ask again, or a
    // link drop would silently end discovery (F7).
    this.resubscribeDiscovery();
    this.kick();
  }

  redialNow(): void {
    if (this.disposed || this.stopError !== null || !this.channelFactory) return;
    const step = linkResumed(this.link);
    if (step === null) return;
    if (this.dialTimer !== null) {
      this.clock.clearTimeout(this.dialTimer as ReturnType<typeof setTimeout>);
      this.dialTimer = null;
    }
    this.schedule(step);
  }

  private redial(error: unknown): void {
    if (this.disposed || this.stopError) return;
    this.schedule(dialFailed(this.link, error, this.clock.now(), this.random));
  }

  private emitStatus(status: LinkStatus): void {
    for (const listener of this.statusListeners) {
      listener(status);
    }
  }

  // --- sessions ------------------------------------------------------------

  private register(
    id: string,
    seed: readonly ChatMessage[],
    listener: SessionStreamListener | undefined,
    title?: SeedTitle,
    capabilities?: SessionCapabilitiesWire,
  ): SessionEntry {
    const existing = this.sessions.get(id);
    if (existing && !existing.closing) {
      if (listener) existing.listener = listener;
      return existing;
    }
    const entry: SessionEntry = {
      id,
      state: initialStream,
      listener: listener ?? null,
      history: seed,
      log: null,
      logTitle: undefined,
      driftReported: false,
      everLive: false,
      recreates: 0,
      noticedRecreates: 0,
      liveGen: -1,
      owesNotice: false,
      closing: false,
      closedSeen: false,
      turnEndsApplied: 0,
      turnEndsInHistory: 0,
      title,
      capabilities,
      queued: undefined,
      subagents: undefined,
      jobs: undefined,
      schedules: undefined,
      apps: undefined,
      previews: undefined,
      desktopLease: undefined,
      workflows: undefined,
      settings: undefined,
      unflushedExits: 0,
      attachMark: 0,
      attachProgressAt: 0,
      attach: undefined,
      adopt: undefined,
    };
    this.sessions.set(id, entry);
    return entry;
  }

  /**
   * The daemon's title as a read showed it: a chosen one this client did not
   * know (an update it missed past a cut) is learned and announced like a
   * `session_title`. An `auto` one, or none (an older daemon), changes nothing.
   */
  private titleRead(entry: SessionEntry, title: SessionTitle | undefined): void {
    if (!title || title.source === "auto") {
      return;
    }
    const known = entry.title;
    if (known && known.text === title.text && known.source === title.source) {
      return;
    }
    this.titleChanged(entry, { text: title.text, source: title.source });
  }

  private titleChanged(entry: SessionEntry, title: SeedTitle): void {
    entry.title = title;
    for (const listener of this.titleListeners) {
      listener({ sessionId: entry.id, title: title.text, source: title.source });
    }
  }

  /** The daemon's queue now (a `queued` update in seq order, or a resync's snapshot): full state. */
  private queuedChanged(entry: SessionEntry, state: QueueState): void {
    entry.queued = state;
    for (const listener of this.queueListeners) {
      listener({ sessionId: entry.id, state });
    }
  }

  /** The live list now (a `subagents` update in seq order, or a resync's snapshot): bounded here. */
  private subagentsChanged(entry: SessionEntry, rows: readonly SubagentRow[]): void {
    entry.subagents = rows;
    for (const listener of this.subagentListeners) {
      listener({ sessionId: entry.id, rows });
    }
  }

  /** The running shell jobs now (a `jobs` update in seq order, or a resync's snapshot): bounded here. */
  private jobsChanged(entry: SessionEntry, rows: readonly JobRow[], count: number): void {
    entry.jobs = rows;
    for (const listener of this.jobListeners) {
      listener({ sessionId: entry.id, rows, count });
    }
  }

  /** The scheduled wakes now (a `schedules` update in seq order, or a resync's snapshot): bounded here. */
  private schedulesChanged(entry: SessionEntry, rows: readonly ScheduleRow[], count: number): void {
    entry.schedules = rows;
    for (const listener of this.scheduleListeners) {
      listener({ sessionId: entry.id, rows, count });
    }
  }

  /** The container previews now (a `previews` update, or a resync's snapshot). */
  private previewsChanged(entry: SessionEntry, rows: readonly PreviewRow[]): void {
    entry.previews = boundPreviews(rows);
    for (const listener of this.previewListeners) {
      listener({ sessionId: entry.id, rows: entry.previews });
    }
  }

  /** The published apps now (an `apps` update in seq order, or a resync's snapshot). */
  private appsChanged(entry: SessionEntry, rows: readonly AppRow[]): void {
    entry.apps = boundApps(rows);
    for (const listener of this.appListeners) {
      listener({ sessionId: entry.id, rows: entry.apps });
    }
  }

  /** The workflow runs now (a `workflows` update in seq order, or a resync's snapshot): bounded here. */
  private workflowsChanged(entry: SessionEntry, rows: readonly WorkflowRow[]): void {
    entry.workflows = rows;
    for (const listener of this.workflowListeners) {
      listener({ sessionId: entry.id, rows });
    }
  }
  private subagentNotified(entry: SessionEntry, notify: SubagentNotify): void {
    for (const listener of this.subagentNotifyListeners) {
      listener({ sessionId: entry.id, notify });
    }
  }

  /** The user's own message to a child (bounded and sanitized here): told, never stored. */
  private subagentMessaged(entry: SessionEntry, view: SubagentMessageView): void {
    for (const listener of this.subagentMessageListeners) {
      listener({
        sessionId: entry.id,
        agentId: view.agentId,
        text: view.text,
        ...(view.n === undefined ? {} : { n: view.n }),
      });
    }
  }

  /** A `session_settings` in seq order: the newest report; told unless the sync was this client's. */
  private settingsChanged(
    entry: SessionEntry,
    report: SessionSettingsReport,
    id: string | undefined,
  ): void {
    const previous = entry.settings;
    entry.settings = report;
    if (id !== undefined && this.ownSettingsIds.delete(id)) {
      return;
    }
    for (const listener of this.settingsChangeListeners) {
      listener({ sessionId: entry.id, ...(previous ? { previous } : {}), report });
    }
  }

  /** Re-attach one session on a new generation. */
  private async recover(entry: SessionEntry, gen: number): Promise<void> {
    if (entry.closing) {
      this.sessions.delete(entry.id);
      return;
    }
    const since = sinceOf(entry.state);
    try {
      await this.openOn(
        entry,
        gen,
        entry.everLive
          ? { sessionId: entry.id, ...(since ? { since } : {}) }
          : entry.attach
            ? // An attach never live: attach again, never create.
              { sessionId: entry.id, ...(entry.attach.reopen ? { reopen: true } : {}) }
            : entry.adopt === true
              ? // A hand-over never live: send the adopt again, never a `create`
                // (it would rebuild an empty session over the handed-over uid).
                { sessionId: entry.id, adopt: true }
              : // Never live: its first open may not have reached the daemon.
                {
                  sessionId: entry.id,
                  create: true,
                  ...(entry.history.length > 0 ? { messages: entry.history } : {}),
                  ...this.logBaseOf(entry),
                  ...(entry.title ? { title: entry.title } : {}),
                  ...this.carried,
                  ...this.takeSeedAutoAccept(),
                  ...(entry.capabilities ? { capabilities: entry.capabilities } : {}),
                },
      );
    } catch (error) {
      this.failSession(entry, gen, error);
    }
  }

  /** Send `open` for `entry` on `gen`, with its updates buffered from before the frame leaves. */
  private async openOn(
    entry: SessionEntry,
    gen: number,
    params: {
      sessionId: string;
      since?: HistoryCut;
      create?: boolean;
      messages?: readonly ChatMessage[];
      cwd?: string;
      title?: SeedTitle;
      reopen?: boolean;
      adopt?: boolean;
      settings?: SessionSettings;
    },
  ): Promise<void> {
    this.step(entry, { kind: "open_sent" });
    const peer = this.peer;
    let result: OpenResult;
    try {
      result = (await this.call(peer, Method.Open, params)) as OpenResult;
    } catch (error) {
      if (gen !== this.gen || !this.up) {
        return; // a drop: the next generation opens it again
      }
      this.noteDeleted(entry, error);
      const unknown = error instanceof RpcError && error.code === DomainErrorCode.UnknownSession;
      if (unknown && params.create !== true && entry.everLive && entry.listener?.shared === true) {
        // A session others share, gone after a drop: another client's close for
        // all (or a reap) ended it. Its end, told as the archive's, not a loss to
        // recreate from this copy (R7): `failSession` ends it for the frontend.
        throw new VanishedError();
      }
      // An attach or an adopt that was never live has nothing to recreate: the
      // id is gone (or still the laptop's).
      if (
        unknown &&
        params.create !== true &&
        ((entry.attach === undefined && entry.adopt !== true) || entry.everLive)
      ) {
        await this.recreate(entry, gen);
        return;
      }
      throw error;
    }
    this.applyOpenResult(entry, gen, result);
  }

  /**
   * The attach got further than ever: the bound restarts. A high-water mark, not
   * "any answer": after a drop the open and the first pages are served again, and
   * a daemon or link that repeats them for ever must still hit the bound.
   */
  private noteAttachProgress(entry: SessionEntry, mark: number): void {
    if (mark > entry.attachMark) {
      entry.attachMark = mark;
      entry.attachProgressAt = this.clock.now();
    }
  }

  private applyOpenResult(entry: SessionEntry, gen: number, result: OpenResult): void {
    if (gen !== this.gen || this.sessions.get(entry.id) !== entry) {
      return;
    }
    this.noteAttachProgress(entry, 1);
    entry.unflushedExits = result.unflushedExits ?? 0;
    this.noteSettings(entry, result);
    this.noteAutoAccept(entry, result);
    this.noteCapabilities(entry, result);
    this.step(entry, {
      kind: "open_result",
      created: result.created,
      resync: result.resync,
      epoch: result.epoch,
      now: this.clock.now(),
    });
  }

  /**
   * The open's auto-accept snapshot (`OpenResult.autoAccept`): present ⇔ the
   * daemon SHARES it, so a listener told everything else is told this too — and
   * a snapshot that is absent is never reported (an older daemon: the client
   * keeps its local feed, and the switch is not shared).
   */
  private noteAutoAccept(entry: SessionEntry, result: OpenResult): void {
    if (result.autoAccept === undefined || !this.sharedAutoAccept) {
      return;
    }
    // `guard` (decision-guard D3): read only behind the trust bit (above).
    entry.listener?.autoAcceptSnapshot?.(result.autoAccept, result.guard === true);
  }

  /** The open's switches snapshot (`OpenResult.capabilities`, F5); absent → never reported. */
  private noteCapabilities(entry: SessionEntry, result: OpenResult): void {
    if (result.capabilities !== undefined) {
      entry.capabilities = result.capabilities;
      entry.listener?.capabilitiesSnapshot?.(result.capabilities);
    }
  }

  /**
   * `session/set_capability` (docs/feat/session-capabilities.md): one delta to
   * the session's switches. Every daemon may hold them (a pod included: it only
   * hides what its own model sees). Answers the state after applying; an older
   * daemon is `MethodNotFound`, which the session turns into "not supported".
   */
  setSessionCapability(
    session: RemoteSession,
    kind: "mcp" | "skill" | "tool" | "browser",
    name: string,
    enabled: boolean,
  ): Promise<SetCapabilityResult> {
    // The id this session WILL open under is not the daemon's yet: a frame sent
    // under it is refused `UnknownSession` (docs/feat/caps-before-first-message.md
    // D2b). A session that is not open has nothing to switch: refuse locally.
    if (!session.opened()) {
      return Promise.reject(new Error("the session is not open"));
    }
    const sessionId = session.sessionId;
    if (sessionId === null) {
      return Promise.reject(new Error("the session is not open"));
    }
    return this.setCapabilityOn(sessionId, kind, name, enabled);
  }

  /**
   * `session/set_capability` for an id the caller holds explicitly: the open
   * that applies a session's pre-open switches has not set its `id` yet
   * (docs/feat/caps-before-first-message.md D2b).
   */
  setCapabilityOn(
    sessionId: string,
    kind: "mcp" | "skill" | "tool" | "browser",
    name: string,
    enabled: boolean,
  ): Promise<SetCapabilityResult> {
    return this.call(this.peer, Method.SetCapability, { sessionId, kind, name, enabled }).then(
      (result) => result as SetCapabilityResult,
    );
  }

  /**
   * `browser/status` (docs/feat/browser-inspect.md B5b): the user's Chrome as
   * this session sees it. A read; an older daemon is `MethodNotFound`. Not
   * re-sent after a drop.
   */
  browserStatus(sessionId: string): Promise<BrowserStatusResult> {
    if (!this.up && this.channelFactory) {
      return Promise.reject(new Error("not connected to the daemon"));
    }
    return this.onceAttached(sessionId, () =>
      this.call(this.peer, Method.BrowserStatus, { sessionId }).then(
        (result) => result as BrowserStatusResult,
      ),
    );
  }

  /**
   * The initial auto-accept for the NEXT session this client creates
   * (`OpenParams.autoAccept`): a `/clear` fork, a new session, a hop target —
   * the same places `createSession` runs. Ignored by a daemon on an attach, and
   * by a daemon that does not share it.
   */
  seedAutoAcceptOnCreate(on: AutoAcceptMode): void {
    this.seedAutoAccept = on;
  }

  /** The `autoAccept` an open-creating frame carries, consumed once. */
  private takeSeedAutoAccept(): { readonly autoAccept?: AutoAcceptMode } {
    const on = this.seedAutoAccept;
    this.seedAutoAccept = undefined;
    return on === undefined ? {} : { autoAccept: on };
  }

  /**
   * The MCP/skill switches the NEXT session this client creates starts with
   * (`OpenParams.capabilities`, docs/feat/session-capabilities.md S3b): a
   * `/clear` close-and-replace keeps them (owner Q5). Ignored by a daemon on an
   * attach. A resumed record's own switches take precedence.
   */
  seedCapabilitiesOnCreate(state: SessionCapabilitiesWire): void {
    this.seedCaps = {
      disabledMcp: [...state.disabledMcp],
      disabledSkills: [...state.disabledSkills],
      ...(state.disabledTools !== undefined ? { disabledTools: [...state.disabledTools] } : {}),
    };
  }

  /** The switches an open-creating frame carries, consumed once. */
  private takeSeedCapabilities(): SessionCapabilitiesWire | undefined {
    const state = this.seedCaps;
    this.seedCaps = undefined;
    return state;
  }

  /**
   * What the open of a session this client creates NOW would seed, WITHOUT
   * consuming the one-shot seed (docs/feat/caps-before-first-message.md D3):
   * `capabilities ?? carried`, unioned with the laptop's own tool switches —
   * the same expression `openSession` sends. The preview the panels show before
   * a lazy session opens starts from exactly this, so it cannot disagree with
   * the create about the base.
   */
  peekCreateSeed(capabilities?: SessionCapabilitiesWire): SessionCapabilitiesWire | undefined {
    return withBaseTools(capabilities ?? this.seedCaps, this.baseDisabledTools);
  }

  /**
   * `clientInfo` as it goes on the wire: this laptop's hostname added ONLY when
   * this client shares the session's auto-accept (a trusted daemon — the
   * worker, `connect`, the phone), never to a pod, which has no use for the
   * laptop's name (docs/feat/session-auto-accept.md D7, AGENTS §7). The daemon
   * stamps it into an ask's `askedOn` and an `auto_accept` update's `by`.
   * Display only; failing to read a hostname is not an error.
   */
  private wireClientInfo(info: ClientInfo): ClientInfo {
    if (!this.sharedAutoAccept) {
      return info;
    }
    const host = this.hostName();
    return host === undefined ? info : { ...info, host };
  }

  /**
   * This machine's name, bounded to the wire field's 64 characters; undefined
   * when unknown. Read through the injected `hostLabel` seam (never `os` here:
   * this module is in the phone's bundle — Review round 1, HIGH 2).
   */
  private hostName(): string | undefined {
    try {
      const name = this.hostLabel?.();
      return name === undefined || name === "" ? undefined : name.slice(0, 64);
    } catch {
      return undefined;
    }
  }

  /**
   * `session/set_auto_accept` (docs/feat/session-auto-accept.md D4): the
   * session's auto-accept, for every client of it. Only a client whose TRUST
   * bit is on ever calls this — a pod can neither set nor read it. Answers the
   * daemon's value after applying; an older daemon is `MethodNotFound`, which
   * the caller reports as "not shared".
   */
  setSessionAutoAccept(
    session: RemoteSession,
    mode: AutoAcceptMode,
  ): Promise<{ mode: AutoAcceptMode }> {
    const sessionId = session.sessionId;
    if (sessionId === null || !this.sharedAutoAccept) {
      return Promise.reject(new Error("this client does not share the session's auto-accept"));
    }
    return this.call(this.peer, Method.SetAutoAccept, { sessionId, mode }).then(
      (result) => result as SetAutoAcceptResult,
    );
  }

  /**
   * `session/record_guard` (docs/feat/decision-guard.md R5.1): one verdict this
   * laptop's requester reached, recorded by its own worker. Sent only where the
   * TRUST bit is on (never to a pod); fire-and-forget — a lost audit (an older
   * daemon's `MethodNotFound`, a `serve`'s refusal, a drop) never changes the
   * decision, which was taken before this is sent.
   */
  recordGuardVerdict(session: RemoteSession, entry: GuardVerdictBody): void {
    const sessionId = session.sessionId;
    if (sessionId === null || !this.sharedAutoAccept) return;
    this.call(this.peer, Method.RecordGuard, { sessionId, entry }).catch(() => {});
  }

  /** The daemon's report of this open, to whoever listens. */
  private noteSettings(entry: SessionEntry, result: OpenResult): void {
    if (!result.settings) {
      return;
    }
    entry.settings = result.settings;
    for (const listener of this.settingsListeners) {
      listener({ sessionId: entry.id, report: result.settings });
    }
  }

  /**
   * `error` is the daemon's `SessionDeleted` (by code): tell the frontend, so
   * it drops its own copy. The caller still fails the open — never recreates.
   */
  private noteDeleted(entry: SessionEntry, error: unknown): void {
    if (!(error instanceof RpcError) || error.code !== DomainErrorCode.SessionDeleted) {
      return;
    }
    for (const listener of this.sessionDeletedListeners) {
      listener({ sessionId: entry.id });
    }
  }

  /**
   * The daemon lost the session (a daemon that persists nothing: a new stdio
   * daemon, a pod daemon's close or reap while we were away): recreate it from
   * the newest history this client read. A `serve` daemon never gets here for
   * a session it ended or deleted (`SessionArchived` / `SessionDeleted`). The
   * turn in flight is reported lost, never re-run (the dead daemon may have
   * run its tools). A second device racing the recreate attaches instead.
   */
  private async recreate(entry: SessionEntry, gen: number): Promise<void> {
    if (entry.closing) {
      return; // closed meanwhile: recreating it would leave an orphan daemon-side
    }
    const messages = entry.history;
    const lostTurns = entry.turnEndsApplied - entry.turnEndsInHistory;
    let result: OpenResult;
    try {
      result = (await this.call(this.peer, Method.Open, {
        sessionId: entry.id,
        ...(messages.length > 0 ? { messages, ...this.logBaseOf(entry) } : { create: true }),
        // Our copy of its chosen title: a recreate is never regenerated over a rename.
        ...(entry.title ? { title: entry.title } : {}),
        // Nothing was persisted: the laptop that recreates it decides, with
        // the window this session last applied (a pod switch's), not the start's.
        ...this.settingsFor(entry.id),
        ...this.takeSeedAutoAccept(),
        // The switches it had (docs/feat/session-capabilities.md S3b): a lost
        // worker never turns everything back on.
        ...(entry.capabilities ? { capabilities: entry.capabilities } : {}),
      })) as OpenResult;
    } catch (error) {
      // Deleted between the reconnect and this recreate (another device).
      if (gen === this.gen && this.up) this.noteDeleted(entry, error);
      throw error;
    }
    if (gen !== this.gen || this.sessions.get(entry.id) !== entry) {
      return;
    }
    entry.recreates += 1;
    entry.turnEndsInHistory = entry.turnEndsApplied;
    if (result.created) {
      this.noteSettings(entry, result);
      // Seeded from OUR history: what it lagged is gone (a racing device that
      // recreated it first seeded its own — not ours to report).
      if (lostTurns > 0) {
        for (const listener of this.historyLostListeners) {
          listener({ sessionId: entry.id, turns: lostTurns });
        }
      }
      this.step(entry, { kind: "recreated", epoch: result.epoch, messages, now: this.clock.now() });
      return;
    }
    this.deliver(entry, [{ kind: "turn_lost" }]);
    this.applyOpenResult(entry, gen, result);
  }

  /** Page a snapshot and fold it in (a resync, or the barrier after a compaction). */
  private async resync(entry: SessionEntry, gen: number): Promise<void> {
    let snap: Snap;
    const mark = entry.turnEndsApplied;
    try {
      snap = await this.readSnapshot(entry.id, this.peer);
    } catch (error) {
      this.failSession(entry, gen, error);
      return;
    }
    if (gen !== this.gen || this.sessions.get(entry.id) !== entry) {
      return;
    }
    if (!snap.since) {
      this.failSession(entry, gen, new Error("the daemon's snapshot carries no cut"));
      return;
    }
    this.historyRead(entry, snap.messages, mark);
    // A title change behind the cut is only in the snapshot.
    this.titleRead(entry, snap.title);
    // So is a queue change: the state at the cut, then the buffered updates
    // past it (applied by `step` below, in seq order). Only here — never from
    // `readBack`, whose snapshot lags the live stream (it would go back).
    if (snap.queued) {
      this.queuedChanged(entry, snap.queued);
    }
    // So is the live list of background sub-agents: the state at the cut, then
    // the buffered frames past it (docs/feat/subagent-background-ui.md).
    const snapshotRows = subagentsFromSnapshot(snap.subagents);
    if (snapshotRows) {
      this.subagentsChanged(entry, snapshotRows);
    }
    const snapshotJobs = jobsFromSnapshot(snap.jobs);
    if (snapshotJobs) {
      // The snapshot's list is the daemon's full state: its length IS the count
      // (the daemon caps nothing — H1 — so this is not a capped number).
      this.jobsChanged(entry, snapshotJobs, snap.jobs?.length ?? 0);
    }
    // The scheduled wakes at the cut: the same fold, gated on the SAME trust bit
    // the live frame is (`daemonWakes`): a pod's list is a pod-supplied claim
    // about the laptop's own wake-ups (AGENTS §7).
    const snapshotSchedules = schedulesFromSnapshot(snap.schedules);
    if (snapshotSchedules && this.daemonWakes) {
      this.schedulesChanged(entry, snapshotSchedules, snap.schedules?.length ?? 0);
    }
    // The published apps at the cut, under the same trust bit (AGENTS §7). Absent
    // = not reported, never «none».
    if (snap.apps && this.daemonWakes) {
      this.appsChanged(entry, snap.apps);
    }
    if (snap.previews && this.daemonWakes) {
      this.previewsChanged(entry, snap.previews);
    }
    // A daemon that reports no lease any more (restarted without the desktop
    // tools) clears a banner it showed before.
    if ((snap.desktopLease || entry.desktopLease) && this.daemonWakes) {
      this.desktopLeaseChanged(entry, snap.desktopLease ?? {});
    }
    // The runs at the cut: the same fold, under the SAME trust bit the live frame
    // is (`daemonWakes`) — a pod's list is a pod-supplied claim about the
    // laptop's runs, whose approve steps the laptop would be asked to answer.
    const snapshotWorkflows = workflowsFromSnapshot(snap.workflows);
    if (snapshotWorkflows && this.daemonWakes) {
      this.workflowsChanged(entry, snapshotWorkflows);
    }
    const now = this.clock.now();
    this.step(entry, {
      kind: "snapshot",
      messages: snap.messages,
      ...(snap.times ? { times: snap.times } : {}),
      since: snap.since,
      turn: snap.turn ?? null,
      // The daemon's DURATION on this client's clock, at receipt: no skew.
      ...(snap.turn !== undefined && snap.turnElapsedMs !== undefined
        ? { turnStartedAt: now - snap.turnElapsedMs }
        : {}),
      now,
    });
  }

  /**
   * `{logBase}` for a recreate seeded with `entry.history`, only when that
   * history IS the held log's projection (a display resync may have replaced
   * it): the new daemon's first `base` then links to our head (a reseed, not a
   * fork). Numbering only — it grants nothing.
   */
  private logBaseOf(entry: SessionEntry): { logBase?: LogCursor } {
    const log = entry.log;
    return log !== null && log.messages === entry.history && entry.history.length > 0
      ? { logBase: log.head }
      : {};
  }

  /** `messages` is the daemon's history as of a read issued when `mark` turn ends were applied. */
  private historyRead(entry: SessionEntry, messages: readonly ChatMessage[], mark: number): void {
    entry.history = messages;
    entry.turnEndsInHistory = Math.max(entry.turnEndsInHistory, mark);
  }

  private failSession(entry: SessionEntry, gen: number, error: unknown): void {
    if (gen !== this.gen || !this.up || this.sessions.get(entry.id) !== entry) {
      return; // a drop: the next generation retries
    }
    const reason = error instanceof Error ? error.message : String(error);
    this.onError?.(new Error(`session ${entry.id}: recovery failed: ${reason}`));
    // Ended or deleted while we were away — told by CODE, never by text: the
    // session is gone for this client (nothing to follow, close or answer).
    const ended =
      error instanceof RpcError
        ? error instanceof VanishedError
          ? "gone"
          : error.code === DomainErrorCode.SessionArchived
            ? "closed"
            : error.code === DomainErrorCode.SessionDeleted
              ? "deleted"
              : null
        : null;
    if (ended !== null) {
      this.sessions.delete(entry.id);
      this.runPermissionActions(this.router.sessionClosed(entry.id));
      entry.listener?.ended?.(ended);
    }
    this.step(entry, { kind: "fail", reason: `could not resume the session: ${reason}` });
  }

  private onUpdate(params: SessionUpdateParams): void {
    const entry = this.sessions.get(params.sessionId);
    if (entry) {
      this.step(entry, { kind: "update", params, now: this.clock.now() });
    }
  }

  /** Feed the reducer, deliver its outputs, run its effects. */
  private step(entry: SessionEntry, input: StreamInput): void {
    const result = reduceStream(entry.state, input);
    entry.state = result.state;
    for (const out of result.out) {
      if (out.kind === "failed") {
        entry.failReason = out.reason;
      }
    }
    const live = result.state.phase === "live";
    entry.liveGen = live ? this.gen : -1;
    if (live) {
      entry.everLive = true;
    }
    this.deliver(entry, result.out);
    for (const effect of result.effects) {
      this.runEffect(entry, effect);
    }
    if (live && entry.owesNotice && entry.state.phase === "live") {
      entry.owesNotice = false;
      const recreated = entry.recreates !== entry.noticedRecreates;
      entry.noticedRecreates = entry.recreates;
      entry.listener?.recovered({ recreated });
    }
    this.kick();
  }

  private runEffect(entry: SessionEntry, effect: StreamEffect): void {
    const gen = this.gen;
    if (effect.kind === "fetch_snapshot") {
      void this.resync(entry, gen);
      return;
    }
    // A gap: resync on this same link (the reducer guards the rate).
    entry.owesNotice = true;
    void this.openOn(entry, gen, { sessionId: entry.id }).catch((error: unknown) =>
      this.failSession(entry, gen, error),
    );
  }

  /**
   * Route outputs: permission and job events to their owners first; then every
   * output to the session's listener, so it sees the complete ordered stream.
   */
  private deliver(entry: SessionEntry, outs: readonly StreamOutput[]): void {
    for (const out of outs) {
      if (out.kind === "reset") {
        entry.history = out.messages;
        this.runPermissionActions(this.router.retainOnly(entry.id, out.keepRequests));
        entry.listener?.output(out);
        continue;
      }
      if (out.kind === "error") {
        this.onError?.(out.error);
        entry.listener?.output(out);
        continue;
      }
      if (out.kind !== "update") {
        entry.listener?.output(out);
        continue;
      }
      const update = out.update;
      if (update.type === "turn_end") {
        entry.turnEndsApplied += 1;
      }
      // Permission events are session state, not turn-scoped (a re-attach
      // replays a pending one): the router decides, never the turn handler.
      if (update.type === "permission_request") {
        // Attributed to the turn the stream raised it in; the update's own
        // `turnId` (a background child's spawning turn) wins in the router.
        this.runPermissionActions(this.router.request(entry.id, update, out.turn));
      } else if (update.type === "permission_resolved") {
        this.runPermissionActions(this.router.resolved(entry.id, update.requestId));
      } else if (update.type === "background_exit") {
        // Not turn-scoped: the dedicated listeners fire even when no turn is
        // streaming (`RemoteSession` leaves it to them).
        //
        // GATED HERE (Review 5, fix round 1): the frame is pod-supplied and both
        // strings are unbounded on the wire, yet they land in the transcript's
        // notice and the dock's pill — so they take the SAME gate a job's row and
        // output do (`gateExitText`), because this is the one place that sees them
        // before Ink (§7: never write raw).
        const notice = exitNoticeOf(update);
        if (this.exitListeners.size === 0) {
          // Kept for the first subscriber: one per job, the newest 64.
          if (!this.exitBacklog.some((n) => n.jobId === notice.jobId)) {
            this.exitBacklog.push(notice);
            if (this.exitBacklog.length > EXIT_BACKLOG_MAX) {
              this.exitBacklog.shift();
            }
          }
        }
        for (const listener of this.exitListeners) {
          listener(notice);
        }
        // A sub-agent's exit also tells whoever keeps the session's copy (M5).
        if (update.agent) {
          for (const listener of [...this.agentExitListeners]) {
            listener(entry.id);
          }
        }
      } else if (update.type === "session_title") {
        // Not turn-scoped either: the title listeners fire while idle too.
        this.titleChanged(entry, { text: update.title, source: update.source });
      } else if (update.type === "queued") {
        // Not turn-scoped: the queue listeners fire while idle too.
        this.queuedChanged(entry, { entries: update.entries, returned: update.returned });
      } else if (update.type === "subagents") {
        // Not turn-scoped either: a child runs between turns, and so does its row.
        this.subagentsChanged(entry, boundSubagents(update.agents));
      } else if (update.type === "jobs") {
        // Likewise a job: it starts and exits between turns. The count is the
        // frame's own length, taken BEFORE `boundJobs` cuts it (H1).
        this.jobsChanged(entry, boundJobs(update.jobs), update.jobs.length);
      } else if (update.type === "schedules") {
        // Not turn-scoped (a wake fires between turns), and DROPPED with the
        // trust bit off: only a daemon that starts turns on its own can have a
        // table this client should act on (AGENTS §7, a pod is not trusted).
        if (this.daemonWakes) {
          this.schedulesChanged(entry, boundSchedules(update.schedules), update.schedules.length);
        }
      } else if (update.type === "previews") {
        // Not turn-scoped, and DROPPED without the trust bit: a pod shares no
        // container of the laptop's, and its URL is never one to copy (AGENTS §7).
        if (this.daemonWakes) {
          this.previewsChanged(entry, update.previews);
        }
      } else if (update.type === "desktop_lease") {
        // Dropped without the trust bit: a pod controls no desktop of the
        // laptop's (AGENTS §7).
        if (this.daemonWakes) {
          const { type: _type, ...state } = update;
          this.desktopLeaseChanged(entry, state);
        }
      } else if (update.type === "apps") {
        // Not turn-scoped, and DROPPED without the trust bit: a pod publishes no
        // page of the laptop's (AGENTS §7).
        if (this.daemonWakes) {
          this.appsChanged(entry, update.apps);
        }
      } else if (update.type === "workflows") {
        // Not turn-scoped (a run lives between turns), and DROPPED with the trust
        // bit off: a pod runs no workflow of the laptop's (AGENTS §7).
        if (this.daemonWakes) {
          this.workflowsChanged(entry, boundWorkflows(update.runs));
        }
      } else if (update.type === "subagent_notify") {
        // Not turn-scoped: a child messages the agent while it runs (idle too).
        this.subagentNotified(entry, boundSubagentNotify(update));
      } else if (update.type === "subagent_message") {
        // Not turn-scoped: the USER wrote to a child, and every client shows it.
        this.subagentMessaged(entry, boundSubagentMessage(update));
      } else if (update.type === "session_settings") {
        // Not turn-scoped: another client's sync is told while idle too.
        this.settingsChanged(entry, update.settings, update.id);
      } else if (update.type === "auto_accept") {
        // Not turn-scoped, and DROPPED with the trust bit off (a pod's claim):
        // a client that does not share keeps its own local auto-accept.
        // ONE notification, as an UPDATE with its label
        // (docs/fix/auto-accept-news-device.md): applying it as a snapshot too
        // would hide the label and tell a surface "nobody pressed anything".
        if (this.sharedAutoAccept) {
          entry.listener?.autoAcceptChanged?.(update.mode, update.by);
        }
      } else if (update.type === "capabilities") {
        // Not turn-scoped: a toggle lands idle or mid-turn, from any client.
        entry.capabilities = update.capabilities;
        entry.listener?.capabilitiesChanged?.(update.capabilities, update.by);
      }
      // Closed daemon-side (by any client): nothing left to close at exit,
      // nothing left to answer.
      if (update.type === "session_closed") {
        entry.closedSeen = true;
        if (this.sessions.get(entry.id) === entry) {
          this.sessions.delete(entry.id);
        }
        this.runPermissionActions(this.router.sessionClosed(entry.id));
      }
      entry.listener?.output(out);
    }
  }

  /** Re-check every waiter; drop the settled ones. */
  private kick(): void {
    for (const check of [...this.waiters]) {
      if (check()) {
        this.waiters.delete(check);
      }
    }
  }

  /**
   * One session-scoped READ, sent once its session is live on the current link:
   * a re-dial reports `up` BEFORE it re-attaches, so a frame sent from there
   * would reach the new connection before `session/open` and be refused
   * `UnknownSession`. No id, an id this client never registered, or no factory:
   * sent at once. `send` must read `this.peer` itself (after the wait). Never
   * re-sent: a read cut after the send rejects, and the caller asks again.
   */
  private onceAttached<T>(sessionId: string | undefined, send: () => Promise<T>): Promise<T> {
    const entry =
      this.channelFactory && sessionId !== undefined ? this.sessions.get(sessionId) : undefined;
    return entry ? this.whenLive(entry).then(send) : send();
  }

  /** Resolve with the generation once `entry` is live on the current link; reject when it never will be. */
  private whenLive(entry: SessionEntry): Promise<number> {
    return new Promise((resolve, reject) => {
      const check = (): boolean => {
        if (this.stopError) {
          reject(this.stopError);
          return true;
        }
        if (
          this.sessions.get(entry.id) !== entry ||
          entry.closing ||
          entry.state.phase === "closed"
        ) {
          reject(new RpcError(DomainErrorCode.UnknownSession, "the session was closed"));
          return true;
        }
        if (entry.state.phase === "failed") {
          reject(new Error(notResumed(entry)));
          return true;
        }
        if (this.up && entry.state.phase === "live" && entry.liveGen === this.gen) {
          resolve(this.gen);
          return true;
        }
        return false;
      };
      if (!check()) {
        this.waiters.add(check);
      }
    });
  }

  /**
   * A session command. Without a factory: straight to the peer (a drop
   * rejects, as before). With one: wait until the session is live on the
   * current link; on a drop, `keyed` commands are re-sent (the daemon dedupes
   * by key) unless the session was recreated since they were first SENT (the
   * dead daemon may have acted on them), `once` commands reject. A command
   * never written to a channel before a recreate goes to the new session: no
   * daemon has seen it.
   */
  private async sessionCall(
    sessionId: string,
    method: string,
    params: unknown,
    policy: "keyed" | "once",
    onSent?: () => void,
  ): Promise<unknown> {
    const entry = this.sessions.get(sessionId);
    if (entry?.state.phase === "failed") {
      // Its stream is no longer applied: a turn sent now would never end.
      throw new Error(notResumed(entry));
    }
    if (!this.channelFactory || !entry) {
      onSent?.();
      return this.call(this.peer, method, params);
    }
    /** `entry.recreates` when the command was first written (null: not yet). */
    let sentIn: number | null = null;
    for (;;) {
      const gen = await this.whenLive(entry);
      if (sentIn !== null && entry.recreates !== sentIn) {
        throw new SessionLostError();
      }
      if (sentIn === null) {
        sentIn = entry.recreates;
        onSent?.();
      }
      try {
        return await this.call(this.peer, method, params);
      } catch (error) {
        if (gen === this.gen && this.up) {
          throw error; // the daemon's own answer
        }
        if (policy === "once") {
          throw new RpcError(JsonRpcErrorCode.InternalError, DROPPED_NOT_RETRIED);
        }
      }
    }
  }

  private async readSnapshot(sessionId: string, peer: RpcPeer): Promise<Snap> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.readSnapshotPages(sessionId, peer);
      } catch (error) {
        const stale = error instanceof RpcError && error.code === DomainErrorCode.StaleCursor;
        if (!stale || attempt >= SNAPSHOT_ATTEMPTS) {
          throw error;
        }
      }
    }
  }

  private async readSnapshotPages(sessionId: string, peer: RpcPeer): Promise<Snap> {
    const pages: (readonly ChatMessage[])[] = [];
    /** Per page, its `times` — or null once one page's array is unusable. */
    const times: (readonly number[])[] = [];
    let aligned = true;
    let first: SnapshotResult | undefined;
    let cursor: string | undefined;
    do {
      if (pages.length >= SNAPSHOT_MAX_PAGES) {
        throw new RpcError(JsonRpcErrorCode.InternalError, "snapshot: too many pages");
      }
      const previous = cursor;
      const result = (await this.call(peer, Method.Snapshot, {
        sessionId,
        limit: SNAPSHOT_PAGE,
        ...(cursor !== undefined ? { cursor } : {}),
      })) as SnapshotResult;
      first ??= result;
      cursor = result.cursor;
      // Every page that points further back must make progress.
      if (cursor !== undefined && (result.messages.length === 0 || cursor === previous)) {
        throw new RpcError(JsonRpcErrorCode.InternalError, "snapshot: cursor made no progress");
      }
      pages.push(result.messages as readonly ChatMessage[]);
      // Pair by index or not at all: a page without `times` (an older daemon, a
      // restored message) or of another length (a bug, a hostile pod) kills the
      // whole array.
      if (aligned && result.times?.length === result.messages.length) {
        times.push(result.times);
      } else {
        aligned = false;
      }
      const entry = this.sessions.get(sessionId);
      if (entry) {
        this.noteAttachProgress(entry, 1 + pages.length);
      }
    } while (cursor !== undefined);
    return {
      messages: pages.reverse().flat(),
      // The same reversal, so a joined array keeps the messages' order.
      ...(aligned && times.length === pages.length ? { times: times.reverse().flat() } : {}),
      ...(first?.since ? { since: first.since } : {}),
      ...(first?.turn ? { turn: first.turn.turnId } : {}),
      ...(first?.turn?.elapsedMs !== undefined ? { turnElapsedMs: first.turn.elapsedMs } : {}),
      ...(first?.title ? { title: first.title } : {}),
      ...(first?.queued ? { queued: first.queued } : {}),
      ...(first?.subagents ? { subagents: first.subagents } : {}),
      ...(first?.jobs ? { jobs: first.jobs } : {}),
      ...(first?.schedules ? { schedules: first.schedules } : {}),
      ...(first?.apps ? { apps: first.apps } : {}),
      ...(first?.previews ? { previews: first.previews } : {}),
      ...(first?.desktopLease ? { desktopLease: first.desktopLease } : {}),
      ...(first?.workflows ? { workflows: first.workflows } : {}),
    };
  }

  /**
   * Serve `model/countTokens` (docs/feat/tui-target-badge.md): the LOCAL
   * provider counts the pod's request without generating. The answer is one
   * number — omitted when this provider cannot count or the count failed (the
   * daemon then estimates); the error itself never crosses to the pod.
   */
  private async onModelCountTokens(
    params: ModelCountTokensParams,
    signal?: AbortSignal,
  ): Promise<ModelCountTokensResult> {
    const model = this.servingModel(
      Method.ModelCountTokens,
      undefined,
      undefined,
      params.sessionId,
    );
    // The same 2 s cap as the daemon's own count (`countTokensBounded`): a hung
    // endpoint never holds the pod's request, nor `servingCall`, nor a quit.
    const tokens = await countTokensBounded(
      model,
      this.laptopRequest(params.request as unknown as ChatRequest),
      signal,
    );
    return tokens === undefined ? {} : { tokens };
  }

  /**
   * Serve a `model/stream` request from the daemon (the pod reverse-tunnel),
   * batch cut: run the LOCAL model and return the whole turn's events in one
   * response. Kept so an old daemon (which only knows `model/stream`) works
   * against a new laptop.
   */
  private async onModelStream(
    params: ModelStreamParams,
    signal?: AbortSignal,
  ): Promise<ModelStreamResult> {
    // A named call has the main model's exposure: no laptop-side limit and the
    // request as sent (owner Q1 (c), docs/feat/models-map-pod.md F7).
    const model = this.servingModel(
      Method.ModelStream,
      params.purpose,
      params.model,
      params.sessionId,
    );
    const events: WireStreamEvent[] = [];
    try {
      // The link's signal too: a dead pod must leave the local line (S3-B).
      for await (const event of model.stream({
        ...this.laptopRequest(params.request as unknown as ChatRequest, params.purpose),
        ...(signal ? { signal } : {}),
      })) {
        events.push(event as WireStreamEvent);
      }
    } catch (error) {
      throw this.connectionLost(error) ?? error;
    }
    return { events };
  }

  /**
   * A refusal of a name the pod asked for. The first one per name reaches
   * `onError` (the laptop's log): a hostile pod's attempts leave a trace here,
   * where it cannot erase them. The name is safe to echo: the schema shaped it.
   */
  private refusedName(name: string, text: string): RpcError {
    if (!this.refusalsLogged.has(name) && this.refusalsLogged.size < MAX_REFUSED_NAMES_LOGGED) {
      this.refusalsLogged.add(name);
      this.onError?.(new ModelNameRefusedError(text));
    }
    return new RpcError(JsonRpcErrorCode.InvalidRequest, text);
  }

  /**
   * A lost connection to the LOCAL model (`ModelConnectionError`, providers'
   * retry layer) as an `RpcError` the pod may see: a text built here from its
   * code and phase only, never its message (that one can carry the endpoint).
   * The full error still goes to `onError`. So the run's turn ends naming its
   * cause, not "internal error" (docs/fix/detach-live.md round 10). `null`:
   * any other error, left to the peer's opaque default.
   */
  private connectionLost(error: unknown): RpcError | null {
    const e = error as {
      name?: unknown;
      code?: unknown;
      phase?: unknown;
      status?: unknown;
    } | null;
    if (error instanceof Error && e?.name === "ModelRequestError") {
      return this.modelRequestFailed(error, e.status);
    }
    if (
      !(error instanceof Error) ||
      (e?.name !== "ModelConnectionError" && e?.name !== "ModelUnreachableError") ||
      typeof e.code !== "string" ||
      !/^E[A-Z]{2,15}$/.test(e.code)
    ) {
      return null;
    }
    this.onError?.(error);
    // `ModelUnreachableError`: the connect timeout (docs/fix/model-connect-timeout.md);
    // its message names the endpoint, so the pod gets this text instead.
    const what =
      e.name === "ModelUnreachableError"
        ? "model unreachable: the model endpoint did not answer"
        : e.phase === "mid-stream"
          ? "model connection lost mid-stream"
          : e.code === "ECONNREFUSED"
            ? "could not connect to the model endpoint"
            : "model connection lost";
    const text = `${what} (${e.code})`;
    if (e.name === "ModelUnreachableError") {
      // Kept ON THE LAPTOP only: `laptopText` swaps it back in when the turn's
      // error is shown here, so a pod run reads like a local run.
      this.laptopTexts.set(text, error.message);
    }
    return new RpcError(JsonRpcErrorCode.InternalError, text);
  }

  /**
   * An HTTP error answered by the LOCAL model (`ModelRequestError`) as an
   * `RpcError` the pod may see (docs/fix/detached-model-error-reason.md). The
   * text is built from the integer status and OUR OWN reason table only, never
   * from the error's message (it can carry the endpoint or a key; AGENTS §7).
   * The full error still goes to `onError`.
   */
  private modelRequestFailed(error: Error, status: unknown): RpcError {
    this.onError?.(error);
    let text = "the model endpoint reported an error";
    if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599) {
      const reason = MODEL_STATUS_REASON[status];
      text = `the model endpoint answered ${status}${reason ? ` (${reason})` : ""}`;
    }
    return new RpcError(JsonRpcErrorCode.InternalError, text);
  }

  /**
   * The text of a turn error as the laptop shows it: the pod-safe model-error
   * text (`connectionLost`) swapped for the full laptop-side message, which
   * names the endpoint. Display only; nothing of it is ever sent to the pod.
   */
  laptopText(message: string): string {
    let out = message;
    for (const [safe, full] of this.laptopTexts) {
      out = out.replaceAll(safe, full);
    }
    return out;
  }

  /**
   * The LOCAL model that serves a tunnelled call. A turn → the main one; a
   * title (`purpose: "title"`) → `titleModelProvider`, refused when this
   * laptop's `model.autoTitle` is off. A name → that entry, ONLY if this laptop
   * published it (`namedModels`, from its own config): this is the gate on what
   * a pod can reach; whatever the pod daemon checks first is UX (AGENTS §7).
   * The laptop decides, never the pod.
   *
   * `sessionId` is the session whose turn it is (the pod daemon stamps it, D2):
   * a committed switch on that session is served ahead of the run's own model.
   */
  private servingModel(
    method: string,
    purpose: ModelPurpose | undefined,
    name?: string,
    sessionId?: string,
  ): ModelProvider {
    if (!this.modelProvider) {
      throw new RpcError(JsonRpcErrorCode.MethodNotFound, `no local model to serve ${method}`);
    }
    if (name !== undefined) {
      if (purpose !== undefined) {
        throw new RpcError(JsonRpcErrorCode.InvalidRequest, "a title call names no model");
      }
      const served = this.namedModels?.resolve(name);
      if (served === "unavailable") {
        throw this.refusedName(
          name,
          `model "${name}" is unavailable on this laptop: its key command did not succeed here`,
        );
      }
      if (served === undefined) {
        throw this.refusedName(name, `model "${name}" is not published by this laptop`);
      }
      return served;
    }
    if (purpose !== "title") {
      // The session's OWN laptop-held switch (a committed pick), never a pod-supplied name.
      return this.podModels?.provider(sessionId) ?? this.modelProvider;
    }
    if (!this.titleModelProvider) {
      throw new RpcError(
        JsonRpcErrorCode.InvalidRequest,
        "titles are off on this laptop (model.autoTitle is false)",
      );
    }
    return this.titleModelProvider;
  }

  /**
   * Serve a `model/streamChunked` request (the streaming cut): run the LOCAL
   * model and forward its events to the daemon as `$/progress` notifications
   * tied to the request id, coalesced into batches, then reply with only a
   * frame count. The events cross as `$/progress` (NOT re-sent in the result), so
   * the daemon can yield them as they are produced.
   *
   * Ordering is the load-bearing guarantee: every `$/progress` for this request
   * is sent **before** the result frame (the coalescer flushes synchronously on
   * end/error), and the channel is ordered, so the daemon's peer routes all
   * chunks before it resolves the result. The count check then proves
   * completeness.
   */
  private async onModelStreamChunked(
    peer: RpcPeer,
    params: ModelStreamChunkedParams,
    context: RequestContext,
  ): Promise<ModelStreamChunkedResult> {
    const model = this.servingModel(
      Method.ModelStreamChunked,
      params.purpose,
      params.model,
      params.sessionId,
    );
    const signal = context.signal;
    const id = String(context.id);
    // Coalesce into batches (see MODEL_STREAM_COALESCE_MS): one frame per
    // window at most, a quiet stream's next event at once, a size cap per
    // batch. `seq` counts FRAMES. The final flush is synchronous, before the
    // result/error frame, so no event is ever delayed past it.
    let batch: WireStreamEvent[] = [];
    let batchChars = 2; // "[]"
    let seq = 0;
    let window: ReturnType<typeof setTimeout> | undefined;
    const sendBatch = (): void => {
      if (batch.length === 0) {
        return;
      }
      peer.notify(Notification.Progress, { id, seq, value: batch });
      seq += 1;
      batch = [];
      batchChars = 2;
    };
    const onWindowEnd = (): void => {
      window = undefined;
      if (batch.length > 0) {
        sendBatch();
        window = setTimeout(onWindowEnd, MODEL_STREAM_COALESCE_MS);
      }
    };
    const push = (event: WireStreamEvent): void => {
      const size = JSON.stringify(event).length + 1; // + the separating comma
      if (batch.length > 0 && batchChars + size > MODEL_STREAM_BATCH_MAX_CHARS) {
        sendBatch(); // close the batch before it would exceed the cap
      }
      batch.push(event);
      batchChars += size;
      if (window === undefined) {
        // Leading edge: the stream was quiet, so send now and open a window.
        sendBatch();
        window = setTimeout(onWindowEnd, MODEL_STREAM_COALESCE_MS);
      } else if (batchChars >= MODEL_STREAM_BATCH_MAX_CHARS) {
        sendBatch(); // an oversize event travels alone, without waiting
      }
    };
    const flush = (): void => {
      if (window) {
        clearTimeout(window);
        window = undefined;
      }
      sendBatch();
    };
    try {
      for await (const event of model.stream({
        ...this.laptopRequest(params.request as unknown as ChatRequest, params.purpose),
        ...(signal ? { signal } : {}),
      })) {
        const wire = event as WireStreamEvent;
        push(wire);
      }
    } catch (error) {
      // Flush whatever was produced before the failure so the daemon sees the
      // partial stream, then surface the error (the daemon drains, then throws).
      flush();
      if (
        signal.aborted ||
        (error && typeof error === "object" && (error as { name?: string }).name === "cancelled")
      ) {
        throw new RpcError(JsonRpcErrorCode.InternalError, "model stream cancelled");
      }
      // Rethrow as-is (NOT an RpcError): the peer reports it to `onError` on
      // the laptop and answers the pod with an opaque "internal error", like
      // `model/stream`. A provider message can carry the endpoint or key
      // material, and the pod is not trusted (AGENTS §7). Except a lost model
      // connection or an HTTP error: a text built from code/status only
      // (`connectionLost`).
      throw this.connectionLost(error) ?? error;
    }
    // Flush the tail synchronously so the last events precede the result frame.
    flush();
    return { chunks: seq };
  }

  /**
   * Write one permission answer: the keyed `session/resolve_permission` the
   * sheet and a notification's action BOTH send (one wire shape, one place).
   */
  private sendAnswer(send: PermissionSendAction): Promise<unknown> {
    return this.sessionCall(
      send.sessionId,
      Method.ResolvePermission,
      {
        sessionId: send.sessionId,
        requestId: send.requestId,
        optionId: send.optionId,
        ...(send.message !== undefined ? { message: send.message } : {}),
        ...(send.value !== undefined ? { value: send.value } : {}),
      },
      "keyed",
    );
  }

  /**
   * Execute the router's decisions: a prompt goes to the broker with an abort
   * handle (its answer comes back to the router), an abort withdraws it, a
   * send answers the daemon. A losing answer (`PermissionNotPending`) is
   * expected and silent — the winner arrives as `permission_resolved`.
   *
   * A person's reply (docs/feat/permission-reply.md) is never lost silently:
   * an answer carrying one that is not sent (withdrawn meanwhile, a request
   * that offered no reply) or not delivered (lost to another answer, the
   * session lost, a failure) calls the answer's `onAnswerLost` once, so the
   * frontend hands the words back. `onLost`: that callback, for the `send`.
   */
  private runPermissionActions(
    actions: readonly RouterAction[],
    onLost?: (cause: AnswerLostCause) => void,
  ): void {
    for (const action of actions) {
      const { sessionId, requestId } = action;
      const key = `${sessionId}\u0000${requestId}`;
      if (action.kind === "prompt") {
        const controller = new AbortController();
        this.prompts.set(key, controller);
        const answered = (response: Parameters<PermissionRouter["answered"]>[2]): void => {
          if (this.prompts.get(key) === controller) {
            this.prompts.delete(key);
          }
          const next = this.router.answered(sessionId, requestId, response);
          const lost = response.onAnswerLost;
          // Words ride the reply option, a refusal (a question's answer too:
          // docs/feat/generic-ask-questions.md OD2).
          const replied =
            !response.allowed &&
            response.message !== undefined &&
            normalizePermissionReply(response.message, Number.POSITIVE_INFINITY) !== null;
          const sent = next.some(
            (a) => a.kind === "send" && a.requestId === requestId && a.message !== undefined,
          );
          if (replied && !sent) {
            const unreplyable = next.some(
              (a) => a.kind === "unreplyable" && a.requestId === requestId,
            );
            lost?.(unreplyable ? "unreplyable" : "settled");
          }
          this.runPermissionActions(next, replied && sent ? lost : undefined);
        };
        this.permissions
          .request(action.request, {
            signal: controller.signal,
            // Which session asked: one broker, many sessions (acp-adapter-daemon F2).
            sessionId: action.sessionId,
            ...(action.turnId !== undefined ? { turnId: action.turnId } : {}),
            // The row the phone draws as `waiting for you` (mobile-tool-group-live D5).
            ...(action.toolCallId !== undefined ? { toolCallId: action.toolCallId } : {}),
            ...(action.agent !== undefined ? { agent: action.agent } : {}),
            ...(action.workflow !== undefined ? { workflow: action.workflow } : {}),
            ...(action.requestId !== undefined ? { requestId: action.requestId } : {}),
            // What the surface draws (generic-ask-phone OD1): display only.
            ask: action.ask,
            // A trusted daemon's only: a pod's marker pulls nothing (AGENTS §7).
            ...(action.preview !== undefined && this.daemonWakes
              ? { preview: action.preview }
              : {}),
          })
          .then(answered, (error: unknown) => {
            this.onError?.(error instanceof Error ? error : new Error(String(error)));
            answered(DISMISSED);
          });
      } else if (action.kind === "unoffered") {
        this.onError?.(
          new Error(
            `permission answer "${action.optionId}" was not offered by the daemon for request ${requestId}: not sent`,
          ),
        );
      } else if (action.kind === "unreplyable") {
        this.onError?.(
          new Error(
            `permission request ${requestId} does not take a reply (an older daemon): your reply was not sent`,
          ),
        );
      } else if (action.kind === "abort") {
        this.prompts.get(key)?.abort();
        this.prompts.delete(key);
      } else {
        // Keyed by `requestId`: an answer given while the link is down waits for
        // the session to be live again. A request answered elsewhere, or gone
        // with a recreated session, is not an error. The daemon takes a re-send
        // of the answer that already settled it (after a drop) as a success.
        const lost = action.message !== undefined ? onLost : undefined;
        this.sendAnswer(action)
          .then(() => undefined)
          .catch((error: unknown) => {
            // The decision stays silent; only the person's words come back.
            lost?.(answerLostCause(error));
            if (
              (error instanceof RpcError && error.code === DomainErrorCode.PermissionNotPending) ||
              error instanceof SessionLostError
            ) {
              return;
            }
            // Not delivered: a later replay must offer the request again.
            this.router.answerFailed(sessionId, requestId);
            this.onError?.(error instanceof Error ? error : new Error(String(error)));
          });
      }
    }
  }
}

/**
 * `caps` with the laptop's tool switches added (docs/feat/tool-toggles.md D5):
 * a union, sorted — never a removal. No base → `caps` as it is.
 */
function withBaseTools(
  caps: SessionCapabilitiesWire | undefined,
  base: readonly string[],
): SessionCapabilitiesWire | undefined {
  if (base.length === 0) {
    return caps;
  }
  return {
    disabledMcp: [...(caps?.disabledMcp ?? [])],
    disabledSkills: [...(caps?.disabledSkills ?? [])],
    disabledTools: [...new Set([...(caps?.disabledTools ?? []), ...base])].sort(),
  };
}
