/**
 * A remote conversation that presents the *same* interface as the local agent
 * `Session`: `send(text, signal)` yields `AgentEvent`s — plus, after a
 * reconnect that had to resync, a `history_reset` (replace what is shown) and
 * a `user_message` (the turn's prompt, re-delivered after the reset). The Ink
 * App folds them, so a connected TUI renders a remote session identically to a
 * local one. The remote session id is created lazily on the first `send`;
 * `close` ends it daemon-side (a session outlives the connection that opened
 * it). It is its session's stream listener: `RemoteClient` hands it the
 * ordered outputs of the pure reducer.
 */
import type {
  AttachmentRef,
  AutoAcceptMode,
  ChatMessage,
  GuardRequest,
  ScheduledRef,
} from "@tentacle/core";
import {
  type AppRecord,
  type AppRepublishResult,
  type AppRow,
  type AppSyncResult,
  type AppUnpublishResult,
  type ArtifactListResult,
  type ArtifactMeta,
  type BrowserStatusResult,
  type CompactResult,
  type DesktopLeaseExtendResult,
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
  type DocumentContent,
  DomainErrorCode,
  type GuardVerdictBody,
  type JobOutputResult,
  type JobRow,
  JsonRpcErrorCode,
  type MessageAttachmentBlocks,
  type ModelsResult,
  type PreviewRow,
  type PreviewStopResult,
  type ProfilesResult,
  type QueueState,
  type ScheduleDeleteResult,
  type ScheduleRow,
  type ScheduledJobWire,
  type SeedTitle,
  type SendNowMessage,
  type SendNowTarget,
  type SessionCapabilitiesWire,
  type SessionContextResult,
  type SessionSettings,
  type SessionSettingsReport,
  type SessionSkillsResult,
  type SessionToolsResult,
  type SessionUpdate,
  type SetModelResult,
  type SetProfileResult,
  type SubagentRow,
  type TurnEnd,
  type UpdateSettingsResult,
  type VoiceTurn,
  type WorkflowApproveResult,
  type WorkflowCatalogueResult,
  type WorkflowDeleteResult,
  type WorkflowResult,
  type WorkflowRow,
  type WorkflowSaveResult,
  type WorkflowSourceResult,
  type WorkflowStepResult,
  isWakeTurnId,
} from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";
import { APPS_UNTRUSTED_DAEMON } from "./apps.ts";
import {
  type AutoAcceptHandle,
  type AutoAcceptLink,
  createAutoAcceptHandle,
} from "./auto-accept-link.ts";
import type { DocumentsInput } from "./document-input.ts";
import { type ReturnedRow, handBack, restoredByRefusal, stayingRows } from "./hand-back.ts";
import type { ImageInput } from "./image-input.ts";
import { turnRecovery } from "./link-machine.ts";
import {
  type SessionEvent,
  exitNoticeOf,
  stopReasonFromProtocol,
  updateToEvent,
} from "./mapping.ts";
import {
  type CapabilityFlip,
  type SwitchFailure,
  SwitchesNotAppliedError,
  flipKey,
  flipRefusal,
  noteFlip,
  previewBase,
  previewCapabilities,
  vanishedSkills,
} from "./pending-capabilities.ts";
import { PREVIEWS_UNTRUSTED_DAEMON } from "./previews.ts";
import { AsyncQueue } from "./queue.ts";
import {
  type ArtifactReadOptions,
  type BackgroundExitNotice,
  DocumentsUnavailableError,
  ImagesUnavailableError,
  type ModelPick,
  type PreviewLinkOutcome,
  type ReadBack,
  type RemoteClient,
  type SessionDesktopLeaseNotice,
  type SessionStreamListener,
  type SessionTitleNotice,
  type UnqueueOutcome,
  type UploadOptions,
} from "./remote-client.ts";
import { SCHEDULE_UNTRUSTED_DAEMON, firedScheduleRef } from "./schedules.ts";
import type { StreamOutput } from "./session-reducer.ts";
import type { SubagentNotify } from "./subagents.ts";
import {
  WORKFLOW_UNTRUSTED_DAEMON,
  type WorkflowAction,
  type WorkflowSaveRequest,
} from "./workflows.ts";

/**
 * Neither a daemon that owns its config nor a container session with a
 * laptop-held switch (docs/fix/model-switch-in-pod.md D6): no such client exists
 * today — every pod client serves a laptop model — but the refusal must not be a
 * crash. The TUI's own generic wording.
 */
const SWITCHING_UNAVAILABLE = "switching isn't available on this runtime";

/**
 * A turn the DAEMON said failed: `turn_end{stopReason:"error", error:{…}}`
 * (`end()` below is its ONLY producer).
 *
 * Its own class because it is the one failure a stream STATES as a fault, and a
 * consumer has to tell it from every other throw its iterator can make — a cut
 * link, a session lost or closed elsewhere, a cancelled send-now, all of them
 * plain `RpcError`s (docs/fix/mobile-turn-error.md). Those keep saying «the
 * stream was lost»; this one shows the model's own error. `code` and `message`
 * are the turn's, exactly as the base class carried them, so every existing
 * `RpcError` consumer (the TUI included) sees no change.
 */
export class TurnFailedError extends RpcError {
  constructor(code: number, message: string) {
    super(code, message);
    this.name = "TurnFailedError";
  }
}

/**
 * The turn-end codes the DAEMON minted for a turn IT cut short, so they are NO
 * model failure and keep the plain `RpcError` (`end()` below): today the cached
 * end of a turn a `serve` restart interrupted (`RESTART_TURN_END`,
 * `persisted-session.ts:429`, code `DaemonRestarted`) — its turn was not cut by
 * the model, and a phone folding it as «the model returned an error» would blame
 * the wrong thing for a daemon that restarted (review round 1, finding 1).
 */
const DAEMON_CUT_CODES: ReadonlySet<number> = new Set([DomainErrorCode.DaemonRestarted]);

/** Job ends kept for a first `watch` subscriber (the newest). */
const UNWATCHED_JOB_ENDS_MAX = 64;

/** The person's requests a session remembers for the guard (the turns it may guard). */
const PERSON_REQUESTS_MAX = 16;

/** Own turns remembered by `ownsTurn` after they end (the oldest fall off). */
const MINTED_TURNS_MAX = 256;

/**
 * The switches pressed before a lazy session's open (docs/feat/caps-before-first-message.md
 * D2): the flips in order, each with the promise its press is waiting on, so
 * every press settles with the daemon's own answer (or its refusal).
 */
interface PreOpenFlips {
  flips: readonly CapabilityFlip[];
  readonly waiting: Map<string, PendingFlipWait>;
}

interface PendingFlipWait {
  readonly flip: CapabilityFlip;
  resolve(): void;
  reject(error: unknown): void;
}

/** An own turn's re-delivery needs the bubble when there ARE refs (`""` + refs is a prompt). */
const hasRefs = (refs: readonly AttachmentRef[] | undefined): refs is readonly AttachmentRef[] =>
  refs !== undefined && refs.length > 0;

/** The turn this session is streaming. */
interface ActiveTurn {
  readonly turnId: string;
  readonly prompt: string;
  /** The user's `/name` activation, re-sent with the prompt. */
  readonly skill?: string;
  /**
   * The image refs this prompt names (docs/feat/attachments-prompt.md D5).
   * Stored on the TURN, not passed to `sendPrompt` once, so every keyed re-send
   * after a drop carries the same refs under the same `turnId`: a retried turn
   * whose images vanished would be a different turn.
   */
  readonly attachments?: readonly AttachmentRef[];
  /**
   * The attached PDFs this prompt names (docs/feat/pdf-read.md D6): a
   * `document{ref}` after an upload, or `document{text}` this laptop extracted
   * for a pod. Stored on the TURN for the same reason as `attachments`: every
   * keyed re-send after a drop carries the same documents under the same
   * `turnId`.
   */
  readonly documents?: readonly DocumentContent[];
  /**
   * This turn came from voice mode (docs/feat/voice-conversation.md §4, C3).
   * Stored on the TURN for the same reason as `attachments`: every keyed
   * re-send after a drop carries it under the same `turnId`. Never on a foreign
   * turn — a turn this session did not send has no profile here.
   */
  readonly voice?: VoiceTurn;
  readonly queue: AsyncQueue<SessionEvent>;
  /** Tool names by call id (a `tool_call_update` omits it). */
  readonly toolNames: Map<string, string>;
  /** Calls the last reset already showed: their replayed `tool_call` is not shown again. */
  shownTools: Set<string>;
  /** A reset replaced the screen during this turn. */
  reset: boolean;
  ended: boolean;
  /** The daemon acknowledged `prompt{turnId}`. */
  acked: boolean;
  /**
   * The caller's `send` `opts.onAccepted`: called once, at the first ack
   * (the daemon holds the turn's key), then cleared — a re-sent prompt's
   * second ack does not call it again. Never called on a refusal.
   */
  onAccepted?: (() => void) | undefined;
  /** `prompt{turnId}` was written to a channel: a daemon may have run it. */
  sent: boolean;
  /** The user cancelled; re-sent on the prompt's ack (a cancel can beat the prompt, or be lost). */
  abortWanted: boolean;
  /** Set for a turn started by `session/send_now` (its request is re-sent instead of `prompt`). */
  readonly sendNow?: {
    readonly interrupt: SendNowTarget;
    readonly messages: readonly SendNowMessage[];
  };
  /**
   * A send-now turn's `turn_start` was seen (or a reset showed it running).
   * Only the fallback when its end carries no `delivered` (an older daemon).
   */
  started: boolean;
  /**
   * A turn this session did not start (another device's, or one already
   * running when it attached): never sent, never acked, never re-sent.
   */
  readonly foreign?: true;
}

/**
 * What the session does that no call of this client started
 * (docs/feat/tui-foreign-turns.md B6). One listener (`watch`).
 */
export type SessionActivity =
  /** A turn this session did not start (or one already running when it attached). */
  | {
      readonly kind: "turn";
      readonly turnId: string;
      readonly events: AsyncIterable<SessionEvent>;
      /**
       * When it started, by THIS client's clock: only for a turn already
       * running at a reset the daemon knows the age of (an attach mid-turn).
       * Absent: count from now (docs/fix/detach-open-items.md slice B).
       */
      readonly startedAt?: number;
      /**
       * Seen only from the MIDDLE: it was already running when this client
       * learned of it (an attach, a reset that names it). Absent: announced by
       * its own `turn_start`, so every event of it was seen. A rate measured
       * from the events seen is exact only in the second case (`startedAt` is
       * not enough: the reset path names no start).
       */
      readonly joined?: true;
      /** Stop it (`session/cancel{turnId}`): whoever started it. */
      cancel(): void;
    }
  /**
   * The daemon's history replaced what is shown while no turn runs (eager
   * open, a resync, a compaction). `reason`: the barrier that caused it — a
   * compaction, or a context reset whose turn this client no longer tracks
   * (both keep what is shown) — null for any other history (it replaces it).
   */
  | {
      readonly kind: "history";
      readonly messages: readonly ChatMessage[];
      /**
       * Each message's arrival time, index-aligned with `messages`
       * (docs/fix/mobile-open-at-end.md, slice B). Absent when the daemon does not
       * report it, or when a page of the snapshot was unusable — a frontend then
       * shows no times at all, never a mispaired one. Display-only: nothing is
       * persisted from it (§7).
       */
      readonly times?: readonly number[];
      readonly reason: "compact" | "context_reset" | "clear" | null;
      /**
       * This history follows a turn in flight that the daemon lost (a recreate
       * after a daemon loss): the frontend says the turn was interrupted, since
       * the replace wipes the failed turn's row (docs/fix/silent-turn-end.md).
       */
      readonly lostTurn?: true;
    }
  /**
   * A background job or sub-agent ended (not turn-scoped), pod strings gated.
   * A frontend that already draws exits from the job listeners ignores it.
   */
  | { readonly kind: "job_end"; readonly exit: BackgroundExitNotice }
  /** The session ended daemon-side (another device's close / delete, the reaper). */
  | { readonly kind: "closed"; readonly reason: EndReason };

/**
 * How a session ended for this client: a close seen live, a delete, or `gone`:
 * it vanished while the link was down (a close for all, a reap, a restarted
 * pod daemon) and nobody can say who ended it.
 */
export type EndReason = "closed" | "deleted" | "gone";

export class RemoteSession implements SessionStreamListener {
  private readonly client: RemoteClient;
  private readonly seedMessages?: readonly ChatMessage[];
  private readonly desiredId?: string;
  /** The resumed record's chosen title: seeds the open that creates the session daemon-side. */
  private readonly seedTitle: SeedTitle | undefined;
  /**
   * The resumed record's MCP/skill switches (docs/feat/session-capabilities.md
   * S3b): seed the open that creates the session daemon-side (a resume, a hop).
   */
  private readonly seedCaps: SessionCapabilitiesWire | undefined;
  /** The resumed record's published apps: the worker's create brings them back offline. */
  private readonly seedApps: readonly AppRecord[] | undefined;
  /** The wakes a hand-over carried in (docs/feat/hop-carry-schedules.md D5). */
  private readonly seedSchedules: readonly ScheduledJobWire[] | undefined;
  private id: string | null = null;
  /** The in-flight `session/open` of the first `send`, until `id` is known. */
  private opening: Promise<string> | null = null;
  private closed = false;
  /**
   * The client-chosen id of the latest turn (steering binds to it), or null
   * before the first send. Kept after the turn ends ON PURPOSE: a steer typed
   * in the window where the TUI still shows the turn running then reaches the
   * daemon, which rejects it `NoTurnRunning` — so the TUI can say "not queued"
   * instead of the text vanishing in a local no-op.
   */
  private turnId: string | null = null;
  /** The turn being streamed, or null when idle. */
  private active: ActiveTurn | null = null;
  /**
   * A send-now turn waiting for `active` to end: promoted (and `turnId`
   * switched) when it does. The daemon emits the old `turn_end` before any
   * update of its successor, so routing by order stays correct.
   */
  private next: ActiveTurn | null = null;
  /**
   * The old turn a resync past the hand-off promoted away from: its
   * `turn_end` is behind the cut, so it waits for its real end from its
   * re-sent `prompt` (`recovered`), which the daemon answers from its cache.
   */
  private settling: ActiveTurn | null = null;
  /** `unsupported` notices that arrived while idle: shown at the start of the next turn. */
  private idleNotices: SessionEvent[] = [];
  /**
   * Every row id this session sent (`enqueue`, a send-now's messages), with
   * my text. "Mine" is exactly this — the daemon has no device identity
   * (docs/feat/queued-broadcast.md).
   */
  private readonly mine = new Map<string, string>();
  /** Ids already given back to the user by any path: never given twice. */
  private readonly handedBack = new Set<string>();
  /** Reclaims in flight (a failed one is re-sent at the next state that lists it). */
  private readonly reclaiming = new Set<string>();
  private readonly returnedListeners = new Set<(rows: readonly ReturnedRow[]) => void>();
  private unsubscribeQueue: (() => void) | null = null;
  /** Built to attach to an existing session (`open`), never to create one. */
  private readonly attach: { readonly reopen?: boolean; readonly adopt?: boolean } | undefined;
  /**
   * The daemon is a trusted `serve` host that starts its own wake turns: their
   * asks count as this session's for auto-accept (`autoAcceptsTurn`). From
   * `RemoteClientOptions.daemonWakes`; FALSE everywhere but `connect` and the
   * local worker (docs/feat/cron-tool.md D1).
   */
  private readonly daemonWakes: boolean;
  /**
   * The session's shared auto-accept (docs/feat/session-auto-accept.md D4):
   * present only when this client's TRUST bit is on (`sharedAutoAccept`, the
   * worker / `connect` / the phone) AND the daemon said it shares it. A pod
   * client never gets a shared link, so whatever a pod claims changes nothing:
   * it keeps a local, in-memory value (AGENTS §7, "a pod is not trusted").
   */
  readonly autoAcceptHandle: AutoAcceptHandle;
  /** The daemon's switches (`capabilities()`); undefined → it has none (yet). */
  private capabilityState: SessionCapabilitiesWire | undefined;
  private readonly capabilityListeners = new Set<
    (state: SessionCapabilitiesWire | undefined, by?: string) => void
  >();
  /**
   * The session's auto-accept as a consumer sees it (a TUI's feed, the phone's
   * sheet): `current()`, `set()`, `onChange()`, `shared()` — never `receive`.
   */
  get autoAccept(): AutoAcceptLink {
    return this.autoAcceptHandle.link;
  }
  /** The memoized eager attach (`open`). */
  private attaching: Promise<void> | null = null;
  /** The memoized create-or-attach of a seeded session (`openSeeded`, or the first send). */
  private creating: Promise<string> | null = null;
  /**
   * A session other clients may share (a detached run's TUIs): `close()` (the
   * `/clear`) is `session/close{ifLast}`, so it never ends it under them.
   */
  private readonly closeIfLast: boolean;
  /**
   * The switches flipped BEFORE this session is open daemon-side
   * (docs/feat/caps-before-first-message.md D2), in press order (last wins per
   * key). Present only on a session this client would CREATE (`isLazy`); the
   * one open applies them between `session/open` and the first `session/prompt`.
   * Each flip's promise settles when that open applies it.
   */
  private preOpen: PreOpenFlips | null = null;
  /**
   * The host's own tool switches, from the no-session `session/tools` answer
   * (`tools()`, D2/D3): a pod's `tools.enabled`, which the create will apply —
   * so the preview must show it, not just what the laptop seeds.
   */
  private hostDisabledTools: readonly string[] = [];
  /**
   * A switch flipped before the first message could not be applied (F2): the
   * NEXT send takes this and refuses itself, once, before installing a turn or
   * writing a prompt. Never a wire error (local only).
   *
   * `held`: the turn ids the refusal covers — the first send's, then any message
   * racing it (an `enqueue`, a `sendNow` bound to the same turn). A turn id that
   * is NOT one of them is the person deciding again: the refusal is cleared and
   * the message goes out as the session now is.
   */
  private heldFailure: { error: SwitchesNotAppliedError; held: Set<string> } | null = null;
  /**
   * The turn the daemon's stream says runs (own or foreign): set by a
   * `turn_start` or a reset that names one, cleared by its `turn_end`. What
   * steering, send-now and the activity cancel bind to.
   */
  private streamingId: string | null = null;
  private readonly idleListeners = new Set<() => void>();
  private get streaming(): string | null {
    return this.streamingId;
  }
  private set streaming(id: string | null) {
    const was = this.streamingId;
    this.streamingId = id;
    // LOAD-BEARING (docs/fix/detach-live.md R9): the idle listeners run
    // SYNCHRONOUSLY, inside this setter. `persistingController`'s listener
    // starts the post-turn save (its `flush` clears `confirmed`) before anything
    // can read `saveConfirmed`; an async notification would let an exit net read
    // `true` for a turn the laptop has not saved, and delete the workload.
    // Pinned by test/idle-sync.test.ts (and cli/test/local-runtime.test.ts "R9 synchrony").
    if (was !== null && id === null) {
      for (const listener of [...this.idleListeners]) listener();
    }
  }
  /** A turn runs on the daemon (own or foreign), by its stream: set at an attach mid-turn too. */
  get busy(): boolean {
    return this.streamingId !== null;
  }
  /** The running turn ended (its `turn_end`, or a resync that shows none): a save after it is due. */
  onIdle(listener: () => void): () => void {
    this.idleListeners.add(listener);
    return () => this.idleListeners.delete(listener);
  }
  /** The foreign turn being streamed (at most one: the daemon has one slot). */
  private foreign: ActiveTurn | null = null;
  /**
   * A `history_replaced` was applied: the next reset is its snapshot (a daemon
   * fact) — a compaction's, or a context reset's inside the turn the reducer
   * stamped the barrier with.
   */
  private replaced: {
    readonly reason: "compact" | "context_reset" | "clear";
    readonly turnId: string | null;
    /** An in-turn AUTO-compaction (`context_reset`), not the model's own reset. */
    readonly autoCompaction?: true;
  } | null = null;
  /**
   * `turn_lost` failed a turn in flight: the reset the reducer pushes right
   * after it says so (`lostTurn`). Read and cleared by every `onReset`, so it
   * never marks a later, unrelated reset (docs/fix/silent-turn-end.md).
   */
  private lostInFlight = false;
  /** The session ended daemon-side (`session_closed`): a later send is refused clearly. */
  private remoteClosed = false;
  /** …and it was THIS client's own runtime-level close (`RemoteClient.closingByMe`). */
  private closedByMe = false;
  /**
   * The calls of the running turn the daemon said START (`tool_call_phase`
   * `running`, docs/feat/parallel-tools.md), recorded at receipt in `output`
   * — before any consumer pulls an event — and cleared at a `turn_start`.
   */
  private readonly started = new Set<string>();
  private watcher: ((activity: SessionActivity) => void) | null = null;
  /** Activities raised before `watch`: handed over on subscribe, in order. */
  private unwatched: SessionActivity[] = [];

  constructor(
    client: RemoteClient,
    seedMessages?: readonly ChatMessage[],
    desiredId?: string,
    seedTitle?: SeedTitle,
    attach?: { readonly reopen?: boolean; readonly adopt?: boolean },
    closeIfLast = false,
    daemonWakes = false,
    seedCapabilities?: SessionCapabilitiesWire,
    seedApps?: readonly AppRecord[],
    seedSchedules?: readonly ScheduledJobWire[],
  ) {
    this.client = client;
    this.seedApps = seedApps;
    this.seedSchedules = seedSchedules;
    this.seedMessages = seedMessages;
    this.desiredId = desiredId;
    this.seedTitle = seedTitle;
    this.seedCaps = seedCapabilities;
    this.attach = attach;
    this.closeIfLast = closeIfLast;
    this.daemonWakes = daemonWakes;
    // Built here, with the client's bit: `sharedAutoAccept` is the TRUST bit
    // (default off, fails closed), and the daemon's own answer arrives with the
    // first open (`sync`), so nothing is read before then.
    this.autoAcceptHandle = createAutoAcceptHandle({
      shared: client.sharedAutoAccept,
      initial: "off",
      send: (mode) => client.setSessionAutoAccept(this, mode),
    });
  }

  /**
   * The daemon's auto-accept, on every open/re-attach (the listener hook):
   * adopted, unless a set of ours is still unacknowledged (then it wins and is
   * re-sent — a person's OFF made offline is never undone by an older ON).
   */
  /**
   * The value the NEXT session this client CREATES starts with
   * (`OpenParams.autoAccept`, docs/feat/session-auto-accept.md D5): a `/clear`
   * fork, a new session, a hop target. A no-op when this client's daemon does
   * not SHARE it.
   *
   * The gate is the client's TRUST bit, never the link's `shared()`: that also
   * needs the daemon's first snapshot, and a hop's freshly built target has
   * opened nothing yet — the seed must ride the very open it is meant for
   * (docs/feat/hop-carry-schedules.md D5/D6, `openSeeded{carry}`).
   */
  seedAutoAccept(on: AutoAcceptMode): void {
    if (this.client.sharedAutoAccept) {
      this.client.seedAutoAcceptOnCreate(on);
    }
  }

  /** `SessionStreamListener`: the daemon's snapshot on an open/re-attach. */
  autoAcceptSnapshot(snapshot: AutoAcceptMode, guard: boolean): void {
    this.hostGuardsValue = guard;
    this.autoAcceptHandle.sync(snapshot);
  }

  /**
   * The host guards its own automatic answers (`OpenResult.guard`, decision-guard
   * D3), as of the last open/attach, behind the trust bit. It only OFFERS the
   * third state: no client guards because of it (or of its absence).
   */
  hostGuards(): boolean {
    return this.hostGuardsValue;
  }

  private hostGuardsValue = false;

  /** An `auto_accept` update from any client (own echoes included). */
  autoAcceptChanged(on: AutoAcceptMode, by?: string): void {
    this.autoAcceptHandle.receive(on, by);
  }

  /**
   * The session's MCP/skill switches (docs/feat/session-capabilities.md), as
   * the daemon last reported them: undefined until an open says it has them,
   * and again after an older daemon answers `MethodNotFound` — a surface then
   * hides its toggles ("not supported by this computer").
   */
  capabilities(): SessionCapabilitiesWire | undefined {
    // Before the open there is no daemon state, but there IS a preview: what
    // this session WILL be (the create seed ∪ the pending flips), so the panels
    // show switches from the start (docs/feat/caps-before-first-message.md D2).
    if (this.id === null && this.capabilityState === undefined && this.isLazy()) {
      return this.preview();
    }
    return this.capabilityState;
  }

  /**
   * Follow the switches: called with the daemon's state on every snapshot and
   * change (`by` set only on a change: another client's label, untrusted
   * display text), and with undefined when the daemon turns out not to have
   * them. Returns the unsubscribe.
   */
  onCapabilities(
    listener: (state: SessionCapabilitiesWire | undefined, by?: string) => void,
  ): () => void {
    this.capabilityListeners.add(listener);
    return () => {
      this.capabilityListeners.delete(listener);
    };
  }

  /**
   * `session/set_capability`: turn one MCP server, skill or built-in tool/group
   * on/off for the model (docs/feat/tool-toggles.md: `tool`).
   * The state is NOT taken from the answer but from the daemon's echo (the
   * `capabilities` update, emitted before it answers): with two clients racing,
   * a late answer must not undo the other's later change (F4). Resolves with the
   * daemon's state after applying. Rejects on a refusal; `MethodNotFound` (an
   * older daemon) also clears the state, so the toggles hide (F7).
   */
  async setCapability(
    kind: "mcp" | "skill" | "tool" | "browser",
    name: string,
    enabled: boolean,
  ): Promise<SessionCapabilitiesWire> {
    if (this.isLazy()) {
      // The browser switches exist only on a live session of a host that has
      // the user's Chrome (B5b): nothing to preview before the open.
      if (kind === "browser") {
        throw new Error("the browser switches apply to an open session");
      }
      return this.notePreOpenFlip({ kind, name, enabled });
    }
    if (this.id === null && this.opening !== null) {
      // An open is in flight (the eager attach, or this session's own create):
      // the flip goes after it, live — like `rename`.
      await this.opening;
    }
    try {
      const result = await this.client.setSessionCapability(this, kind, name, enabled);
      return result.capabilities;
    } catch (error) {
      if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
        this.noteCapabilities(undefined);
      }
      throw error;
    }
  }

  /**
   * `browser/status` of this session (docs/feat/browser-inspect.md B5b): the
   * link and the session's own tabs. Rejects when the session is not open.
   */
  async browserStatus(): Promise<BrowserStatusResult> {
    const id = this.id;
    if (id === null) {
      throw new Error("the session is not open");
    }
    return this.client.browserStatus(id);
  }

  /**
   * A session whose open this client still OWES (`createOrAttach`): not an
   * attach, never opened, nothing opening, not closed. The only shape that has
   * a pre-open window (`docs/feat/caps-before-first-message.md` Preconditions).
   */
  private isLazy(): boolean {
    return !this.attach && this.id === null && this.opening === null && !this.closed;
  }

  /**
   * The switches this lazy session would be created with: the seed the open will
   * send (`previewBase`, D3) — never consumed, so the open still sends it.
   */
  private previewBaseNow(): SessionCapabilitiesWire {
    const seed = this.client.peekCreateSeed(this.seedCaps);
    return previewBase(seed, this.hostDisabledTools);
  }

  /** The preview: the base with the pending flips applied (`previewCapabilities`). */
  private preview(): SessionCapabilitiesWire {
    return previewCapabilities(this.previewBaseNow(), this.preOpen?.flips ?? []).caps;
  }

  /**
   * Record a flip pressed before the open (D2): the row flips at once (the
   * preview is emitted with no `by` — nobody else did it), and its promise
   * settles when the open applies it: resolved on the ack, rejected with the
   * daemon's refusal. A flip the preview can never apply (F8) is refused here,
   * with the daemon's own text, and nothing is recorded. A superseded flip of
   * the same key settles as superseded (resolved), so no promise dangles.
   */
  private notePreOpenFlip(flip: CapabilityFlip): Promise<SessionCapabilitiesWire> {
    const base = this.previewBaseNow();
    const attempt = previewCapabilities(base, [flip]);
    const refused = attempt.refused[0];
    if (refused !== undefined) {
      return Promise.reject(new RpcError(JsonRpcErrorCode.InvalidParams, flipRefusal(refused)));
    }
    const preOpen = this.preOpen ?? { flips: [], waiting: new Map<string, PendingFlipWait>() };
    this.preOpen = preOpen;
    const key = flipKey(flip);
    preOpen.waiting.get(key)?.resolve(); // superseded: its press is not lost, replaced
    preOpen.waiting.delete(key);
    preOpen.flips = noteFlip(preOpen.flips, flip);
    const settled = new Promise<SessionCapabilitiesWire>((resolve, reject) => {
      preOpen.waiting.set(key, {
        flip,
        resolve: () => resolve(attempt.caps),
        reject,
      });
    });
    this.emitCapabilities(this.preview());
    return settled;
  }

  /**
   * The open landed: apply the switches pressed before it, ONE
   * `session/set_capability` at a time, each awaited (D2). Each flip is
   * independent, so a refusal is recorded and the next one still goes. Only when
   * this resolves do `this.id`, the `opening` and the listeners see the session
   * open — that is what keeps a racing `enqueue`/`sendNow` (and the prompt) from
   * beating the sets.
   */
  private async applyPreOpen(sessionId: string): Promise<void> {
    const preOpen = this.preOpen;
    if (preOpen === null) {
      return;
    }
    const failed: SwitchFailure[] = [];
    const applied: CapabilityFlip[] = [];
    /** Skill flips settle AFTER the vanished-skills read: the daemon stores one it does not list. */
    const deferred: CapabilityFlip[] = [];
    for (const flip of preOpen.flips) {
      try {
        const result = await this.client.setCapabilityOn(
          sessionId,
          flip.kind,
          flip.name,
          flip.enabled,
        );
        this.capabilityState = result.capabilities;
        applied.push(flip);
        if (flip.kind === "skill") {
          deferred.push(flip);
          continue;
        }
        const key = flipKey(flip);
        const wait = preOpen.waiting.get(key);
        if (wait !== undefined && wait.flip === flip) {
          preOpen.waiting.delete(key);
          wait.resolve();
        }
      } catch (error) {
        if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
          // An older daemon with no switches (F9): the panels hide them (F7).
          this.capabilityState = undefined;
        }
        const reason = error instanceof Error ? error.message : String(error);
        failed.push({ kind: flip.kind, name: flip.name, enabled: flip.enabled, reason });
        const key = flipKey(flip);
        const wait = preOpen.waiting.get(key);
        if (wait !== undefined && wait.flip === flip) {
          preOpen.waiting.delete(key);
          wait.reject(error);
        }
      }
    }
    // A flipped skill the opened session no longer lists is STORED by the daemon
    // (F10), so only a read can tell (Q3): one line, and the prompt is NOT held.
    // `null`: the read failed (an older daemon, a drop) — nothing is claimed.
    let listed: ReadonlySet<string> | null = null;
    if (deferred.length > 0) {
      try {
        const available = await this.client.sessionSkills(sessionId);
        listed = new Set(available.skills.map((s) => s.name));
      } catch {
        // Display only: never a reason to hold the person's message.
      }
    }
    for (const flip of deferred) {
      const key = flipKey(flip);
      const wait = preOpen.waiting.get(key);
      if (wait === undefined || wait.flip !== flip) {
        continue;
      }
      preOpen.waiting.delete(key);
      if (listed !== null && vanishedSkills([flip], [...listed]).length > 0) {
        wait.reject(
          new RpcError(
            JsonRpcErrorCode.InvalidParams,
            "not in this session any more (kept off; applies if it comes back)",
          ),
        );
      } else {
        wait.resolve();
      }
    }
    this.preOpen = null;
    if (failed.length > 0) {
      this.heldFailure = { error: new SwitchesNotAppliedError(failed), held: new Set() };
    }
  }

  /**
   * A send's held-back refusal (F2), for the turn asking about it: the turn that
   * was HELD (the first send's), or a message that raced it (`turnId`, which
   * joins the set). A turn id outside the set is a NEW decision by the person:
   * the refusal is dropped and the message goes out as the session now is.
   */
  private heldFor(turnId: string): SwitchesNotAppliedError | null {
    const held = this.heldFailure;
    if (held === null) {
      return null;
    }
    if (held.held.size === 0 || held.held.has(turnId)) {
      held.held.add(turnId);
      return held.error;
    }
    this.heldFailure = null;
    return null;
  }

  /**
   * The NEXT session this client creates starts with this one's switches
   * (`OpenParams.capabilities`, S3b): a `/clear` close-and-replace keeps them
   * (owner Q5). A no-op while the daemon has reported none (unknown or an older
   * daemon): nothing to carry.
   */
  seedCapabilities(): void {
    // A session nothing has opened yet (a `/clear` before the first message)
    // has no daemon state to carry: its PREVIEW is what the person has chosen,
    // so that is what the next session starts with (Q5, D2).
    const state = this.capabilityState ?? (this.isLazy() ? this.preview() : undefined);
    if (state !== undefined) {
      this.client.seedCapabilitiesOnCreate(state);
    }
  }

  /** `SessionStreamListener`: the daemon's switches on an open/re-attach (F5). */
  capabilitiesSnapshot(state: SessionCapabilitiesWire): void {
    this.noteCapabilities(state);
  }

  /** A `capabilities` update from any client (own echoes included). */
  capabilitiesChanged(state: SessionCapabilitiesWire, by?: string): void {
    this.noteCapabilities(state, by);
  }

  private noteCapabilities(state: SessionCapabilitiesWire | undefined, by?: string): void {
    this.capabilityState = state;
    // While the open applies the switches pressed before the first message, the
    // rows would flicker preview → snapshot (the create's seed) → echo, and an
    // echo carries `by`, which reads as "another device" (D2). The state is
    // stored; ONE emission follows the sets. A press of the person's own (no
    // open in flight) is shown at once.
    if (this.opening !== null && this.preOpen !== null) {
      return;
    }
    this.emitCapabilities(state, by);
  }

  private emitCapabilities(state: SessionCapabilitiesWire | undefined, by?: string): void {
    for (const listener of [...this.capabilityListeners]) {
      listener(state, by);
    }
  }

  /** The link went away: a set still in flight is unacknowledged from here on. */
  autoAcceptDropped(): void {
    this.autoAcceptHandle.dropped();
  }

  /**
   * Subscribe to what the session does that this client did not start (see
   * `SessionActivity`). One listener: a second replaces the first. Activities
   * raised before it are delivered now, in order. Returns an unsubscribe.
   */
  watch(listener: (activity: SessionActivity) => void): () => void {
    this.watcher = listener;
    for (const activity of this.unwatched.splice(0)) {
      listener(activity);
    }
    return () => {
      if (this.watcher === listener) {
        this.watcher = null;
      }
    };
  }

  /**
   * The person's requests this client SENT in this process (docs/feat/
   * decision-guard.md D5, R5.3), oldest first, bounded: the guard's `person`
   * input, and the test of which asks a laptop requester may guard at all.
   */
  private readonly personRequests: { readonly turnId: string; readonly text: string }[] = [];

  private notePersonRequest(turnId: string, text: string): void {
    this.personRequests.push({ turnId, text });
    if (this.personRequests.length > PERSON_REQUESTS_MAX) this.personRequests.shift();
  }

  /**
   * The guard's requests for an ask of `turnId`, or `undefined` when that turn
   * is not one this client sent in this process (another client's, a relay's
   * after a hand-over, one sent before a `--resume`, a wake, a workflow): the
   * laptop never guards such an ask — it is the person's (R5.3).
   */
  guardRequests(turnId: string | undefined): readonly GuardRequest[] | undefined {
    if (turnId === undefined || !this.personRequests.some((r) => r.turnId === turnId)) {
      return undefined;
    }
    return this.personRequests.map((r) => ({ author: "person" as const, text: r.text }));
  }

  /** Hand one verdict to this session's own worker (R5.1); never to a pod. */
  recordGuard(entry: GuardVerdictBody): void {
    this.client.recordGuardVerdict(this, entry);
  }

  /** `turnId` is one this session minted and still tracks: an own turn (else foreign). */
  ownsTurn(turnId: string): boolean {
    return (
      turnId === this.turnId ||
      this.mintedTurns.has(turnId) ||
      [this.active, this.next, this.settling].some((turn) => turn?.turnId === turnId)
    );
  }

  /**
   * Auto-accept may answer an ask of this turn: one I minted, or — on a trusted
   * daemon that wakes on its own (`daemonWakes`: `connect`, the worker) — the
   * SESSION's own wake turn (docs/fix/autoaccept-wake-turns.md A4).
   *
   * The prefix test is stateless on purpose: a wake turn that ended, and a
   * background child it spawned that reports much later, must still be
   * answered — so the bounded `mintedTurns` cannot apply here. `ownsTurn` is
   * unchanged: for quit/cancel semantics a wake stays a FOREIGN turn.
   *
   * A daemon refuses a CLIENT-minted `wake-` id (`connection.ts`), so on a
   * `serve` host this prefix identifies exactly the session's own wakes.
   */
  autoAcceptsTurn(turnId: string): boolean {
    // The session's SHARED auto-accept widens this to every turn of the session
    // (owner Q2, on a trusted daemon only: a pod keeps own-turn only, and its
    // `shared()` is false by construction). `ownsTurn` stays own-only.
    if (this.autoAccept.shared() && this.autoAccept.current() !== "off") {
      return true;
    }
    return this.ownsTurn(turnId) || (this.daemonWakes && isWakeTurnId(turnId));
  }

  /**
   * The turns this session minted, bounded (the oldest fall off): a background
   * child's ask names the turn that SPAWNED it, which may have ended long ago —
   * `ownsTurn` must still say "mine" so auto-accept keeps working.
   */
  private readonly mintedTurns = new Set<string>();

  private mint(turnId: string): void {
    this.mintedTurns.delete(turnId);
    this.mintedTurns.add(turnId);
    if (this.mintedTurns.size > MINTED_TURNS_MAX) {
      const oldest = this.mintedTurns.values().next();
      if (!oldest.done) {
        this.mintedTurns.delete(oldest.value);
      }
    }
  }

  /**
   * A fresh turn id for work this session BEGINS outside `send` (a workflow's
   * `start`/`resume`/`rerun_step`, whose asks are attributed to it): minted and
   * REGISTERED, so `ownsTurn` — and therefore auto-accept — knows it is ours.
   * `crypto.randomUUID()` never starts with `wake-`, so it can never be mistaken
   * for a `serve` daemon's own wake turn.
   */
  private mintTurn(): string {
    const turnId = crypto.randomUUID();
    this.mint(turnId);
    return turnId;
  }

  /**
   * The eager attach of a session built with `attach` (`newSession(…, {attach})`):
   * `session/open{sessionId, reopen?}`, never a create; its full history comes
   * as a `history` activity (or a foreign turn, mid-turn), then live. Rejects
   * on an archived (without `reopen`), deleted or unknown id — nothing is
   * created; a later call tries again. A no-op for a fresh session: it stays
   * lazy (opened by the first `send`).
   *
   * With `attach.adopt` it is `client.adoptSession` instead — the same eager
   * open, but the daemon CLAIMS the uid the laptop handed over (a live id
   * attaches, so a retry is idempotent; docs/feat/remote-access-u0c.md).
   */
  open(): Promise<void> {
    const id = this.desiredId;
    if (!this.attach || id === undefined || this.id !== null) {
      return Promise.resolve();
    }
    if (!this.attaching) {
      // `attach.adopt` (docs/feat/remote-access-ra3.md design 3): the laptop
      // flipped this uid to the daemon, so the open is `session/open{adopt}` —
      // the claim — never a plain attach, which an unclaimed marker refuses.
      const opening =
        this.attach.adopt === true
          ? this.client.adoptSession(id, this)
          : this.client.attachSession(id, this, {
              ...(this.attach.reopen === true ? { reopen: true } : {}),
            });
      this.opening = opening;
      this.attaching = opening.then(
        (sessionId) => {
          this.id = sessionId;
          this.opening = null;
        },
        (error: unknown) => {
          this.opening = null;
          this.attaching = null;
          throw error;
        },
      );
    }
    return this.attaching;
  }

  /**
   * Open a session built WITHOUT `attach` now instead of at its first send:
   * `session/open{sessionId, create, messages?}`. The daemon's open is atomic,
   * so a live id is ATTACHED (its history wins, it arrives as a `history`
   * activity) and only an absent one is created from the seed. A client
   * sharing the session (a TUI of a run reopened after a close,
   * docs/fix/detach-live.md KO 4) is then on it from the start: it sees the
   * others' turns and their close, and never re-seeds it from a stale copy.
   * Once open (or opening), it returns the same open. A no-op for an attach.
   */
  openSeeded(): Promise<void> {
    return this.createOrAttach().then(() => {});
  }

  /**
   * `openSeeded`'s one open, memoized. The first send awaits THIS promise: it
   * subscribed first, so its prompt leaves before an enqueue or a send-now
   * that awaited the same open resumes (they find a turn running).
   */
  private createOrAttach(): Promise<unknown> {
    if (this.attach || this.id !== null) {
      return Promise.resolve();
    }
    if (!this.creating) {
      // The id is set INSIDE `opening`: whoever awaits it (an enqueue, a
      // send-now racing the first send) finds the session open.
      const opening = this.client
        .openSession(
          undefined,
          this.seedMessages,
          this.desiredId,
          this,
          this.seedTitle,
          this.seedCaps,
          this.seedApps,
          this.seedSchedules,
        )
        .then(
          async (sessionId) => {
            // The switches pressed before the first message land BEFORE anyone
            // awaiting this open resumes — the prompt above all (D2, the whole
            // point of the task): `this.id` and `opening` are set only here.
            const hadFlips = this.preOpen !== null;
            await this.applyPreOpen(sessionId);
            this.id = sessionId;
            this.opening = null;
            this.client.setListener(sessionId, this);
            // ONE emission, after the sets: no preview → snapshot → echo flicker,
            // and no `by` on a switch this client itself just applied. Nothing
            // flipped: the snapshot was emitted as it came, as before (F12).
            if (hadFlips) {
              this.emitCapabilities(this.capabilityState);
            }
            return sessionId;
          },
          (error: unknown) => {
            this.opening = null;
            this.creating = null;
            throw error;
          },
        );
      this.opening = opening;
      this.creating = opening;
    }
    return this.creating;
  }

  /**
   * Attach one image to THIS session (docs/feat/attachments-tui.md D3): the ref
   * a prompt then names, or a refusal to show.
   *
   * The method lives on the SESSION, not the client, because a fresh one is
   * LAZY: the daemon's `blob/open` only knows a session opened on this
   * connection (*r2* of the task doc), and only the session can await its own
   * open. It is the SAME memoized open the first `send` uses, so a prompt right
   * after reuses it (no second `session/open`), and it goes through
   * `RemoteClient.attachImage`, which alone decides upload vs laptop-held from
   * the daemon's capability — no second session path (AGENTS §7).
   *
   * Rejects like the client's: `ImagesUnavailableError` (off, zero frames),
   * `RangeError` (size), `InvalidAttachmentError` (ref), upload errors.
   */
  async attachImage(
    bytes: Uint8Array,
    meta: { readonly mimeType: string; readonly name?: string },
    options: UploadOptions = {},
  ): Promise<AttachmentRef> {
    if (this.closed) {
      throw new RpcError(DomainErrorCode.UnknownSession, "this session was closed");
    }
    this.refuseIfRemoteClosed();
    // The mode first: unsupported sends nothing at all — not even an open.
    const mode = this.client.imageInput();
    if (mode.kind === "off") {
      throw new ImagesUnavailableError(mode.reason);
    }
    if (this.attach) {
      await this.open();
    } else {
      await this.createOrAttach();
    }
    const id = this.id;
    if (id === null) {
      throw new RpcError(DomainErrorCode.UnknownSession, "the session is not open");
    }
    return this.client.attachImage(id, bytes, meta, options);
  }

  /** What this session may do with an image right now (the daemon's capability, D5). */
  imageInput(): ImageInput {
    return this.client.imageInput();
  }

  /**
   * The artifacts the model presented in this session
   * (docs/feat/model-artifacts.md D6/D8): the daemon's `artifact/list`, in its
   * own order (oldest first), `truncated` passed on. Like `skills()`/
   * `context()`, it needs a daemon-side id — one that is still opening waits for
   * it; a session nothing has opened yet (a `--resume` before its first prompt)
   * has none, and the answer is the empty list, not a spurious open.
   *
   * An older daemon → `ArtifactsUnsupportedError` (caught by the `/artifacts`
   * panel, which says "needs a newer tentacle").
   */
  async listArtifacts(): Promise<ArtifactListResult> {
    const id = this.id ?? (this.opening ? await this.opening : null);
    if (id === null) {
      return { artifacts: [] };
    }
    return this.client.listArtifacts(id);
  }

  /**
   * One version's bytes, VERIFIED against `meta` (`RemoteClient.readArtifact`:
   * every chunk's length, the answer's `size`, and the whole's sha256). Same
   * lazy-id rule as `listArtifacts`: nothing is open ⇒ there is nothing to read.
   */
  async readArtifact(meta: ArtifactMeta, options: ArtifactReadOptions = {}): Promise<Uint8Array> {
    const id = this.id ?? (this.opening ? await this.opening : null);
    if (id === null) {
      throw new RpcError(DomainErrorCode.UnknownSession, "the session is not open");
    }
    return this.client.readArtifact(id, meta, options);
  }

  /**
   * Turn one attached PDF into the wire block a prompt names (docs/feat/pdf-read.md
   * D6) — the SESSION does it, because a fresh one is LAZY (an upload's
   * `blob/open` only knows a session opened on this connection, and only
   * the session can await its own open). It delegates to
   * `RemoteClient.attachDocument`, which alone decides upload vs laptop-extract
   * from the daemon's capability — no second session path (AGENTS §7).
   *
   * Rejects with `DocumentsUnavailableError` (off, zero frames — not even an
   * open), `RangeError` (size, not a PDF), `DocumentExtractError` (encrypted,
   * scanned, corrupt), upload errors.
   */
  async attachDocument(
    bytes: Uint8Array,
    meta: { readonly name: string },
    options: UploadOptions = {},
  ): Promise<DocumentContent> {
    if (this.closed) {
      throw new RpcError(DomainErrorCode.UnknownSession, "this session was closed");
    }
    this.refuseIfRemoteClosed();
    const mode = this.client.documentsInput();
    if (mode.kind === "off") {
      // Nothing is sent at all — not even an open.
      throw new DocumentsUnavailableError(mode.reason);
    }
    if (this.attach) {
      await this.open();
    } else {
      await this.createOrAttach();
    }
    const id = this.id;
    if (id === null) {
      throw new RpcError(DomainErrorCode.UnknownSession, "the session is not open");
    }
    return this.client.attachDocument(id, bytes, meta, options);
  }

  /** What this session may do with an attached PDF right now (docs/feat/pdf-read.md D6). */
  documentsInput(): DocumentsInput {
    return this.client.documentsInput();
  }

  private raise(activity: SessionActivity): void {
    if (this.watcher) {
      this.watcher(activity);
      return;
    }
    if (activity.kind === "history") {
      // A newer history supersedes an older one nobody saw.
      this.unwatched = this.unwatched.filter((a) => a.kind !== "history");
    }
    this.unwatched.push(activity);
    if (activity.kind === "job_end") {
      const ends = this.unwatched.filter((a) => a.kind === "job_end");
      if (ends.length > UNWATCHED_JOB_ENDS_MAX) {
        this.unwatched.splice(this.unwatched.indexOf(ends[0] as SessionActivity), 1);
      }
    }
  }

  /**
   * Rename this session daemon-side (`session/rename`); resolves with the
   * text the daemon stored. Before the first send there is no daemon-side
   * session: rejects "nothing to rename yet". While that send is still
   * opening it, waits for the id.
   */
  async rename(title: string): Promise<string> {
    const id = this.id ?? (this.opening ? await this.opening : null);
    if (!id || this.closed) {
      throw new Error("nothing to rename yet — send a first message");
    }
    return (await this.client.rename(id, title)).text;
  }

  /**
   * A background sub-agent of THIS session exited (its report may now be in the
   * history): the laptop's copy saves on it (M5). Not `onBackgroundExit`: that
   * one owns the exit backlog.
   */
  onAgentExit(listener: () => void): () => void {
    return this.client.onAgentExit((sessionId) => {
      if (sessionId === this.id) {
        listener();
      }
    });
  }

  /**
   * Subscribe to this session's title changes (the daemon's `session_title`,
   * idle or mid-turn, or one a resync revealed); returns an unsubscribe.
   */
  onTitle(listener: (notice: SessionTitleNotice) => void): () => void {
    return this.client.onSessionTitle((notice) => {
      if (notice.sessionId === this.id) {
        listener(notice);
      }
    });
  }

  /**
   * The session's queue as the daemon last reported it — every writer's rows,
   * waiting and returned. Undefined: no report yet, or a daemon that does not
   * report the queue (an older one) — a capability signal, never a guess.
   */
  get queued(): QueueState | undefined {
    return this.id ? this.client.queuedOf(this.id) : undefined;
  }

  /**
   * The session's background sub-agents as the daemon last reported them (bounded
   * here). Undefined: no report yet, or an older daemon does not report them.
   */
  get subagents(): readonly SubagentRow[] | undefined {
    return this.id ? this.client.subagentsOf(this.id) : undefined;
  }

  /**
   * The session's running background SHELL jobs as the daemon last reported them
   * (bounded here). Undefined: no report yet, or an older daemon does not
   * report them (docs/feat/shell-jobs-panel.md).
   */
  get jobs(): readonly JobRow[] | undefined {
    return this.id ? this.client.jobsOf(this.id) : undefined;
  }

  /**
   * The session's scheduled wakes as the daemon last reported them (bounded
   * here). Undefined: no report yet, an older daemon, or a client whose daemon
   * is not trusted to start its own turns (a pod's table is dropped, AGENTS §7).
   */
  get schedules(): readonly ScheduleRow[] | undefined {
    return this.id ? this.client.schedulesOf(this.id) : undefined;
  }

  /**
   * The session's published apps as the daemon last reported them (bounded).
   * Undefined: no report yet, a daemon that publishes none, or one this client
   * does not trust (a pod's list is dropped, AGENTS §7).
   */
  get apps(): readonly AppRow[] | undefined {
    return this.id ? this.client.appsOf(this.id) : undefined;
  }

  /** Subscribe to this session's published apps; replays the current list. Returns an unsubscribe. */
  onApps(listener: (rows: readonly AppRow[]) => void): () => void {
    const unsubscribe = this.client.onSessionApps((notice) => {
      if (notice.sessionId === this.id) {
        listener(notice.rows);
      }
    });
    const now = this.apps;
    if (now) {
      listener(now);
    }
    return unsubscribe;
  }

  /** The desktop control lease as last reported; undefined if never (or untrusted). */
  get desktopLease(): SessionDesktopLeaseNotice | undefined {
    return this.id ? this.client.desktopLeaseOf(this.id) : undefined;
  }

  /** Subscribe to this session's lease banner; replays the current state. */
  onDesktopLease(listener: (notice: SessionDesktopLeaseNotice) => void): () => void {
    const unsubscribe = this.client.onSessionDesktopLease((notice) => {
      if (notice.sessionId === this.id) {
        listener(notice);
      }
    });
    const now = this.desktopLease;
    if (now) {
      listener(now);
    }
    return unsubscribe;
  }

  desktopLeaseStop(leaseId: string): Promise<DesktopLeaseStopResult> {
    return this.desktopCall((id) => this.client.desktopLeaseStop(id, leaseId));
  }

  /** feat/desktop-person-pause: the person's Resume / Stop on the pause shown. */
  desktopPauseAnswer(
    pauseId: string,
    answer: "resume" | "stop",
  ): Promise<DesktopPauseAnswerResult> {
    return this.desktopCall((id) => this.client.desktopPauseAnswer(id, pauseId, answer));
  }

  /** One tap, one call: `seen` is the extension count the person was shown; `minutes` what they typed (default 10). */
  desktopLeaseExtend(
    leaseId: string,
    seen: number,
    minutes?: number,
  ): Promise<DesktopLeaseExtendResult> {
    return this.desktopCall((id) => this.client.desktopLeaseExtend(id, leaseId, seen, minutes));
  }

  desktopThumbnail(
    of: DesktopThumbnailParams["of"],
    have?: string,
  ): Promise<DesktopThumbnailResult> {
    return this.desktopCall((id) => this.client.desktopThumbnail(id, of, have));
  }

  /** Live video of the leased window (docs/feat/live-lv1c.md): names the lease, never a window. */
  desktopLiveStart(
    leaseId: string,
    offer: string,
    quality?: "auto" | "hd",
  ): Promise<DesktopLiveStartResult | { ok: false; reason: string }> {
    return this.desktopCall((id) => this.client.desktopLiveStart(id, leaseId, offer, quality));
  }

  /** The live view's ICE servers (docs/feat/live-lv4.md), asked before the offer. */
  desktopLiveIce(leaseId: string): Promise<DesktopLiveIceResult | { ok: false; reason: string }> {
    return this.desktopCall((id) => this.client.desktopLiveIce(id, leaseId));
  }

  /** feat/desktop-live-view-manual: the windows a person may watch (device only). */
  desktopWindows(): Promise<DesktopWindowsResult | { ok: false; reason: string }> {
    return this.desktopCall((id) => this.client.desktopWindows(id));
  }

  /** Open a person's VIEW-ONLY live view; live start/stop/ice then name its `viewId`. */
  desktopViewOpen(
    windowId: string,
    app: string,
  ): Promise<DesktopViewOpenResult | { ok: false; reason: string }> {
    return this.desktopCall((id) => this.client.desktopViewOpen(id, windowId, app));
  }

  desktopLiveReport(
    leaseId: string,
    report: DesktopLiveReport,
  ): Promise<DesktopLiveReportResult | { ok: false; reason: string }> {
    return this.desktopCall((id) => this.client.desktopLiveReport(id, leaseId, report));
  }

  desktopLiveStop(
    leaseId: string,
    reason?: DesktopLiveStopReason,
    report?: DesktopLiveReport,
  ): Promise<DesktopLiveStopResult | { ok: false; reason: string }> {
    return this.desktopCall((id) => this.client.desktopLiveStop(id, leaseId, reason, report));
  }

  /** Not open yet, or a daemon this client does not trust: refused here (AGENTS §7). */
  private desktopCall<T extends { readonly ok: boolean; readonly reason?: string }>(
    call: (sessionId: string) => Promise<T>,
  ): Promise<T | { ok: false; reason: string }> {
    if (!this.id) {
      return Promise.resolve({ ok: false, reason: "this session is not open yet" });
    }
    if (!this.daemonWakes) {
      return Promise.resolve({ ok: false, reason: "this computer does not control a desktop" });
    }
    return call(this.id);
  }

  /**
   * The session's container previews as the daemon last reported them (bounded).
   * Undefined: no report yet, a host that previews nothing, or one this client
   * does not trust (AGENTS §7).
   */
  get previews(): readonly PreviewRow[] | undefined {
    return this.id ? this.client.previewsOf(this.id) : undefined;
  }

  /** Subscribe to this session's previews; replays the current list. Returns an unsubscribe. */
  onPreviews(listener: (rows: readonly PreviewRow[]) => void): () => void {
    const unsubscribe = this.client.onSessionPreviews((notice) => {
      if (notice.sessionId === this.id) {
        listener(notice.rows);
      }
    });
    const now = this.previews;
    if (now) {
      listener(now);
    }
    return unsubscribe;
  }

  /**
   * A shared port's link, secret included, for the person's clipboard. A client
   * whose daemon is not trusted answers its own refusal and sends nothing.
   */
  previewLink(previewId: string): Promise<PreviewLinkOutcome> {
    if (!this.id) {
      return Promise.resolve({ ok: false, reason: "this session is not open yet" });
    }
    if (!this.daemonWakes) {
      return Promise.resolve({ ok: false, reason: PREVIEWS_UNTRUSTED_DAEMON });
    }
    return this.client.previewLink(this.id, previewId);
  }

  /** Take one preview (and its public link) down; the same trust rule. */
  previewStop(previewId: string): Promise<PreviewStopResult> {
    if (!this.id) {
      return Promise.resolve({ ok: false, reason: "this session is not open yet" });
    }
    if (!this.daemonWakes) {
      return Promise.resolve({ ok: false, reason: PREVIEWS_UNTRUSTED_DAEMON });
    }
    return this.client.previewStop(this.id, previewId);
  }

  /**
   * The session's workflow runs as the daemon last reported them (bounded and
   * sanitized by the client): the current run plus the last few ended ones, in
   * the daemon's order. Undefined: no report yet, an older daemon, or a client
   * whose daemon is not trusted to run workflows (a pod's list is dropped,
   * AGENTS §7). Never an empty list invented for "none": only the daemon says
   * that (docs/feat/workflows-ui.md D2).
   */
  get workflows(): readonly WorkflowRow[] | undefined {
    return this.id ? this.client.workflowsOf(this.id) : undefined;
  }

  /**
   * Subscribe to this session's queue as the daemon reports it (every
   * writer's rows, live or a resync's); the current state, if any, is given
   * at once. Returns an unsubscribe (docs/feat/tui-foreign-turns.md C7).
   */
  onQueued(listener: (state: QueueState) => void): () => void {
    const unsubscribe = this.client.onSessionQueued((notice) => {
      if (notice.sessionId === this.id) {
        listener(notice.state);
      }
    });
    const now = this.queued;
    if (now) {
      listener(now);
    }
    return unsubscribe;
  }

  /**
   * Subscribe to this session's background sub-agents as the daemon reports
   * them (bounded and sanitized by the client); the current list, if any, is
   * given at once. A child runs between turns, so this fires while idle.
   * Returns an unsubscribe (docs/feat/subagent-background-ui.md).
   */
  onSubagents(listener: (rows: readonly SubagentRow[]) => void): () => void {
    const unsubscribe = this.client.onSessionSubagents((notice) => {
      if (notice.sessionId === this.id) {
        listener(notice.rows);
      }
    });
    const now = this.subagents;
    if (now) {
      listener(now);
    }
    return unsubscribe;
  }

  /**
   * Subscribe to this session's running background SHELL jobs as the daemon
   * reports them (bounded and sanitized by the client); the current list, if
   * any, is given at once. A job runs between turns, so this fires while idle.
   * The notice carries the daemon's own running count beside the rows (H1).
   * Returns an unsubscribe (docs/feat/shell-jobs-panel.md).
   */
  onJobs(listener: (report: { rows: readonly JobRow[]; count: number }) => void): () => void {
    const unsubscribe = this.client.onSessionJobs((notice) => {
      if (notice.sessionId === this.id) {
        listener({ rows: notice.rows, count: notice.count });
      }
    });
    const now = this.jobs;
    if (now) {
      // A list already reported: the count is its length (the daemon caps
      // nothing, so nothing was cut from it — H1).
      listener({ rows: now, count: now.length });
    }
    return unsubscribe;
  }

  /**
   * Subscribe to a RUNNING background child's messages to this session's agent
   * (bounded and sanitized by the client), never given a backlog: a notice is a
   * moment, not state (docs/feat/agent-message-two-way.md). Returns an unsubscribe.
   */
  onSubagentNotify(listener: (notify: SubagentNotify) => void): () => void {
    return this.client.onSessionSubagentNotify((notice) => {
      if (notice.sessionId === this.id) {
        listener(notice.notify);
      }
    });
  }

  /**
   * Subscribe to the USER's own messages to this session's background children
   * (bounded and sanitized by the client), never given a backlog: a notice is a
   * moment, not state (docs/feat/subagent-panel.md). Returns an unsubscribe.
   */
  onSubagentMessage(
    listener: (notice: { agentId: string; text: string; n?: number }) => void,
  ): () => void {
    return this.client.onSessionSubagentMessage((notice) => {
      if (notice.sessionId === this.id) {
        listener({
          agentId: notice.agentId,
          text: notice.text,
          ...(notice.n === undefined ? {} : { n: notice.n }),
        });
      }
    });
  }

  /**
   * Write the user's text into a RUNNING background child
   * (`session/subagent_message`, docs/feat/subagent-panel.md). Resolves a typed
   * result: a refusal (not running, full, finishing, an older daemon) is
   * `{ok: false, reason}`, never a throw at the TUI.
   */
  messageSubagent(agentId: string, text: string): Promise<{ ok: boolean; reason?: string }> {
    if (!this.id) {
      return Promise.resolve({
        ok: false,
        reason: "this session is not open yet: nothing was sent",
      });
    }
    return this.client.messageSubagent(this.id, agentId, text);
  }

  /** Stop one background child (`session/agent_kill`); `{killed: false}` when it was not running. */
  killSubagent(agentId: string): Promise<{ killed: boolean }> {
    if (!this.id) {
      return Promise.resolve({ killed: false });
    }
    return this.client.killSubagent(this.id, agentId);
  }

  /**
   * Read one background SHELL job's output tail (`session/job_output`,
   * docs/feat/shell-jobs-panel.md). The result is bounded and sanitized by the
   * client; a refusal (unknown id, an older daemon) is `{found: false, reason}`,
   * never a throw at the TUI. One merged line array, as the model sees it.
   */
  jobOutput(
    jobId: string,
    opts?: { readonly lines?: number; readonly maxChars?: number },
  ): Promise<JobOutputResult> {
    if (!this.id) {
      return Promise.resolve({ found: false, jobId, reason: "this session is not open yet" });
    }
    return this.client.jobOutput(this.id, jobId, opts);
  }

  /** Stop one background SHELL job (`session/job_kill`); `{killed: false}` when it was not running. */
  killJob(jobId: string): Promise<{ killed: boolean }> {
    if (!this.id) {
      return Promise.resolve({ killed: false });
    }
    return this.client.killJob(this.id, jobId);
  }

  /**
   * Subscribe to this session's scheduled wakes as the daemon reports them
   * (bounded and sanitized by the client); the current table, if any, is given
   * at once. A wake fires between turns, so this fires while idle. The notice
   * carries the daemon's own count beside the rows (it caps 10, this client 32).
   * Returns an unsubscribe (docs/feat/cron-tool.md D5).
   */
  onSchedules(
    listener: (report: { rows: readonly ScheduleRow[]; count: number }) => void,
  ): () => void {
    const unsubscribe = this.client.onSessionSchedules((notice) => {
      if (notice.sessionId === this.id) {
        listener({ rows: notice.rows, count: notice.count });
      }
    });
    const now = this.schedules;
    if (now) {
      // A table already reported: the count is its length (the client's bound is
      // 32 against the daemon's 10, so nothing was cut — H1's reasoning).
      listener({ rows: now, count: now.length });
    }
    return unsubscribe;
  }

  /**
   * Subscribe to this session's workflow runs as the daemon reports them (the
   * FULL list each time, bounded and sanitized by the client); the current
   * list, if any, is given at once, like `onSubagents`. A run lives between
   * turns, so this fires while idle too. Returns an unsubscribe
   * (docs/feat/workflows-ui.md D2).
   */
  onWorkflows(listener: (rows: readonly WorkflowRow[]) => void): () => void {
    const unsubscribe = this.client.onSessionWorkflows((notice) => {
      if (notice.sessionId === this.id) {
        listener(notice.rows);
      }
    });
    const now = this.workflows;
    if (now) {
      listener(now);
    }
    return unsubscribe;
  }

  /**
   * `session/workflow` (docs/feat/agent-workflows.md D3): start, stop, resume a
   * run, or re-run one step. A refusal is a RESULT with a `reason` (one run
   * already running, the file's hash changed, an older daemon) — never a throw
   * at a UI.
   *
   * The three actions that BEGIN work (`start`, `resume`, `rerun_step`) carry a
   * `turnId` the run's asks are attributed to, so auto-accept can tell this
   * device's own work from anyone else's. It is minted HERE, before the call,
   * and put through `mint` like `send`'s: without that, `ownsTurn(thatId)` is
   * false and auto-accept silently stops answering this run's asks.
   *
   * A client whose daemon is not trusted to run workflows (a pod, `run`/
   * `attach`) refuses locally and sends nothing (AGENTS §7) — checked BEFORE any
   * open, so a pod's session is never even created for work it may not do.
   *
   * `start` is the ONE action that works before the session exists
   * (docs/fix/workflows-ux.md S8b, owner Q1 = A): it OPENS first (`ensureOpen`,
   * the same ONE open a first send uses) and then starts, so `/workflow run` in
   * the panel works before the first message instead of answering «this session
   * is not open yet».
   */
  async workflow(params: WorkflowAction): Promise<WorkflowResult | { ok: false; reason: string }> {
    if (!this.daemonWakes) {
      // Checked BEFORE any open: a pod's session must not even be created for a
      // start it can never be allowed to run (AGENTS §7 — nothing is sent).
      return { ok: false, reason: WORKFLOW_UNTRUSTED_DAEMON };
    }
    let sessionId = this.id;
    if (sessionId === null) {
      if (params.action !== "start") {
        // `stop`/`resume`/`rerun_step` name a run of a session that has none yet.
        return { ok: false, reason: "this session is not open yet" };
      }
      // A start from the panel OPENS the session first (docs/fix/workflows-ux.md
      // S8b, owner Q1 = A): the same ONE open a first send uses, so a run started
      // here leaves the session exactly as that message would have. A failed
      // open rejects (`context`'s rule: no figure, no guess).
      await this.ensureOpen();
      sessionId = this.id;
      if (sessionId === null) {
        return { ok: false, reason: "this session is not open yet" };
      }
    }
    if (params.action === "stop") {
      return this.client.workflow(sessionId, { sessionId, action: "stop", runId: params.runId });
    }
    const turnId = this.mintTurn();
    return this.client.workflow(sessionId, { ...params, sessionId, turnId });
  }

  /**
   * `/model`'s list (docs/feat/model-switch.md). A daemon that decides its model
   * by its own config is asked (`daemonWakes`: the worker, `connect`); a
   * container session answers from the LAPTOP's catalogue and sends nothing to
   * the pod (docs/fix/model-switch-in-pod.md D4, AGENTS §7). Before the first
   * message there is no id: the catalogue alone, nothing opened.
   */
  async models(options: { readonly wait?: boolean } = {}): Promise<ModelsResult> {
    const podModels = this.client.podModels;
    if (podModels) {
      return podModels.catalogue(this.id ?? undefined, options.wait === true);
    }
    if (!this.daemonWakes) {
      throw new Error(SWITCHING_UNAVAILABLE);
    }
    return this.client.models(this.id ?? undefined, options);
  }

  /**
   * `/model <name>` (null: the start model). A pod session's switch is the
   * LAPTOP's (D4): validate here (nothing sent on a failure), tell the pod the
   * new context window through `session/update_settings`, and only once that
   * landed commit the selection — a pod refusal leaves the laptop unchanged.
   * Before the first message it OPENS the session first (`ensureOpen`, the ONE
   * path).
   */
  async setModel(name: ModelPick): Promise<SetModelResult> {
    const podModels = this.client.podModels;
    if (podModels === undefined && !this.daemonWakes) {
      throw new Error(SWITCHING_UNAVAILABLE);
    }
    if (this.id === null) {
      await this.ensureOpen();
    }
    const sessionId = this.id;
    if (sessionId === null) {
      throw new Error("this session is not open yet");
    }
    if (podModels === undefined) {
      return this.client.setModel(sessionId, name);
    }
    const target = await podModels.prepare(sessionId, name);
    const applied = await this.client.updateSettings(sessionId, target.settings);
    if (!applied.applied) {
      throw new Error(
        "the container did not apply the new context window: the model was not switched",
      );
    }
    return podModels.commit(sessionId, name);
  }

  /**
   * `/profile`'s list (docs/feat/model-providers-s4.md D4). A daemon that owns
   * its config is asked (`daemonWakes`, as `models`); a container session
   * answers from the LAPTOP's start copy (docs/fix/model-switch-in-pod.md D5).
   * Before the first message there is no id: the host's list, nothing opened.
   */
  async profiles(options: { readonly wait?: boolean } = {}): Promise<ProfilesResult> {
    const podModels = this.client.podModels;
    if (podModels) {
      return podModels.profiles(this.id ?? undefined, options.wait === true);
    }
    if (!this.daemonWakes) {
      throw new Error(SWITCHING_UNAVAILABLE);
    }
    return this.client.profiles(this.id ?? undefined, options);
  }

  /**
   * `/profile <name>` (null: the base file), under the same rule as `setModel`
   * (D5): the profile is folded on the laptop, its carried fields go to the pod,
   * and its key and endpoint stay here. Before the first message it OPENS the
   * session first (`ensureOpen`, the ONE path).
   */
  async setProfile(name: string | null): Promise<SetProfileResult> {
    const podModels = this.client.podModels;
    if (podModels === undefined && !this.daemonWakes) {
      throw new Error(SWITCHING_UNAVAILABLE);
    }
    if (this.id === null) {
      await this.ensureOpen();
    }
    const sessionId = this.id;
    if (sessionId === null) {
      throw new Error("this session is not open yet");
    }
    if (podModels === undefined) {
      return this.client.setProfile(sessionId, name);
    }
    const target = await podModels.prepareProfile(sessionId, name);
    const applied = await this.client.updateSettings(sessionId, target.settings);
    if (!applied.applied) {
      throw new Error(
        "the container did not apply the profile's settings: the profile was not switched",
      );
    }
    return podModels.commitProfile(sessionId, name);
  }

  /**
   * Open this session now, so a pre-open caller can act on it (a `/workflow run`
   * from the panel, docs/fix/workflows-ux.md S8b): the attach's own `open` and the
   * first-send's `createOrAttach` — the ONE session path (AGENTS §7), never a
   * second one. Each no-ops in the shape the other owns, so both are safe to call;
   * a session that still has no id afterwards was not opened (nothing created).
   */
  private async ensureOpen(): Promise<void> {
    await this.open();
    await this.createOrAttach();
  }

  /**
   * `session/workflow_catalogue` (docs/feat/workflows-ui.md slice 5a / D6): the
   * project's workflows, for a start screen. Three answers, kept distinct on
   * purpose: the rows; `{unsupported:true}` (an older daemon — "update tentacle");
   * and `{unavailable}` (this session cannot run workflows at all — a tunnelled
   * pod session), never an empty list that looks like an empty folder. The trust
   * bit refuses locally, like `workflow()`, and sends nothing (§7).
   *
   * Before the first message there is no daemon-side session to ask about, so the
   * read goes WITHOUT an id — the `skills`/`tools` shape (docs/fix/workflows-ux.md
   * S8b): the same project's catalogue a session created now would read. While an
   * attach is still opening, it waits for the id, as `skills` does.
   */
  async workflowCatalogue(): Promise<WorkflowCatalogueResult | { unsupported: true }> {
    const sessionId = this.id ?? (this.opening ? await this.opening : null);
    if (!this.daemonWakes) {
      return { workflows: [], dir: "", unavailable: WORKFLOW_UNTRUSTED_DAEMON };
    }
    return sessionId === null
      ? this.client.workflowCatalogue(undefined, {})
      : this.client.workflowCatalogue(sessionId, { sessionId });
  }

  /**
   * `session/workflow_step` (docs/feat/workflows-ui.md D1): ONE step
   * execution's `prompt`/`report` — the detail a `workflows` row does not
   * carry. `detail` absent means "not available" (never ran, or its entry left
   * the retained log), and an older daemon is `{unsupported: true}`; neither is
   * a throw. `attempt` picks WHICH execution when a step ran more than once;
   * omitted, the newest.
   */
  workflowStep(
    runId: string,
    stepId: string,
    attempt?: number,
  ): Promise<WorkflowStepResult | { unsupported: true }> {
    const sessionId = this.id;
    if (sessionId === null) {
      return Promise.resolve({ unsupported: true });
    }
    return this.client.workflowStep(sessionId, {
      sessionId,
      runId,
      stepId,
      ...(attempt === undefined ? {} : { attempt }),
    });
  }

  /**
   * `session/workflow_source` (docs/feat/workflow-editor.md D5/D3): what the
   * editor opens for ONE file — its bytes, its draft (JSON text, because the
   * phone cannot parse YAML), the prompts its steps read, and either its hash or
   * the validator's errors. A READ: no ask, no run, no write, so it needs no
   * turn id.
   *
   * Three answers, kept distinct on purpose like `workflowCatalogue`'s:
   * `{unsupported:true}` (an older daemon — "update tentacle on this computer"),
   * `{unavailable}` (this session cannot edit workflows at all — a tunnelled
   * pod session), and the file. The trust bit refuses locally and sends nothing
   * (§7): a pod-originated draft would be pod-supplied history.
   */
  async workflowSource(name: string): Promise<WorkflowSourceResult | { unsupported: true }> {
    const sessionId = this.id;
    if (sessionId === null) {
      return { ok: false, unavailable: "this session is not open yet" };
    }
    if (!this.daemonWakes) {
      return { ok: false, unavailable: WORKFLOW_UNTRUSTED_DAEMON };
    }
    return this.client.workflowSource(sessionId, { sessionId, name });
  }

  /**
   * `session/workflow_save` (docs/feat/workflow-editor.md D5/D7): `dryRun: true`
   * is the Review screen — every check, nothing written — and `false` writes,
   * refusing `changed` unless `baseHash` is still the file's.
   *
   * **It mints NO turn.** A save raises no ask (unlike a `start`, which is a run
   * whose hash approval must be attributable to this device's turn), so there is
   * nothing for auto-accept to own and a `turnId` here would be a lie.
   *
   * The trust bit refuses locally and sends nothing, with the refusal shape a
   * write uses (`refusal` + `reason`), so a screen paints one kind of answer.
   */
  async workflowSave(
    request: WorkflowSaveRequest,
  ): Promise<WorkflowSaveResult | { unsupported: true }> {
    const sessionId = this.id;
    if (sessionId === null) {
      return { ok: false, refusal: "unavailable", reason: "this session is not open yet" };
    }
    if (!this.daemonWakes) {
      return { ok: false, refusal: "unavailable", reason: WORKFLOW_UNTRUSTED_DAEMON };
    }
    return this.client.workflowSave(sessionId, { sessionId, ...request });
  }

  /**
   * `session/workflow_approve` (docs/feat/mobile-workflows-landing.md D5): ask
   * for the hash approval of the file the user SAW. The daemon raises the
   * standard ask and answers at once. Like a `start` it mints its turn id here
   * (the ask is attributed to it) and works before the first message: it opens
   * the session first. An untrusted daemon (a pod) is refused locally, BEFORE
   * any open, and sent nothing (AGENTS §7).
   */
  async workflowApprove(
    name: string,
    hash: string,
  ): Promise<WorkflowApproveResult | { unsupported: true }> {
    const sessionId = await this.workflowWriteSession();
    if (typeof sessionId !== "string") {
      return sessionId;
    }
    return this.client.workflowApprove(sessionId, {
      sessionId,
      name,
      hash,
      turnId: this.mintTurn(),
    });
  }

  /**
   * `session/workflow_delete` (D5): remove one workflow file, pinned to the hash
   * seen (absent for a broken one, which has none). No turn: it raises no ask.
   */
  async workflowDelete(
    name: string,
    hash?: string,
  ): Promise<WorkflowDeleteResult | { unsupported: true }> {
    const sessionId = await this.workflowWriteSession();
    if (typeof sessionId !== "string") {
      return sessionId;
    }
    return this.client.workflowDelete(sessionId, {
      sessionId,
      name,
      ...(hash !== undefined ? { hash } : {}),
    });
  }

  /** The open session an approve/delete acts on, or the local refusal (§7 first). */
  private async workflowWriteSession(): Promise<
    string | { ok: false; refusal: "unavailable"; reason: string }
  > {
    if (!this.daemonWakes) {
      return { ok: false, refusal: "unavailable", reason: WORKFLOW_UNTRUSTED_DAEMON };
    }
    if (this.id === null) {
      await this.ensureOpen();
    }
    return this.id ?? { ok: false, refusal: "unavailable", reason: "this session is not open yet" };
  }

  /**
   * Drop one scheduled wake (`session/schedule_delete`, docs/feat/cron-tool.md
   * D5). A refusal (unknown id, an older daemon) is a RESULT with a `reason`,
   * never a throw at the TUI. A client whose daemon is not trusted to schedule
   * wakes (a pod, `run`/`attach`) answers its own refusal and sends nothing: a
   * pod can neither claim nor cancel a wake on the laptop's behalf (AGENTS §7).
   */
  deleteSchedule(scheduleId: string): Promise<ScheduleDeleteResult> {
    if (!this.id) {
      return Promise.resolve({ deleted: false, reason: "this session is not open yet" });
    }
    if (!this.daemonWakes) {
      return Promise.resolve({
        deleted: false,
        reason: SCHEDULE_UNTRUSTED_DAEMON,
      });
    }
    return this.client.deleteSchedule(this.id, scheduleId);
  }

  /**
   * Take one published app offline (`session/app_unpublish`). A refusal is a
   * RESULT with a `reason`. A client whose daemon is not trusted answers its own
   * refusal and sends nothing (AGENTS §7).
   */
  unpublishApp(app: string): Promise<AppUnpublishResult> {
    if (!this.id) {
      return Promise.resolve({ ok: false, reason: "this session is not open yet" });
    }
    if (!this.daemonWakes && !this.client.appsOwned(this.id)) {
      return Promise.resolve({ ok: false, reason: APPS_UNTRUSTED_DAEMON });
    }
    return this.client.unpublishApp(this.id, app);
  }

  /**
   * Publish an offline app again at its address (`session/app_republish`,
   * docs/fix/apps-down-on-exit.md), once the owner confirmed. Refusals are
   * results, like `unpublishApp`'s.
   */
  republishApp(app: string): Promise<AppRepublishResult> {
    if (!this.id) {
      return Promise.resolve({ ok: false, reason: "this session is not open yet" });
    }
    if (!this.daemonWakes && !this.client.appsOwned(this.id)) {
      return Promise.resolve({ ok: false, reason: APPS_UNTRUSTED_DAEMON });
    }
    return this.client.republishApp(this.id, app);
  }

  /** Stop keeping an app updated (`session/app_sync`); refusals are results. */
  stopAppSync(app: string): Promise<AppSyncResult> {
    if (!this.id) {
      return Promise.resolve({ ok: false, reason: "this session is not open yet" });
    }
    if (!this.daemonWakes && !this.client.appsOwned(this.id)) {
      return Promise.resolve({ ok: false, reason: APPS_UNTRUSTED_DAEMON });
    }
    return this.client.stopAppSync(this.id, app);
  }

  /**
   * Subscribe to MY rows coming back (docs/feat/queued-broadcast.md): a row I
   * queued that its turn left undrained, which no send-now carried on. Each
   * row is given once, with the text I typed (never the daemon's), then
   * reclaimed daemon-side. The listener puts them back in front of the user;
   * nothing is ever re-sent by itself. A send-now cancelled before it started
   * gives back only its own texts (they reject with its events); a row the
   * listener already restored by itself meanwhile comes here too — it skips
   * it (the client never guesses what the caller still holds). With no listener nothing is reclaimed:
   * the rows wait daemon-side (a reclaim with nobody to show them to would be
   * a silent drop). Returns an unsubscribe.
   */
  onReturned(listener: (rows: readonly ReturnedRow[]) => void): () => void {
    this.returnedListeners.add(listener);
    this.unsubscribeQueue ??= this.client.onSessionQueued((notice) => {
      if (notice.sessionId === this.id) {
        this.queueChanged(notice.state);
      }
    });
    const now = this.queued;
    if (now) {
      this.queueChanged(now);
    }
    return () => {
      this.returnedListeners.delete(listener);
      if (this.returnedListeners.size === 0) {
        this.unsubscribeQueue?.();
        this.unsubscribeQueue = null;
      }
    };
  }

  /** A queue state (live or a resync's): give back my new returned rows, reclaim all of mine. */
  private queueChanged(state: QueueState): void {
    const id = this.id;
    if (!id || this.returnedListeners.size === 0) {
      return;
    }
    // The ids my live send-now carries: its end covers them (sent or restored).
    const carried = new Set(
      [this.active, this.next].flatMap((turn) =>
        turn?.sendNow && !turn.ended ? turn.sendNow.messages.map((m) => m.id) : [],
      ),
    );
    const { give, reclaim } = handBack(state, this.mine, this.handedBack, carried);
    for (const row of give) {
      this.handedBack.add(row.id);
    }
    if (give.length > 0) {
      for (const listener of [...this.returnedListeners]) {
        listener(give);
      }
    }
    const ids = reclaim.filter((key) => !this.reclaiming.has(key));
    if (ids.length === 0) {
      return;
    }
    for (const key of ids) this.reclaiming.add(key);
    // Fire-and-forget: a failure (a drop, a closed session) is retried at the
    // next state that still lists them; never a second hand-back.
    this.client.reclaim(id, ids).then(
      () => {
        for (const key of ids) this.reclaiming.delete(key);
      },
      () => {
        for (const key of ids) this.reclaiming.delete(key);
      },
    );
  }

  /** `snapshot`, with the daemon's title (see `RemoteClient.readBack`); null before the first send. */
  async readBack(): Promise<ReadBack | null> {
    return this.id ? this.client.readBack(this.id) : null;
  }

  /**
   * End the remote session daemon-side (its turn, its background jobs): the
   * TUI's `/clear`. Idempotent; fire-and-forget. While the first `send` is
   * still opening it, the close follows the open. A no-op before any send.
   * Built with `closeIfLast`: only detached while another client is attached.
   */
  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.unsubscribeQueue?.();
    this.unsubscribeQueue = null;
    const opts = this.closeIfLast ? { ifLast: true } : {};
    if (this.id) {
      void this.client.closeSession(this.id, opts);
    } else if (this.opening) {
      this.opening.then(
        (id) => this.client.closeSession(id, opts),
        () => {},
      );
    }
  }

  /**
   * The session's id (the daemon's once opened, else the one it will open):
   * an opaque key for the caller — shown, never parsed.
   */
  /** Others share this session (built with `closeIfLast`): see `SessionStreamListener.shared`. */
  get shared(): boolean {
    return this.closeIfLast;
  }

  get sessionId(): string | null {
    return this.id ?? this.desiredId ?? null;
  }

  /**
   * The session is open daemon-side (`sessionId` already names the id it WILL
   * open): a surface tells "not started yet" from "the daemon has no switches"
   * (docs/feat/session-capabilities.md S4). A method, not a getter: `connect`
   * hands this session to the TUI as its `SessionController` as is.
   */
  opened(): boolean {
    return this.id !== null;
  }

  /** How many of my queued rows stay on the daemon if this session stops being followed now (QN2). */
  stayingRows(): number {
    const state = this.queued;
    return state ? stayingRows(state, this.mine, this.handedBack) : 0;
  }

  /**
   * Stop following this session WITHOUT ending it (`session/detach`): it runs
   * on daemon-side for any client (turn, jobs, asks, queue). Later sends are
   * refused like after `close()`. Once the daemon answered, a foreign turn's
   * stream ends with no outcome (never a guessed `turn_end`) and what was held
   * for `watch` is dropped. While the first open is in flight, the detach
   * follows it; before any open, nothing exists daemon-side. Rejects only
   * `MethodNotFound` (an older daemon): nothing changed, sends work again.
   */
  async detach(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    let id = this.id;
    if (!id && this.opening) {
      id = await this.opening.then(
        (opened) => opened,
        () => null,
      );
    }
    if (id) {
      try {
        await this.client.detachSession(id);
      } catch (error) {
        this.closed = false;
        throw error;
      }
    }
    this.unsubscribeQueue?.();
    this.unsubscribeQueue = null;
    this.watcher = null;
    this.unwatched = [];
    this.streaming = null;
    if (this.foreign) {
      this.closeWithoutOutcome(this.foreign);
    }
  }

  /**
   * This session's skills, read again from disk by the daemon (`session/skills`,
   * docs/feat/skills-hot-reload.md). Before the first send there is no
   * daemon-side session: the skills a session created now would have — what
   * that send's `/name` is checked against. While that send (or the eager
   * attach) is still opening it, waits for the id.
   */
  async skills(): Promise<SessionSkillsResult> {
    const id = this.id ?? (this.opening ? await this.opening : null);
    return this.client.sessionSkills(id ?? undefined);
  }

  /**
   * This session's built-in tools (`session/tools`, docs/feat/tool-toggles.md
   * D6): group, heuristic token cost, switch. Before the first send there is no
   * daemon-side session: the tools a session created now would have. While the
   * eager attach is still opening it, waits for the id.
   */
  async tools(): Promise<SessionToolsResult> {
    const id = this.id ?? (this.opening ? await this.opening : null);
    const result = await this.client.sessionTools(id ?? undefined);
    if (id === null && this.isLazy()) {
      // What the HOST will apply at the create (a pod's `tools.enabled`): the
      // preview must show it, or a row says "on" for a tool the create turns
      // off (tool-toggles review note, D2/D3).
      const disabled = result.tools.filter((t) => t.disabled === true).map((t) => t.name);
      this.hostDisabledTools = [...disabled];
      this.emitCapabilities(this.preview());
    }
    return result;
  }

  /**
   * The context the daemon counts for this session (`session/context`,
   * docs/feat/tui-target-badge.md): exact when its provider can count, else an
   * estimate. Before the first send there is no daemon-side session: the fresh
   * conversation a session created now would send. While the eager attach is
   * still opening the session, waits for the id.
   */
  async context(): Promise<SessionContextResult> {
    let id = this.id ?? (this.opening ? await this.opening : null);
    // An attach not opened yet (the TUI asks before its eager open): open it
    // first and count THAT history — never a fresh empty conversation. A failed
    // attach rejects (no figure), it does not fall through.
    if (id === null && this.attach && this.desiredId !== undefined) {
      await this.open();
      id = this.id;
    }
    if (id !== null) {
      return this.client.sessionContext(id);
    }
    // A resumed session not opened yet: its seed is what the first prompt sends.
    return this.client.sessionContext(undefined, this.seedMessages);
  }

  /**
   * Reset the remote conversation in place. A RESUMED session nothing has
   * opened yet (`/clear` typed before any turn, docs/fix/clear-silent-noop.md)
   * holds its conversation only as this client's SEED, with nothing daemon-side
   * under its id: `openForReset` opens it exactly as the first prompt would,
   * and THAT is cleared — never a hollow `{0, 0}` with the chat and its context
   * untouched. A session with nothing to open (a fresh one) stays the plain
   * no-op: a clear never CREATES one.
   */
  async clear(): Promise<{ before: number; after: number }> {
    await this.openForReset();
    const id = this.id;
    if (!id) {
      return { before: 0, after: 0 };
    }
    return this.client.clear(id);
  }

  /**
   * The open a RESET (`/clear`, `/compact`) needs and no other path does: a
   * session whose conversation lives ONLY on the daemon side under an id this
   * client has not opened yet — a resumed one (its chat is this client's SEED)
   * or an attach whose eager dial is still in flight (`connect`, `attach`) — is
   * opened FIRST, exactly as the first prompt would, so the reset reaches the
   * real conversation and keeps a copy of what it drops. A separate step so the
   * caller can read the pre-clear history back FIRST (that read is what the fork
   * is made of) and arm its own bookkeeping only once the open has settled (its
   * attach snapshot would otherwise be read as another device's, review M1).
   * A fresh session with nothing to reset is never opened: a reset never
   * CREATES a session.
   */
  async openForReset(): Promise<void> {
    if (this.id !== null) {
      return; // already open: the ordinary path
    }
    if (this.attach) {
      await this.open(); // the eager attach (in flight, or now): that session, never created
      return;
    }
    if ((this.seedMessages?.length ?? 0) === 0) {
      return; // a fresh session: nothing daemon-side to reset
    }
    await this.openSeeded();
  }

  /**
   * Compact the remote conversation. A resumed session nothing has opened yet
   * holds its chat only as this client's SEED: the open comes first, exactly as
   * `/clear`'s does, so a compaction reaches the real conversation instead of
   * answering a hollow `{0, 0}` (review M2). A fresh session stays the plain
   * no-op: a compaction never CREATES one.
   *
   * `signal` (docs/feat/mobile-hub-commands.md C2, the TUI port's
   * `compact?(signal?)`): an abort sends `session/cancel` with NO `turnId` —
   * "whatever runs", a compaction included — and the daemon rejects it
   * `Cancelled` with the history untouched. Already aborted before the request:
   * nothing is sent, rejected `Cancelled` the same way. After it settled: nothing.
   */
  async compact(signal?: AbortSignal): Promise<CompactResult> {
    await this.openForReset();
    if (!this.id) {
      return { before: 0, after: 0 };
    }
    if (signal?.aborted) {
      throw new RpcError(DomainErrorCode.Cancelled, "compaction cancelled");
    }
    const id = this.id;
    const onAbort = (): void => this.client.cancel(id);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await this.client.compact(id);
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * Apply this client's carried settings to the session (`/settings sync`,
   * docs/feat/session-settings-apply.md). Null when no session is open yet: a
   * session opened later is created from these settings anyway.
   */
  async applySettings(): Promise<UpdateSettingsResult | null> {
    if (!this.id) {
      return null;
    }
    return this.client.updateSettings(this.id);
  }

  /**
   * The settings this session is expected to run: what this client last applied
   * to it (a pod switch's window, profile settings), else what the session was
   * opened with. `/settings` shows and `/settings sync` sends THIS, so a pick is
   * not read as drift and a sync keeps it (D3).
   */
  settingsInForce(): SessionSettings | undefined {
    return this.id === null ? undefined : this.client.settingsSentTo(this.id);
  }

  /** The session's settings as last reported: `open` false before it is opened. */
  settingsState(): { readonly open: boolean; readonly report?: SessionSettingsReport } {
    if (!this.id) {
      return { open: false };
    }
    const report = this.client.settingsOf(this.id);
    return { open: true, ...(report ? { report } : {}) };
  }

  /** The remote session's current history, or null if none was opened yet. */
  async snapshot(): Promise<readonly ChatMessage[] | null> {
    return this.id ? this.client.snapshot(this.id) : null;
  }

  /**
   * Queue a user message mid-turn (steering). Resolves when the daemon has
   * accepted it; REJECTS on a delivery failure (e.g. `MethodNotFound` from an
   * older remote daemon, or a transport drop) so the caller can reconcile its
   * optimistic pending entry. While the first send is still opening the
   * session it waits for the id (the turn is already running for the caller);
   * a no-op (resolved) before any send. `id`: the caller's key for this text
   * (a later `sendNow` cites it); a fresh one when omitted.
   */
  enqueue(
    text: string,
    id?: string,
    voice?: VoiceTurn,
    attachments?: MessageAttachmentBlocks,
  ): Promise<void> {
    // The turn the daemon runs (a foreign one: any device can steer it); an
    // own turn not started yet keeps its own id.
    const turnId = this.streaming ?? this.turnId;
    if (turnId === null) {
      return Promise.resolve();
    }
    const key = id ?? crypto.randomUUID();
    // Mine from now on: if the daemon ever returns this id, it is my text.
    if (!this.mine.has(key)) {
      this.mine.set(key, text);
    }
    if (this.id) {
      return this.client.enqueue(this.id, key, turnId, text, voice, attachments);
    }
    if (this.opening) {
      // A racing message behind a first send whose switches could not be applied
      // (F5): it is bound to that held turn, so it is refused with the same
      // error — never sent as a turn the person did not intend.
      return this.opening.then(async (id) => {
        // The first send's turn is installed before this resumes — and, if its
        // switches failed, it was already refused and no turn exists (F5). A
        // held turn means the message is bound to it: refused with the same
        // error, never sent as a turn the person did not intend.
        const held = this.heldFor(turnId);
        if (held !== null) {
          throw held;
        }
        return this.client.enqueue(id, key, turnId, text, voice, attachments);
      });
    }
    return Promise.resolve();
  }

  /**
   * Take queued rows back before the model reads them (docs/feat/queue-unqueue.md).
   * A removed row of mine is mine no more (the daemon never returns it). With
   * no daemon session, nothing was queued there to take back: every id
   * answers `delivered` ("not taken back"), never a fake `removed`.
   */
  async unqueue(ids: readonly string[]): Promise<UnqueueOutcome> {
    const id = this.id ?? (this.opening ? await this.opening : undefined);
    if (!id) {
      return { removed: [], delivered: [...ids] };
    }
    const outcome = await this.client.unqueue(id, ids);
    if (outcome !== "unsupported") {
      for (const key of outcome.removed) this.mine.delete(key);
    }
    return outcome;
  }

  /**
   * `opts.skill`: the user activates that skill (`/name`) with this prompt.
   * `opts.turnId`: the turn's id, minted by the caller (a detached run's relay
   * records it so the TUIs that take the run over own its turn,
   * docs/fix/detach-live.md B2); else a fresh one.
   * `opts.onAccepted`: called once when the daemon ACKS the prompt (it holds
   * the turn under its key: a retry is answered from its ledger, never run
   * twice), also for a retry of a turn that already ended; never on a
   * refusal. The ack can come long before the turn's first event
   * (docs/fix/mobile-chat-glitches.md, bug 2).
   */
  async *send(
    prompt: string,
    signal?: AbortSignal,
    opts: {
      readonly skill?: string;
      readonly turnId?: string;
      readonly attachments?: readonly AttachmentRef[];
      /** The prompt's attached PDFs (docs/feat/pdf-read.md D6); see `ActiveTurn.documents`. */
      readonly documents?: readonly DocumentContent[];
      /**
       * This turn came from voice mode (docs/feat/voice-conversation.md §4, C3):
       * the edge's own reasoning setting, read at send time. Absent → an
       * ordinary turn, whose frame carries no `voice` at all.
       */
      readonly voice?: VoiceTurn;
      readonly onAccepted?: () => void;
    } = {},
  ): AsyncGenerator<SessionEvent> {
    // Known before the first `await`, so a steer typed while the session is
    // still opening is already bound to this turn.
    const turnId = opts.turnId ?? crypto.randomUUID();
    this.turnId = turnId;
    this.mint(turnId);
    this.notePersonRequest(turnId, prompt);
    yield* this.runTurn(turnId, prompt, signal, opts);
  }

  /**
   * `session/send_now`: cancel the running turn (`target: "turn"`) or
   * compaction and start a new turn whose prompt is `messages` (`id`: the
   * `enqueue` key, if it was enqueued). Resolves on the daemon's ack with the
   * new turn's events: a `user_message` with the prompt the daemon actually
   * sent (none for a continuation, prompt ""), then the turn as `send` yields
   * it. REJECTS, with nothing changed, on a refusal: `MethodNotFound` (an
   * older daemon), `TurnInProgress`, `NoTurnRunning`, `InvalidParams` (no
   * messages). The events reject `Cancelled` if the turn was cancelled before
   * it started: it delivered nothing, so the caller restores its texts.
   * Enqueues keep binding to the old turn until it ends (the daemon carries
   * them over).
   *
   * Never a client-side guess (owner principle): with no live turn here (the
   * old one already ended, e.g. its `turn_end` arrived first) the request
   * still goes out, naming the last turn — the daemon decides: a turn with
   * the texts it did not get, a continuation, or `NoTurnRunning`. While the
   * first `send` is still opening the session it waits for the id. Refused
   * locally only when there is no daemon-side session or turn at all.
   *
   * `turnId`: the new turn's key, when the caller must name it before the ack
   * (the phone folds the turn under it — docs/fix/mobile-queued-stuck.md); a
   * fresh one when omitted.
   */
  async sendNow(
    messages: readonly SendNowMessage[],
    target: "turn" | "compaction",
    signal?: AbortSignal,
    turnId?: string,
  ): Promise<AsyncIterable<SessionEvent>> {
    if (messages.length === 0) {
      throw new RpcError(JsonRpcErrorCode.InvalidParams, "send-now needs at least one message");
    }
    if (this.closed) {
      throw new RpcError(DomainErrorCode.UnknownSession, "this session was closed");
    }
    // The first send's open resumes first (it awaited first): its turn is
    // installed and its prompt written before this request.
    const id = this.id ?? (this.opening ? await this.opening : null);
    if (this.closed) {
      throw new RpcError(DomainErrorCode.UnknownSession, "this session was closed");
    }
    this.refuseIfRemoteClosed();
    // A racing send-now behind a first send whose switches could not be applied
    // (F5): nothing runs to interrupt, and its texts must never go out as a turn
    // the person did not intend — refused with the same error.
    const heldTurn = this.streaming ?? this.turnId;
    if (this.opening === null && heldTurn !== null) {
      const held = this.heldFor(heldTurn);
      if (held !== null) {
        for (const key of restoredByRefusal(held, messages)) this.handedBack.add(key);
        throw held;
      }
    }
    // A streaming foreign turn is the current one too: the successor waits
    // for its end; the interrupt names the turn the daemon runs.
    const foreign = this.foreign && !this.foreign.ended ? this.foreign : null;
    const current = this.active && !this.active.ended ? this.active : foreign;
    const bound = this.streaming ?? this.turnId;
    if (!id || (target === "turn" && bound === null)) {
      throw new RpcError(DomainErrorCode.NoTurnRunning, "no turn is running");
    }
    if (this.next) {
      // Refused here, not by the daemon: the caller restores every text.
      const refusal = new RpcError(DomainErrorCode.TurnInProgress, "a send-now is already waiting");
      for (const key of restoredByRefusal(refusal, messages)) this.handedBack.add(key);
      throw refusal;
    }
    const interrupt: SendNowTarget =
      target === "turn" && bound !== null
        ? { kind: "turn", turnId: bound }
        : { kind: "compaction" };
    const turn: ActiveTurn = {
      turnId: turnId ?? crypto.randomUUID(),
      prompt: "",
      queue: new AsyncQueue<SessionEvent>(),
      toolNames: new Map(),
      shownTools: new Set(),
      reset: false,
      ended: false,
      acked: false,
      sent: false,
      abortWanted: false,
      sendNow: { interrupt, messages: [...messages] },
      started: false,
    };
    for (const m of messages) {
      if (!this.mine.has(m.id)) {
        this.mine.set(m.id, m.text);
      }
    }
    // Installed BEFORE the request goes out: the daemon may hand over (old
    // `turn_end`, then this turn's updates) before its ack arrives.
    const before = this.turnId;
    if (current) {
      this.next = turn;
    } else {
      this.install(turn);
    }
    // Esc cancels it like `send`'s, also before the ack (re-sent on the ack:
    // only then does the daemon hold the new turn) or before the caller iterates.
    const onAbort = (): void => {
      turn.abortWanted = true;
      this.client.cancel(id, turn.turnId);
    };
    signal?.addEventListener("abort", onAbort);
    try {
      await new Promise<void>((resolve, reject) => {
        this.sendPrompt(id, turn, (error) => (error === undefined ? resolve() : reject(error)));
      });
    } catch (error) {
      signal?.removeEventListener("abort", onAbort);
      // The caller restores the texts the daemon does not report holding: those
      // are given back already — a later `returned` of one is only reclaimed.
      for (const key of restoredByRefusal(error, messages)) {
        this.handedBack.add(key);
      }
      // Refused: the client is left as before the call.
      if (this.next === turn) {
        this.next = null;
      }
      if (this.active === turn) {
        // Installed (no turn to wait for, or promoted at the old turn's end):
        // its `unsupported` notices (idle ones it took, any since) go back to
        // the idle list, never dropped; nobody iterated its queue.
        this.active = null;
        this.turnId = before;
        const notices = turn.queue.takeBuffered().filter((e) => e.type === "unsupported");
        this.idleNotices = [...notices, ...this.idleNotices];
      }
      throw error;
    }
    return this.stream(turn, () => signal?.removeEventListener("abort", onAbort));
  }

  /** A send-now turn's events, until its end. */
  private async *stream(turn: ActiveTurn, done: () => void): AsyncGenerator<SessionEvent> {
    try {
      yield* turn.queue;
    } finally {
      done();
      if (this.active === turn) {
        this.active = null;
      }
    }
  }

  /** `turn` becomes the streamed one: steering binds to it from now on. */
  private install(turn: ActiveTurn): void {
    this.active = turn;
    this.turnId = turn.turnId;
    // Defensive: `install` only gets own turns today (foreign ones go through
    // `startForeign`).
    if (turn.foreign !== true) {
      this.mint(turn.turnId);
    }
    for (const notice of this.idleNotices.splice(0)) {
      turn.queue.push(notice);
    }
  }

  /** `ended` was the active turn: hand the stream to the waiting send-now, if any. */
  private promote(ended: ActiveTurn): void {
    if (this.settling === ended) {
      this.settling = null; // its real end arrived: nothing to hand over
      return;
    }
    const next = this.next;
    // A send-now on a foreign turn waits for ITS end (with no own turn in
    // flight: an own prompt that lost the slot promotes it when it fails).
    const own = this.active && !this.active.ended ? this.active : null;
    if (next && (this.active === ended || (ended.foreign === true && own === null))) {
      this.next = null;
      this.install(next);
    }
  }

  /** A send after another device closed (or deleted) the session: a clear refusal. */
  private refuseIfRemoteClosed(): void {
    if (this.remoteClosed) {
      throw new RpcError(
        DomainErrorCode.UnknownSession,
        this.closedByMe ? "this session was closed" : "this session was closed on another device",
      );
    }
  }

  private async *runTurn(
    turnId: string,
    prompt: string,
    signal?: AbortSignal,
    opts: {
      readonly skill?: string;
      readonly attachments?: readonly AttachmentRef[];
      /** The prompt's attached PDFs (docs/feat/pdf-read.md D6); see `ActiveTurn.documents`. */
      readonly documents?: readonly DocumentContent[];
      /**
       * This turn came from voice mode (docs/feat/voice-conversation.md §4, C3):
       * the edge's own reasoning setting, read at send time. Absent → an
       * ordinary turn, whose frame carries no `voice` at all.
       */
      readonly voice?: VoiceTurn;
      readonly onAccepted?: () => void;
    } = {},
  ): AsyncGenerator<SessionEvent> {
    if (this.closed) {
      throw new RpcError(DomainErrorCode.UnknownSession, "this session was closed");
    }
    this.refuseIfRemoteClosed();
    if (this.attach) {
      // An attach-only session is never created by a send: the attach first.
      await this.open();
    } else {
      await this.createOrAttach();
    }
    const id = this.id;
    if (id === null) {
      throw new RpcError(DomainErrorCode.UnknownSession, "the session is not open");
    }
    // A switch flipped before the first message could not be applied (F2): the
    // session IS open, so nothing is pending, but this prompt would run as if it
    // had been — refused BEFORE a turn is installed or a frame is written. The
    // held refusal belongs to THIS turn (and to any message racing it).
    const held = this.heldFor(turnId);
    if (held !== null) {
      throw held;
    }
    // A send never CLOBBERS a turn already in flight: the old turn would lose
    // its owner here, its `turn_end` would find no turn to end (`turnFor` does
    // not see it), and its stream would never settle — the session stays
    // "running" for ever and every later send is queued or refused (the
    // owner's engine-restart repro). Refused with the daemon's own code, so a
    // caller that handles a daemon refusal handles this one too.
    if (this.active !== null && !this.active.ended) {
      throw new RpcError(DomainErrorCode.TurnInProgress, "a turn is already running");
    }
    const turn: ActiveTurn = {
      turnId,
      prompt,
      ...(opts.skill !== undefined ? { skill: opts.skill } : {}),
      ...(opts.attachments !== undefined && opts.attachments.length > 0
        ? { attachments: opts.attachments }
        : {}),
      ...(opts.documents !== undefined && opts.documents.length > 0
        ? { documents: opts.documents }
        : {}),
      ...(opts.voice !== undefined ? { voice: opts.voice } : {}),
      queue: new AsyncQueue<SessionEvent>(),
      toolNames: new Map(),
      shownTools: new Set(),
      reset: false,
      ended: false,
      acked: false,
      onAccepted: opts.onAccepted,
      sent: false,
      abortWanted: false,
      started: false,
    };
    this.active = turn;
    for (const notice of this.idleNotices.splice(0)) {
      turn.queue.push(notice);
    }
    const onAbort = (): void => {
      turn.abortWanted = true;
      this.client.cancel(id, turn.turnId);
    };
    signal?.addEventListener("abort", onAbort);
    this.sendPrompt(id, turn);
    try {
      yield* turn.queue;
    } finally {
      signal?.removeEventListener("abort", onAbort);
      if (this.active === turn) {
        this.active = null;
      }
    }
  }

  /**
   * `prompt{turnId}`, or `send_now{turnId}` for a send-now turn (re-sent with
   * the same key after a drop: the daemon runs it once). `settled`: called
   * once the request is answered (no argument) or refused (the error).
   */
  private sendPrompt(id: string, turn: ActiveTurn, settled?: (error?: unknown) => void): void {
    const sent = (): void => {
      turn.sent = true;
    };
    const request = turn.sendNow
      ? this.client.sendNow(id, turn.turnId, turn.sendNow.interrupt, turn.sendNow.messages, sent)
      : this.client.prompt(
          id,
          turn.turnId,
          turn.prompt,
          sent,
          turn.skill,
          turn.attachments,
          turn.voice,
          turn.documents,
        );
    request.then(
      // A plain ack: the stream ends the turn. `ended` (a retried turn that
      // already finished — also while this client was away) ends it from the
      // ack; a no-op if the stream did.
      (ack) => {
        turn.acked = true;
        // Before `finish` (an `ended` ack): the caller learns "the daemon has
        // it" before the turn's end. Once only: a re-send's ack is the same key.
        const onAccepted = turn.onAccepted;
        turn.onAccepted = undefined;
        onAccepted?.();
        if (ack.ended) {
          this.finish(turn, ack.ended);
        } else if (turn.abortWanted) {
          // Esc before the daemon had the turn (e.g. while the link was down):
          // that cancel found nothing to cancel; now it does.
          this.client.cancel(id, turn.turnId);
        }
        settled?.();
      },
      (error) => {
        this.fail(turn, error);
        settled?.(error);
      },
    );
  }

  // --- the session's stream (SessionStreamListener) -----------------------

  /**
   * One ordered output of the session's stream. A turn-scoped update goes to
   * the turn the reducer stamped it with (`out.turn`) — own or foreign, never
   * "the active own turn" (an own prompt that lost the slot would show the
   * other turn's output). Session-level updates are never routed to a turn
   * (docs/feat/tui-foreign-turns.md B2).
   */
  output(out: StreamOutput): void {
    const old = this.active;
    const next = this.next;
    if (old && !old.ended && next && out.kind === "reset" && out.turn === next.turnId) {
      // A resync whose cut is past the hand-off: the old turn's `turn_end` is
      // behind the cut and will never stream. The successor takes the stream
      // now; the old turn ends with its REAL outcome from its re-sent prompt's
      // `ended` (`recovered` runs right after this reset). It is never guessed:
      // the successor started, so the daemon has the old turn's end cached.
      this.settling = old;
      this.next = null;
      this.install(next);
    }
    switch (out.kind) {
      case "reset":
        this.onReset(out);
        return;
      case "update":
        this.noteStarted(out.update);
        this.route(out.update, out.turn);
        return;
      case "error": {
        // A frame this client cannot act on (unknown mandatory, malformed):
        // fail the turn loudly, and cancel MY turns by id so the daemon does
        // not run them unobserved (my waiting send-now too). Another device's
        // turn only fails HERE: it is not mine to stop (F1,
        // docs/feat/connect-sessions.md). A settling turn is left to its prompt.
        const mine = [this.active, this.next].flatMap((turn) =>
          turn && !turn.ended ? [turn.turnId] : [],
        );
        this.failAll(out.error);
        const id = this.id;
        if (id) {
          for (const turnId of mine) this.client.cancel(id, turnId);
        }
        return;
      }
      case "unsupported": {
        // The reducer reports an unknown type once: shown in the turn that
        // streams, or kept for the next turn while idle — never dropped
        // (docs/feat/protocol-v10-forward-compat.md).
        const turn = this.streamedTurn();
        if (turn) {
          turn.queue.push({ type: "unsupported", kind: out.type });
        } else {
          this.idleNotices.push({ type: "unsupported", kind: out.type });
        }
        return;
      }
      case "turn_lost":
        // A settling old turn is not failed here: its re-sent `prompt` is in
        // flight, and `sessionCall` rejects it (a keyed call never crosses a
        // recreate), which fails it through `sendPrompt`.
        this.streaming = null;
        // A foreign turn died with the daemon's session too.
        if (this.foreign && !this.foreign.ended) {
          this.lostInFlight = true;
          this.fail(
            this.foreign,
            new RpcError(
              DomainErrorCode.UnknownSession,
              "the daemon lost the session; the turn in flight was not re-run",
            ),
          );
        }
        // The active turn, then (promoted by its failure) a waiting send-now.
        for (let lost = this.active; lost && !lost.ended; lost = this.active) {
          if (!lost.sent) {
            // Typed while the link was down: no daemon ever had it, so it is
            // not lost — it goes to the recreated session (`sessionCall`).
            return;
          }
          this.lostInFlight = true;
          this.fail(
            lost,
            new RpcError(
              DomainErrorCode.UnknownSession,
              "the daemon lost the session; the turn in flight was not re-run",
            ),
          );
        }
        return;
      case "failed":
        this.failAll(new Error(out.reason));
        return;
    }
  }

  /** The tracked turn (own or foreign) with this id, ended or not. */
  private turnFor(turnId: string): ActiveTurn | null {
    for (const turn of [this.settling, this.active, this.next, this.foreign]) {
      if (turn?.turnId === turnId) {
        return turn;
      }
    }
    return null;
  }

  /** The unended turn the stream shows running, else the own turn in flight. */
  private streamedTurn(): ActiveTurn | null {
    const streamed = this.streaming !== null ? this.turnFor(this.streaming) : null;
    if (streamed && !streamed.ended) {
      return streamed;
    }
    return this.active && !this.active.ended ? this.active : null;
  }

  /** A turn this session did not start: tracked, announced to the watcher, never sent. */
  private startForeign(
    turnId: string,
    prompt: string,
    attachments: readonly AttachmentRef[] | undefined,
    schedule: ScheduledRef | undefined,
    startedAt: number | undefined,
    joined: boolean,
  ): ActiveTurn {
    const turn: ActiveTurn = {
      turnId,
      prompt,
      queue: new AsyncQueue<SessionEvent>(),
      toolNames: new Map(),
      shownTools: new Set(),
      reset: false,
      ended: false,
      acked: false,
      sent: false,
      abortWanted: false,
      started: true,
      foreign: true,
    };
    this.foreign = turn;
    for (const notice of this.idleNotices.splice(0)) {
      turn.queue.push(notice);
    }
    // Its prompt, as the daemon sent it (none for a continuation, or for a
    // turn already running at a reset: the snapshot shows it). An image-only
    // prompt ("" + refs) IS pushed: the refs alone say what was asked.
    if (prompt !== "" || (attachments?.length ?? 0) > 0) {
      turn.queue.push({
        type: "user_message",
        text: prompt,
        ...(attachments !== undefined && attachments.length > 0 ? { attachments } : {}),
        // The scheduled wake that started it (S2 Review 1): one gate for both
        // doors (`firedScheduleRef`), never sanitizing in a component.
        ...firedScheduleRef(schedule, this.daemonWakes),
      });
    }
    this.raise({
      kind: "turn",
      turnId,
      events: turn.queue,
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(joined ? { joined: true as const } : {}),
      cancel: () => {
        if (this.id) this.client.cancel(this.id, turnId);
      },
    });
    return turn;
  }

  /**
   * A foreign turn that ended behind a resync's cut: its outcome is not known
   * here and is never guessed — its stream closes with no `turn_end` (the
   * snapshot shows what it did).
   */
  private closeWithoutOutcome(turn: ActiveTurn): void {
    if (turn.ended) {
      return;
    }
    turn.ended = true;
    turn.queue.close();
    this.promote(turn);
  }

  /** A snapshot replaced the history: into the turn running at the cut, else a `history` activity. */
  private onReset(out: Extract<StreamOutput, { kind: "reset" }>): void {
    const replaced = this.replaced;
    this.replaced = null;
    const lostTurn = this.lostInFlight;
    this.lostInFlight = false;
    if (replaced?.reason === "context_reset") {
      this.onContextReset(out, replaced.turnId, replaced.autoCompaction === true);
      return;
    }
    // A compaction holds the slot, so no own prompt can be in flight at its
    // barrier. A `/clear` does not: an own turn (a wake, a prompt) may start
    // between the barrier and this snapshot (docs/feat/clear-keeps-jobs.md,
    // review H2). That turn's updates are AFTER the barrier's seq, so it takes
    // the snapshot IN-TURN (below): never a separate replace that would later
    // wipe it from the screen.
    const compacted = replaced !== null && replaced.reason !== "clear";
    const shown = this.foreign;
    if (shown && !shown.ended && shown.turnId !== out.turn) {
      this.closeWithoutOutcome(shown);
    }
    this.streaming = out.turn;
    let turn: ActiveTurn | null = null;
    if (out.turn !== null) {
      // A resumed turn after a daemon restart, or one running when we
      // attached, streams no `turn_start`: the reset names it.
      turn =
        this.turnFor(out.turn) ??
        this.startForeign(out.turn, "", undefined, undefined, out.turnStartedAt, true);
    } else if (!compacted && this.active && !this.active.ended) {
      turn = this.active; // an own prompt not started at the cut (today's reset)
    }
    if (!turn || turn.ended) {
      // `replaced.reason` is `compact` or `clear` here: `context_reset` returned above.
      this.raise({
        kind: "history",
        messages: out.messages,
        ...(out.times ? { times: out.times } : {}),
        reason: replaced !== null ? replaced.reason : null,
        ...(lostTurn ? { lostTurn: true as const } : {}),
      });
      return;
    }
    // Everything shown is replaced by the snapshot; tool calls it already
    // lists are re-announced by the replay — shown once (upsert).
    turn.reset = true;
    if (out.turn === turn.turnId) {
      turn.started = true; // running at the cut: its prompt is in the snapshot
    }
    turn.shownTools = new Set(out.messages.flatMap((m) => (m.toolCalls ?? []).map((c) => c.id)));
    for (const m of out.messages) {
      for (const call of m.toolCalls ?? []) turn.toolNames.set(call.id, call.name);
    }
    turn.queue.push({
      type: "history_reset",
      messages: out.messages,
      ...(out.times ? { times: out.times } : {}),
      ...(lostTurn ? { lostTurn: true as const } : {}),
    });
  }

  /**
   * A context reset's snapshot: the model renewed its context INSIDE the turn
   * `resetIn` (the barrier's stamp). That turn's screen is KEPT — a
   * `context_reset` event appends the new history — and its updates past the
   * cut follow. An IN-TURN AUTO-COMPACTION arrives the same way but is a
   * compaction, not a renewal: the screen is kept and a separator marks the
   * point (its new history is the old one plus a summary, so appending it
   * would show the verbatim tail twice — review round 1 H1). A cut that no longer names it: it ended behind the cut (its
   * `turn_end` never streams) — a foreign one closes with no outcome, an own
   * one learns its REAL end by re-sending its prompt (same key: the daemon
   * answers `ended` from its cache; never guessed). Untracked: a `history`
   * activity that keeps the screen too. A newer turn running at the cut is
   * tracked as at any reset.
   */
  private onContextReset(
    out: Extract<StreamOutput, { kind: "reset" }>,
    resetIn: string | null,
    autoCompaction: boolean,
  ): void {
    const shown = this.foreign;
    this.streaming = out.turn;
    // Still running at the cut but not tracked here (its own consumer stopped
    // reading): taken up as at any reset, so its updates past the cut are not
    // dropped.
    const turn =
      resetIn === null
        ? null
        : (this.turnFor(resetIn) ??
          (out.turn === resetIn
            ? this.startForeign(resetIn, "", undefined, undefined, undefined, true)
            : null));
    if (turn && !turn.ended) {
      // The calls it lists are shown by the event: a replayed `tool_call` is not shown again.
      for (const m of out.messages) {
        for (const call of m.toolCalls ?? []) {
          turn.toolNames.set(call.id, call.name);
          turn.shownTools.add(call.id);
        }
      }
      turn.queue.push({
        type: "context_reset",
        messages: out.messages,
        ...(autoCompaction ? { cause: "auto_compact" as const } : {}),
      });
      if (out.turn !== turn.turnId) {
        this.endedBehindCut(turn);
      }
    } else {
      this.raise({
        kind: "history",
        messages: out.messages,
        ...(out.times ? { times: out.times } : {}),
        // An auto-compaction is a COMPACTION to a frontend: the transcript stays
        // and its separator marks the point (H1); only the model's own reset
        // appends the new history.
        reason: autoCompaction ? "compact" : "context_reset",
      });
    }
    if (shown && !shown.ended && shown.turnId !== out.turn) {
      this.closeWithoutOutcome(shown);
    }
    if (out.turn !== null && out.turn !== resetIn) {
      const running =
        this.turnFor(out.turn) ??
        this.startForeign(out.turn, "", undefined, undefined, out.turnStartedAt, true);
      running.started = true; // running at the cut: its prompt is in the snapshot
    }
  }

  /** `turn` ended behind a cut: its outcome comes from the daemon, never a guess. */
  private endedBehindCut(turn: ActiveTurn): void {
    if (turn.foreign) {
      this.closeWithoutOutcome(turn);
      return;
    }
    // An ack still in flight carries `ended` itself.
    const id = this.id;
    if (
      id &&
      turnRecovery({ recreated: false, ended: turn.ended, acked: turn.acked }).resendPrompt
    ) {
      this.sendPrompt(id, turn);
    }
  }

  /**
   * The calls of the running turn that STARTED, as the daemon streamed them
   * (`running` precedes each start in stream order): what a cut labels
   * "Interrupted"; every other unanswered call "Not run".
   */
  runningCalls(): ReadonlySet<string> {
    return new Set(this.started);
  }

  /** Record a start signal (or forget the last turn's) at receipt. */
  private noteStarted(update: SessionUpdate): void {
    if (update.type === "turn_start") {
      this.started.clear();
    } else if (update.type === "tool_call_phase" && update.phase === "running") {
      this.started.add(update.toolCallId);
    }
  }

  /** One applied update: by its turn (`turnId`, the reducer's stamp), or session-level. */
  private route(update: SessionUpdate, turnId: string | null): void {
    switch (update.type) {
      case "turn_start": {
        this.streaming = update.turnId;
        const own = this.turnFor(update.turnId);
        if (own) {
          if (!own.ended) this.onUpdate(own, update);
          return;
        }
        this.startForeign(
          update.turnId,
          update.prompt,
          update.attachments,
          update.schedule,
          undefined,
          false,
        );
        return;
      }
      case "turn_end": {
        if (this.streaming === update.turnId) {
          this.streaming = null;
        }
        // None tracked: a foreign send-now that never started (it delivered nothing).
        const turn = this.turnFor(update.turnId);
        if (turn && !turn.ended) this.onUpdate(turn, update);
        return;
      }
      case "session_closed":
        this.onClosed(update.reason);
        return;
      case "history_replaced":
        // The barrier: the next reset is its snapshot (a daemon fact, never a guess).
        this.replaced = {
          reason: update.reason,
          turnId,
          ...(update.cause === "auto_compact" ? { autoCompaction: true as const } : {}),
        };
        return;
      // Owned elsewhere: the permission router (the dialog), the job-exit, the
      // title, the queue and the sub-agent list listeners (they fire even while idle).
      case "permission_request":
      case "permission_resolved":
      case "session_title":
      case "queued":
      case "subagents":
      case "jobs":
      case "schedules":
      case "apps":
      case "previews":
      case "desktop_lease":
      case "subagent_notify":
      case "subagent_message":
        return;
      // The job-exit listeners own it too, but a frontend that draws the
      // transcript takes it HERE, in order with histories and turns: a side
      // listener would fire before a queued history, which then wipes the line
      // (docs/fix/job-end-parity.md). Same gate as the listeners'.
      case "background_exit":
        this.raise({ kind: "job_end", exit: exitNoticeOf(update) });
        return;
      default: {
        // Turn-scoped: always inside its turn's brackets (T-B0), so a null or
        // untracked stamp is dropped.
        const turn = turnId !== null ? this.turnFor(turnId) : null;
        if (turn && !turn.ended) this.onUpdate(turn, update);
      }
    }
  }

  /** Closed daemon-side: every open turn ends (each got `turn_end{cancelled}` before), then the notice. */
  private onClosed(reason: EndReason): void {
    this.remoteClosed = true;
    this.streaming = null;
    // This client's own runtime-level close (`closeSessions`: a hop's `dispose`, quit).
    this.closedByMe = this.id !== null && this.client.closingByMe(this.id);
    this.failAll(new RpcError(DomainErrorCode.UnknownSession, "the session was closed"));
    if (!this.closed && !this.closedByMe) {
      // Not after my own `close` (`/clear`) nor this client's: that is no news to this device.
      this.raise({ kind: "closed", reason });
    }
  }

  /** Back after a drop or a forced reopen: re-send what the link may have lost. */
  recovered(info: { readonly recreated: boolean }): void {
    const id = this.id;
    if (!id) {
      return;
    }
    // An auto-accept set the drop left unacknowledged goes out again.
    this.autoAcceptHandle.recovered();
    // The old turn first: its ack can end it (and promote the send-now). A
    // settling old turn learns its real end the same way.
    for (const turn of [this.settling, this.active, this.next]) {
      if (turn && turnRecovery({ ...info, ended: turn.ended, acked: turn.acked }).resendPrompt) {
        this.sendPrompt(id, turn);
      }
    }
  }

  /** Ended or deleted daemon-side while the link was down (the reconnect's refusal, by code). */
  ended(reason: EndReason): void {
    this.onClosed(reason);
  }

  /** The link is gone for good: the turn's outcome can never arrive. */
  linkClosed(error: Error): void {
    this.autoAcceptHandle.dropped();
    this.failAll(error);
  }

  /**
   * Fail the active turn, then the send-now its failure promoted. A settling
   * old turn is left to its in-flight `prompt`: on a dead link or a failed
   * session `sessionCall` rejects it (`whenLive`); on an `error` frame (the
   * link is fine) its real end still arrives — failing it would be a guess.
   */
  private failAll(error: unknown): void {
    // A foreign turn too: its outcome can never arrive either.
    if (this.foreign && !this.foreign.ended) {
      this.fail(this.foreign, error);
    }
    for (let turn = this.active; turn && !turn.ended; turn = this.active) {
      this.fail(turn, error);
    }
  }

  /** One update of `turn` (`route` picked it by id; session-level ones never get here). */
  private onUpdate(turn: ActiveTurn, update: SessionUpdate): void {
    if (update.type === "turn_start") {
      // Our own prompt is already on screen — unless a reset replaced the
      // screen before the replay re-delivered it. A send-now's prompt is never
      // on screen: the daemon's is what it sent (texts it injected meanwhile
      // are left out; "" for a continuation). Another turn's: ignored.
      if (update.turnId === turn.turnId) {
        if (turn.sendNow) {
          turn.started = true;
        }
        if ((turn.sendNow || turn.reset) && (update.prompt !== "" || hasRefs(update.attachments))) {
          turn.queue.push({
            type: "user_message",
            text: update.prompt,
            ...(hasRefs(update.attachments) ? { attachments: update.attachments } : {}),
            // Same gate as `startForeign` (a wake turn this session DID start,
            // re-delivered after a reset).
            ...firedScheduleRef(update.schedule, this.daemonWakes),
          });
        }
      }
      return;
    }
    if (update.type === "turn_end") {
      if (update.turnId === turn.turnId) {
        this.finish(turn, update);
      }
      return;
    }
    // Owned elsewhere: the permission router (the dialog), the job-exit, the
    // title, the queue and the sub-agent list listeners (they fire even while idle).
    if (
      update.type === "permission_request" ||
      update.type === "permission_resolved" ||
      update.type === "background_exit" ||
      update.type === "session_title" ||
      update.type === "queued" ||
      update.type === "subagents" ||
      update.type === "jobs" ||
      update.type === "schedules" ||
      update.type === "apps" ||
      update.type === "previews" ||
      update.type === "desktop_lease" ||
      update.type === "subagent_notify" ||
      update.type === "subagent_message"
    ) {
      return;
    }
    if (update.type === "tool_call" && turn.shownTools.has(update.toolCallId)) {
      turn.toolNames.set(update.toolCallId, update.title);
      return; // already shown by the reset
    }
    const event = updateToEvent(update, turn.toolNames);
    if (event) {
      turn.queue.push(event);
    }
  }

  // The turn ends from the stream (`turn_end` with OUR turnId), whatever the
  // order of the ack and the turn's updates: a model that yields without
  // awaiting can finish the whole turn before the ack frame is sent.
  private end(turn: ActiveTurn, outcome: TurnEnd): void {
    if (turn.ended) {
      return;
    }
    turn.ended = true;
    if (outcome.stopReason === "error") {
      // Same class the old `prompt` rejection had, so the TUI renders it alike —
      // named, so a consumer can tell the model's failure from a lost link. A turn
      // the DAEMON cut (a restart) is not one: it keeps the plain `RpcError`.
      const code = outcome.error?.code ?? JsonRpcErrorCode.InternalError;
      const message = this.client.laptopText(outcome.error?.message ?? "turn failed");
      turn.queue.fail(
        DAEMON_CUT_CODES.has(code)
          ? new RpcError(code, message)
          : new TurnFailedError(code, message),
      );
    } else {
      turn.queue.push({ type: "turn_end", reason: stopReasonFromProtocol(outcome.stopReason) });
      turn.queue.close();
    }
    this.promote(turn);
  }

  /**
   * The daemon's end of `turn` (stream or ack). A send-now turn cancelled
   * before it started delivered nothing (the `session/send_now` contract):
   * its events reject `Cancelled` so the caller restores its texts. The end's
   * `delivered` is the daemon's fact and decides; a seen `turn_start` is only
   * the fallback for an older daemon (no field) — a resync can hide one, so
   * the fallback restores rather than risk a loss.
   */
  private finish(turn: ActiveTurn, outcome: TurnEnd): void {
    const undelivered =
      outcome.delivered !== undefined
        ? !outcome.delivered
        : !turn.started && outcome.stopReason === "cancelled";
    if (turn.sendNow && undelivered) {
      // Its caller restores the send-now's texts: given back. Any other row of
      // mine comes back only as the daemon's `returned` fact — a caller that
      // also restored it itself dedupes it (review F1: a guess here lost the
      // rows the caller no longer held).
      for (const m of turn.sendNow.messages) this.handedBack.add(m.id);
      this.fail(
        turn,
        new RpcError(DomainErrorCode.Cancelled, "send-now cancelled before it started"),
      );
      return;
    }
    this.end(turn, outcome);
  }

  private fail(turn: ActiveTurn, error: unknown): void {
    if (turn.ended) {
      return;
    }
    turn.ended = true;
    turn.queue.fail(error);
    this.promote(turn);
  }
}
