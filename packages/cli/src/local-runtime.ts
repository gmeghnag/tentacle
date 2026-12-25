import { createHash } from "node:crypto";
import { hostname as osHostname } from "node:os";
/**
 * The local session runtime built on the RPC stack — the same `RemoteClient` ↔
 * `Connection` path used for remote daemons, but with the daemon in-process
 * (over a worker port, or an in-memory pipe in tests). This is the "TUI always
 * over RPC" lever: the agent loop + tool execution run on the daemon side, so
 * the render thread never janks, and the main thread owns persistence.
 *
 * The daemon owns the live conversation but NOT the on-disk store: at each
 * committed round, turn end and compaction we read its log back
 * (`session/log`) and write the entries to the session's `<uid>.jsonl` here
 * (docs/feat/session-log-laptop-store.md). The main also owns the session uid
 * (passed into `session/open`), so a resumed session keeps its file.
 *
 * Sessions outlive connections daemon-side, so this runtime closes what it
 * opened: the previous session on `/clear` (`SessionController.close`), every
 * session still open on `dispose` — the same on every runtime (AGENTS §7).
 */
import { type SessionRecord, type TitleState, recordTitleState } from "@tentacle/agent";
import {
  AttachTimeoutError,
  type Clock,
  type DaemonKind,
  type ImageModelScope,
  LAPTOP_IMAGE_BYTES,
  type LinkStatus,
  type NamedModels,
  type PodModelSwitches,
  type ReadBack,
  RemoteClient,
  type RemoteSession,
  type SessionEvent,
  imagesToRestore,
} from "@tentacle/client";
import type { TentacleConfig } from "@tentacle/config";
import {
  type AttachmentRef,
  type AutoAcceptMode,
  type ChatMessage,
  type JobController,
  type JobStatus,
  type ModelProvider,
  type Notice,
  type PermissionBroker,
  info,
  warning,
} from "@tentacle/core";
import { type AppsService, forkWrite, forkableMessages } from "@tentacle/daemon";
import { applyGroupMessage } from "@tentacle/exec";
import {
  APPS_CLOSE_WAIT_MS,
  APPS_EXIT_WAIT_MS,
  type ArtifactListResult,
  type ArtifactMeta,
  type DocumentContent,
  DomainErrorCode,
  type HandoverCarry,
  type McpServerStatus,
  type MessageAttachmentBlocks,
  type SessionListParams,
  type SessionListResult,
  type SessionSettings,
  type SessionTitle,
} from "@tentacle/protocol";
import { extractPdf, laptopToolArguments } from "@tentacle/tools";
import { type DuplexChannel, type MessageEndpoint, messagePortChannel } from "@tentacle/transport";
import type { SessionController } from "@tentacle/tui";
import { createSettingsNotifier } from "./carried-settings.ts";
import { logDaemonError } from "./daemon-log.ts";
import { type GuardReport, readGuardFailure } from "./guard-failure.ts";
import { type HooksTrustStore, createHooksTrustResolver, fileTrustStore } from "./hooks-trust.ts";
import { artifactsToKeep } from "./laptop-artifacts.ts";
import {
  type DurableImages,
  LaptopKeeper,
  keepFailedNotice,
  keptBytes,
  restoreImages,
  restoreNotice,
} from "./laptop-blobs.ts";
import { createPodAppsProxy } from "./pod-apps.ts";
import { tildePath } from "./pod-stderr-log.ts";
import { type OwnUse, type ResidentUse, ownUseOf, residentUseOf } from "./relay-state.ts";
import { type Message, type Voice, createVoice, msg } from "./say.ts";
import { wireCapabilities } from "./session-capabilities.ts";
import type { SessionSaver } from "./session-saver.ts";
import {
  type SettingsLine,
  changedNotice,
  settingsCommandLines,
  syncedLines,
  updateFailureLine,
} from "./settings-view.ts";
import { untrustedText } from "./untrusted-text.ts";
import { APP_VERSION, CLIENT_INFO } from "./version.ts";
import type { WorkerBootstrap } from "./worker-bootstrap.ts";

/** Built once from the tool schemas (pure). */
const LAPTOP_TOOL_ARGUMENTS = laptopToolArguments();

export interface LocalRuntime {
  readonly createSession: () => PersistingController;
  /**
   * A read-only `JobController` view: only `onExit` is live (backed by the
   * daemon's background-exit stream), so the TUI surfaces job exits in the
   * worker path exactly as it does in-process. The mutating methods are never
   * called by the frontend (jobs are started/read/killed daemon-side).
   */
  readonly jobs: JobController;
  /** The link's status, for the TUI's StatusBar ("reconnecting…", "disconnected: …"). */
  readonly link: { onLinkStatus(listener: (status: LinkStatus) => void): () => void };
  /** The daemon's MCP servers, probed live (`mcp/status`, the TUI's `/mcp`). */
  readonly mcpStatus: () => Promise<readonly McpServerStatus[]>;
  /**
   * Wait (bounded) for the pending post-turn saves, close the open sessions
   * daemon-side, then the transport. Await it before exiting.
   */
  dispose(): Promise<void>;
  /**
   * The WORKER runtime only: this process is leaving, so every app its sessions
   * published goes offline now (docs/fix/apps-down-on-exit.md). The sessions
   * stay open. Bounded by `maxMs`; never rejects.
   */
  readonly appsOffline?: (maxMs: number) => Promise<void>;
  /**
   * `dispose` for a client that leaves a session for a later one (the relay,
   * docs/feat/detached-relay.md): the same saves and teardown, but the open
   * sessions are DETACHED, never closed — alone on a session, `dispose` ends it.
   */
  release(): Promise<void>;
  /**
   * Attach to the LIVE session `id` (`session/open` with no `create`, no
   * messages: docs/feat/detached-handover.md) and make it the next
   * `createSession`'s. `record` (its laptop copy, if any) gives only the saved
   * `createdAt` and title. Resolves false when the daemon does not know `id`
   * (`UnknownSession`): nothing was created and the runtime's seed is intact,
   * so the next `createSession` takes the seeded path. Any other error rejects.
   * `adoptTurn`: the run's turn id (its relay minted it, owner.json carries it):
   * that controller owns it too, so auto-accept may answer its asks
   * (docs/fix/detach-live.md B2); no other session does.
   * `reopen`: an ARCHIVED session on the daemon is revived (`session/open{reopen}`,
   * docs/feat/remote-access-ra6.md D2) — a person's explicit `--resume` of it.
   * `adopt`: an attach that CLAIMS the file (`session/open{adopt}`, D6) — the
   * marker the daemon never took. Unlike `adopt()` the controller is kept for the
   * next `createSession`, exactly as a plain attach is.
   */
  attachTo(
    id: string,
    record: SessionRecord | null,
    opts?: { readonly adoptTurn?: string; readonly reopen?: true; readonly adopt?: true },
  ): Promise<boolean>;
  /**
   * After `attachTo` resolved false: open the seeded session NOW
   * (`openSeeded`: create-or-attach, atomic daemon-side) and make it the next
   * `createSession`'s, so every TUI of a run reopened after a close is on ONE
   * live session from the start (docs/fix/detach-live.md KO 4). Rejects as
   * the open does; then nothing is kept and the next `createSession` is lazy.
   * `record` (given, `null` included) replaces the runtime's startup seed: the
   * laptop copy as read NOW, never one from before a slow dial (R8).
   * Resolves the opened controller. `claim`: the caller takes it, so it is NOT
   * kept for the next `createSession` (a racing one gets a fresh session and
   * can never steal it — a hop's hand-over, docs/fix/session-hop-live.md F2).
   */
  openSeeded(
    record?: SessionRecord | null,
    opts?: {
      readonly claim?: boolean;
      /** The carry a daemon release wrote into the marker (D5): wakes + auto-accept. */
      readonly carry?: HandoverCarry;
    },
  ): Promise<PersistingController>;
  /**
   * Open the session `id` this laptop HANDED to the daemon
   * (`session/open{adopt}`, docs/feat/remote-access-ra3.md design 3): the daemon
   * CLAIMS the uid under its lock and answers with the log's own history — no
   * message crosses the wire. Claimed by the caller (never kept for the next
   * `createSession`), as `openSeeded({claim})`. A rejection drops the controller
   * and rejects: the file's owner is unchanged by it (the claim is a CAS).
   */
  adopt(id: string): Promise<PersistingController>;
  /**
   * Hand this session BACK to the laptop (`session/release`, design 7): the
   * daemon writes its last entry, flips the file to `host: "laptop"`, then
   * answers. Unlike `close` it REJECTS — a refused release (`ReleaseRefused`)
   * changed nothing; a link error means the answer was lost, so the caller
   * re-reads the sidecar.
   */
  releaseOwn(id: string): Promise<void>;
  /**
   * Pause (`on`) or resume this session's armed scheduled wakes on the worker
   * (docs/feat/hop-carry-schedules.md D3): `on` answers the carry AS OF the
   * hold, `off` re-arms the same table. A session this runtime does not hold
   * rejects (`UnknownSession`).
   */
  hold(id: string, on: boolean): Promise<HandoverCarry>;
  /**
   * The quit of a client of a shared session: one last read-back of every open
   * session (a foreign turn is saved only at its end), the pending saves, then
   * the saves are sealed (a read in flight or a turn's end after this reports
   * nothing: the close ends it, docs/fix/detach-live.md A3), then
   * `session/close` — `ifLast` unless `closeForAll` (a confirmed `/quit`: it
   * ends the session for every client) — a drain of the model calls this
   * client serves (bounded: another client's turn would fail with them; a
   * close aborts them at once), then the transport.
   * `saved`: that read-back answered and its write reached the laptop copy (a
   * session that already ended, closed by another client, is not a failed
   * save: the closer saved it); false: the sessions are DETACHED instead, a
   * close would end what may be their only copy. `sessionsKept`: the sessions
   * the daemon did not confirm it closed.
   */
  quit(opts?: {
    readonly closeForAll?: boolean;
    /**
     * This quit is the last client of its sessions (a lone `/quit`): the
     * `ifLast` close ends them, so the saved history is closed like a
     * `closeForAll`'s (docs/fix/detach-live.md Q2).
     */
    readonly ending?: boolean;
  }): Promise<{ readonly sessionsKept: number; readonly saved: boolean }>;
  /**
   * Put `id`'s conversation on the laptop's disk NOW, without sealing or
   * closing anything (docs/feat/session-hop.md D1 step 3): one last read-back
   * of every open session (a foreign turn is saved only at its end), bounded,
   * then the pending saves. `true` only when the daemon answered AND `id`'s
   * own copy is clean (`SessionSaver.cleanFor`) — a failed save of ANOTHER uid
   * is not this session's business (review M1). The runtime stays live either
   * way: a hop that fails after this rolls back onto it.
   */
  freeze(id: string): Promise<boolean>;
  /**
   * The relay handing its session over (docs/feat/detached-handover.md): from
   * now on nothing is saved (the TUIs save it), so its last write precedes the
   * ack and none follows it.
   */
  stopSaving(): void;
  /** Every pending post-turn save done (bounded, never rejects). */
  flushed(): Promise<void>;
  /**
   * Synchronous, for an exit net (docs/fix/detach-live.md R6): every session's
   * `saveConfirmed` and the saver `clean`, i.e. the laptop holds the latest
   * state. False once saving stopped (a hand-over: the TUIs save it).
   */
  saveConfirmed(): boolean;
  /**
   * `saveConfirmed` for ONE uid (docs/feat/session-hop.md D1 step 4(b)): that
   * session's own read-back answered and no write of it is pending or failed.
   * A hop requires this of the TARGET before it commits — another uid's
   * failure must not decide it (review M1).
   */
  saveConfirmedFor(id: string): boolean;
  /**
   * Whether a controller of this runtime holds `id` — i.e. this runtime may
   * have history for it that the laptop file does not (docs/feat/session-hop.md
   * D1 step 2/3): an absent file is "nothing persisted" only when this is
   * false. Synchronous and local: no daemon round trip decides it.
   */
  holdsSession(id: string): boolean;
  /**
   * Seal every open controller (docs/feat/session-hop.md D1 step 5): a turn
   * ending after this, or a read still in flight, reports nothing more. The
   * session stays open — the close comes with `dispose` — so the TUI still
   * holds a live session if the commit path itself throws.
   */
  sealSessions(): void;
  /**
   * Our OWN `id` on this daemon and who else is there, from ONE fresh
   * `session/list` read before any open (docs/feat/session-hop.md D1 step 4(a),
   * D7b); `null` when it is not the whole truth.
   */
  ownUse(id: string): Promise<OwnUse | null>;
  /**
   * The daemon session's OWN cwd (its `session/list` entry): where its tools
   * run — `/` in an attached pod whose folder is not shared. `null` when it is
   * not listed or the read fails (docs/fix/session-hop-live.md D4).
   */
  sessionCwd(id: string): Promise<string | null>;
  /**
   * End `id` on THIS daemon for good before it is reseeded elsewhere
   * (docs/feat/session-hop.md D1 step 4(a)). Resolves `true` only when the
   * daemon confirmed the close (a `session/list` read right after no longer
   * lists it): anything else means the old copy may still be there, and the
   * hop must refuse rather than attach it.
   */
  closeOwn(id: string): Promise<boolean>;
  /**
   * The typed `/quit` of a session THIS runtime holds on a daemon
   * (docs/feat/session-verbs.md D3, docs/feat/tui-detach.md's owner amendment):
   * `session/close` of `id` — `ifLast` unless the person answered «close it for
   * all» (`forAll`), so an unconfirmed quit DETACHES rather than ending a
   * session another client still holds. The frame is out before the exit tears
   * the transport down (fire and forget), and the daemon's answer is what the
   * next load reads — it RESOLVES that answer (`closed: true` only when the
   * session really ended) so the exit line can tell the truth (review round 4
   * MEDIUM 2); never rejects.
   */
  quitSession(id: string, opts?: { readonly forAll?: boolean }): Promise<boolean>;
  /** `RemoteClient.modelIdle`: the model calls this runtime serves are over, or `ms` passed. */
  modelIdle(ms: number): Promise<void>;
  /**
   * Job exits no turn has flushed, as the open sessions' opens reported them
   * (`RemoteClient.unflushedExits`): above 0 the TUI starts a wake turn
   * (docs/fix/attach-unflushed-exits.md). 0 before `attachTo`.
   */
  unflushedExits(): number;
  /** `id`'s running background jobs, `null` if they cannot be read. */
  sessionJobs(id: string): Promise<number | null>;
  /**
   * Who uses the daemon besides `id`, and how `id` stands, `null` if it cannot
   * be told; `ownMayBeAbsent`: `residentUseOf`'s (a TUI's quit).
   */
  residentUse(
    id: string,
    opts?: { readonly ownMayBeAbsent?: boolean },
  ): Promise<ResidentUse | null>;
  /** One page of the daemon's sessions (`session/list`, the ACP `session/list`). Rejects as the client does. */
  sessionList(params?: SessionListParams): Promise<SessionListResult>;
  /**
   * Stop following `id` (`session/detach`): seal its controller and forget it
   * here, then ask the daemon — the session stays live for every other client.
   * A rejection (`MethodNotFound` on an older daemon) propagates to the caller.
   */
  detachSession(id: string): Promise<void>;
}

/**
 * A client-side `JobController` whose only live capability is `onExit`.
 *
 * Exported for `connect` (docs/fix/connect-functest-batch.md item A): the TUI's
 * ONE exit handler (where a shell job's outcome and `endedAt` are stamped) is
 * fed by `jobs.onExit`, so a runtime that hands the TUI no `jobs` leaves a
 * finished job's drawer on the `✗ stopped` fallback, counting forever. Every RPC
 * runtime that has a `RemoteClient` uses THIS view — never a second copy.
 */
export function remoteJobsView(client: RemoteClient): JobController {
  return {
    start() {
      throw new Error("jobs are managed daemon-side; the client cannot start one");
    },
    read: () => undefined,
    kill: () => false,
    list: () => [],
    dispose: () => {},
    onStart: () => () => {},
    onExit: (listener) =>
      client.onBackgroundExit((n) =>
        listener({
          id: n.jobId,
          command: n.command,
          status: n.status as JobStatus,
          exitCode: n.exitCode,
          startedAt: Date.now(),
          // The launch labels the exit carries (docs/feat/job-rows-s3.md D5):
          // s1's `description`/`callId` and s3's `name`, so an exit notice reads
          // like the transcript row it closes.
          ...(n.description !== undefined ? { description: n.description } : {}),
          ...(n.callId !== undefined ? { callId: n.callId } : {}),
          ...(n.name !== undefined ? { name: n.name } : {}),
          ...(n.agent ? { agent: n.agent } : {}),
        }),
      ),
  };
}

/** How long `dispose` waits for the pending post-turn saves before closing the sessions. */
export const FLUSH_ON_EXIT_TIMEOUT_MS = 3000;
/** How long `quit` lets a model call it serves finish for the clients that stay (probe I). */
export const QUIT_MODEL_DRAIN_MS = 10_000;

/** A `SessionController` whose post-turn saves can be awaited. */
export interface PersistingController extends SessionController {
  /** `RemoteSession.send`: `opts.turnId` mints the turn's id (a relay's run, B2); `opts.attachments` are the prompt's image refs. */
  send(
    prompt: string,
    signal?: AbortSignal,
    opts?: {
      readonly skill?: string;
      readonly turnId?: string;
      readonly attachments?: readonly AttachmentRef[];
      /** The prompt's attached PDFs (docs/feat/pdf-read.md D6). */
      readonly documents?: readonly DocumentContent[];
    },
  ): AsyncIterable<SessionEvent>;
  /** `RemoteSession.attachImage`: the ref a prompt then names (docs/feat/attachments-tui.md D4). */
  attachImage: RemoteSession["attachImage"];
  /** `RemoteSession.imageInput`: what this session may do with an image right now. */
  imageInput: RemoteSession["imageInput"];
  /** `RemoteSession.attachDocument`: the wire block a prompt then names (docs/feat/pdf-read.md D6). */
  attachDocument: RemoteSession["attachDocument"];
  /** `RemoteSession.documentsInput`: what this session may do with a PDF right now. */
  documentsInput: RemoteSession["documentsInput"];
  /** `RemoteSession.enqueue`: `id` is the caller's key for the text (a `sendNow` cites it). */
  enqueue: RemoteSession["enqueue"];
  /** `RemoteSession.unqueue`: take queued rows back (docs/feat/queue-unqueue.md). */
  unqueue: RemoteSession["unqueue"];
  /** `RemoteSession.sendNow`; the new turn is saved once it settles, like `send`'s. */
  sendNow(...args: Parameters<RemoteSession["sendNow"]>): Promise<AsyncIterable<SessionEvent>>;
  /** `RemoteSession.rename`: the daemon's stored text; its `session_title` triggers a save. */
  rename(title: string): Promise<string>;
  /** Resolves once no save is pending (never rejects). */
  flushed(): Promise<void>;
  /** Read the history back and save it now (a no-op once closed); resolves as `flushed`. */
  saveNow(): Promise<void>;
  /**
   * Synchronous, for an exit net (docs/fix/detach-live.md R6): no turn in flight,
   * no read-back pending, and the last one answered since the last change. An
   * attached session starts unconfirmed (its laptop copy may be older than the
   * daemon's). Whether the write reached disk is the saver's (`clean`).
   */
  saveConfirmed(): boolean;
  /**
   * No save after this: a later `flush` does nothing, a read in flight that
   * fails reports nothing (the quit took the last save; the close ends it).
   */
  seal(): void;
  /** `RemoteSession.sessionId`. */
  readonly sessionId: string | null;
  /** `RemoteSession.autoAccept`: the session's shared switch (a feed binds to it). */
  readonly autoAccept: RemoteSession["autoAccept"];
  /** `RemoteClient.seedAutoAcceptOnCreate`: the value the NEXT created session starts with. */
  seedAutoAccept(on: AutoAcceptMode): void;
  /** `RemoteSession.capabilities`: the session's MCP/skill switches as the daemon last reported them. */
  capabilities: RemoteSession["capabilities"];
  /** `RemoteSession.onCapabilities`: the switches' snapshots and changes (the `/mcp` / `/skills` rows). */
  onCapabilities: RemoteSession["onCapabilities"];
  /** `RemoteSession.onTitle`: the daemon's title changes, idle or mid-turn (a frontend's `session_info_update`). */
  onTitle: RemoteSession["onTitle"];
  /** `RemoteSession.setCapability`: Space in `/mcp` / `/skills` (S4). */
  setCapability: RemoteSession["setCapability"];
  /** `RemoteSession.models`: `/model`'s list (docs/feat/model-switch.md). */
  models: RemoteSession["models"];
  /** `RemoteSession.setModel`: switch the session's model; nothing to save (not persisted, D3). */
  setModel: RemoteSession["setModel"];
  /** `RemoteSession.profiles` / `setProfile`: `/profile` (docs/feat/model-providers-s4.md D4); not persisted. */
  profiles: RemoteSession["profiles"];
  setProfile: RemoteSession["setProfile"];
  /** `RemoteSession.browserStatus`: `/browser` and the status bar's sign (browser-inspect B6a). */
  browserStatus: RemoteSession["browserStatus"];
  /** `RemoteSession.opened`: open daemon-side (no switches yet ⇒ "not started", not "unsupported"). */
  opened(): boolean;
  /** `RemoteSession.seedCapabilities`: the NEXT created session starts with this one's switches. */
  seedCapabilities(): void;
  /** `RemoteSession.watch`; a foreign turn is saved at its end, a `history` at once. */
  watch: RemoteSession["watch"];
  /** `RemoteSession.open` (the eager attach of an `attach` session; else a no-op). */
  open: RemoteSession["open"];
  /** `RemoteSession.openSeeded` (the eager create-or-attach of a seeded session). */
  openSeeded: RemoteSession["openSeeded"];
  /** `RemoteSession.openForReset`: the open a reset needs (else a no-op). */
  openForReset: RemoteSession["openForReset"];
  /** `RemoteSession.listArtifacts`: the session's presented artifacts (docs/feat/model-artifacts.md D8). */
  listArtifacts: RemoteSession["listArtifacts"];
  /** `RemoteSession.readArtifact`: one version's verified bytes (`/artifacts`' opener, S6b). */
  readArtifact: RemoteSession["readArtifact"];
  ownsTurn: RemoteSession["ownsTurn"];
  /**
   * `RemoteSession.autoAcceptsTurn`: own turns, plus the daemon's `wake-` turns
   * where the runtime trusts its daemon (`daemonWakes`: the worker, `connect`).
   * The TUI's auto-accept prefers it over `ownsTurn` (docs/feat/cron-tool.md D1).
   */
  autoAcceptsTurn: RemoteSession["autoAcceptsTurn"];
  /** `RemoteSession.guardRequests` (decision-guard R5.3): the asks this laptop may guard. */
  guardRequests: RemoteSession["guardRequests"];
  /** `RemoteSession.recordGuard` (R5.1): a verdict to this session's own worker. */
  recordGuard: RemoteSession["recordGuard"];
  /** `RemoteSession.hostGuards` (D3): the host advertised its own guard. */
  hostGuards: RemoteSession["hostGuards"];
  onQueued: RemoteSession["onQueued"];
  /** `RemoteSession.onSubagents`: the live list of this session's background sub-agents. */
  onSubagents?: RemoteSession["onSubagents"];
  /** `RemoteSession.onJobs`: this session's running shell jobs (rows + the daemon's count). */
  onJobs?: RemoteSession["onJobs"];
  /** `RemoteSession.jobOutput`: one job's bounded, sanitized output tail. */
  jobOutput?: RemoteSession["jobOutput"];
  /** `RemoteSession.killJob`: stop one background shell job. */
  killJob?: RemoteSession["killJob"];
  /** `RemoteSession.onSchedules`: this session's armed scheduled wakes (cron-tool S5). */
  onSchedules?: RemoteSession["onSchedules"];
  /** `RemoteSession.deleteSchedule`: drop one armed wake. */
  deleteSchedule?: RemoteSession["deleteSchedule"];
  /** `RemoteSession.onApps`: this session's published pages (docs/feat/session-apps-publish.md). */
  onApps?: RemoteSession["onApps"];
  /**
   * `RemoteSession.onDesktopLease`: who watches a window of this computer
   * (docs/feat/desktop-live-view-phone.md) and the whole-computer consent
   * (docs/feat/desktop-whole-pc.md D7). Optional: a fake session has none.
   */
  onDesktopLease?: RemoteSession["onDesktopLease"];
  /** `RemoteSession.unpublishApp`: take one published page offline. */
  unpublishApp?: RemoteSession["unpublishApp"];
  /** `RemoteSession.republishApp`: publish an offline page again, same address. */
  republishApp?: RemoteSession["republishApp"];
  /** `RemoteSession.stopAppSync`: stop keeping a published page updated. */
  stopAppSync?: RemoteSession["stopAppSync"];
  /** `RemoteSession.onPreviews`: this session's container previews and links. */
  onPreviews?: RemoteSession["onPreviews"];
  /** `RemoteSession.previewLink`: a shared port's link, for the clipboard. */
  previewLink?: RemoteSession["previewLink"];
  /** `RemoteSession.previewStop`: take one preview down. */
  previewStop?: RemoteSession["previewStop"];
  /** `RemoteSession.onWorkflows`: this session's workflow runs (docs/feat/workflows-ui.md D2). */
  onWorkflows?: RemoteSession["onWorkflows"];
  /** `RemoteSession.workflow`: start / stop / resume a run, or re-run one step. */
  workflow?: RemoteSession["workflow"];
  /** `RemoteSession.workflowStep`: one step execution's prompt/report. */
  workflowStep?: RemoteSession["workflowStep"];
  /** `RemoteSession.workflowCatalogue`: the project's workflows (slice 5a). */
  workflowCatalogue?: RemoteSession["workflowCatalogue"];
  /** `RemoteSession.workflowSource`: what the editor opens for one file (workflow-editor S4). */
  workflowSource?: RemoteSession["workflowSource"];
  /** `RemoteSession.workflowSave`: Review (dry run) and the write (workflow-editor S4). */
  workflowSave?: RemoteSession["workflowSave"];
  /** `RemoteSession.workflowApprove`: ask for a file's hash approval (`/workflow approve`). */
  workflowApprove?: RemoteSession["workflowApprove"];
  /** `RemoteSession.workflowDelete`: remove one workflow file (`/workflow delete`). */
  workflowDelete?: RemoteSession["workflowDelete"];
  /** `RemoteSession.onSubagentNotify`: a running child's message to this session's agent. */
  onSubagentNotify?: RemoteSession["onSubagentNotify"];
  /** `RemoteSession.messageSubagent`: the user's text into a running background child. */
  messageSubagent?: RemoteSession["messageSubagent"];
  /** `RemoteSession.killSubagent`: stop one background child. */
  killSubagent?: RemoteSession["killSubagent"];
  /** `RemoteSession.onSubagentMessage`: the notice that the user's text reached a child. */
  onSubagentMessage?: RemoteSession["onSubagentMessage"];
  /** `/settings` (present only where this laptop carries settings: `run`/`attach`). */
  settings?(): readonly SettingsLine[];
  /** `/settings sync`: the outcome as lines, never a rejection; a success is saved at once. */
  updateSettings?(): Promise<readonly SettingsLine[]>;
}

/** What a `run`/`attach` controller needs for `/settings` (docs/feat/session-settings-apply.md). */
export interface ControllerSettings {
  /** This terminal's carried settings (the runtime's, from its start). */
  readonly mine: SessionSettings;
  /** An own sync landed on `sessionId`: a later drift is news again. */
  readonly applied?: (sessionId: string) => void;
  /** Its eager attach timed out: until it opens, it may be live with other values (F3). */
  readonly unconfirmed?: boolean;
}

/** A read that failed because the session no longer exists daemon-side (by code). */
const ended = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === DomainErrorCode.UnknownSession;

/** The daemon ANSWERED with a refusal (by code): nothing changed. */
const clearRefused = (error: unknown): boolean =>
  Object.values(DomainErrorCode).includes((error as { code?: unknown } | null)?.code as never);

/** The daemon's wire title as the store's `TitleState`. */
function titleState(title: SessionTitle): TitleState {
  return title.source === "auto" ? { source: "auto" } : { source: title.source, text: title.text };
}

/**
 * Keeps the artifacts a session presents beside its log, on this laptop
 * (docs/feat/model-artifacts.md D11): a worker daemon persists nothing, and its
 * gallery would otherwise be empty after `--resume`.
 *
 * The work happens AROUND a save, never inside it: the daemon's own list is read
 * first, each version this laptop lacks is fetched (`readArtifact`, already
 * verified against its meta by the client) and written under the session's
 * queue, so a `remove` queued after it leaves no orphan dir. One blob is fetched
 * once however many versions name it. Never throws: a failed fetch or write is
 * one notice, and the conversation goes on (an artifact the laptop could not
 * keep is a smaller loss than a turn that cannot be saved).
 */
export class LaptopArtifacts {
  private readonly notice: (notice: Notice) => void;
  /** The ONE notice this session shows (a disk that stays full must not print after every turn). */
  private warned = false;

  constructor(opts: {
    /** The versions on disk now (`LogSessionStore.artifactManifest`); `"refused"` → keep nothing. */
    readonly kept: () => readonly ArtifactMeta[] | "refused";
    /** The daemon's own list for this session (verified: `RemoteClient.listArtifacts`). */
    readonly list: () => Promise<ArtifactListResult>;
    /** One version's bytes, verified against its meta (`RemoteClient.readArtifact`). */
    readonly read: (meta: ArtifactMeta) => Promise<Uint8Array>;
    /** `LogSessionStore.putArtifact`'s bound half: rejects when the write failed. */
    readonly write: (meta: ArtifactMeta, bytes: Uint8Array) => Promise<void>;
    readonly notice: (notice: Notice) => void;
    /**
     * Whether this session's copy is still ours to write: a hand-over
     * (`stopSaving`), a session deleted elsewhere, an older daemon with no
     * `artifact/list` at all, a pod runtime.
     */
    readonly saving: () => boolean;
  }) {
    this.opts = opts;
    this.notice = opts.notice;
  }

  private readonly opts: {
    readonly kept: () => readonly ArtifactMeta[] | "refused";
    readonly list: () => Promise<ArtifactListResult>;
    readonly read: (meta: ArtifactMeta) => Promise<Uint8Array>;
    readonly write: (meta: ArtifactMeta, bytes: Uint8Array) => Promise<void>;
    readonly notice: (notice: Notice) => void;
    readonly saving: () => boolean;
  };

  /**
   * Fetch and keep whatever the daemon lists and this laptop lacks. Called
   * fire-and-forget from a save point (the turn does not wait on a disk);
   * resolves when done and never rejects.
   */
  async save(): Promise<void> {
    if (!this.opts.saving()) return;
    const kept = this.opts.kept();
    if (kept === "refused") return; // a newer tentacle wrote this dir: never write it
    let list: ArtifactListResult;
    try {
      list = await this.opts.list();
    } catch {
      // An older daemon (`ArtifactsUnsupportedError`), a link gone for good, a
      // session that ended, a pod that never listed one where we may not read:
      // nothing to keep, and nothing worth a notice — the cards still render.
      return;
    }
    for (const meta of artifactsToKeep(kept, list)) {
      if (!this.opts.saving()) return;
      try {
        const bytes = await this.opts.read(meta);
        await this.opts.write(meta, bytes);
      } catch (error) {
        this.warn(error);
        return;
      }
    }
  }

  private warn(error: unknown): void {
    if (this.warned) return;
    this.warned = true;
    this.notice(
      warning(
        "The artifacts this session shows aren't being saved",
        `${error instanceof Error ? error.message : String(error)} · after a restart they will read as unavailable`,
      ),
    );
  }
}

/**
 * Wrap a remote session so its history is persisted after each committed
 * round, turn end and compaction. Reads the authoritative log back from the
 * daemon (`session/log`) rather than reconstructing it from the update stream.
 *
 * The save is DETACHED from the turn (docs/feat/client-reattach-frontends.md
 * §6): with a reconnecting client the read waits out a dropped link, and the
 * turn must not look busy for the whole outage. Saves are serialized (one read
 * at a time, so disk order is history order) and coalesced (at most one more
 * waits; it reads the newest history when it runs). A failed read goes to
 * `onFlushError`, never thrown. `close` follows the pending save, so a `/clear`
 * right after a turn does not close the session under its own save.
 *
 * The title saved is the DAEMON's (docs/feat/session-titles.md): the one the
 * read-back carries; a read-back without one (an older daemon) keeps the last
 * known — `initialTitle`, the resumed record's — never re-derived over it. A
 * title change while idle (`session_title`: generated, or renamed by any
 * client) triggers a save too: pod and worker daemons keep nothing on disk.
 */
export function persistingController(
  inner: RemoteSession,
  /** Every non-empty read (raw, mid-turn too), its title, and the read itself (for the log store). */
  persist: (messages: readonly ChatMessage[], title: TitleState, back: ReadBack) => void,
  onFlushError: (error: Error) => void = () => {},
  initialTitle: TitleState = { source: "auto" },
  /** A turn this client did not mint but owns: a detached run's (B2). */
  adoptedTurn?: string,
  /** Present → `/settings` and `/settings sync` (docs/feat/session-settings-apply.md). */
  carried?: ControllerSettings,
  /**
   * Keep the copy this client held when the daemon's history FORKED from it
   * (docs/feat/session-log.md F1: a restarted daemon reseeded from another
   * copy). Awaited BEFORE the session file is replaced; a rejection leaves the
   * file as it is and is retried at the next save.
   */
  setAside?: (messages: readonly ChatMessage[], title: TitleState) => Promise<void>,
  /** `/clear`: keep the chat it drops (docs/feat/clear-fork-history.md). Absent: `connect`, unit fakes. */
  keepFork?: (messages: readonly ChatMessage[], title: TitleState) => void,
  /**
   * This session's images on THIS laptop's disk
   * (docs/feat/attachments-durable.md D4/D5). Absent → nothing is kept and
   * nothing is restored (`connect`, unit fakes, a store with no blobs).
   */
  durable?: DurableImages,
  /**
   * This session's artifacts on THIS laptop's disk (docs/feat/model-artifacts.md
   * D11). Absent → nothing is kept and nothing is restored (`connect`, a pod
   * runtime, unit fakes). Run at the same save points as the log, DETACHED like
   * it: a fetch never holds the turn open.
   */
  artifacts?: LaptopArtifacts,
): PersistingController {
  /** The newest read held (what `/clear` forks) and the read head already forked. */
  let lastRead: {
    messages: readonly ChatMessage[];
    title: TitleState;
    head: string;
  } | null = null;
  let forkedHead: string | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  let closed = false;
  let sealed = false;
  let lastTitle = initialTitle;
  /** `saveConfirmed`'s two facts: turns in flight, and the last read-back answered since the last change. */
  let turns = 0;
  let confirmed = true;
  /** A forked-from copy not yet durable aside (F1): kept until it is, before any later write. */
  let pendingAside: readonly ChatMessage[] | null = null;
  /**
   * A `/clear` is on the wire: a read STARTED after it describes the NEW
   * history, so it must never become `/clear`'s copy (M1).
   */
  let clearSent = false;
  const run = async (): Promise<void> => {
    do {
      again = false;
      confirmed = false;
      try {
        const pre = !clearSent;
        const back = await inner.readBack();
        if (back?.aside && setAside) {
          pendingAside = back.aside;
        }
        if (pendingAside && setAside) {
          // Aside FIRST: the file still holds that copy until this lands.
          await setAside(pendingAside, lastTitle);
          pendingAside = null;
        }
        if (back) {
          if (back.title) {
            lastTitle = titleState(back.title);
          }
          // The copy `/clear` forks: only a read started BEFORE the clear was
          // sent (the channel is ordered, so its reply precedes the clear's).
          if (pre) {
            lastRead = {
              messages: back.messages,
              title: lastTitle,
              head: back.read?.head?.id ?? "",
            };
          }
          // The start record is read AFTER the read-back resolved: every frame
          // that preceded its reply on the ordered channel is recorded (P14).
          // EVERY read is handed on — mid-turn ones, RAW, and empty ones too
          // (the log store's segment must follow every read; it writes no file
          // for an empty history). A turn still open at the file's end (no
          // `turn_end`) is closed when the file is LOADED
          // (docs/feat/session-log-laptop-store.md Q11).
          persist(back.messages, lastTitle, back);
        }
        confirmed = !again;
      } catch (error) {
        // Sealed: the quit's last save is taken, the close ends what follows.
        // A session that ENDED daemon-side (closed by any client, by the code,
        // never the text) is no failed save: nothing is left to read.
        if (!sealed && !ended(error)) {
          onFlushError(error instanceof Error ? error : new Error(String(error)));
        }
      }
    } while (again);
  };
  const flush = (): void => {
    confirmed = false; // a change to save; sealed, it never will be
    if (sealed) {
      return;
    }
    // D11: the artifacts ride the SAME save points (a round, a turn end, a
    // title, the switches, idle), detached and coalesced on their own — the
    // turn never waits on a fetch.
    keepArtifacts();
    if (running) {
      again = true;
      return;
    }
    running = run().finally(() => {
      running = null;
    });
  };
  const flushed = (): Promise<void> =>
    Promise.all([running ?? Promise.resolve(), keeping ?? Promise.resolve()]).then(() => undefined);
  /**
   * D11: the artifacts are kept at the SAME save points, DETACHED (a fetch must
   * not hold the turn open, §6's rule for the log read). One in flight at a
   * time, coalesced like the save: a burst of rounds fetches each new version
   * once, because the next pass reads the daemon's list afresh.
   */
  let keeping: Promise<void> | null = null;
  let keepAgain = false;
  const keepArtifacts = (): void => {
    if (!artifacts || sealed) return;
    if (keeping) {
      keepAgain = true;
      return;
    }
    keeping = (async () => {
      do {
        keepAgain = false;
        await artifacts.save();
      } while (keepAgain);
    })().finally(() => {
      keeping = null;
    });
  };
  const keptArtifacts = (): Promise<void> => keeping ?? Promise.resolve();

  /**
   * Q4: an opened session's state goes to the laptop now and the read-back is
   * waited for (bounded), so a TUI with no turn since counts as saved. A read
   * or write that fails (or is slow) leaves it unconfirmed, as before; the open
   * itself never fails on it.
   */
  const saveOnOpen = async (): Promise<void> => {
    flush();
    await bounded(flushed(), FLUSH_ON_EXIT_TIMEOUT_MS);
  };
  const unsubscribeTitle = inner.onTitle(() => flush());
  // The switches changed (any client, idle too: docs/feat/session-capabilities.md
  // S3b): only a save puts their log entry on the laptop before the next turn.
  // Not the first state seen (the open's snapshot: `saveOnOpen` saves it) —
  // nor one already known when this subscribes.
  const capsNow = inner.capabilities?.();
  let capsSeen: string | undefined = capsNow === undefined ? undefined : JSON.stringify(capsNow);
  const unsubscribeCaps = inner.onCapabilities?.((state) => {
    const key = state === undefined ? undefined : JSON.stringify(state);
    const changed = capsSeen !== undefined && key !== undefined && key !== capsSeen;
    capsSeen = key ?? capsSeen;
    // Before the first message the switches are a PREVIEW (docs/feat/
    // caps-before-first-message.md D5): nothing is open daemon-side to save, and
    // a save would clear `saveConfirmed` for a session that writes nothing to
    // `<uid>.jsonl` yet — the detached-run `--rm` net reads that (§7).
    if (changed && inner.opened()) {
      flush();
    }
  });
  // A background sub-agent's report can land while nobody streams (the session
  // is idle): only this save puts its `end` on the laptop's log (M5,
  // docs/feat/subagent-background.md). `?.`: unit-test fakes of a session.
  const unsubscribeAgentExit = inner.onAgentExit?.(() => flush());
  // The published apps' records changed (a publish, a republish, a Stop — idle
  // too, docs/fix/apps-down-on-exit.md): only a save puts their `apps` log entry
  // on the laptop. A state change alone saves nothing.
  let appsSeen = "[]";
  const unsubscribeApps = inner.onApps?.((rows) => {
    const key = JSON.stringify(
      rows.map((row) => [row.app, row.url, row.version, row.sync === true]),
    );
    const changed = key !== appsSeen;
    appsSeen = key;
    if (changed && inner.opened()) {
      flush();
    }
  });
  // A turn that ends while nobody iterates it (an attach mid-turn, R9) still
  // gets its end saved: only that save makes the session confirmed again.
  // (A turn somebody iterates saves itself when its stream ends: `saved`.)
  // LOAD-BEARING: `onIdle` fires synchronously in `RemoteSession`'s `streaming`
  // setter, so `flush` (which clears `confirmed`) runs before any read of
  // `saveConfirmed`. Keep it synchronous. Pinned by the test "R9 synchrony" in
  // test/local-runtime.test.ts (this call) and by client/test/idle-sync.test.ts
  // (the setter's); the R9 mid-turn test alone does NOT catch a deferred call.
  const unsubscribeIdle = inner.onIdle?.(() => {
    // `?.`: unit-test fakes of a session
    if (turns === 0) {
      flush();
    }
  });
  // A turn that failed before its first event (the link is gone for good, the
  // session closed, a send-now cancelled before it started) changed nothing:
  // reading the history back would only fail and report a save failure for a
  // complete file.
  async function* saved(events: AsyncIterable<SessionEvent>): AsyncGenerator<SessionEvent> {
    let changed = false;
    turns += 1;
    try {
      for await (const event of events) {
        changed = true;
        confirmed = false;
        // A call's result is a committed round (the daemon commits it at its
        // `history_commit`): save it now, not at the turn's end. In a pod `run`
        // the laptop holds the only copy, and a pod lost mid-turn would take a
        // never-saved conversation with it. Coalesced by `flush` (one read in
        // flight, the rest collapse into one more); no timer.
        if (event.type === "tool_result") {
          flush();
        }
        // A history replaced IN PLACE mid-turn (`context_reset`, the agent's
        // own context renewal) starts a NEW segment daemon-side, written before
        // the event is emitted (docs/feat/session-log-laptop-store.md P1/P3).
        // Save it like a compaction's, now: the next round's save would leave
        // the laptop's file on the superseded segment until then, and the
        // store's read is what moves its writer onto the new one.
        if (event.type === "context_reset") {
          flush();
        }
        yield event;
      }
      changed = true;
    } finally {
      turns -= 1;
      if (changed) {
        flush();
      }
    }
  }
  const armFork = (copy: typeof lastRead): void => {
    if (!keepFork || copy === null || copy.head === forkedHead) {
      return;
    }
    const kept = forkableMessages(copy.messages);
    if (kept === null) {
      return;
    }
    forkedHead = copy.head;
    try {
      keepFork(kept, copy.title);
    } catch (error) {
      onFlushError(error instanceof Error ? error : new Error(String(error)));
    }
  };
  /**
   * D5: the give-back, run ONCE per session, started by the first
   * `send`/`sendNow`/`attachImage` and awaited before it goes on — so a
   * resumed history's refs reach the provider with bytes, and never cost
   * anything for a session that is only viewed. `null` once done (or absent
   * `durable`: `connect`, unit fakes).
   */
  let restoring: Promise<void> | null = null;
  const restore = async (): Promise<void> => {
    if (durable === undefined || durable.pending.length === 0) return;
    // D5: `off` → skipped SILENTLY (the plan's own rule, owner Q6 "at most one
    // notice per event"): `RemoteClient.attachImage` would throw
    // `ImagesUnavailableError` for every ref, and the report would show a
    // "could not be re-sent" warning for a session that simply cannot take
    // images (a non-vision model, an images-off pod).
    if (inner.imageInput().kind === "off") return;
    const report = await restoreImages(durable.pending, durable.read, (bytes, meta) =>
      // Through the session's OWN attachImage (already open: this runs from a
      // send that opened it): a probe when the daemon holds the bytes, an
      // upload otherwise, or laptop-held memory in `--model-proxy` mode. Never
      // a second path (§7).
      inner.attachImage(bytes, meta),
    );
    const notice = restoreNotice(report);
    if (notice !== null) durable.notify(notice);
  };
  const restored = (): Promise<void> => {
    restoring ??= restore().catch(() => {});
    return restoring;
  };
  return {
    // D5 runs before the prompt: the daemon must hold the bytes for the refs
    // the restored history names by the time the turn's model round reads them.
    async *send(prompt, signal, opts) {
      await restored();
      yield* saved(inner.send(prompt, signal, opts));
    },
    // A refusal rejects untouched (the caller falls back); the old turn is
    // saved by its own `send`.
    async sendNow(messages, target, signal) {
      await restored();
      return saved(await inner.sendNow(messages, target, signal));
    },
    // The image seam goes STRAIGHT to the session (docs/feat/attachments-tui.md
    // D4): the bytes are the session's to upload (it opens itself first), and
    // nothing here needs saving — the ref only becomes history at the prompt.
    // D4 of the durable doc: what this laptop attached is KEPT here, on the way
    // out, so a restart can give it back (bounded; a failure is one notice).
    async attachImage(bytes, meta, options) {
      await restored();
      const ref = await inner.attachImage(bytes, meta, options);
      await durable?.keep(ref, bytes, meta.name ?? meta.mimeType);
      return ref;
    },
    imageInput() {
      return inner.imageInput();
    },
    // The document seam, the same way (docs/feat/pdf-read.md D6): the session
    // decides upload vs laptop-extraction and builds the wire block; nothing
    // here needs saving (the block only becomes history at the prompt, where
    // the daemon persists its TEXT, never a PDF ref).
    async attachDocument(bytes, meta, options) {
      await restored();
      return inner.attachDocument(bytes, meta, options);
    },
    documentsInput() {
      return inner.documentsInput();
    },
    async compact() {
      const result = await inner.compact();
      flush();
      return result;
    },
    // `/clear` (docs/feat/clear-keeps-jobs.md): the daemon reset the history in
    // place; save the new segment the way a compaction's is.
    // The old chat is kept as its own session first (clear-fork-history).
    async clear() {
      // A resumed session nothing has opened yet holds its chat only as this
      // client's seed, with nothing daemon-side under its id
      // (docs/fix/clear-silent-noop.md): the first prompt's own open is done
      // FIRST (a no-op for every other session), so the read below finds the
      // pre-clear history to fork and the daemon has a conversation to reset.
      // `?.`: unit-test fakes of a session, and a caller that opened already
      // (`App.runClear` awaits the same open before it counts the clear as its
      // own — review M1).
      await inner.openForReset?.();
      // Read the pre-clear history back first (bounded: a slow link must not hold /clear).
      flush();
      await bounded(flushed(), FLUSH_ON_EXIT_TIMEOUT_MS);
      // The copy is taken AFTER the clear settles, so a pre-clear read slower
      // than the bound above still lands in it (M1); a read started after the
      // clear never does (`clearSent`, checked where the read starts).
      clearSent = true;
      let result: Awaited<ReturnType<typeof inner.clear>>;
      try {
        result = await inner.clear();
      } catch (error) {
        const copy = lastRead;
        if (!clearRefused(error)) {
          // The link dropped: it may have landed. A spare row beats a lost chat.
          armFork(copy);
          flush();
        }
        throw error;
      } finally {
        clearSent = false;
      }
      armFork(lastRead); // queued in the store BEFORE the save below can drop the old chat
      flush();
      return result;
    },
    // Propagate the inner Promise (don't swallow it) so the TUI can reconcile
    // its optimistic entry on a delivery failure.
    enqueue(text, id, voice, attachments) {
      return inner.enqueue(text, id, voice, attachments);
    },
    // Nothing to save: the daemon's next `queued` (and the next round's save) carry it.
    unqueue(ids) {
      return inner.unqueue(ids);
    },
    skills() {
      return inner.skills();
    },
    // `/tools` (docs/feat/tool-toggles.md D7): the daemon's list, as it answers.
    tools() {
      return inner.tools();
    },
    context() {
      return inner.context();
    },
    rename(title) {
      return inner.rename(title);
    },
    onReturned(listener) {
      return inner.onReturned(listener);
    },
    // The record is a copy of the SESSION, not of my turns (AGENTS §7
    // Persistence): a foreign turn is saved at its end like an own one, and a
    // history the daemon replaced the screen with is saved at once.
    watch(listener) {
      return inner.watch((activity) => {
        if (activity.kind === "turn") {
          listener({ ...activity, events: saved(activity.events) });
          return;
        }
        if (activity.kind === "history") {
          flush();
        }
        listener(activity);
      });
    },
    async open() {
      confirmed = false; // live: the daemon's history, not yet on the laptop
      await inner.open();
      await saveOnOpen();
    },
    async openSeeded() {
      confirmed = false; // it may attach a live one: the daemon's history, not yet on the laptop
      await inner.openSeeded();
      await saveOnOpen();
    },
    // The open `/clear` and `/compact` need, exposed so the TUI can await it
    // BEFORE it arms its own bookkeeping (review M1/M2). The controller's own
    // `clear` awaits it too (memoized: the same open, so the pre-clear read
    // below still finds the history that open applies).
    openForReset() {
      return inner.openForReset();
    },
    // The artifacts the model presented here (docs/feat/model-artifacts.md D8):
    // the PANEL's list, and the bytes its opener reads. Both are the daemon's
    // (a pod's are pod-supplied and the TUI labels them so), and neither is
    // persisted on this laptop in S6a.
    listArtifacts: () => inner.listArtifacts(),
    readArtifact: (meta, options) => inner.readArtifact(meta, options),
    ownsTurn(turnId) {
      return turnId === adoptedTurn || inner.ownsTurn(turnId);
    },
    autoAcceptsTurn(turnId) {
      return turnId === adoptedTurn || inner.autoAcceptsTurn(turnId);
    },
    // An adopted turn (a hand-over's) is never one this laptop sent: not guarded (R5.3).
    guardRequests: (turnId) => inner.guardRequests(turnId),
    recordGuard: (entry) => inner.recordGuard(entry),
    hostGuards: () => inner.hostGuards(),
    onQueued(listener) {
      return inner.onQueued(listener);
    },
    onSubagents(listener) {
      return inner.onSubagents(listener);
    },
    onJobs(listener) {
      return inner.onJobs(listener);
    },
    jobOutput(jobId, opts) {
      return inner.jobOutput(jobId, opts);
    },
    killJob(jobId) {
      return inner.killJob(jobId);
    },
    // docs/feat/cron-tool.md S5: the dock's rows, the pill's count and
    // `/schedule` all paint this ONE per-session feed, and a delete is the
    // daemon's (its `schedules` frame is what removes the row).
    onSchedules(listener) {
      return inner.onSchedules(listener);
    },
    deleteSchedule(scheduleId) {
      return inner.deleteSchedule(scheduleId);
    },
    // docs/feat/session-apps-publish.md: `/apps`, the status words and the quit
    // warning read this ONE per-session feed, and Stop is the daemon's own method.
    onApps(listener) {
      return inner.onApps(listener);
    },
    onDesktopLease(listener) {
      return inner.onDesktopLease(listener);
    },
    unpublishApp(app) {
      return inner.unpublishApp(app);
    },
    republishApp(app) {
      return inner.republishApp(app);
    },
    stopAppSync(app) {
      return inner.stopAppSync(app);
    },
    // docs/feat/session-apps-container-ports.md S4: `/previews`' feed, its link
    // (for the clipboard) and its stop.
    onPreviews(listener) {
      return inner.onPreviews(listener);
    },
    previewLink(previewId) {
      return inner.previewLink(previewId);
    },
    previewStop(previewId) {
      return inner.previewStop(previewId);
    },
    // docs/feat/workflows-ui.md D2: the rail, the panel and `/workflow` all read
    // this ONE per-session feed, and every action is the daemon's (its
    // `workflows` frame is what repaints the rail — never a local echo).
    onWorkflows(listener) {
      return inner.onWorkflows(listener);
    },
    workflow(params) {
      return inner.workflow(params);
    },
    workflowStep(runId, stepId, attempt) {
      return inner.workflowStep(runId, stepId, attempt);
    },
    workflowCatalogue() {
      return inner.workflowCatalogue();
    },
    // docs/feat/workflow-editor.md D5: the editor's read and its write, both the
    // daemon's (a save's hash is what the next start asks about — never a local echo).
    workflowSource(name) {
      return inner.workflowSource(name);
    },
    workflowSave(request) {
      return inner.workflowSave(request);
    },
    workflowApprove(name, hash) {
      return inner.workflowApprove(name, hash);
    },
    workflowDelete(name, hash) {
      return inner.workflowDelete(name, hash);
    },
    onSubagentNotify(listener) {
      return inner.onSubagentNotify(listener);
    },
    // docs/feat/subagent-panel.md: the panel writes to and stops a child, and
    // draws its own rows from the daemon's one notice (never a local echo).
    messageSubagent(agentId, text) {
      return inner.messageSubagent(agentId, text);
    },
    killSubagent(agentId) {
      return inner.killSubagent(agentId);
    },
    onSubagentMessage(listener) {
      return inner.onSubagentMessage(listener);
    },
    close() {
      closed = true;
      unsubscribeTitle();
      unsubscribeCaps?.();
      unsubscribeApps?.();
      unsubscribeAgentExit?.();
      unsubscribeIdle?.();
      void flushed().then(() => inner.close());
    },
    flushed,
    saveNow() {
      if (!closed) {
        flush();
      }
      return flushed();
    },
    // A turn running on the daemon is never saved (R9), whoever iterates it.
    saveConfirmed: () => turns === 0 && running === null && confirmed && !inner.busy,
    seal() {
      sealed = true;
    },
    get sessionId() {
      return inner.sessionId;
    },
    get autoAccept() {
      return inner.autoAccept;
    },
    // The open that CREATES a session carries it (`OpenParams.autoAccept`): a
    // `/clear` fork and a hop target start with the switch the person has now.
    seedAutoAccept(on: AutoAcceptMode) {
      inner.seedAutoAccept(on);
    },
    capabilities: () => inner.capabilities(),
    // The `/mcp` / `/skills` switches (S4). A change is saved by the
    // subscription above (`capsSeen`): nothing to flush here.
    onCapabilities: (listener) => inner.onCapabilities(listener),
    // The title the daemon chose, idle or mid-turn: nothing to save here (the
    // daemon owns it) — the acp frontend draws it (acp-adapter-daemon D3).
    onTitle: (listener) => inner.onTitle(listener),
    setCapability: (kind, name, enabled) => inner.setCapability(kind, name, enabled),
    models: (options) => inner.models(options),
    setModel: (name) => inner.setModel(name),
    profiles: (options) => inner.profiles(options),
    setProfile: (name) => inner.setProfile(name),
    browserStatus: () => inner.browserStatus(),
    opened: () => inner.opened(),
    // A `/clear` close-and-replace keeps the switches (owner Q5, S3b).
    seedCapabilities() {
      inner.seedCapabilities();
    },
    ...(carried
      ? {
          settings: () =>
            settingsCommandLines(inner.settingsInForce() ?? carried.mine, {
              ...inner.settingsState(),
              ...(carried.unconfirmed === true ? { unconfirmed: true } : {}),
            }),
          // The sync recomposes the system head: saved at once, like a compaction.
          async updateSettings(): Promise<readonly SettingsLine[]> {
            try {
              const result = await inner.applySettings();
              if (result === null) {
                return settingsCommandLines(inner.settingsInForce() ?? carried.mine, {
                  open: false,
                  ...(carried.unconfirmed === true ? { unconfirmed: true } : {}),
                });
              }
              if (result.applied) {
                const id = inner.sessionId;
                if (id !== null) {
                  carried.applied?.(id);
                }
                flush();
              }
              return syncedLines(inner.settingsInForce() ?? carried.mine, result);
            } catch (error) {
              return [updateFailureLine(error)];
            }
          },
        }
      : {}),
  };
}

export interface LocalRuntimeDeps {
  readonly channel: DuplexChannel;
  /**
   * Where THIS laptop keeps the session's artifacts beside its log
   * (docs/feat/model-artifacts.md D11): set → the session's own store is kept on
   * disk at each save point, and a resumed one is re-seeded from it. ONLY a
   * `local` runtime (the in-process worker: the laptop's own code, its own
   * store) sets it — a pod's artifacts are pod-supplied and are never written on
   * the laptop (§7), and `connect` keeps no copy (the serve daemon's is truth).
   */
  readonly keepArtifacts?: true;
  /**
   * The daemon dies with this runtime AND publishes apps: only the in-process
   * worker (docs/fix/apps-down-on-exit.md). `dispose` then waits for its closes
   * long enough for the apps to go offline before the transport is torn down,
   * and the runtime offers `appsOffline`.
   */
  readonly appsOnExit?: true;
  /**
   * Opens a fresh channel to the same daemon after a drop (a pod's new exec, a
   * WebSocket redial): present → the client reconnects and resumes; absent
   * (the worker) → a drop is terminal.
   */
  readonly channelFactory?: () => Promise<DuplexChannel>;
  /** The client's clock (tests); default the system's. */
  readonly clock?: Clock;
  /** Called to tear down the daemon side (terminate the worker / close the pipe). */
  readonly disposeTransport: () => void;
  readonly permissions: PermissionBroker;
  /**
   * An in-TUI notice (the session's `NoticeHub`): e.g. a reconnect that could
   * not restore the latest turn. Absent → dropped (tests, no TUI).
   */
  readonly notify?: (notice: Notice) => void;
  /** Where each turn's history goes; its failures are reported, never thrown. */
  readonly saver: SessionSaver;
  /**
   * This runtime SAVES NOTHING for its sessions (docs/feat/remote-access-ra3.md
   * design 2): it is the client of a daemon that OWNS the files
   * (`/remote-control`), so `saving` starts false and every write path is gated
   * — the log write, the aside, the kept fork, blobs/artifacts, and a
   * `session/delete`'s remove. Reads stay: the session's blobs are in the same
   * per-project dir. Absent → this runtime saves (every other runtime).
   */
  readonly persist?: false;
  readonly cwd: string;
  readonly model: string;
  /** A session to resume (its uid + history are reused), or null for a fresh one. */
  readonly resume: SessionRecord | null;
  /** Local model the daemon can tunnel calls back to (pod reverse-tunnel, F4.d). */
  readonly modelProvider?: ModelProvider;
  /**
   * This LAPTOP's vision config (`imageLimits`), passed beside a `modelProvider`
   * only: with a `client`-mode pod the bytes stay here, so the laptop's own cap
   * is what an attach is held to (docs/feat/attachments-prompt.md D4/D5).
   */
  readonly localImages?: { readonly vision: boolean; readonly maxBytes: number };
  /** Serves the pod's TITLE calls; absent → refused (the laptop's `model.autoTitle` is off). */
  readonly titleModelProvider?: ModelProvider;
  /** The entries this laptop published to a pod; absent → every name is refused. */
  readonly namedModels?: NamedModels;
  /**
   * A container session's `/model` and `/profile`, held on this laptop
   * (docs/fix/model-switch-in-pod.md D1): `run`/`attach` pass it beside the
   * model provider; nothing else does.
   */
  readonly podModels?: PodModelSwitches;
  /**
   * What this laptop carries into a pod (`run`/`attach`, docs/feat/config-carry.md).
   * Absent → nothing is sent: the local worker gets the config at bootstrap.
   */
  readonly sessionSettings?: SessionSettings;
  /**
   * This laptop's `tools.enabled` off set, unioned into every session the
   * client creates (`RemoteClientOptions.baseDisabledTools`,
   * docs/feat/tool-toggles.md D5). Absent → nothing added.
   */
  readonly baseDisabledTools?: readonly string[];
  /** `container` for `run`/`attach`: picks the advice for a daemon too old to give its own. */
  readonly daemonKind?: DaemonKind;
  /**
   * This daemon SHARES the session's auto-accept with every client
   * (docs/feat/session-auto-accept.md D4): a TRUST bit, so it fails closed.
   * Set by the worker path alone (`startWorkerRuntime`, where the daemon is this
   * laptop's own code) and by `connect`; a pod `run`/`attach` NEVER says it, so
   * nothing a pod claims can turn auto-accept on.
   */
  readonly sharedAutoAccept?: boolean;
  /**
   * This daemon mints its OWN `wake-` turns — the session's scheduled wakes
   * (docs/feat/cron-tool.md D1) — so their asks are the session's own for
   * auto-accept. A TRUST bit (AGENTS §7), so it fails closed: set by the worker
   * path alone (`WORKER_TRUST`); a pod `run`/`attach` and the relay NEVER say it.
   */
  readonly daemonWakes?: boolean;
  /**
   * This daemon controls the PERSON's own desktop — the one whose leases live on
   * this laptop — so a surface may ask them for the lease's duration
   * (docs/feat/desktop-control-d4c.md OD2). A TRUST bit (AGENTS §7), so it fails
   * closed: set by the worker path alone (`WORKER_TRUST`) and by the hop to the
   * project's own `serve`; a pod `run`/`attach` and the relay NEVER say it.
   */
  readonly hostDesktop?: boolean;
  /**
   * This client can put a `move_session` proposal to its owner (docs/feat/session-hop.md
   * D8/D9): declared in `initialize` as `clientCapabilities.hop`, so a POD daemon
   * offers the tool to the sessions it creates. Set by a hop target's own runtime
   * only — a `run`/`attach` TUI has no `/move` feed, and its model must never be
   * told to propose a move nobody is asked about (H5 review finding 1).
   */
  readonly hop?: true;
  /**
   * This laptop holds a decision guard (docs/feat/decision-guard.md D7): the
   * client declares `clientCapabilities.guard`, so its worker may be `guarded`.
   * Only the worker runtime sets it.
   */
  readonly guard?: true;
  /**
   * The name a "model's config has images off" reason repeats
   * (docs/feat/images-off-reason.md): always THIS laptop's `config.model`.
   */
  readonly modelName?: string;
  /**
   * Which model runs the turns on this daemon, and so whose config the "images
   * are off" advice is about (docs/feat/images-off-reason.md, fix round 1
   * finding 1): `laptop` for the in-process worker and a `--model-proxy` pod
   * (this laptop's model and key); `daemon` for a daemon running its OWN model
   * from its OWN config — a `serve` host, and a pod daemon started without
   * `--model-proxy`, where `tentacle config set` on the laptop changes nothing.
   * Default `daemon`: never name a machine the evidence does not point at.
   */
  readonly modelScope?: ImageModelScope;
  /**
   * Where the laptop stores project-hooks trust decisions — the local worker
   * ONLY (docs/feat/hooks-project-trust.md, D4). Ignored when the daemon
   * proxies the model through us (a pod, D5: asked every session, never stored).
   */
  readonly hooksTrustStore?: HooksTrustStore;
  /**
   * This LAPTOP's apps publisher (`appsServiceOf`, only with ITS `apps.enabled`):
   * a pod session (`modelProvider` set) may then publish apps through us
   * (docs/feat/app-publish-in-pod.md). Ignored without a `modelProvider`: a
   * daemon that runs its own model publishes with its OWN key (`serve`, worker).
   */
  readonly podApps?: AppsService;
  /**
   * Non-fatal errors of the laptop-side peer (a stray/malformed daemon frame, a
   * local model failure the daemon only sees as opaque). Route to a buffered
   * sink — never a raw terminal write while Ink owns it (AGENTS §7).
   */
  readonly onPeerError?: (error: Error) => void;
  /**
   * Is someone there to answer the broker? Default true (a TUI). False (the
   * relay): a project-hooks trust ask is declined with a notice, never asked.
   */
  readonly interactive?: boolean;
  /** The first session's uid (a detached run's, minted by its launcher); else a fresh one. */
  readonly sessionId?: string;
  /**
   * The sessions may be shared with other laptop clients (a TUI of a detached
   * run, docs/feat/detached-handover.md): every close of them, `/clear`
   * included, is `session/close{ifLast}`, so it never ends one under the others.
   */
  readonly shared?: true;
}

/** Handshake the daemon and return a session factory that persists each turn. */
export async function createLocalRuntime(deps: LocalRuntimeDeps): Promise<LocalRuntime> {
  // The laptop decides `hooks/trust`, through THE single broker (AGENTS §7).
  // A pod (it tunnels the model through us) never gets the store, whatever
  // the caller passed: a pod-originated prompt never creates a lasting approval.
  const hooksTrust = createHooksTrustResolver({
    broker: deps.permissions,
    // A TUI's prompt answers the broker; a relay has no one to ask.
    interactive: deps.interactive ?? true,
    ...(deps.hooksTrustStore && !deps.modelProvider ? { store: deps.hooksTrustStore } : {}),
    ...(deps.notify ? { notify: deps.notify } : {}),
  });
  // A pod session publishes THROUGH this laptop (docs/feat/app-publish-in-pod.md):
  // the laptop's publisher, its key, and an ask on THE broker every time. Only
  // beside a model provider (a pod), only with the laptop's own `apps.enabled`.
  // `client` is read lazily: the proxy is built before the client it serves.
  const podClient: { current?: RemoteClient } = {};
  const podApps =
    deps.podApps && deps.modelProvider
      ? createPodAppsProxy({
          service: deps.podApps,
          ask: (request, options) => deps.permissions.request(request, options),
          interactive: deps.interactive ?? true,
          artifacts: {
            list: async (id) => {
              if (!podClient.current) throw new Error("not connected");
              return podClient.current.listArtifacts(id);
            },
            read: async (id, meta) => {
              if (!podClient.current) throw new Error("not connected");
              return podClient.current.readArtifact(id, meta);
            },
          },
          onRows: (id, rows) => podClient.current?.localAppsChanged(id, rows),
        })
      : undefined;
  const client = new RemoteClient(deps.channel, deps.permissions, deps.modelProvider, {
    ...(podApps ? { appsProxy: podApps } : {}),
    ...(deps.onPeerError ? { onError: deps.onPeerError } : {}),
    ...(deps.channelFactory ? { channelFactory: deps.channelFactory } : {}),
    ...(deps.clock ? { clock: deps.clock } : {}),
    hooksTrust,
    clientInfo: CLIENT_INFO,
    ...(deps.daemonKind ? { daemonKind: deps.daemonKind } : {}),
    ...(deps.sharedAutoAccept ? { sharedAutoAccept: true } : {}),
    ...(deps.daemonWakes ? { daemonWakes: true } : {}),
    ...(deps.hostDesktop ? { hostDesktop: true } : {}),
    // Which plain tools need arguments, from the tool schemas (code review
    // round 2 of docs/fix/guard-sees-full-action.md): an older daemon's ask
    // without `args` for such a tool is the person's, never the guard's.
    toolArguments: LAPTOP_TOOL_ARGUMENTS,
    // The label a shared session's asks and flips carry (`ClientInfo.host`,
    // docs/feat/session-auto-accept.md D7). `node:os` lives HERE, not in
    // `@tentacle/client`: that package is in the phone's bundle, where a Node
    // built-in does not resolve (Review round 1, HIGH 2).
    ...(deps.sharedAutoAccept ? { hostLabel: osHostname } : {}),
    ...(deps.hop ? { hop: true as const } : {}),
    ...(deps.guard ? { guard: true as const } : {}),
    ...(deps.titleModelProvider ? { titleModelProvider: deps.titleModelProvider } : {}),
    ...(deps.namedModels ? { namedModels: deps.namedModels } : {}),
    ...(deps.podModels ? { podModels: deps.podModels } : {}),
    ...(deps.sessionSettings ? { sessionSettings: deps.sessionSettings } : {}),
    ...(deps.baseDisabledTools && deps.baseDisabledTools.length > 0
      ? { baseDisabledTools: deps.baseDisabledTools }
      : {}),
    // Only beside a model provider: a client that serves no model cannot hold a
    // pod's image bytes (docs/feat/attachments-prompt.md D5's table).
    ...(deps.modelProvider && deps.localImages ? { localImages: deps.localImages } : {}),
    // The PDF extractor for a `client`-mode daemon (docs/feat/pdf-read.md D6):
    // a pod takes TEXT only, so the laptop that serves its model reads the PDF.
    // Injected — `@tentacle/client` has no dependency on `@tentacle/tools` (it is
    // in the phone's bundle). Only where a model link exists: without one, no
    // daemon may ask this client to extract.
    ...(deps.modelProvider ? { extractDocument: extractPdf } : {}),
    // The name a "model's config has images off" reason repeats, and the PLACE
    // it points at (docs/feat/images-off-reason.md): `modelName` is only ever
    // this laptop's own model id, and `modelScope` says whether the daemon runs
    // it (`laptop`: the worker) or its own (default: `daemon`, and a pod daemon
    // started without `--model-proxy`, where our key would change nothing).
    modelName: deps.model,
    ...(deps.modelScope !== undefined ? { modelScope: deps.modelScope } : {}),
    // D6: a laptop model link that never attached reads THIS laptop's blob dir
    // for the sessions this client built (a 2nd TUI on the pod, a pod turn the
    // daemon re-runs before any send). Scoped by `allowSession` at the one build
    // site below — never by a ref from a (pod-supplied) history.
    imageFallback: (uid, ref) => deps.saver.readBlob(uid, ref.id),
    // `session/log` checkpoints (docs/feat/session-log.md): the daemon hashes the same way.
    sha256: (text) => createHash("sha256").update(text).digest("hex"),
  });
  podClient.current = client;
  await client.initialize();
  // A pod's report of what it did with them: through `notify`, never a raw write.
  // Another terminal's sync is told the same way (docs/feat/session-settings-apply.md).
  let forgetDrift: ((sessionId: string) => void) | undefined;
  if (deps.sessionSettings && deps.notify) {
    const mine = deps.sessionSettings;
    const notify = deps.notify;
    const notifier = createSettingsNotifier(
      // A pod session's own `/model` sent its window: compare against that, not
      // the run's start value (docs/fix/model-switch-in-pod.md D3).
      (sessionId) => client.settingsSentTo(sessionId) ?? mine,
      notify,
    );
    forgetDrift = notifier.forget;
    client.onSessionSettings(notifier);
    client.onSessionSettingsChanged(({ sessionId, previous, report }) => {
      notifier.forget(sessionId);
      const text = changedNotice(mine, previous, report);
      if (text !== null) {
        notify(info(text));
      }
    });
  }
  const carried: ControllerSettings | undefined = deps.sessionSettings
    ? { mine: deps.sessionSettings, ...(forgetDrift ? { applied: forgetDrift } : {}) }
    : undefined;
  client.onHistoryLost(({ turns }) => {
    deps.notify?.(
      warning(
        "Your last turn was lost",
        `tentacle restarted while it ran · ${
          turns === 1 ? "it is" : `${turns} turns are`
        } no longer in the model's context, and not saved`,
      ),
    );
  });
  /**
   * Whether this runtime may write anything of its sessions. FALSE for the
   * client of a daemon that owns the files (`persist: false`), and from
   * `stopSaving` on (a hand-over). ONE flag, every write path (design 2, D4).
   */
  let saving = deps.persist !== false;
  // The daemon says (by code) the session was deleted elsewhere: it is not
  // recreated, so our copy goes too — through the saver, never a raw write.
  client.onSessionDeleted(({ sessionId }) => {
    // Not while this runtime saves nothing (design 2): a phone's delete is the
    // DAEMON's to carry out, and this laptop must not remove a file it does not
    // own — nor one the daemon is deleting underneath it.
    if (saving) {
      deps.saver.remove(sessionId);
    }
    deps.notify?.(
      warning(
        saving
          ? "This session was deleted from another device: it was not restored, and its local copy was removed."
          : "This session was deleted from another device: it was not restored.",
      ),
    );
  });

  let seed = deps.resume;
  let firstId = deps.sessionId;
  /** The carry the NEXT `createSession` seeds (a hop's `openSeeded`, D5). */
  let createCarry: HandoverCarry | undefined;
  /** The session `attachTo` opened: the next `createSession` hands it out. */
  let attached: PersistingController | null = null;
  const closeIfLast = deps.shared === true;
  /** Ids whose eager attach timed out: they may be live, with values nobody here has read. */
  const attachTimedOut = new Set<string>();
  const build = (
    uid: string,
    record: SessionRecord | null,
    attach: boolean | "adopt",
    adoptTurn?: string,
    reopen?: true,
    carry?: HandoverCarry,
  ): PersistingController => {
    // The first save's stamp, kept by every later one (a fresh session has no
    // record: recordFromSnapshot stamps "now", and that value is then reused).
    let createdAt = record?.createdAt;
    // A resumed record's chosen title seeds the open that recreates it (pod,
    // worker: they keep nothing), so it is never regenerated over a rename.
    const title = record ? recordTitleState(record) : ({ source: "auto" } as const);
    // An attach seeds nothing: the session is live, its history the daemon's.
    // An ADOPT (RA3′, design 3) is an attach whose open CLAIMS the file the
    // laptop just handed over (`session/open{adopt}`): the daemon answers with
    // the log's history, so nothing is seeded here either.
    const session =
      attach === false
        ? client.newSession(
            record?.messages,
            uid,
            title.source === "auto" ? undefined : { text: title.text, source: title.source },
            // The record's switches seed the open that recreates it: `--resume`
            // and a hop (its seed is this record) keep them (S3b, owner Q5).
            {
              closeIfLast,
              ...(record?.capabilities
                ? { capabilities: wireCapabilities(record.capabilities) }
                : {}),
              // The published apps come back (offline) to THIS laptop's worker
              // only: a laptop's records never go to another daemon (§7).
              ...(deps.keepArtifacts === true && record?.apps ? { apps: record.apps } : {}),
              // The wakes a hand-over carried in (docs/feat/hop-carry-schedules.md
              // D5): they re-arm on THIS worker at the SAME `nextAt`.
              ...(carry?.schedules !== undefined ? { schedules: carry.schedules } : {}),
            },
          )
        : client.newSession(undefined, uid, undefined, {
            attach: {
              ...(attach === "adopt" ? { adopt: true } : {}),
              ...(reopen === true ? { reopen: true } : {}),
            },
            closeIfLast,
          });
    // The auto-accept a hand-over carried in (D6): seeded for the create this
    // open makes. A host that does not SHARE it keeps it off, and the hop says so.
    if (attach === false && carry !== undefined) {
      // `guarded` moves only where the target is known to guard: never in v1
      // (decision-guard R4.1 P3) — it lands OFF, with the hop's note, never `on`.
      session.seedAutoAccept(carry.mode === "on" ? "on" : "off");
    }
    const controller = persistingController(
      session,
      (_messages, _latest, back) => {
        if (!saving) {
          return; // handed over: the TUIs save it now
        }
        // The read's validated entries go to the log as they are (F4); the
        // title is in them (`title` entries).
        createdAt ??= Date.now();
        deps.saver.write({
          id: uid,
          meta: { cwd: deps.cwd, model: deps.model, createdAt },
          // A published app's record is kept from THIS laptop's worker only: a
          // pod publishes nothing, so its `apps` entry is never written (§7).
          // A guard verdict likewise (decision-guard R5.1): the laptop's own,
          // recorded by its worker; a pod's `guard` entry is never written.
          entries:
            deps.keepArtifacts === true
              ? back.entries
              : back.entries.filter((entry) => entry.type !== "apps" && entry.type !== "guard"),
          messages: back.messages,
          read: back.read,
        });
      },
      (error) => deps.saver.failed(uid, `could not read the history back: ${error.message}`),
      title,
      adoptTurn,
      carried && attachTimedOut.has(uid) ? { ...carried, unconfirmed: true } : carried,
      // F1: the copy the daemon forked from goes aside (a log file too).
      (messages, latest) => {
        if (!saving) {
          return Promise.resolve(); // handed over: the daemon owns the file
        }
        createdAt ??= Date.now();
        return deps.saver.saveAside(
          uid,
          { cwd: deps.cwd, model: deps.model, createdAt },
          messages,
          latest,
        );
      },
      (messages, latest) => {
        if (!saving) {
          return; // handed over: a kept fork is a laptop file, and this is not the laptop's uid
        }
        createdAt ??= Date.now();
        deps.saver.keepFork(
          uid,
          forkWrite({
            id: crypto.randomUUID(),
            meta: { cwd: deps.cwd, model: deps.model, createdAt },
            messages,
            title: latest,
            ts: Date.now(),
          }),
        );
      },
      // D4/D5: this session's images on THIS laptop's disk. The history it was
      // (re)opened with names what to give back — for an `attach` (the session is
      // already live daemon-side) the record's history, which is the copy this
      // laptop kept (P14); a fresh session has none.
      (() => {
        // D6: a pod's model link may read THIS session's blobs from disk — the
        // scope is what this laptop published, this session included.
        client.images.allowSession(uid);
        const keeper = new LaptopKeeper({
          // A hand-over (`stopSaving`): whoever saves the log saves the blobs.
          write: (id, bytes) => (saving ? deps.saver.putBlob(uid, id, bytes) : Promise.resolve()),
          used: () => keptBytes(deps.saver.blobIndex(uid)),
          maxBytes: LAPTOP_IMAGE_BYTES,
          timeoutMs: FLUSH_ON_EXIT_TIMEOUT_MS,
          notice: (notice) => deps.notify?.(notice),
        });
        return {
          pending: imagesToRestore(record?.messages ?? []),
          read: (id) => deps.saver.readBlob(uid, id),
          keep: (ref, bytes, label) => keeper.keep(ref, bytes, label),
          notify: (notice) => deps.notify?.(notice),
        };
      })(),
      // D11: this session's artifacts on THIS laptop's disk. Absent
      // (`keepArtifacts` unset: a pod `run`/`attach`, `connect`) nothing is kept
      // — a pod's artifacts are pod-supplied and never written here (§7).
      deps.keepArtifacts === true
        ? new LaptopArtifacts({
            // The main thread owns the dir: `"refused"` (a newer tentacle's
            // format) means never write it.
            kept: () => deps.saver.artifactManifest(uid),
            list: () => session.listArtifacts(),
            read: (meta) => session.readArtifact(meta),
            // A hand-over (`stopSaving`): whoever saves the log owns the copy.
            write: (meta, bytes) =>
              saving ? deps.saver.putArtifact(uid, meta, bytes) : Promise.resolve(),
            notice: (notice) => deps.notify?.(notice),
            saving: () => saving && !deps.saver.isRemoved(uid),
          })
        : undefined,
    );
    controllers.add(controller);
    return controller;
  };
  const createSession = (): PersistingController => {
    if (attached) {
      const controller = attached;
      attached = null;
      return controller;
    }
    const record = seed;
    seed = null; // only the first session resumes; /clear starts fresh
    const carry = createCarry;
    createCarry = undefined;
    const uid = record?.id ?? firstId ?? crypto.randomUUID();
    firstId = undefined;
    return build(uid, record, false, undefined, undefined, carry);
  };
  const controllers = new Set<PersistingController>();
  const allFlushed = (): Promise<void> =>
    bounded(
      Promise.all([...controllers].map((c) => c.flushed())).then(() => undefined),
      FLUSH_ON_EXIT_TIMEOUT_MS,
    );
  /**
   * Q4: the open's own save has reached the laptop file (bounded), not just
   * been read back: only then does `saveConfirmed` mean the file is current.
   */
  const written = async (): Promise<void> => {
    await deps.saver.drain({ timeoutMs: FLUSH_ON_EXIT_TIMEOUT_MS });
  };
  /** Leave every open session to the daemon (bounded). */
  const detachAll = (): Promise<void> =>
    bounded(
      Promise.all(
        client.liveSessionIds().map((id) =>
          client.detachSession(id).catch((error: unknown) => {
            deps.onPeerError?.(error instanceof Error ? error : new Error(String(error)));
          }),
        ),
      ).then(() => undefined),
      FLUSH_ON_EXIT_TIMEOUT_MS,
    );

  return {
    createSession,
    jobs: remoteJobsView(client),
    link: { onLinkStatus: (listener) => client.onLinkStatus(listener) },
    mcpStatus: () => client.mcpStatus(),
    dispose: async () => {
      // A quit right after a turn must not close the session under its save.
      await allFlushed();
      // The runtime ends here: a turn the close ends cannot be read back on the
      // closed peer, and that is no failed save (FAIL 39's rule, as `release`
      // and `quit` do) — sealing changes no written row, only the false notice.
      for (const controller of controllers) {
        controller.seal();
      }
      // The worker owns the fetches that take its apps offline: it must not be
      // terminated before the daemon's bounded close reply.
      await client.closeSessions(deps.appsOnExit ? APPS_EXIT_WAIT_MS : undefined);
      // The pages THIS laptop published for a pod session go offline with the
      // process that holds their lease (O9), bounded, before the link closes.
      await podApps?.takeOffline(APPS_CLOSE_WAIT_MS);
      client.close();
      deps.disposeTransport();
    },
    ...(deps.appsOnExit ? { appsOffline: (maxMs: number) => client.appsOffline(maxMs) } : {}),
    release: async () => {
      await allFlushed();
      // This client leaves: a turn ending later cannot be read back, and that
      // is no failed save (the session is the daemon's, or its closer saved it).
      for (const controller of controllers) {
        controller.seal();
      }
      await detachAll();
      await podApps?.takeOffline(APPS_CLOSE_WAIT_MS);
      client.close();
      deps.disposeTransport();
    },
    attachTo: async (id, record, opts = {}) => {
      const controller = build(
        id,
        record,
        opts.adopt === true ? "adopt" : true,
        opts.adoptTurn,
        opts.reopen,
      );
      try {
        await controller.open();
      } catch (error) {
        controllers.delete(controller);
        controller.close?.();
        // By the CODE, never the text.
        if ((error as { code?: unknown } | null)?.code === DomainErrorCode.UnknownSession) {
          return false;
        }
        if (error instanceof AttachTimeoutError) {
          attachTimedOut.add(id);
        }
        throw error;
      }
      // The run's session is this one: the seed and the first uid are spent.
      seed = null;
      firstId = undefined;
      attached = controller;
      await written();
      return true;
    },
    openSeeded: async (record, opts = {}) => {
      if (record !== undefined) {
        seed = record;
      }
      if (opts.carry !== undefined) {
        createCarry = opts.carry;
      }
      const controller = createSession();
      try {
        await controller.openSeeded();
      } catch (error) {
        controllers.delete(controller);
        controller.close?.();
        throw error;
      }
      if (opts.claim !== true) {
        attached = controller;
      }
      await written();
      return controller;
    },
    adopt: async (id) => {
      // Claimed by the caller, like `openSeeded({claim})`: a hop holds this
      // controller itself, and the next `createSession` must mint a new uid.
      const controller = build(id, null, "adopt");
      try {
        await controller.open();
      } catch (error) {
        controllers.delete(controller);
        controller.close?.();
        // A rejection says the daemon did NOT claim it (the claim is a CAS, and
        // it precedes the answer): the orchestrator's `takeBack` decides.
        throw error;
      }
      await written();
      return controller;
    },
    releaseOwn: (id) => client.releaseSession(id),
    hold: (id, on) => client.holdSession(id, on),
    quit: async (opts = {}) => {
      // A close that ends a running turn needs nothing more here: that turn has
      // no `turn_end` in the saved log, so it is closed when the file is loaded
      // (docs/feat/session-log-laptop-store.md Q11; was the save-time cut, Q2).
      // A foreign turn is saved only at its end: the last read-back is what
      // puts a running first turn's transcript on the laptop.
      const answered = await withTimeout(
        Promise.all([...controllers].map((c) => c.saveNow())),
        FLUSH_ON_EXIT_TIMEOUT_MS,
        "the last read-back",
      ).then(
        () => true,
        () => false,
      );
      // On disk, before a close ends the daemon's copy (a pod keeps none). The
      // drain lists a read-back that failed too (`saver.failed`).
      const saved = answered && (await deps.saver.drain()).length === 0;
      // The last save is taken: a turn ending under the close, or a read
      // still in flight, must not report a false "not saved" (FAIL 39).
      for (const controller of controllers) {
        controller.seal();
      }
      let sessionsKept: number;
      if (saved) {
        sessionsKept = await client.closeSessions(undefined, {
          ifLast: opts.closeForAll !== true,
        });
      } else {
        sessionsKept = client.liveSessionIds().length;
        await detachAll();
      }
      await client.modelIdle(QUIT_MODEL_DRAIN_MS);
      client.close();
      deps.disposeTransport();
      return { sessionsKept, saved };
    },
    stopSaving: () => {
      saving = false;
    },
    freeze: async (id) => {
      // The `quit` shape without the close (docs/feat/session-hop.md D1 step 3):
      // the old runtime stays live, so a hop that fails later rolls back onto it.
      const answered = await withTimeout(
        Promise.all([...controllers].map((c) => c.saveNow())),
        FLUSH_ON_EXIT_TIMEOUT_MS,
        "the last read-back",
      ).then(
        () => true,
        () => false,
      );
      // The writes reach disk before the caller opens the session elsewhere.
      await deps.saver.drain({ timeoutMs: FLUSH_ON_EXIT_TIMEOUT_MS });
      // THIS uid only: another session's failed save is not a reason to refuse (M1).
      return answered && deps.saver.cleanFor(id);
    },
    flushed: () => allFlushed(),
    saveConfirmed: () =>
      saving && [...controllers].every((c) => c.saveConfirmed()) && deps.saver.clean(),
    saveConfirmedFor: (id) => {
      const mine = [...controllers].filter((c) => c.sessionId === id);
      return (
        saving && mine.length > 0 && mine.every((c) => c.saveConfirmed()) && deps.saver.cleanFor(id)
      );
    },
    holdsSession: (id) => [...controllers].some((c) => c.sessionId === id),
    sealSessions: () => {
      for (const controller of controllers) {
        controller.seal();
      }
    },
    ownUse: async (id) => {
      try {
        return ownUseOf(await client.sessionList(), id);
      } catch {
        return null;
      }
    },
    quitSession: (id, opts) =>
      client.closeSession(id, opts?.forAll === true ? {} : { ifLast: true }).catch(() => false),
    closeOwn: async (id) => {
      await client.closeSession(id);
      // The daemon ANSWERED; only a fresh read says the old copy is gone.
      try {
        const { sessions, cursor } = await client.sessionList();
        return cursor === undefined && !sessions.some((s) => s.sessionId === id);
      } catch {
        return false;
      }
    },
    modelIdle: (ms) => client.modelIdle(ms),
    unflushedExits: () => client.unflushedExits(),
    sessionJobs: async (id) => {
      try {
        const { sessions } = await client.sessionList();
        const entry = sessions.find((session) => session.sessionId === id);
        return entry ? (entry.jobs ?? 0) : null;
      } catch {
        return null;
      }
    },
    sessionCwd: async (id) => {
      try {
        const { sessions } = await client.sessionList();
        return sessions.find((session) => session.sessionId === id)?.cwd ?? null;
      } catch {
        return null;
      }
    },
    residentUse: async (id, opts) => {
      try {
        return residentUseOf(await client.sessionList(), id, opts);
      } catch {
        return null;
      }
    },
    sessionList: (params) => client.sessionList(params),
    detachSession: async (id) => {
      // Forget it HERE first: a controller left in `controllers` would keep
      // saving a session this client no longer follows.
      for (const controller of [...controllers]) {
        if (controller.sessionId === id) {
          controller.seal();
          controllers.delete(controller);
          if (attached === controller) {
            attached = null;
          }
        }
      }
      await client.detachSession(id);
    },
  };
}

/** Resolve when `promise` settles or after `ms`, whichever is first; never rejects. */
function bounded(promise: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** The message of a thrown value, whatever it is (a worker can throw anything). */
function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message === "" ? "unknown error" : message;
}

/**
 * Why the local worker never came up. `phase` says how far it got: `spawn` (the
 * `Worker` could not even be constructed) or `handshake` (it started but never
 * answered `initialize`, failed to load, or answered with an error).
 */
export class WorkerStartError extends Error {
  readonly phase: "spawn" | "handshake";
  readonly reason: string;

  constructor(phase: "spawn" | "handshake", reason: string) {
    super(reason);
    this.name = "WorkerStartError";
    this.phase = phase;
    this.reason = reason;
  }
}

/**
 * The one thing a user sees when the local agent cannot start: what failed, the
 * two things to check, and where the details are (docs/feat/cli-voice.md D6).
 * Written pre-mount only (`err` on stderr, rendered by the caller's voice), so it
 * never fights Ink for the terminal. The worker's own message is untrusted-ish
 * text (a module path, a loader error): one line, no control characters.
 */
export function workerStartFailure(error: unknown, logPath: string): Message {
  const phase = error instanceof WorkerStartError ? error.phase : "start";
  const reason = error instanceof WorkerStartError ? error.reason : String(error);
  return msg.error("local.worker_failed", {
    what: "Couldn't start the local agent",
    why: [
      `worker ${phase}: ${untrustedText(reason)}`,
      "Check Bun >= 1.4.5 (bun --version) or reinstall (tentacle update)",
      `Details: ${tildePath(logPath)}`,
    ].join("\n"),
    exit: 1,
  });
}

/**
 * Spawn the worker daemon and build a persisting runtime against it. Throws a
 * `WorkerStartError` on any failure — there is no in-process fallback (AGENTS §7
 * "TUI always over RPC — one session path"), so a worker problem is an error the
 * caller reports, never a silently degraded TUI.
 */
/**
 * The worker call site's TRUST bits (AGENTS §7): its daemon is THIS laptop's own
 * code, so the session's auto-accept is shared (docs/feat/session-auto-accept.md
 * D1) and its daemon-minted `wake-` turns — the session's scheduled wakes — are
 * the session's own (docs/feat/cron-tool.md D1). Exported so a test pins it; a
 * pod `run`/`attach` and the relay never pass either.
 */
export const WORKER_TRUST = {
  sharedAutoAccept: true,
  daemonWakes: true,
  hostDesktop: true,
} as const;

export async function startWorkerRuntime(
  config: TentacleConfig,
  deps: {
    permissions: PermissionBroker;
    saver: SessionSaver;
    resume: SessionRecord | null;
    /**
     * The laptop store dir holding this project's sessions (docs/feat/
     * model-artifacts.md D11). A worker keeps nothing, so a RESUMED session's
     * gallery must come back from the copy the MAIN thread wrote beside the log:
     * this is the ONE dir the worker may READ (never write) for it. Absent →
     * nothing is restored.
     */
    artifactsDir?: string;
  },
  log: (line: string) => void,
  opts: {
    /** Test seam: how the worker is constructed (default: the URL form below). */
    readonly spawn?: () => Worker;
    readonly handshakeMs?: number;
    /** The caller's voice for the worker's MCP warnings (default: text). */
    readonly voice?: Voice;
    /**
     * Where the worker's guard failures go (docs/fix/guard-unavailable-notice.md):
     * the main thread's ONE notifier, so the words are built here, never by the worker.
     */
    readonly guardReport?: GuardReport;
  } = {},
): Promise<LocalRuntime> {
  const voice = opts.voice ?? createVoice({ colour: false });
  let worker: Worker;
  // A load failure (e.g. a worker missing from a compiled binary) arrives as an
  // `error` event, not as a spawn throw; captured, it both rejects the handshake
  // at once (instead of after the timeout) and says what actually happened.
  let workerError: string | null = null;
  let failHandshake: ((error: Error) => void) | null = null;
  try {
    // `new Worker` specifier resolution differs by form AND environment:
    //  - this URL form resolves relative to THIS module from source, and — on
    //    Bun >= 1.4 — against the entrypoints embedded in a compiled binary
    //    (scripts/build.ts lists worker.ts as a second entrypoint).
    //  - on Bun 1.3 the URL form fails in a compiled binary ("ModuleNotFound
    //    resolving /$bunfs/root/worker.ts"); a plain relative string works
    //    there but resolves against the CWD from source (breaking `bun test`).
    // The URL form + Bun >= 1.4 is the only combo that works in both — see the
    // TODO entry "Compiled binary drops the worker daemon".
    worker =
      opts.spawn?.() ??
      new Worker(new URL("./worker.ts", import.meta.url).href, { type: "module" });
    worker.addEventListener("error", (event) => {
      workerError = String((event as ErrorEvent).message);
      // Fail NOW: a worker that cannot load its own module never answers the
      // handshake, so without this the user waits out the whole timeout.
      failHandshake?.(new Error(workerError));
    });
    // Object bootstrap (structured-cloned); the worker takes its version from it.
    worker.postMessage({
      config,
      version: APP_VERSION,
      ...(deps.artifactsDir ? { artifactsDir: deps.artifactsDir } : {}),
    } satisfies WorkerBootstrap);
  } catch (error) {
    throw new WorkerStartError("spawn", reasonOf(error));
  }
  // Object messages (never string RPC frames) from the worker: forwarded job
  // process groups (the main thread owns the exit net that kills them), and MCP
  // connection errors, surfaced without being fatal.
  worker.addEventListener("message", (event: { data: unknown }) => {
    if (applyGroupMessage(event.data)) {
      return;
    }
    const data = event.data as { type?: string; errors?: Record<string, string> } | null;
    if (data && typeof data === "object" && opts.guardReport !== undefined) {
      if (data.type === "guard-failure") {
        const failure = readGuardFailure(data);
        if (failure !== undefined) opts.guardReport.failed(failure);
        return;
      }
      if (data.type === "guard-ok") {
        opts.guardReport.ok();
        return;
      }
    }
    if (data && typeof data === "object" && data.type === "mcp-errors" && data.errors) {
      for (const [name, message] of Object.entries(data.errors)) {
        log(
          voice.warning("mcp.connect_failed", {
            what: `Couldn't connect MCP server ${name}`,
            why: message,
          }),
        );
      }
    }
  });
  const channel = messagePortChannel(worker as unknown as MessageEndpoint);
  // Rejected by the worker's `error` listener above, so the race settles the
  // moment a load failure is reported rather than at the timeout.
  const failed = new Promise<never>((_resolve, reject) => {
    failHandshake = reject;
  });
  // Nobody may be listening yet (or any more): never an unhandled rejection.
  failed.catch(() => {});
  try {
    return await withTimeout(
      Promise.race([
        createLocalRuntime({
          channel,
          disposeTransport: () => worker.terminate(),
          permissions: deps.permissions,
          saver: deps.saver,
          cwd: config.cwd,
          model: config.model,
          // The laptop's tool switches seed every create (docs/feat/tool-toggles.md
          // D5): the worker's own agent is built from the same config, so this
          // is the same set — kept so a resume from the laptop's copy unions it.
          baseDisabledTools: config.disabledTools,
          // The worker runs THIS laptop's model in-process: an images-off reason
          // names our model and points at our config (docs/feat/
          // images-off-reason.md).
          modelScope: "laptop" as const,
          resume: deps.resume,
          // D11: this session's artifacts are kept on THIS laptop's disk (its own
          // code, its own store) and a resumed one is re-seeded from that copy.
          // The ONE place that decides: a pod `run`/`attach` and `connect` never
          // reach here, so nothing a pod presents is ever written on the laptop.
          keepArtifacts: true,
          // This daemon dies with the process, and it publishes apps.
          appsOnExit: true,
          // The daemon here is THIS laptop's own code: the session's auto-accept
          // is shared by every TUI on it, and its wakes are the session's own.
          ...WORKER_TRUST,
          // decision-guard D7: the laptop's own guard (the person's config, D4)
          // lets its worker hold `guarded`; the TUI guards (D3).
          ...(config.decision !== undefined ? { guard: true as const } : {}),
          hooksTrustStore: fileTrustStore(config.configDir, (message) => {
            logDaemonError(config.configDir, new Error(message));
          }),
          // Laptop-side peer errors (a malformed daemon frame with no turn to
          // fail) go to the same file log as the worker's own errors — never a
          // raw terminal write while Ink owns it (AGENTS §7).
          onPeerError: (error) => {
            logDaemonError(config.configDir, error);
          },
        }),
        failed,
      ]),
      opts.handshakeMs ?? 8000,
      "worker handshake",
    );
  } catch (error) {
    worker.terminate();
    throw new WorkerStartError("handshake", workerError ?? reasonOf(error));
  }
}
