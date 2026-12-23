/**
 * The daemon's session registry: owns every hosted session, independent of any
 * connection (a connection only attaches). Decoupled from how an `Agent` is
 * constructed: the caller supplies an `AgentFactory` (the CLI wires it to the
 * real model/tools/confined execution; tests pass a scripted agent). Workspace
 * confinement is a server-side concern, so a client-requested `cwd` is NOT
 * honoured in v1 — every session runs against the daemon's own `defaultCwd`.
 */
import {
  type Agent,
  EMPTY_SKILL_LISTING,
  type RecordTitle,
  Session,
  type SessionGrants,
  type SkillListing,
  type WorkflowDriver,
  recordTitleText,
} from "@tentacle/agent";
import {
  type AgentJobs,
  type AppsLink,
  type AppsProxyLink,
  type ArtifactSink,
  type AttachmentSource,
  type ChatMessage,
  DEFAULT_SCHEDULE_LIMITS,
  type JobController,
  type ModelProvider,
  type PermissionBroker,
  type PreviewResolver,
  type PreviewsLink,
  type ScheduleLink,
  type ScheduledJob,
  type ToolImageStore,
  guardBlock,
} from "@tentacle/core";
import type { Guard, GuardActionSpec, GuardResult } from "@tentacle/core";
import {
  APPS_CLOSE_WAIT_MS,
  type DaemonDiscovery,
  type DeviceLiveActivityEndedParams,
  type DeviceLiveActivityEndedResult,
  type DeviceLiveActivityRegisterParams,
  type DeviceLiveActivityRegisterResult,
  type DeviceLiveActivityTokenParams,
  type DeviceLiveActivityTokenResult,
  type DevicePushRegisterParams,
  type DevicePushRegisterResult,
  JsonRpcErrorCode,
  type LiveActivityStatus,
  MAX_PINNED_SESSIONS,
  type McpServerStatus,
  type ModelsResult,
  type OpenParams,
  type ProfilesResult,
  type PushRegisterStatus,
  type ReleaseResult,
  type SensorPushParams,
  type SensorPushResult,
  type SensorStateResult,
  type SessionContextResult,
  type SessionListParams,
  type SessionListResult,
  type SessionSettings,
  type SessionSettingsReport,
  type SessionSkillsResult,
  type SessionTitle,
  type SessionToolsResult,
  type SessionTtlParams,
  type SessionTtlResult,
  type SetModelParams,
  type SetModelResult,
  type SetProfileResult,
  type ToolGroupUnavailable,
  type UpdateSettingsResult,
  type WorkflowCatalogueResult,
  type WorkflowListResult,
  type WorkflowListRow,
} from "@tentacle/protocol";
import { DomainErrorCode, RpcError } from "@tentacle/transport";
import {
  ARTIFACT_MEMORY_BYTES,
  ArtifactBudget,
  type ArtifactSeed,
  ArtifactStore,
} from "./artifact-store.ts";
import { AttachmentStore, DAEMON_UPLOAD_BYTES, UploadBudget } from "./attachment-store.ts";
import type { ModelLink } from "./connection.ts";
import { parseStateFile } from "./daemon-state-file.ts";
import {
  type Attachment,
  type BrowserHostPort,
  HostedSession,
  type RestoredSessionState,
  type SessionLogOptions,
  type SessionPushObserver,
  type SessionSchedules,
  type TurnErrorPolicy,
  WORKFLOWS_UNAVAILABLE,
  type WorkflowWaitTiming,
  workflowCatalogueResult,
} from "./hosted-session.ts";
import {
  type CatalogueProvider,
  type DiscoveryRow,
  modelGroups,
  startTargetOf,
} from "./model-groups.ts";
import { parseScheduleRecords } from "./schedules-view.ts";

export type { BrowserHostPort } from "./hosted-session.ts";
import type { DesktopPort } from "./desktop-port.ts";
import { forgetLiveRegistration, writeLiveRegistration } from "./live-store.ts";
import {
  fromWireCapabilities,
  toSessionSkills,
  toSessionTools,
  unavailableGroupsFor,
} from "./mapping.ts";
import {
  type ArchivedUnitsRead,
  type ClearForkCapture,
  type DaemonSessionRecord,
  archivedUnitsOf,
  endedUnitsAtLoad,
  reconcileOnReload,
  restoredActivity,
} from "./persisted-session.ts";
import type { DocumentPolicy } from "./prompt-documents.ts";
import { forgetPushRegistration, writePushRegistration } from "./push-store.ts";
import type { SensorStore } from "./sensor-store.ts";
import type { AppsService } from "./session-apps.ts";
import { type SessionSummary, toSessionList } from "./session-list.ts";
import { daemonMarker, laptopOwned } from "./session-owner.ts";
import type { ArchivedMeta, SessionPersister } from "./session-persister.ts";
import type { ShareStarter } from "./session-previews.ts";
import { type Expired, type ReapPolicy, selectEvictable, selectExpired } from "./session-reaper.ts";
import { releaseRefusal, releaseRefusedText } from "./session-release.ts";
import { type TitleState, renameText, seedState } from "./session-title.ts";
import { TitleGate } from "./title-gate.ts";
import type { DaemonIdentity } from "./version-mismatch.ts";

/** `serve`'s defaults (the exposure boundary sets the limits; unset = none). */
export const DEFAULT_MAX_SESSIONS = 64;
export const DEFAULT_MAX_DETACHED_SESSIONS = 16;

/**
 * What this daemon does with image prompts (docs/feat/attachments-prompt.md
 * D2). Absent = images are off: every prompt naming a ref is refused
 * `images_off`, and `initialize` advertises no `images` capability.
 *
 * `store`: this daemon runs the model, so it holds the bytes — the client
 * uploads them (`blob/open`) and the provider reads them from the
 * session's store; `maxBytes` is the advertised per-image cap.
 * `client`: the LAPTOP runs the model (a pod `--model-proxy`), so it keeps the
 * bytes the provider reads; on the provider path the pod gets refs only and
 * checks nothing (upload Owner Q2). It still receives a COPY of each image the
 * user attaches, written into its own workspace as a file
 * (`AgentContext.attachmentFiles`, owner 2026-12-02) — the pod can read it, and
 * can never ask for one.
 */
export type ImagePolicy =
  | { readonly source: "store"; readonly maxBytes: number }
  | { readonly source: "client" };

/** What the host gives the agent it builds for one session. */
export interface AgentContext {
  /**
   * The session's current model link (`HostedSession.modelLink`): the most
   * recently attached model-serving connection, or `null`. Call it per model
   * call — it changes as clients attach and leave.
   */
  readonly modelLink: () => ModelLink | null;
  /**
   * `session/open.settings` of the session being created (docs/feat/config-carry.md).
   * Opaque here: the daemon never reads a key. A factory that does not take it
   * (`serve`, the worker) ignores it by construction.
   */
  readonly settings?: SessionSettings;
  /**
   * The session's image store, when THIS daemon runs the model
   * (`images.source === "store"`): the provider must read a ref's bytes here.
   * Absent when images are off, or when the LAPTOP runs the model and holds
   * the bytes itself (`"client"`, docs/feat/attachments-prompt.md D2/D6).
   */
  readonly attachments?: AttachmentSource;
  /**
   * Where the agent reads an image ref's bytes to save it as a FILE in its
   * workspace (docs/fix/image-attachment-pod.md), when THIS daemon does not hold
   * the model's bytes (`images.source === "client"`, a pod `--model-proxy`):
   * the laptop pushed a copy up on its own (`RemoteClient.attachImage`), so the
   * session's store has it. NEVER on a provider path — the model's images still
   * come from the laptop (that is `attachments`, absent here). Absent under
   * `"store"`, where `attachments` already covers the save step.
   */
  readonly attachmentFiles?: AttachmentSource;
  /**
   * The SAME store as `attachments`, under its write-capable type, for the
   * `fs_read`/`image_view` pair (docs/feat/image-view.md D1). Set under the
   * same `"store"` condition; a factory that does not forward it (the pod
   * factory) leaves the feature off.
   */
  readonly toolImages?: ToolImageStore;
  /**
   * The session's artifact store (docs/feat/model-artifacts.md D4), on EVERY
   * session-hosting daemon: a factory that offers `present` hands it to the
   * agent (`AgentConfig.artifacts`). Session-owned like `attachments`, so a
   * settings sync rebuilds on the same one.
   */
  readonly artifacts?: ArtifactSink;
  /**
   * May this TURN's desktop actions be lent without asking (docs/feat/
   * desktop-auto-accept.md D3)? Lazy like `modelLink`, and answered by the
   * session: its LIVE auto-accept AND a turn this daemon saw the person start.
   * Absent → never lent (today's asks); a pod daemon never gets a desktop
   * toolset at all, so the seam is inert there by construction.
   */
  readonly desktopAuto?: (turnId: string) => boolean;
  /**
   * Is the running turn the person's own, auto-accept on or off, and written by nobody
   * else (feat/desktop-whole-pc P4, `HostedSession.desktopOwn`)? Absent → no.
   */
  readonly desktopOwn?: (turnId: string) => boolean;
  /**
   * Was the running turn started by a client on this computer
   * (feat/desktop-whole-pc D4, `HostedSession.desktopLocal`)? Absent → no.
   */
  readonly desktopLocal?: (turnId: string) => boolean;
  /**
   * The session's auto-accept generation (`HostedSession.desktopAutoEpoch`): the
   * toolset voids its per-session desktop grants when it moves (D4/amend. 1).
   */
  readonly desktopAutoEpoch?: () => number;
  /**
   * How this turn's desktop lend is decided (docs/feat/decision-guard.md D11,
   * `HostedSession.desktopLend`). Absent → `desktopAuto` alone (no `guarded`).
   */
  readonly desktopLend?: (turnId: string) => "auto" | "guard" | "unavailable";
  /** The desktop's lend put to the session's decision guard (D11, `HostedSession.desktopGuard`). */
  readonly desktopGuard?: (
    action: GuardActionSpec,
    at: { readonly callId?: string },
    signal?: AbortSignal,
  ) => Promise<GuardResult>;
  /**
   * A LIVE session's state the new agent must take over instead of building
   * its own (`session/update_settings`, docs/feat/session-settings-apply.md):
   * its broker (the requester is installed on it), its jobs (their exits are
   * streamed from them) and its approvals. Absent at a create. Opaque here.
   */
  readonly reuse?: AgentReuse;
  /**
   * The session's PROFILE (docs/feat/model-providers-s4.md D3): which prepared
   * config the factory must build on. Absent = the start config. Opaque here:
   * the daemon never reads a profile, and only a host that passed `profiles`
   * ever sets one.
   */
  readonly profile?: { readonly name: string | null };
  /**
   * The creating CLIENT can put a `move_session` proposal to its owner (D8/D9):
   * `Attachment.hop`, which a pod daemon sees per connection. A factory that offers
   * the tool must gate it on this — a pod serves `run`, `attach` and a hop target
   * alike, and only a hop-capable TUI has a feed and a broker prompt for it.
   */
  readonly hop?: true;
  /**
   * The creating client can serve this session's `apps/publish` (O4 of
   * docs/feat/app-publish-in-pod.md): LAZY, per call — the laptop that serves
   * the model now, or `null` (no client, or one that cannot). A factory that
   * offers the proxy tools gates them on its presence.
   */
  readonly appsProxy?: () => AppsProxyLink | null;
  /**
   * The session's scheduled wakes (docs/feat/cron-tool.md P1/D1): a LAZY link
   * (the agent exists before its session; `null` until it does, or once it
   * ended), present ONLY where the host schedules (`SessionHostOptions.schedules`:
   * `serve` and the worker). A factory offers the schedule tools exactly when
   * this is present — never on a pod daemon (AGENTS §7).
   */
  readonly schedules?: () => ScheduleLink | null;
  /**
   * The session's published apps (docs/feat/session-apps-publish.md): a LAZY
   * link like `schedules`, present ONLY where the host publishes
   * (`SessionHostOptions.apps`: `serve` and the worker with `apps.enabled`). A
   * factory offers `app_publish` / `app_unpublish` exactly when this is present —
   * never on a pod daemon (AGENTS §7).
   */
  readonly apps?: () => AppsLink | null;
  /**
   * The session's container previews (docs/feat/container-apps-devices.md): a
   * LAZY link like `apps`, present ONLY where the host previews
   * (`SessionHostOptions.previews`: `serve` with `previews.enabled`). A factory
   * offers `container_preview` exactly when this is present — never on a pod
   * daemon or the worker.
   */
  readonly previews?: () => PreviewsLink | null;
}

/** What a rebuilt agent takes over from the session it replaces the agent of. */
export interface AgentReuse {
  readonly permissions: PermissionBroker;
  readonly jobs?: JobController;
  /** The background sub-agent runtime (docs/feat/subagent-background.md). */
  readonly agentJobs?: AgentJobs;
  readonly grants?: SessionGrants;
  /**
   * The session's shells (docs/feat/workload-shell.md D4): carried across a
   * rebuild next to `jobs`, so a settings sync does not silently drop the open
   * shells (and their remote state) on the floor.
   */
  readonly workloadShells?: WorkloadShellsLike;
  /** The workflow driver (docs/feat/agent-workflows.md D3): a live run carries over. */
  readonly workflows?: WorkflowDriver;
}

/** The teardown half of `@tentacle/tools`' `WorkloadShells` (no daemon-side import). */
export interface WorkloadShellsLike {
  dispose(): Promise<void>;
}

/**
 * One agent's main model, switchable between `models` entries
 * (docs/feat/model-switch.md D1); the factory's builder implements it.
 */
export interface ModelSwitch {
  /** The selected entry; null = the run's start model. */
  current(): string | null;
  /**
   * From the next model request. SYNCHRONOUS; throws on an unknown name or a
   * discovered pick the provider cannot serve, with the selection unchanged.
   */
  select(pick: string | null | { readonly provider: string; readonly id: string }): {
    readonly model: string;
    readonly contextWindow: number;
  };
  /**
   * The discovered pick in use, when `current()` is a server id rather than an
   * alias (docs/feat/model-providers-s2.md D3). Absent: aliases only.
   */
  currentTarget?(): { readonly provider: string; readonly id: string } | undefined;
}

/** What this daemon's own config lets `/model` list: names, ids and windows only. */
export interface ModelsCatalogue {
  readonly start: ModelsResult["start"];
  readonly entries: readonly ModelsResult["entries"][number][];
  /** The run's own endpoint is local: the old-shape group's word. */
  readonly local?: boolean;
  /** Per provider, its aliases: the picker's groups (S2-D3). Absent = an old-shape file. */
  readonly providers?: readonly CatalogueProvider[];
}

/**
 * What `session/models` asks of the daemon's own discovery
 * (docs/feat/model-providers-s2.md D1/D3, `cli/src/model-discovery.ts`):
 * asynchronous in `refresh`, a plain map read everywhere else, so `setModel`
 * stays one synchronous step.
 */
export interface ModelDiscovery {
  /** The last known answer per provider, in config order (`asking` before the first). */
  snapshot(): readonly DiscoveryRow[];
  /** Ask every provider; single-flight, bounded, never rejects. */
  refresh(): Promise<void>;
  /** Whether `id` was in that provider's LAST ok answer. Sync. */
  has(provider: string, id: string): boolean;
}

/** What `session/profiles` lists (docs/feat/model-providers-s4.md D1/D3). */
export interface ProfilesListing {
  readonly start: ProfilesResult["start"];
  readonly profiles: readonly ProfilesResult["profiles"][number][];
  /** The file is the old shape: listing says so, switching is refused. */
  readonly migrate?: true;
}

/**
 * The daemon's config profiles (S4-OD2): `list` answers now (enriching a
 * provider-name model from discovery), `prepare` folds the named profile's
 * config from the START-TIME copy so the sync rebuild can use it. Only the
 * worker and `serve` pass one; a pod host never does.
 */
export interface ProfilesSource {
  list(wait: boolean): Promise<ProfilesListing>;
  prepare(name: string | null): Promise<void>;
}

export type AgentFactory = (
  cwd: string,
  context: AgentContext,
) => {
  agent: Agent;
  permissions: PermissionBroker;
  /** Optional: when present, the hosted session streams its job exits live. */
  jobs?: JobController;
  /**
   * Optional: the background sub-agent runtime. The hosted session binds it
   * (ids, markers, exits, the ask) and disposes it at close.
   */
  agentJobs?: AgentJobs;
  /**
   * Optional: the workflow driver (docs/feat/agent-workflows.md D3). Absent on
   * a tunnelled session — then `session/workflow` is refused. The hosted
   * session binds it and disposes it at close.
   */
  workflows?: WorkflowDriver;
  /**
   * Optional: the session's shells (docs/feat/workload-shell.md D4). The hosted
   * session disposes them at close, and hands them to the next agent on a
   * rebuild.
   */
  workloadShells?: WorkloadShellsLike;
  /**
   * Optional: the provider that names the session after its first exchange
   * (docs/feat/session-titles.md). On a pod daemon it is the model proxy, so
   * the request runs on the laptop. Absent → titles are never generated.
   */
  titleModel?: ModelProvider;
  /** What it did with `context.settings`: `session/open`'s result reports it. */
  settingsReport?: SessionSettingsReport;
  /**
   * The switch of this agent's main model (docs/feat/model-switch.md). Absent
   * (a pod daemon, a tunnelled factory) → `session/set_model` is refused.
   */
  modelSwitch?: ModelSwitch;
  /**
   * The session's approvals store (the one its gate and its sub-agents use),
   * handed to the next agent on a settings sync (`AgentReuse.grants`) and
   * emptied by `/clear`. Every PRODUCTION factory must pass it (making it
   * required touched ~90 test factories): a missing one is reported by
   * `HostedSession.clear`, never silently skipped (docs/feat/clear-keeps-jobs.md, H1).
   */
  grants?: SessionGrants;
};

/**
 * Read / change the idle TTL the reaper runs with (`daemon/session_ttl`). The
 * reaper's owner (`serve`) implements it; `set` takes effect at once.
 * `null` = never.
 */
export interface SessionTtlControl {
  get(): number | null;
  set(idleTtlMs: number | null): void;
}

/**
 * This computer's live sibling daemons (`daemon/discover`,
 * docs/feat/sibling-discovery.md). Owned by the `serve` process (one poller and
 * one heartbeat per process, never per connection): `current` is the snapshot
 * as of now, `subscribe` adds a listener and returns its unsubscribe — called
 * from `Connection.close()`.
 */
export interface DiscoverySource {
  current(): DaemonDiscovery;
  subscribe(listener: (discovery: DaemonDiscovery) => void): () => void;
}

export interface SessionHostOptions extends TurnErrorPolicy {
  readonly createAgent: AgentFactory;
  /** The confined working directory every hosted session runs against. */
  readonly defaultCwd: string;
  /** Replay budget per session, in bytes (default `DEFAULT_RING_BYTES`). */
  readonly ringBytes?: number;
  /**
   * This daemon's image-upload allowance, shared by every session's store
   * (`blob/open`, docs/feat/attachments-upload.md; default
   * `DAEMON_UPLOAD_BYTES`).
   */
  readonly uploadBytes?: number;
  /**
   * This daemon's in-memory artifact allowance, shared by every session's store
   * (docs/feat/model-artifacts.md D4; default `ARTIFACT_MEMORY_BYTES`). Over
   * it, the oldest versions are evicted (their metas stay listed).
   */
  readonly artifactBytes?: number;
  /**
   * This daemon keeps nothing on disk, so a RESUMED session's gallery would be
   * empty; the laptop hands its own copy back through this
   * (docs/feat/model-artifacts.md D11). Only the WORKER path sets it (this
   * laptop's own code, beside its own store); a pod daemon never does — a pod's
   * artifacts are never read from the laptop (AGENTS §7).
   */
  readonly artifactSeed?: (id: string) => ArtifactSeed | undefined;
  /**
   * What this daemon does with image prompts: where the bytes live, and the
   * capability `initialize` advertises (docs/feat/attachments-prompt.md D2).
   * Unset = off, so every host that does not opt in keeps refusing them.
   */
  readonly images?: ImagePolicy;
  /**
   * What this daemon does with attached documents (docs/feat/pdf-read.md D4):
   * `store` extracts uploaded bytes, `client` (a pod) takes text only. Unset =
   * off: `initialize` advertises none and a `document` block is refused.
   */
  readonly documents?: DocumentPolicy;
  /** The clock for liveness stamps and the sweep (default `Date.now`). */
  readonly now?: () => number;
  /** Refuse to CREATE (or reopen) a session past this many live ones on the daemon. Unset = no limit. */
  readonly maxSessions?: number;
  /** Refuse to CREATE a session while this many are detached. Unset = no limit. */
  readonly maxDetachedSessions?: number;
  /** One line per refused create, naming the limit and the count (decision D6). */
  readonly onAudit?: (line: string) => void;
  /**
   * `serve` only (docs/feat/mobile-push.md Design 5, slice P7): the push
   * observer every session is given, and the facts a push message needs. Absent
   * on a pod daemon and the in-process worker — no observer, no push, and no
   * token ever seen there (AGENTS §7). It is NOT an attachment (see
   * `SessionPushObserver`).
   */
  readonly push?: PushObserverOptions;
  /**
   * `serve` only: the Live Activity side (docs/feat/mobile-live-activity.md
   * Design 4, slice L8). Absent everywhere else — a pod daemon and the in-process
   * worker have no device route, so nothing can be started there (The
   * Preconditions). It carries the same `SessionPushObserver` the push side uses:
   * ONE hook, two subscribers.
   */
  readonly liveActivity?: LiveActivityOptions;
  /**
   * `serve` only (docs/feat/mobile-sensors-daemon-store.md, slice S2): the
   * in-memory sensor window a paired phone's `sensor/push` writes. Absent on a
   * pod daemon, the worker, oneshot and the pairing responder — a pod never
   * sees sensor data (AGENTS §7 "a pod is not trusted"), and a call there gets
   * the same `MethodNotFound` a pre-S1 daemon gives.
   */
  readonly sensors?: SensorStore;
  /**
   * `serve` only: every session writes itself here, `close` (and the reaper,
   * the detached cap) keeps it ARCHIVED, `delete` removes its file, `restore`
   * reloads one. Pod daemons and the worker never pass it: there, a close
   * forgets the session.
   */
  readonly persister?: SessionPersister;
  /**
   * This daemon SHARES the session's auto-accept (`session/set_auto_accept`,
   * `OpenResult.autoAccept`; docs/feat/session-auto-accept.md D1/D3): the
   * worker and a trusted `serve` say yes. Absent (a pod daemon) → every open
   * omits `autoAccept`, so no laptop client reads or sets it there: a pod can
   * neither turn auto-accept on nor report it (AGENTS §7, "a pod is not
   * trusted").
   */
  readonly sharedAutoAccept?: boolean;
  /**
   * A TRUST bit: `session/open{apps}` seeds the published-app records of a
   * session it creates (docs/fix/apps-down-on-exit.md). Set by the in-process
   * WORKER alone, whose only client is this laptop's own TUI. A `serve` keeps
   * its own records; a pod publishes nothing.
   */
  readonly acceptsAppsSeed?: true;
  /**
   * A TRUST bit: `session/open{schedules}` seeds the SCHEDULED WAKES of a
   * session it creates, carried by a hand-over (docs/feat/hop-carry-schedules.md
   * D5). Set by the in-process WORKER alone — the same host the table lives on,
   * so the carried slots are its own. Any other host ignores them: a `serve`
   * arms a claim's carry from its OWN record, and a pod schedules nothing.
   * Validated on the way in against the host's own create limits, never trusted
   * as a table (a client can write any `session/open` frame).
   */
  readonly acceptsSchedulesSeed?: true;
  /**
   * A TRUST bit: this daemon ANSWERS an auto-accepted ask itself, so a session
   * with auto-accept on keeps running with nobody attached
   * (docs/fix/serve-autoaccept-unattended.md D1). Only `startDaemon` — the
   * user's own host — sets it. Never the worker, a pod daemon (`serve --stdio`,
   * `run`/`attach`) or the relay: there, a daemon-side "approval" would be a
   * check a workload controls (AGENTS §7, "a pod is not trusted"). Fails
   * closed: absent → false.
   */
  readonly answersAutoAccept?: boolean;
  /**
   * `serve` only (docs/feat/decision-guard.md D3): the daemon's decision guard,
   * read at each ask. Only `startDaemon` sets it, and only from the person's
   * own config (D4). Absent → no session here can become `guarded`.
   */
  readonly guard?: () => Guard | undefined;
  /**
   * The decision guard the desktop's lend goes through in `guarded`
   * (docs/feat/decision-guard.md D11): the worker's, built from the laptop's own
   * config. Absent → on `serve`, `guard`; elsewhere none (no guarded lend).
   */
  readonly desktopGuard?: () => Guard | undefined;
  /**
   * `serve` only: the daemon's grant lookup behind a browser turn's automated
   * answer (docs/feat/web-grant-auto-accept.md). Read LIVE at each permission
   * evaluation; absent → every browser turn waits for a person. Never the
   * worker, a pod daemon or the relay (there is no phone-issued grant there).
   */
  readonly webGrantAutoAccept?: (grantId: string) => boolean;
  /**
   * The user's Chrome (docs/feat/browser-inspect.md B5b): passed by the hosts
   * that build the browser tools (the worker, `serve`), beside them; never a
   * pod daemon. Absent → `capabilities.browser` is never sent, the `browser`
   * op is `InvalidParams`, and `browser/status` answers `available: false`.
   */
  readonly browser?: BrowserHostPort;
  /**
   * The switch groups this HOST cannot offer at all, with why in words
   * (docs/fix/browser-tools-need-extension.md): the browser where it is not set
   * up, the desktop where no helper answered. Read LIVE at every
   * `session/tools` (a setup run while the daemon runs shows at once), and on
   * `session/tools` filtered to the groups the built agent did NOT register.
   * A host with no such gap (a pod) passes nothing.
   */
  readonly unavailableGroups?: () => readonly ToolGroupUnavailable[];
  /**
   * `serve` only: this computer's live sibling daemons and their addresses
   * (`daemon/discover`, docs/feat/sibling-discovery.md). Absent (a pod daemon,
   * the worker) → `MethodNotFound`: a pod learns nothing about the laptop's
   * other daemons (AGENTS §7, "a pod is not trusted").
   *
   * NOT readonly: `listen` attaches it after construction, because a `serve`
   * only knows its own record (the bound port) once the listener is up, while
   * the host must exist before the listener does.
   */
  discovery?: DiscoverySource;
  /**
   * `serve` only: the handle on its idle reaper's TTL. Absent (a pod daemon,
   * the worker: no reaper) → `daemon/session_ttl` answers `MethodNotFound`.
   */
  readonly sessionTtl?: SessionTtlControl;
  /**
   * The skills a session created NOW would have, read again from disk
   * (`session/skills` with no session id: a client opens its session lazily,
   * at the first prompt; docs/feat/skills-hot-reload.md). The cli backs it
   * with the same scan its `createAgent` builds a new session's activator
   * from, so the list shown before the first prompt is what that prompt's
   * `/name` is checked against. `settings`: what that session would be created
   * from (opaque, like `AgentContext.settings`). May throw. Absent → an empty listing.
   */
  readonly newSessionSkills?: (settings?: SessionSettings) => Promise<SkillListing>;
  /**
   * This daemon's MCP servers, probed live (`mcp/status`, the TUI's `/mcp`).
   * Absent → none (`serve` and pod daemons start no MCP servers today).
   */
  readonly mcpStatus?: () => Promise<readonly McpServerStatus[]>;
  /**
   * The models `/model` lists (docs/feat/model-switch.md): the worker and
   * `serve` only, from their own config — the session's PROFILE's config once
   * it switched one (S4-OD7: its start row follows the profile). Absent → no
   * switching (a pod daemon).
   */
  readonly models?: (profile?: { readonly name: string | null }) => ModelsCatalogue;
  /**
   * The config's profiles, for `/profile` (docs/feat/model-providers-s4.md D3):
   * the worker and `serve` only. `prepare` folds the named profile's config
   * from the START-TIME copy (no file read, no key command) so the sync rebuild
   * can use it. Absent → no profile switching (a pod host, which never has one).
   */
  readonly profiles?: ProfilesSource;
  /**
   * Asking the config's servers which models they serve
   * (docs/feat/model-providers-s2.md D3): the worker and `serve` only. Absent
   * → no `groups` (a pod daemon never asks) and no discovered pick.
   */
  readonly modelDiscovery?: ModelDiscovery;
  /**
   * Whether every tool this daemon will offer is already listed (the worker's
   * MCP servers finished connecting). `false`: a count of a fresh conversation
   * may lack tools, so it is shown as an estimate. Absent → always complete.
   */
  readonly toolsReady?: () => boolean;
  /**
   * Called once when a session is removed for good (`delete`, live or
   * archived; never on close/archive): the cli drops the session's spilled
   * tool output (docs/fix/tool-output-location.md). Synchronous and
   * fire-and-forget; a throw never reaches `delete`.
   */
  readonly onSessionDeleted?: (id: string) => void;
  /**
   * This daemon's tentacle version and kind, injected by the cli (the daemon
   * cannot import `APP_VERSION`): it words a `VersionMismatch`. Absent → the
   * refusal names only the protocol on the daemon side.
   */
  readonly identity?: DaemonIdentity;
  /**
   * The model THIS daemon runs, for a client's own display (the `connect` TUI's
   * ctx meter and its input rule, docs/fix/connect-model-error-drops-connection.md
   * round 2): reported in `initialize`'s `agentInfo`. A NAME and a number only —
   * never an id, a URL or a key (AGENTS §7). `serve` passes its own config's
   * values; a pod daemon and the worker pass nothing (their model is the
   * LAPTOP's, over the reverse tunnel, so the laptop's own figures are right).
   */
  readonly modelInfo?: { readonly name: string; readonly contextWindow: number };
  /** The bound on one title request (default `TITLE_TIMEOUT_MS`; tests shorten it). */
  readonly titleTimeoutMs?: number;
  /**
   * `serve` only, from ITS host's `autoWake` (never a carried setting): a
   * session nobody is attached to starts a continuation turn by itself when a
   * background job exits (`SessionWake`, docs/feat/serve-autowake.md). Pod
   * daemons and the worker never pass it: off.
   */
  readonly wakeOnJobExit?: boolean;
  /** With `wakeOnJobExit`: the workflow user-wait wake's clock (default: real timers, 30 s / 10 min). */
  readonly workflowWait?: WorkflowWaitTiming;
  /**
   * `serve` and the in-process worker only (docs/feat/cron-tool.md D1, owner
   * Q4): every session keeps the agent's scheduled wakes and fires them by
   * itself (`SessionSchedules`). A pod daemon never passes it: no table, no
   * link, no tools.
   */
  readonly schedules?: SessionSchedules;
  /**
   * `serve` and the in-process worker with `apps.enabled`
   * (docs/feat/session-apps-publish.md D1): this daemon's ONE publisher. A pod
   * daemon never passes it: no link, no tools, no key. Whoever passes it calls
   * `stop()` when the daemon stops.
   */
  readonly apps?: AppsService;
  /**
   * `serve` with `previews.enabled` only (docs/feat/container-apps-devices.md):
   * the engine side. Absent: no link, no tool, `preview_connect` is `PreviewGone`.
   */
  readonly previews?: PreviewResolver;
  /**
   * `serve` with `previews.enabled` AND `previews.links`
   * (docs/feat/session-apps-container-ports.md): the way to the apps host.
   * Absent: nothing is shared on the internet.
   */
  readonly shares?: ShareStarter;
  /**
   * `serve` and the worker with the desktop tools (docs/feat/desktop-control-d4.md):
   * the lease banner, a device's Stop / +10, the thumbnails, and the whole-computer
   * consent on the TUI's bar. Absent (a pod daemon): no `desktop_lease` is ever sent.
   */
  readonly desktop?: DesktopPort;
}

/**
 * The push observer a `serve` hands every session (docs/feat/mobile-push.md
 * Design 5, slice P7). `PushNotifier` is the one implementation, and the two
 * other members are what `device/push_register` needs to answer honestly:
 * WHERE a registration is written, and WHAT this daemon can deliver.
 */
export interface PushObserverOptions {
  readonly observer: SessionPushObserver;
  /** `<configDir>/devices/push/…` (P5's store) — the registration this RPC writes. */
  readonly storeDir: string;
  /** The grace a `device/push_register` result reports (`push.graceSeconds`). */
  readonly graceSeconds: number;
  /** What to say about delivery right now (`on` / `relay-off` / `relay-no-push`); `enabled` is this source's own. */
  readonly status: () => Exclude<PushRegisterStatus, "off">;
}

/**
 * The Live Activity surface a `serve` hands the host (docs/feat/mobile-live-activity.md
 * Design 4, slice L8): the observer every session reports to, the store the
 * three device methods write/read, and what this daemon can actually deliver.
 */
export interface LiveActivityOptions {
  /** The notifier (L7), or a fan-out that includes it: one hook, two subscribers. */
  readonly observer: SessionPushObserver;
  /** `<configDir>/devices/live/…` (L5's store). */
  readonly storeDir: string;
  /** The update-token table and the ended-report path (Owner Q8: memory only). */
  readonly notifier: {
    setUpdateToken(slot: string, token: string, deviceId: string): boolean;
    reportEnded(slot: string, reason: "dismissed" | "ended" | "stale"): boolean;
    /**
     * A registration was written: read the store again and re-decide now (fix
     * round 1, R2). Optional so a test's stub need not implement it, and for the
     * same reason as `onNotice` elsewhere: an absent one changes nothing about
     * correctness, only how soon a late registration is seen.
     */
    registrationChanged?: () => void;
  };
  /**
   * What to say about a start right now: `relay-off` when there is no link,
   * `relay-no-la` when the relay announced no `liveactivity`, `unsupported` when
   * the phone says it cannot (iPad, the system setting). `off`/`on` come from
   * the person's own switch, which the store holds.
   */
  readonly status: () => Exclude<LiveActivityStatus, "off" | "on"> | undefined;
}

/** What `open` did: the session, whether it was built now, and the replay verdict. */ export interface OpenOutcome {
  readonly hosted: HostedSession;
  readonly created: boolean;
  readonly resync: boolean;
  readonly epoch: string;
}

/**
 * An ARCHIVED session (ended and kept on a `serve` daemon): metadata only, so
 * memory stays bounded however many there are — plus its full `record` while
 * that record's write is not confirmed (then a reopen and a listing work from
 * memory, and the reaper's sweeps retry the write).
 */
interface ArchivedEntry {
  readonly id: string;
  /** What `session/list` shows (the record's title, or a rename's). */
  title: string;
  /**
   * A `session/rename` of the archived session: the record is rewritten with
   * it (a write, no reopen), and a reopen — even one racing that write —
   * restores with it.
   */
  renamed: RecordTitle | undefined;
  /**
   * A `session/reclaim` of the archived session (owner F2): these returned
   * rows are back with their writer. Dropped from the record by the same
   * rewrite (no reopen), and from a reopen even one racing that write.
   */
  readonly reclaimed: Set<string>;
  /** Listed pin (the record's, or a `session/pin`'s): authoritative for the listing and a reopen. */
  pinnedAt: number | undefined;
  /** A `session/pin` changed `pinnedAt`: the record is rewritten with it (a write, no reopen). */
  pinChanged: boolean;
  readonly cwd: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** When it was archived (absent: an older record). With `updatedAt`, an archived read's version (S7). */
  readonly archivedAt: number | undefined;
  record: DaemonSessionRecord | undefined;
  /** The last write of `record` failed: a sweep retries it. */
  unwritten: boolean;
  retrying: boolean;
}

/**
 * The pod's proxy publisher for one session (docs/feat/app-publish-in-pod.md):
 * the laptop that serves the model right now, bound to this session's id. `null`
 * when none is attached or it cannot take an `apps/*` request. Per call.
 */
function appsProxyLinkOf(hosted: HostedSession): AppsProxyLink | null {
  const link = hosted.modelLink();
  const publish = link?.requestAppsPublish?.bind(link);
  const unpublish = link?.requestAppsUnpublish?.bind(link);
  if (!publish || !unpublish) return null;
  const sessionId = hosted.id;
  return {
    publish: (request, signal) =>
      publish(
        {
          sessionId,
          artifact: request.artifact,
          ...(request.version !== undefined ? { version: request.version } : {}),
        },
        signal,
      ),
    unpublish: (app, signal) => unpublish({ sessionId, app }, signal),
  };
}

function archivedEntry(
  record: ArchivedMeta,
  resident: DaemonSessionRecord | undefined,
): ArchivedEntry {
  return {
    id: record.id,
    title: recordTitleText(record),
    renamed: undefined,
    reclaimed: new Set(),
    pinnedAt: record.pinnedAt,
    pinChanged: false,
    cwd: record.cwd,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    archivedAt: record.archivedAt,
    record: resident,
    unwritten: false,
    retrying: false,
  };
}

/** `record` without the `reclaimed` returned rows (itself when none of them is there). */
function withoutReclaimed(
  record: DaemonSessionRecord,
  reclaimed: ReadonlySet<string>,
): DaemonSessionRecord {
  const returned = record.returned.filter((r) => !reclaimed.has(r.id));
  return returned.length === record.returned.length ? record : { ...record, returned };
}

/** `value` with its `pinnedAt` set to `pinnedAt` (the key removed when undefined). */
function withPin<T extends { readonly pinnedAt?: number }>(
  value: T,
  pinnedAt: number | undefined,
): T {
  const { pinnedAt: _old, ...rest } = value;
  return (pinnedAt !== undefined ? { ...rest, pinnedAt } : rest) as T;
}

/**
 * A daemon with no catalogue of its own (a pod) answering a raw
 * `session/models`/`set_model`/`profiles`/`set_profile` caller: a container has
 * no laptop catalogue and must never select a model by itself (AGENTS §7). The
 * laptop does not send these to a pod — `/model` and `/profile` on a pod session
 * are decided on the laptop (docs/fix/model-switch-in-pod.md D6).
 */
const switchingUnavailable = (): RpcError =>
  new RpcError(JsonRpcErrorCode.InvalidRequest, "model switching is not available in this session");

/**
 * Whether `text` is the `host: "laptop"` ownership marker of `id` — a release
 * whose flip landed even though the write reported a failure (design 5).
 */
function isLaptopMarker(text: string, id: string): boolean {
  const state = parseStateFile(text, id);
  return state.ok && state.value.kind === "marker" && state.value.marker.host === "laptop";
}

export class SessionHost {
  private readonly opts: SessionHostOptions;
  /**
   * ONE per host, shared by every session it builds (docs/feat/auto-title-default.md
   * OD1/OD3): a turn in ANY session aborts the title calls, and only one title
   * call runs at a time — a local model server has one slot.
   */
  private readonly titleGate = new TitleGate();
  /**
   * ONE per daemon, shared by every session's store (owner Q1): the process's
   * byte allowance, not a connection's or a session's.
   */
  private readonly uploadBudget: UploadBudget;

  /** Bytes every session's image store holds together (the daemon cap's used side). */
  get uploadBytesUsed(): number {
    return this.uploadBudget.used;
  }

  /** ONE per daemon, like `uploadBudget`: every session's artifact store draws on it. */
  private readonly artifactBudget: ArtifactBudget;

  /** Bytes every session's artifact store holds together. */
  get artifactBytesUsed(): number {
    return this.artifactBudget.used;
  }

  /**
   * What this daemon does with image prompts (`initialize` advertises it,
   * `prompt` enforces it). Unset = images off.
   */
  get images(): ImagePolicy | undefined {
    return this.opts.images;
  }

  /** What this daemon does with attached documents (`initialize`, `session/prompt`). Unset = off. */
  get documents(): DocumentPolicy | undefined {
    return this.opts.documents;
  }
  /**
   * Whether this daemon SHARES the session's auto-accept (docs/feat/session-auto-accept.md
   * D1): the worker and a trusted `serve`. A pod daemon never says it, so
   * `session/open` omits `autoAccept` and no laptop client reads or sets it there.
   */
  get sharedAutoAccept(): boolean {
    return this.opts.sharedAutoAccept === true;
  }
  /** May a session opened by `attachment` be `guarded` here (decision-guard D7, as `HostedSession.acceptsGuarded`)? */
  acceptsGuarded(attachment: Attachment): boolean {
    return this.opts.answersAutoAccept === true
      ? this.opts.guard?.() !== undefined
      : attachment.guard === true;
  }

  /**
   * Whether this daemon ANSWERS an auto-accepted ask itself
   * (docs/fix/serve-autoaccept-unattended.md D1): a trusted `serve` only, and
   * a pod daemon, the worker and the relay never.
   */
  get answersAutoAccept(): boolean {
    return this.opts.answersAutoAccept === true;
  }
  private readonly sessions = new Map<string, HostedSession>();
  /** Each session's model switch, where its agent has one (docs/feat/model-switch.md). */
  private readonly switches = new WeakMap<HostedSession, ModelSwitch>();
  /**
   * The profile each LIVE session switched to (S4-OD6: never restored, never
   * written). Absent = the start config. A `null` entry is the base file, which
   * is NOT the same as "absent" when the run started on a profile.
   */
  private readonly profileNames = new WeakMap<HostedSession, { readonly name: string | null }>();
  /** ARCHIVED sessions (a persisting host only). An id is in ONE of the two maps, never both. */
  private readonly archived = new Map<string, ArchivedEntry>();
  /** In-flight reopen loads, by id: concurrent reopens share one read. */
  private readonly loads = new Map<string, Promise<DaemonSessionRecord | undefined>>();
  /** Tombstones: ids removed by `delete` (with a persister, also on disk). Never live, never archived. */
  private readonly deleted = new Set<string>();
  /**
   * Ids a `release` handed back whose write has not settled yet: out of the
   * registry, still the daemon's on disk. No open that would CREATE or ADOPT one
   * may land in that window, or the two owners would write the same file (R6).
   */
  private readonly releasing = new Set<string>();

  /** Who this daemon is (`SessionHostOptions.identity`). */
  readonly identity: DaemonIdentity | undefined;
  /** The model this daemon runs, for a client's display (`SessionHostOptions.modelInfo`). */
  readonly modelInfo: { readonly name: string; readonly contextWindow: number } | undefined;

  constructor(opts: SessionHostOptions) {
    this.opts = opts;
    this.uploadBudget = new UploadBudget(opts.uploadBytes ?? DAEMON_UPLOAD_BYTES);
    this.artifactBudget = new ArtifactBudget(opts.artifactBytes ?? ARTIFACT_MEMORY_BYTES);
    this.identity = opts.identity;
    this.modelInfo = opts.modelInfo;
  }

  /**
   * `session/skills` with no session: the skills a session created now would
   * have, wire-safe (`SessionHostOptions.newSessionSkills`). Rejects when the
   * scan does.
   */
  async newSessionSkills(settings?: SessionSettings): Promise<SessionSkillsResult> {
    return toSessionSkills((await this.opts.newSessionSkills?.(settings)) ?? EMPTY_SKILL_LISTING);
  }

  /**
   * `session/tools` with no session: the built-ins a session created now would
   * have (docs/feat/tool-toggles.md D6) — the same `createAgent` factory builds
   * a throwaway agent, as `newSessionContext` does; nothing is hosted or listed.
   */
  async newSessionTools(
    link: ModelLink | null,
    settings?: SessionSettings,
  ): Promise<SessionToolsResult> {
    const artifacts = new ArtifactStore(this.artifactBudget);
    const { agent, jobs, agentJobs, workloadShells } = this.opts.createAgent(this.opts.defaultCwd, {
      modelLink: () => link,
      ...(settings ? { settings } : {}),
      artifacts,
    });
    try {
      const entries = agent.builtinTools();
      return toSessionTools(
        entries,
        unavailableGroupsFor(
          entries,
          this.opts.unavailableGroups?.() ?? [],
          this.opts.browser !== undefined,
        ),
      );
    } finally {
      artifacts.dispose();
      jobs?.dispose();
      agentJobs?.dispose();
      await workloadShells?.dispose();
    }
  }

  /**
   * `session/workflow_catalogue` with no session (docs/fix/workflows-ux.md S8b):
   * the project's workflows a session created NOW would read — the `createAgent`
   * factory builds a throwaway agent, exactly as `newSessionTools` does, and its
   * driver answers. The catalogue is the PROJECT's (`defaultCwd`), and every
   * session of this daemon shares it, so nothing here needs to be hosted or
   * listed. No driver (a pod daemon, a tunnelled factory) → `unavailable`, never
   * an empty folder. The throwaway driver is disposed at once: it owns no run.
   */
  async newSessionWorkflowCatalogue(link: ModelLink | null): Promise<WorkflowCatalogueResult> {
    const artifacts = new ArtifactStore(this.artifactBudget);
    const { agent, jobs, agentJobs, workloadShells, workflows } = this.opts.createAgent(
      this.opts.defaultCwd,
      { modelLink: () => link, artifacts },
    );
    try {
      if (workflows === undefined) {
        return { workflows: [], dir: this.opts.defaultCwd, unavailable: WORKFLOWS_UNAVAILABLE };
      }
      return workflowCatalogueResult(await workflows.catalogue());
    } finally {
      // `dispose` cuts every live run and closes it `interrupted`; a throwaway
      // driver has none, so it only marks itself disposed.
      workflows?.dispose();
      artifacts.dispose();
      jobs?.dispose();
      agentJobs?.dispose();
      await workloadShells?.dispose();
    }
  }

  /**
   * `session/context` with no session: the context a session created now would
   * send (system prompt + tools), counted like a live one's. The same
   * `createAgent` factory builds a throwaway agent (its jobs are disposed at
   * once; nothing is hosted or listed). `link`: the asking connection when it
   * serves the model (a pod daemon counts through the laptop); none → null.
   */
  async newSessionContext(
    link: ModelLink | null,
    signal?: AbortSignal,
    seed?: readonly ChatMessage[],
    settings?: SessionSettings,
  ): Promise<SessionContextResult> {
    // A throwaway store, so the probe offers the same tools (`present`) a real
    // session would and counts them; nothing is ever presented into it.
    const artifacts = new ArtifactStore(this.artifactBudget);
    const { agent, jobs, agentJobs, workloadShells } = this.opts.createAgent(this.opts.defaultCwd, {
      modelLink: () => link,
      ...(settings ? { settings } : {}),
      artifacts,
    });
    // Read in the same stretch as the agent's tool list is built.
    const complete = this.opts.toolsReady?.() ?? true;
    try {
      // A seed (a resumed session not opened yet) is counted as `build` would
      // make it: the history as it is; none → the fresh conversation.
      const session =
        seed && seed.length > 0
          ? new Session(agent, "context-probe", { messages: seed })
          : new Session(agent, "context-probe");
      const usage = await session.contextUsage(signal);
      // The window rides along either way (docs/feat/context-exhaustion-s2.md D6).
      return complete ? usage : { ...usage, exact: false };
    } finally {
      artifacts.dispose();
      jobs?.dispose();
      agentJobs?.dispose();
      // The probe's shells are not the session's (docs/feat/workload-shell.md D4).
      await workloadShells?.dispose();
    }
  }

  /**
   * `daemon/session_ttl`: set the idle TTL when `params` carries one, then
   * report the value in force. Synchronous (two concurrent sets are ordered,
   * the later wins). A change is not persisted.
   */
  sessionTtl(params: SessionTtlParams): SessionTtlResult {
    const control = this.opts.sessionTtl;
    if (!control) {
      throw new RpcError(
        JsonRpcErrorCode.MethodNotFound,
        "session TTL is not configurable on this daemon",
      );
    }
    // The wire says "never"; inside the daemon it is `null` (`ReapPolicy`).
    if (params.idleTtlMs !== undefined) {
      control.set(params.idleTtlMs === "never" ? null : params.idleTtlMs);
    }
    return { idleTtlMs: control.get() ?? "never", persisted: false };
  }

  /**
   * Attach the sibling-discovery source AFTER construction: a `serve` only
   * knows its bound port (and so its own record) once the listener is up, while
   * the host must exist before the listener does. Called once, by `listen`.
   */
  setDiscoverySource(source: DiscoverySource): void {
    this.opts.discovery = source;
  }

  /**
   * This daemon's sibling-discovery source, or `MethodNotFound` when it has
   * none (a pod daemon, the worker) — the `sessionTtl` pattern, so a client can
   * tell "no discovery" from an empty computer.
   */
  discoverySource(): DiscoverySource {
    const source = this.opts.discovery;
    if (!source) {
      throw new RpcError(
        JsonRpcErrorCode.MethodNotFound,
        "sibling discovery is not available on this daemon",
      );
    }
    return source;
  }
  /**
   * `device/push_register` (docs/feat/mobile-push.md Design 3/5, slice P7):
   * store one device's registration and answer what this daemon can deliver.
   *
   * `MethodNotFound` when this daemon has no push at all (a pod daemon, the
   * worker, or `push.enabled: false`): an older phone then says "update
   * tentacle on <computer>" and never retries in a loop (F16), and a pod never
   * holds a token (AGENTS §7).
   *
   * Synchronous: one atomic rename, no lock around this connection (AGENTS §7
   * "don't serialize the RPC peer"). A failed write is an RPC error
   * (`push-store-failed`), so the app can say "could not enable notifications"
   * and retry on the next connect — never half a record (F25).
   */
  registerPush(deviceId: string, params: DevicePushRegisterParams): DevicePushRegisterResult {
    const push = this.opts.push;
    if (!push) {
      throw new RpcError(JsonRpcErrorCode.MethodNotFound, "push is not available on this daemon");
    }
    const written = writePushRegistration(push.storeDir, {
      deviceId,
      token: params.token,
      env: params.env,
      key: params.key,
      psk: params.psk,
      registeredAt: this.now(),
    });
    if (!written.ok) {
      throw new RpcError(
        DomainErrorCode.PushStoreFailed,
        `cannot store this device's push registration: ${written.reason}`,
      );
    }
    // Fix C (docs/fix/mobile-push-not-registered.md): a successful registration
    // was SILENT, so the whole class of bug — a phone that never registered, or
    // registered a token APNs refuses — had to be inferred from a directory
    // mtime. The env is in the line because IT was the defect: a sandbox token
    // declared `production` is a silent `BadDeviceToken` → `gone` → deleted.
    // Never a token, never a key (the id8 prefix is the device id).
    this.opts.onAudit?.(`push-registered ${deviceId.slice(0, 8)} ${params.env}`);
    return { graceSeconds: push.graceSeconds, push: push.status() };
  }

  /**
   * `sensor/push` (device principal, checked in `Connection`). Synchronous on
   * purpose: no `await` between dispatch and the end of the store update, so a
   * push is atomic and never queued behind a running turn (AGENTS §7 "don't
   * serialize the RPC peer").
   */
  sensorPush(deviceId: string, params: SensorPushParams): SensorPushResult {
    return this.sensorStore().push(deviceId, params, this.now());
  }

  /** `sensor/state`: the high-water of every key this device holds here. */
  sensorState(deviceId: string): SensorStateResult {
    return this.sensorStore().state(deviceId);
  }

  private sensorStore(): SensorStore {
    const store = this.opts.sensors;
    if (!store) {
      throw new RpcError(
        JsonRpcErrorCode.MethodNotFound,
        "sensor data is not available on this daemon",
      );
    }
    return store;
  }

  /**
   * `device/live_activity_register`: where to START an activity for this device,
   * and whether the person wants one (docs/feat/mobile-live-activity.md Design 4,
   * L7). Device principal only — a `token`/`pairing` connection is refused at
   * the gate, so a pod-facing client can never name a token this computer would
   * light a lock screen with.
   *
   * Synchronous (one atomic rename, no lock): a registration must never queue
   * behind a long `session/prompt` (AGENTS §7 "don't serialize the RPC peer").
   * The result says WHY an activity will or will not appear, so Settings can be
   * honest instead of showing a switch that does nothing.
   */
  registerLiveActivity(
    deviceId: string,
    params: DeviceLiveActivityRegisterParams,
  ): DeviceLiveActivityRegisterResult {
    const la = this.opts.liveActivity;
    if (!la) {
      throw new RpcError(
        JsonRpcErrorCode.MethodNotFound,
        "live activities are not available on this daemon",
      );
    }
    // `enabled: false` still writes (or keeps) the record: the token is worth
    // having the moment the person turns the switch back on, and `off` must be a
    // stated answer, not a deleted file.
    const written = writeLiveRegistration(la.storeDir, {
      deviceId,
      startToken: params.startToken,
      env: params.env,
      enabled: params.enabled,
      registeredAt: this.now(),
    });
    if (!written.ok) {
      throw new RpcError(
        DomainErrorCode.PushStoreFailed,
        `cannot store this device's live activity registration: ${written.reason}`,
      );
    }
    // The observer's registrations changed: a device that just registered must be
    // a start candidate from the next tick on, without waiting for a hook event.
    // R2 (fix round 1): say so, or a phone that registers after `serve`'s first
    // session event waits for a daemon restart — this comment promised it while
    // the notifier read the store exactly once.
    la.notifier.registrationChanged?.();
    const unavailable = la.status();
    if (unavailable !== undefined) {
      return { status: unavailable };
    }
    return { status: params.enabled ? "on" : "off" };
  }

  /**
   * `device/live_activity_token`: one activity's UPDATE token, keyed on the slot
   * this daemon chose (Owner Q8). A slot it never started is `known:false`, not
   * an error (F25) — the table is memory-only, so a daemon restart makes every
   * old slot unknown, and the activities go stale until the app reconciles.
   */
  setLiveActivityToken(
    deviceId: string,
    params: DeviceLiveActivityTokenParams,
  ): DeviceLiveActivityTokenResult {
    const la = this.opts.liveActivity;
    if (!la) {
      throw new RpcError(
        JsonRpcErrorCode.MethodNotFound,
        "live activities are not available on this daemon",
      );
    }
    return { known: la.notifier.setUpdateToken(params.slot, params.token, deviceId) };
  }

  /**
   * `device/live_activity_ended`: the app reports an activity over, so it is never
   * restarted for that turn (F17) and its update token dies with it. `false` means
   * this daemon has no such slot (already ended, or a restart): still a success,
   * because the phone's view and the daemon's have simply converged.
   */
  endLiveActivity(
    deviceId: string,
    params: DeviceLiveActivityEndedParams,
  ): DeviceLiveActivityEndedResult {
    const la = this.opts.liveActivity;
    if (!la) {
      throw new RpcError(
        JsonRpcErrorCode.MethodNotFound,
        "live activities are not available on this daemon",
      );
    }
    void deviceId;
    la.notifier.reportEnded(params.slot, params.reason);
    return {};
  }

  /**
   * `device/push_unregister`: this device asked to stop being notified (the
   * Settings toggle). Removes its registration, and says so even when there was
   * none — an unregister is idempotent, and an `ENOENT` is success.
   */
  unregisterPush(deviceId: string): void {
    const push = this.opts.push;
    if (!push) {
      throw new RpcError(JsonRpcErrorCode.MethodNotFound, "push is not available on this daemon");
    }
    // The device's OWN instruction, so there is no token to compare against (a
    // `gone` from Apple is the compare-and-delete path, F11).
    forgetPushRegistration(push.storeDir, deviceId);
    // The LIVE registration goes with it: a phone that turned notifications off
    // asked not to be reached, and a lock-screen activity is reaching it.
    if (this.opts.liveActivity !== undefined) {
      forgetLiveRegistration(this.opts.liveActivity.storeDir, deviceId);
    }
  }

  /**
   * This daemon's MCP servers and their live state; empty when it runs none.
   */
  mcpStatus(): Promise<readonly McpServerStatus[]> {
    return this.opts.mcpStatus?.() ?? Promise.resolve([]);
  }

  /** The live session `id`, if any. */
  get(id: string): HostedSession | undefined {
    return this.sessions.get(id);
  }

  /** Number of live sessions. */
  get size(): number {
    return this.sessions.size;
  }

  /** Every live session. */
  values(): IterableIterator<HostedSession> {
    return this.sessions.values();
  }

  /**
   * One `session/list` page (rules in `session-list.ts`). SYNCHRONOUS, like
   * `open`: a consistent read of the registry with no lock — each session is
   * either fully registered or gone. A read only: it attaches nothing and
   * moves no stamp, so a list never keeps a session alive.
   */
  /** `workflow/list` (docs/feat/agent-workflows.md D5): every live session's runs, newest first. */
  workflowList(): WorkflowListResult {
    const runs: WorkflowListRow[] = [];
    for (const hosted of this.sessions.values()) {
      runs.push(...hosted.workflowListRows());
    }
    runs.sort((a, b) => b.startedAt - a.startedAt);
    return { runs };
  }

  list(params: SessionListParams): SessionListResult {
    const summaries: SessionSummary[] = [];
    for (const hosted of this.sessions.values()) {
      summaries.push(hosted.summary(this.opts.defaultCwd));
    }
    // From memory only: a listing never reads the disk, however many there are.
    for (const entry of this.archived.values()) {
      summaries.push({
        id: entry.id,
        createdAt: entry.createdAt,
        lastChangeAt: entry.updatedAt,
        running: false,
        attached: 0,
        title: entry.title,
        cwd: entry.cwd,
        archived: true,
        ...(entry.pinnedAt !== undefined ? { pinnedAt: entry.pinnedAt } : {}),
      });
    }
    return toSessionList(summaries, params);
  }

  /** Number of ARCHIVED sessions (not in `size`). */
  get archivedCount(): number {
    return this.archived.size;
  }

  /** The ARCHIVED sessions, metadata only (docs/feat/a2a.md S7: an external caller's archived index). */
  archivedSessions(): Array<{
    readonly id: string;
    readonly updatedAt: number;
    readonly archivedAt?: number;
  }> {
    return [...this.archived.values()].map((e) =>
      e.archivedAt === undefined
        ? { id: e.id, updatedAt: e.updatedAt }
        : { id: e.id, updatedAt: e.updatedAt, archivedAt: e.archivedAt },
    );
  }

  /**
   * An ARCHIVED session's units of work, READ-ONLY (docs/feat/a2a.md S7): from
   * the record its reopen would restore — resident, or read back by
   * `persister.load` (both files parsed, nothing written) — closed as that
   * reopen would close them (`archivedUnitsOf`). Never reopens, never writes,
   * never drops or blocks the entry (a failed REOPEN does; a read only reports).
   * `absent`: not archived (live, deleted or unknown).
   */
  async readArchivedUnits(id: string): Promise<ArchivedUnitsRead> {
    const entry = this.archived.get(id);
    const persister = this.opts.persister;
    if (!entry) {
      return { status: "absent" };
    }
    let record = entry.record;
    if (!record) {
      if (!persister) {
        return { status: "absent" };
      }
      const loaded = await persister.load(id);
      if (!loaded.ok) {
        return { status: "unreadable", reason: loaded.reason };
      }
      record = loaded.record;
    }
    return { status: "ok", units: archivedUnitsOf(record) };
  }

  /**
   * The only ASYNCHRONOUS step of an open, run BEFORE the synchronous `open`:
   * an explicit reopen (`reopen: true`) of an archived id whose record is not
   * in memory reads it from disk (concurrent reopens share one read). Returns
   * the record, PINNED for that `open` (a write confirmation that drops the
   * resident copy meanwhile cannot lose it); `undefined` when there is
   * nothing to prepare. A record that cannot be read back (gone, damaged,
   * another project) → the entry is dropped (hidden, like at start), its id
   * blocked (the file is never touched) and the failure reported; the open
   * then answers `UnknownSession`.
   *
   * An open that would CREATE the id checks the disk first and refuses with
   * `InvalidParams` when a session file is already there (a laptop session,
   * docs/feat/remote-access-u0b.md design 5): the daemon never writes a laptop
   * session's files, and a device cannot claim one by its uid. Likewise a
   * `host: "daemon"` marker — an id the laptop HANDED OVER: only `adopt` may
   * take it, so a create (or a seeded open) is refused instead of rebuilding an
   * empty session over the handed-over log (docs/feat/remote-access-u0c.md R1).
   */
  prepareOpen(params: OpenParams): Promise<DaemonSessionRecord | undefined> {
    const id = params.sessionId;
    const persister = this.opts.persister;
    if (id === undefined || !persister || this.deleted.has(id) || this.sessions.has(id)) {
      return Promise.resolve(undefined);
    }
    if (this.releasing.has(id)) {
      // Mid-hand-back (R6): the file is no longer the daemon's live session, but
      // its write has not settled. Neither a create nor an adopt may take the id
      // meanwhile — the release's requester is the one who moves it, to the laptop.
      throw new RpcError(
        JsonRpcErrorCode.InvalidParams,
        `session ${id} is being handed back to the laptop`,
      );
    }
    const entry = this.archived.get(id);
    if (!entry) {
      if (params.adopt === true) {
        // A hand-over (docs/feat/remote-access-u0c.md design 4): the FILE is the
        // truth, so nothing in the params is read here. `admitLive` FIRST: a
        // refusal happens before the claim, so the marker is still the
        // laptop's and a `takeBack` stays possible. Concurrent adopts of one id
        // share this load + claim (`this.loads`), and a failure blocks NOTHING:
        // the id may be the laptop's (files untouched, never written here).
        this.admitLive();
        const pending = this.loads.get(id);
        if (pending) {
          return pending;
        }
        const adopting = (async (): Promise<DaemonSessionRecord> => {
          try {
            const adopted = await persister.adopt(id, this.opts.guard?.() !== undefined);
            if (!adopted.ok) {
              throw new RpcError(
                JsonRpcErrorCode.InvalidParams,
                `session ${id} was not handed to the daemon: ${adopted.reason}`,
              );
            }
            return adopted.record;
          } finally {
            this.loads.delete(id);
          }
        })();
        this.loads.set(id, adopting);
        return adopting;
      }
      // A create would give this daemon a session under that uid: it must not
      // be one a LAPTOP session already holds (docs/feat/remote-access-u0b.md
      // design 5, and the Q-U1 guard: a paired device cannot take a local
      // session's uid by guessing it). Nothing is read but the disk check.
      const seeded = params.messages !== undefined && params.messages.length > 0;
      if (params.create !== true && !seeded) {
        return Promise.resolve(undefined);
      }
      // A LAPTOP session's uid is not a create this daemon may take: it would
      // write its own log over a local one (docs/feat/remote-access-u0b.md
      // design 5). A record the reload BLOCKED (unusable, or daemon-owned) keeps
      // today's path: an in-memory session whose writes the persister refuses.
      return Promise.all([persister.onDisk(id), persister.readSidecar(id)]).then(
        ([taken, read]) => {
          if (taken && laptopOwned(read, id)) {
            throw new RpcError(
              JsonRpcErrorCode.InvalidParams,
              `session ${id} exists on this computer but is not hosted by the daemon`,
            );
          }
          // Handed over, and not the daemon's in memory (a live or archived id
          // never gets here): the file is the truth, so only the hand-over's
          // `adopt` may take it. A create would rewrite the log to an empty base.
          if (daemonMarker(read, id)) {
            throw new RpcError(
              JsonRpcErrorCode.InvalidParams,
              `session ${id} was handed to the daemon: only a hand-over may take it`,
            );
          }
          return undefined;
        },
      );
    }
    if (params.reopen !== true) {
      return Promise.resolve(undefined);
    }
    if (entry.record) {
      return Promise.resolve(entry.record);
    }
    const pending = this.loads.get(id);
    if (pending) {
      return pending;
    }
    const loading = persister.load(id).then((loaded) => {
      this.loads.delete(id);
      if (loaded.ok) {
        return loaded.record;
      }
      if (this.archived.get(id) === entry) {
        this.archived.delete(id);
        persister.block(id);
        persister.report(
          new Error(`archived session ${id} could not be reopened: ${loaded.reason} (left as is)`),
        );
      }
      return undefined;
    });
    this.loads.set(id, loading);
    return loading;
  }

  /**
   * Look up or create, then attach — SYNCHRONOUS on purpose (no `await`
   * anywhere): two concurrent opens of one absent id run one after the other,
   * so the second finds the first's session instead of building a second agent,
   * and the replay and the live stream join without a gap. A live id is never
   * overwritten. An ARCHIVED id is reloaded only on an explicit `reopen`
   * (from `prepared`, `prepareOpen`'s record, or the resident one), else it
   * is `SessionArchived`: never revived by a reconnect, never shadowed by a
   * new session. A DELETED id is `SessionDeleted`, whatever the params say: it
   * is never reused. Rules: `session/open` in `@tentacle/protocol`.
   */
  open(params: OpenParams, attachment: Attachment, prepared?: DaemonSessionRecord): OpenOutcome {
    if (params.sessionId !== undefined && this.deleted.has(params.sessionId)) {
      throw new RpcError(DomainErrorCode.SessionDeleted, `session ${params.sessionId} was deleted`);
    }
    const live = params.sessionId !== undefined ? this.sessions.get(params.sessionId) : undefined;
    if (live) {
      const { resync, epoch } = live.attach(attachment, params.since);
      return { hosted: live, created: false, resync, epoch };
    }
    const entry = params.sessionId !== undefined ? this.archived.get(params.sessionId) : undefined;
    if (entry) {
      if (params.reopen !== true) {
        throw new RpcError(
          DomainErrorCode.SessionArchived,
          `session ${entry.id} was ended and is archived: reopen it to resume it`,
        );
      }
      // One step: out of the archive, live, attached (the restart path, mid-life).
      // It is attached at once, so the detached cap does not apply.
      const hosted = this.revive(entry, prepared);
      const { resync, epoch } = hosted.attach(attachment, params.since);
      return { hosted, created: false, resync, epoch };
    }
    const seeded = params.messages !== undefined && params.messages.length > 0;
    if (params.adopt === true) {
      // The hand-over claim already ran (design 4): this record is the session,
      // and it is the daemon's now. `restore` continues the file's lineage.
      const record = prepared?.id === params.sessionId ? prepared : undefined;
      if (!record || params.sessionId === undefined) {
        // Only a caller that skipped `prepareOpen` (and no persister: a pod or
        // the in-process worker has nothing to adopt).
        throw new RpcError(DomainErrorCode.UnknownSession, `unknown session: ${params.sessionId}`);
      }
      // Out of the archive it was never in; the record carries `paired: true`,
      // so the log keeps its lineage, and D8: no auto-accept comes back on.
      const hosted = this.restore(record);
      const { resync, epoch } = hosted.attach(attachment, params.since);
      return { hosted, created: false, resync, epoch };
    }
    if (params.sessionId !== undefined && params.create !== true && !seeded) {
      throw new RpcError(DomainErrorCode.UnknownSession, `unknown session: ${params.sessionId}`);
    }
    // The wakes a hand-over carried in (docs/feat/hop-carry-schedules.md D5):
    // only the in-process worker takes them, and they are a TABLE, not a
    // payload — the wire schema checks types only, so ids, kind-specific fields
    // and the host's create caps are checked here, BEFORE anything is created.
    // Refused, never trimmed: a half table would be a silent loss (D6).
    let carried: ScheduledJob[] | undefined;
    if (this.opts.acceptsSchedulesSeed && params.schedules !== undefined) {
      const parsed = parseScheduleRecords(params.schedules, {
        workflowTargets: true,
        limits: this.opts.schedules?.limits ?? DEFAULT_SCHEDULE_LIMITS,
      });
      if (parsed === null) {
        throw new RpcError(
          JsonRpcErrorCode.InvalidParams,
          'session/open: "schedules" is not a table this host would create',
        );
      }
      carried = parsed;
    }
    this.admit();
    const id = params.sessionId ?? crypto.randomUUID();
    if (params.autoAccept === "guarded" && !this.acceptsGuarded(attachment)) {
      throw new RpcError(
        JsonRpcErrorCode.InvalidParams,
        "this host cannot guard: auto-accept guarded is not available here",
      );
    }
    // `title` and `settings` count only for a session this open creates (a live
    // or archived id never got here).
    const host = this.build(
      id,
      params.messages,
      undefined,
      seedState(params.title),
      params.settings,
      // `session/log` lineage: only a session created FROM the client's messages
      // continues the client's head (numbering only; it grants nothing).
      seeded
        ? { reason: "seed", ...(params.logBase ? { base: params.logBase } : {}) }
        : { reason: "create" },
      // D8/D9: the tool is offered to a session whose CREATING client declared
      // it can put the proposal to its owner — never to every session of a pod.
      attachment.hop === true ? (true as const) : undefined,
      // O4 of docs/feat/app-publish-in-pod.md: likewise for the proxy publish tools.
      attachment.appsProxy === true ? (true as const) : undefined,
    );
    this.sessions.set(id, host);
    // Only a session this open CREATES takes the seed (`autoAccept`, exactly like
    // `settings`): a `/clear` fork and a hop target carry the value this way.
    // `guarded` only where this host may hold it (decision-guard D7): never
    // downgraded to `on`. The hand-over's client downgrades to OFF itself first.
    host.autoAccept = params.autoAccept ?? "off";
    // The switches too (docs/feat/session-capabilities.md): a resume from the
    // laptop's copy, a `/clear` fork and a hop target carry them this way.
    if (params.capabilities !== undefined) {
      host.seedCapabilities(fromWireCapabilities(params.capabilities));
    }
    // The published apps of a resumed laptop session: the worker's host only.
    if (this.opts.acceptsAppsSeed && params.apps !== undefined) {
      host.seedApps(params.apps);
    }
    // The wakes this open CREATES (the worker's carried table, validated
    // above): armed at the SAME `nextAt`, exactly like a reload's restore.
    if (carried !== undefined) {
      host.seedSchedules(carried);
    }
    const { epoch } = host.attach(attachment);
    return { hosted: host, created: true, resync: false, epoch };
  }

  /**
   * The reopen of an ARCHIVED entry, shared by `open{reopen}` and `unarchive`:
   * synchronous, so it is one step (out of the archive, live). The caller
   * attaches, or not.
   */
  private revive(entry: ArchivedEntry, prepared?: DaemonSessionRecord): HostedSession {
    const record = (prepared?.id === entry.id ? prepared : undefined) ?? entry.record;
    if (!record) {
      // Only a caller that skipped `prepareOpen`.
      throw new RpcError(
        DomainErrorCode.UnknownSession,
        `archived session not loaded: ${entry.id}`,
      );
    }
    // A reopen BUILDS a live session: the live cap applies (refused → still
    // archived, untouched).
    this.admitLive();
    this.archived.delete(entry.id);
    // A rename (or a reclaim) of the archived session wins over the record it was read from.
    // A reopen of an ARCHIVED session starts auto-accept OFF (owner Q3): an old
    // switch must not silently come back on, so the record's value is dropped here.
    // Its pin is the ENTRY's (a `session/pin` may have changed it after the
    // record was read): a reopen keeps it.
    return this.restore(
      withPin(
        { ...withoutReclaimed(record, entry.reclaimed), autoAccept: undefined },
        entry.pinnedAt,
      ),
      entry.renamed,
    );
  }

  /**
   * `session/unarchive` (docs/feat/sessions-swipe.md D3): a person brings an
   * ARCHIVED session back LIVE and DETACHED — the reopen rules (`revive`)
   * without an attach. Its idle clock starts NOW (its restored one is the
   * archive's: the next sweep would archive it again) and that state is
   * written at once, without the archive stamp, so a restart keeps it live.
   * Resolves true iff this call revived it; false when it is already live.
   * Deleted → `SessionDeleted`; unknown (or no persister: no archive) →
   * `UnknownSession`; the live cap, or the detached cap with every detached
   * session busy → `TooManySessions`, still archived.
   */
  async unarchive(id: string): Promise<boolean> {
    const settled = (): boolean | undefined => {
      if (this.deleted.has(id)) {
        throw new RpcError(DomainErrorCode.SessionDeleted, `session ${id} was deleted`);
      }
      if (this.sessions.has(id)) {
        return false;
      }
      if (!this.opts.persister || !this.archived.has(id)) {
        throw new RpcError(DomainErrorCode.UnknownSession, `unknown session: ${id}`);
      }
      return undefined;
    };
    const before = settled();
    if (before !== undefined) {
      return before;
    }
    const prepared = await this.prepareOpen({ sessionId: id, reopen: true });
    // The read awaited: a delete, a reopen or a load failure may have landed meanwhile.
    const after = settled();
    if (after !== undefined) {
      return after;
    }
    const entry = this.archived.get(id);
    if (!entry) {
      throw new RpcError(DomainErrorCode.UnknownSession, `unknown session: ${id}`);
    }
    // It comes back DETACHED, so the detached cap applies too (unlike a reopen,
    // which attaches at once): evict the idle one idle longest, else
    // `TooManySessions` and it stays archived (owner Q1).
    this.admit();
    this.revive(entry, prepared).touch();
    return true;
  }

  /**
   * End a session for every client. With a persister it is kept ARCHIVED;
   * without one it is forgotten. Idempotent: true iff a live session was closed.
   */
  close(id: string): boolean {
    return this.archive(id).closed;
  }

  /**
   * `session/release` (docs/feat/remote-access-u0c.md design 5): hand a LIVE
   * session back to the laptop. One uid, one file, no history over the wire:
   * the store writes the log's tail and then the `host: "laptop"` ownership
   * marker as ONE unit, so the marker is the commit (D4). `own` = how many of
   * the attached clients are the requester's own (D7c: they do not count).
   *
   * Refused with `ReleaseRefused{reason}` when the close would destroy
   * something (`releaseRefusal`, D7), with `UnknownSession` when the id is not
   * live here, and with `InvalidParams` when this daemon keeps no file for it
   * (a pod, the in-process worker, an unwritable id): nothing changed.
   *
   * On success the session leaves the registry AT ONCE (not archived, not
   * reaped, not listed) and its write lands later; while it is `releasing`
   * (R6) no open may create or adopt that id. A write that did not land
   * leaves the old unit, i.e. the session still the daemon's: the sidecar is
   * re-read first (a flip that landed anyway counts as success), and otherwise
   * the record is restored live and DETACHED and the answer is an
   * `InternalError` — never two owners, never a session that is neither's.
   */
  async release(id: string, own: number): Promise<ReleaseResult> {
    if (this.deleted.has(id)) {
      throw new RpcError(DomainErrorCode.SessionDeleted, `session ${id} was deleted`);
    }
    const hosted = this.sessions.get(id);
    if (!hosted) {
      throw new RpcError(DomainErrorCode.UnknownSession, `unknown session: ${id}`);
    }
    const persister = this.opts.persister;
    if (!persister || !persister.writable(id)) {
      throw new RpcError(
        JsonRpcErrorCode.InvalidParams,
        `session ${id} is not kept by this daemon: there is no file to hand back`,
      );
    }
    const reason = releaseRefusal(hosted.releaseFacts(own));
    if (reason !== null) {
      throw new RpcError(DomainErrorCode.ReleaseRefused, releaseRefusedText(reason), { reason });
    }
    this.sessions.delete(id);
    // Out of the registry at once, still the daemon's on disk: until its write
    // settles no opener may take the id (R6), and a release that did not land
    // gets its record back.
    this.releasing.add(id);
    try {
      // `hosted.archive` closes it first: `session_closed` reaches every attached
      // client (the requester included) synchronously, BEFORE this answer.
      const { record, written } = persister.release(id, (after) => hosted.archive(after));
      if (record && (await written)) {
        // Its segment is the laptop's now: the store's writer state goes with it.
        persister.forget(id);
        return {};
      }
      // The failure was reported (the daemon's log); only the OUTCOME matters here.
      const after = await persister.readSidecar(id);
      if (after.status === "text" && isLaptopMarker(after.text, id)) {
        return {};
      }
      if (record) {
        this.restore(record);
      }
      throw new RpcError(
        JsonRpcErrorCode.InternalError,
        "release failed: its file could not be written — the session stays on the daemon",
      );
    } finally {
      this.releasing.delete(id);
    }
  }

  /**
   * Remove a session for good: a live one is ended (`session_closed{deleted}`)
   * and its file removed; an archived one loses its file. Either way its id
   * is TOMBSTONED (a later open is `SessionDeleted`; with a persister the
   * tombstone is written before the file goes). Synchronous: true iff there
   * was one. The removal is queued after any pending write of the id (the
   * store's per-id queue), so the file is gone at the end.
   */
  delete(id: string): boolean {
    const hosted = this.sessions.get(id);
    if (hosted) {
      this.sessions.delete(id);
      this.deleted.add(id);
      hosted.close("deleted");
      // After `close`: the session writes nothing more, so nothing can recreate the file.
      this.opts.persister?.remove(id);
      this.notifyDeleted(id);
      return true;
    }
    if (this.archived.delete(id)) {
      this.deleted.add(id);
      this.opts.persister?.remove(id);
      this.notifyDeleted(id);
      return true;
    }
    return false;
  }

  private notifyDeleted(id: string): void {
    try {
      this.opts.onSessionDeleted?.(id);
    } catch {
      // Cleanup of a side file never fails a delete.
    }
  }

  /**
   * `session/rename` (rules: `@tentacle/protocol`). Synchronous: a live
   * session renames itself and streams `session_title`; an ARCHIVED one is
   * renamed in place — listed with it at once, its record rewritten in the
   * background (read back first if not resident; a reopen meanwhile carries
   * the new title, `entry.renamed`), never reopened. A deleted id →
   * `SessionDeleted`; else `UnknownSession`.
   */
  rename(id: string, raw: string): SessionTitle {
    if (this.deleted.has(id)) {
      throw new RpcError(DomainErrorCode.SessionDeleted, `session ${id} was deleted`);
    }
    const live = this.sessions.get(id);
    if (live) {
      return live.rename(raw);
    }
    const entry = this.archived.get(id);
    if (!entry) {
      throw new RpcError(DomainErrorCode.UnknownSession, `unknown session: ${id}`);
    }
    const text = renameText(raw);
    if (text === null) {
      throw new RpcError(
        JsonRpcErrorCode.InvalidParams,
        "a title needs at least one visible character",
      );
    }
    entry.title = text;
    entry.renamed = { text, source: "user" };
    void this.rewriteArchived(entry, "renamed");
    return { text, source: "user" };
  }

  /**
   * `session/pin` (rules: `@tentacle/protocol`). A set, synchronous with no
   * await between the cap count and the set, so two devices pinning the 20th
   * and 21st at once get exactly one cap error. A live session pins itself
   * (`setPinned`: persisted); an ARCHIVED one is changed in place — listed at
   * once, its state file rewritten in the background, never reopened. A
   * deleted id → `SessionDeleted`; else `UnknownSession`.
   */
  pin(id: string, on: boolean): { pinned: boolean } {
    if (this.deleted.has(id)) {
      throw new RpcError(DomainErrorCode.SessionDeleted, `session ${id} was deleted`);
    }
    const live = this.sessions.get(id);
    const entry = live ? undefined : this.archived.get(id);
    if (!live && !entry) {
      throw new RpcError(DomainErrorCode.UnknownSession, `unknown session: ${id}`);
    }
    const already = (live ? live.pinnedAt : entry?.pinnedAt) !== undefined;
    if (on && !already && this.pinnedCount() >= MAX_PINNED_SESSIONS) {
      throw new RpcError(
        JsonRpcErrorCode.InvalidParams,
        `at most ${MAX_PINNED_SESSIONS} pinned sessions: unpin one first`,
      );
    }
    if (live) {
      return { pinned: live.setPinned(on) };
    }
    if (entry && already !== on) {
      entry.pinnedAt = on ? this.now() : undefined;
      entry.pinChanged = true;
      void this.rewriteArchived(entry, on ? "pinned" : "unpinned");
    }
    return { pinned: on };
  }

  /** Pinned sessions now, live and archived (the registry, never a counter that could drift). */
  private pinnedCount(): number {
    let n = 0;
    for (const hosted of this.sessions.values()) if (hosted.pinnedAt !== undefined) n++;
    for (const entry of this.archived.values()) if (entry.pinnedAt !== undefined) n++;
    return n;
  }

  /**
   * `session/reclaim` of a session that is no longer live (owner F2): a
   * closed / archived one only marks the rows reclaimed in its record — no
   * reopen, no revival, like an archived rename. Resolves once that write
   * settled (a reclaimed row never comes back after a restart). A deleted id
   * → `SessionDeleted`; one not archived → `UnknownSession`.
   */
  reclaimArchived(id: string, ids: readonly string[]): Promise<void> {
    if (this.deleted.has(id)) {
      throw new RpcError(DomainErrorCode.SessionDeleted, `session ${id} was deleted`);
    }
    const entry = this.archived.get(id);
    if (!entry) {
      throw new RpcError(DomainErrorCode.UnknownSession, `unknown session: ${id}`);
    }
    for (const key of ids) entry.reclaimed.add(key);
    return this.rewriteArchived(entry, "reclaimed");
  }

  /**
   * Write an archived entry with its `renamed` title (the latest one when
   * renames overlap) and without its `reclaimed` rows. A RESIDENT record (its
   * archive write not confirmed yet) is rewritten whole and stays resident
   * until that write lands. Otherwise only its STATE FILE is read back and
   * rewritten — never its history (docs/feat/session-log-serve-store.md Q8:
   * the log's title catches up at the reopen); a read that fails leaves the
   * change in memory only (listed, kept by a reopen), reported. Skipped once
   * the entry is no longer archived (reopened: the live session carries it;
   * deleted), or when it changes nothing. A failed write is retried by the
   * sweeps (`quiet`: not reported again). Resolves once the write settled.
   */
  private async rewriteArchived(entry: ArchivedEntry, what: string, quiet = false): Promise<void> {
    const persister = this.opts.persister;
    if (!persister) {
      return;
    }
    const resident = entry.record;
    if (resident) {
      const renamed = entry.renamed;
      const kept = withoutReclaimed(resident, entry.reclaimed);
      if (!renamed && kept === resident && !entry.pinChanged) {
        return;
      }
      const titled: DaemonSessionRecord = { ...kept, ...(renamed ? { title: renamed } : {}) };
      const record = entry.pinChanged ? withPin(titled, entry.pinnedAt) : titled;
      entry.record = record;
      entry.unwritten = false;
      const ok = await persister.writeRecord(record, !quiet);
      this.settleWrite(entry, ok, record);
      return;
    }
    const loaded = await persister.loadState(entry.id);
    if (!loaded.ok) {
      if (this.archived.get(entry.id) === entry && !quiet) {
        persister.report(
          new Error(
            `archived session ${entry.id} was ${what} in memory only: its record could not be read back (${loaded.reason})`,
          ),
        );
      }
      return;
    }
    if (this.archived.get(entry.id) !== entry || entry.record) {
      return;
    }
    const sidecar = loaded.sidecar;
    const renamed = entry.renamed;
    const returned = sidecar.returned.filter((r) => !entry.reclaimed.has(r.id));
    if (!renamed && returned.length === sidecar.returned.length && !entry.pinChanged) {
      return;
    }
    entry.unwritten = false;
    const next = { ...sidecar, ...(renamed ? { title: renamed } : {}), returned };
    const ok = await persister.writeState(
      entry.id,
      entry.pinChanged ? withPin(next, entry.pinnedAt) : next,
      !quiet,
    );
    if (this.archived.get(entry.id) === entry && !entry.record) {
      entry.unwritten = !ok;
    }
  }

  /**
   * A tombstone read at start (`serve`): the id stays deleted. A record still
   * on disk for it (a delete cut short) must not be restored: `isDeleted`.
   */
  addDeleted(id: string): void {
    if (this.sessions.has(id) || this.archived.has(id)) {
      throw new Error(`session ${id} is already known`);
    }
    this.deleted.add(id);
  }

  /** Whether `id` was removed by `delete` (its tombstone). */
  isDeleted(id: string): boolean {
    return this.deleted.has(id);
  }

  /** Live, archived or deleted: an id in exactly one of the three, never two. */
  private known(id: string): boolean {
    return this.sessions.has(id) || this.archived.has(id) || this.deleted.has(id);
  }

  /**
   * Index an archived session found at start: metadata only — its header and
   * state file (`SessionPersister.loadState`); the history is read on its
   * reopen. Never live, never counted by the limits.
   */
  addArchived(record: ArchivedMeta): void {
    if (this.known(record.id)) {
      throw new Error(`session ${record.id} is already known`);
    }
    this.archived.set(record.id, archivedEntry(record, undefined));
  }

  /**
   * End live session `id` (synchronously) and, with a persister, keep it
   * archived: its state is captured around the close (`HostedSession.archive`),
   * written stamped, and indexed with the record RESIDENT until the write is
   * confirmed. `archived: false` with `closed: true` → it could not be kept
   * (no persister, or a file the daemon may not write): it is gone.
   */
  private archive(id: string): { closed: boolean; archived: boolean } {
    const hosted = this.sessions.get(id);
    if (!hosted) {
      return { closed: false, archived: false };
    }
    this.sessions.delete(id);
    const persister = this.opts.persister;
    if (!persister) {
      hosted.close();
      return { closed: true, archived: false };
    }
    const { record, written } = persister.archive(id, (after) => hosted.archive(after), this.now());
    if (!record) {
      return { closed: true, archived: false };
    }
    const entry = archivedEntry(record, record);
    this.archived.set(id, entry);
    void written.then((ok) => this.settleWrite(entry, ok, record));
    return { closed: true, archived: true };
  }

  /**
   * `/clear` dropped a chat: keep it as a NEW archived session (a fork), resident
   * until its write is confirmed, like an archive. Never throws.
   */
  private keepFork(sourceId: string, capture: ClearForkCapture): void {
    const persister = this.opts.persister;
    if (!persister) {
      return;
    }
    const { record, written } = persister.fork(sourceId, capture, this.now());
    const entry = archivedEntry(record, record);
    this.archived.set(record.id, entry);
    void written.then((ok) => this.settleWrite(entry, ok, record));
  }

  /**
   * A write of `record` for `entry` settled: landed → memory drops the record;
   * failed → a sweep retries. Only for the entry's CURRENT record: an older
   * write settling after a rename rewrote it changes nothing.
   */
  private settleWrite(entry: ArchivedEntry, ok: boolean, record: DaemonSessionRecord): void {
    if (entry.record !== record) {
      return;
    }
    entry.retrying = false;
    // Reopened, deleted or replaced meanwhile: not this entry's business any more.
    if (this.archived.get(entry.id) !== entry) {
      return;
    }
    if (ok) {
      entry.record = undefined;
      entry.unwritten = false;
      // Nothing writes from this session's segment any more: free the store's copy.
      this.opts.persister?.forget(entry.id);
    } else {
      entry.unwritten = true;
    }
  }

  /**
   * Reload a persisted session as a live, DETACHED one (a `serve` restart):
   * its history reconciled (`reconcileOnReload`), its idempotency keys and TTL
   * clock restored. A turn suspended on its own call's permission is RUNNING
   * again — asked anew, streamed into the ring for whoever attaches
   * (docs/feat/suspended-turn-resume.md); any other turn cut short is closed
   * honestly and the session is idle (nothing re-runs). Never refused by the
   * limits (they only refuse NEW sessions, decision G); the new incarnation's
   * epoch makes any returning client resync. Synchronous, like `open`.
   */
  restore(record: DaemonSessionRecord, renamed?: RecordTitle): HostedSession {
    if (this.known(record.id)) {
      throw new Error(`session ${record.id} is already known`);
    }
    const reconciled = reconcileOnReload(record);
    const now = this.now();
    const lastActiveAt = restoredActivity(record, now);
    // A rename made elsewhere wins; else the record's own title — a chosen one,
    // or the DERIVED string it holds (pinned: re-deriving it from a compacted
    // history would name the session after its summary).
    const kept = renamed ?? record.title;
    const hosted = this.build(record.id, reconciled.messages, {
      title: seedState(kept),
      createdAt: record.createdAt,
      lastActiveAt,
      // A turn cut short is reconciled now (notes appended, or re-asked): a
      // change at the restart. Otherwise the record's last change, kept.
      lastChangeAt: record.turn ? now : record.updatedAt,
      turns: reconciled.turns,
      enqueueIds: reconciled.enqueueIds,
      returned: reconciled.returned,
      // The ended-units table (docs/feat/a2a.md, Unification §3): what the log
      // ended, plus what the cut left open closed honestly (the resumed turn stays live).
      units: endedUnitsAtLoad(record.units, reconciled.turns, reconciled.resume?.turnId, now),
      ...(record.head !== undefined ? { head: record.head } : {}),
      ...(reconciled.resume ? { resume: reconciled.resume } : {}),
      // A restart KEEPS the session's auto-accept (owner Q3).
      ...(record.autoAccept !== undefined ? { autoAccept: record.autoAccept } : {}),
      // Its pin, restart and reopen alike (docs/feat/mobile-session-actions.md).
      ...(record.pinnedAt !== undefined ? { pinnedAt: record.pinnedAt } : {}),
      // Its scheduled wakes too, restart and reopen alike (D6): re-armed, an
      // overdue one fires once (catch-up).
      ...(record.schedules !== undefined ? { schedules: record.schedules } : {}),
      // And its published apps (session apps D8): offline until republished.
      ...(record.apps !== undefined ? { apps: record.apps } : {}),
      // And its browser-started turn marks (docs/feat/web-grant-core.md §5):
      // a resumed web turn is still never auto-answered.
      ...(record.untrusted !== undefined ? { untrusted: record.untrusted } : {}),
      // And its switches, from the log (docs/feat/session-capabilities.md S3b):
      // a restart and an archive reopen alike — the same session's choice.
      ...(record.capabilities !== undefined ? { capabilities: record.capabilities } : {}),
      // Paired: the log continues the lineage the files hold (§5); else a new one.
      ...(record.paired ? { log: { head: record.logHead, logged: record.logged } } : {}),
    });
    this.sessions.set(record.id, hosted);
    return hosted;
  }

  /**
   * Admission control for a new session. Attaching to a live session is never
   * refused (owner decision G). `maxSessions` only refuses. At the detached
   * cap a persisting host ARCHIVES the idle detached session idle the longest
   * to make room (owner decision Q1: `selectEvictable`, never a busy one) and
   * refuses only when every detached session is busy; without a persister an
   * archive would be a deletion, so it refuses (D6). Counts are derived from
   * the registry at check time, never kept as counters that could drift.
   */
  private admit(): void {
    this.admitLive();
    const { maxDetachedSessions } = this.opts;
    if (maxDetachedSessions === undefined) {
      return;
    }
    let detached = 0;
    for (const hosted of this.sessions.values()) {
      if (hosted.attachedCount === 0) {
        detached++;
      }
    }
    if (detached < maxDetachedSessions) {
      return;
    }
    if (this.opts.persister) {
      const victim = selectEvictable([...this.sessions.values()].map((h) => h.liveness()));
      if (victim !== null) {
        const { archived } = this.archive(victim);
        this.opts.onAudit?.(`session-${archived ? "archived" : "reaped"} ${victim} evicted`);
        return;
      }
    }
    this.opts.onAudit?.(`session-refused detached ${detached}/${maxDetachedSessions}`);
    throw new RpcError(
      DomainErrorCode.TooManySessions,
      this.opts.persister
        ? `too many detached sessions on this daemon (max ${maxDetachedSessions}) — every detached session is running a turn`
        : `too many detached sessions on this daemon (max ${maxDetachedSessions}) — close one with session/close, or wait for the idle TTL`,
      { limit: "detached", max: maxDetachedSessions },
    );
  }

  /** `maxSessions`: refuse one more LIVE session (a new one, or a reopen). Never evicts. */
  private admitLive(): void {
    const { maxSessions } = this.opts;
    if (maxSessions !== undefined && this.sessions.size >= maxSessions) {
      this.opts.onAudit?.(`session-refused sessions ${this.sessions.size}/${maxSessions}`);
      throw new RpcError(
        DomainErrorCode.TooManySessions,
        `too many sessions on this daemon (max ${maxSessions})`,
        { limit: "sessions", max: maxSessions },
      );
    }
  }

  /**
   * Close every session expired under `policy` (rules: `selectExpired`).
   * SYNCHRONOUS, like `open`: a sweep and an attach never interleave, so a
   * session is either attached first (and skipped) or closed first (and the
   * attach finds it archived — or, without a persister, `UnknownSession`).
   * Reaping IS `close` — one teardown path (archived where it can be kept).
   * A close that throws is reported and the sweep goes on; the session is
   * already out of the registry by then. Each sweep also retries, once, the
   * write of every archived record whose last write failed (reported once,
   * at the archive; the retries are quiet).
   */
  reapExpired(policy: ReapPolicy, onError?: (error: Error) => void): Expired[] {
    this.retryUnwritten();
    const now = this.now();
    const expired = selectExpired(
      [...this.sessions.values()].map((hosted) => hosted.liveness()),
      now,
      policy,
    );
    const reaped: Expired[] = [];
    for (const entry of expired) {
      let archived = false;
      try {
        archived = this.archive(entry.id).archived;
      } catch (error) {
        onError?.(error instanceof Error ? error : new Error(String(error)));
      }
      reaped.push(archived ? { ...entry, archived } : entry);
    }
    return reaped;
  }

  private retryUnwritten(): void {
    const persister = this.opts.persister;
    if (!persister) {
      return;
    }
    for (const entry of this.archived.values()) {
      const record = entry.record;
      if (!entry.unwritten || entry.retrying) {
        continue;
      }
      entry.retrying = true;
      if (record) {
        void persister.writeRecord(record, false).then((ok) => this.settleWrite(entry, ok, record));
      } else {
        // A state-file-only rewrite (rename / reclaim) that failed: again, quietly.
        void this.rewriteArchived(entry, "retried", true).finally(() => {
          entry.retrying = false;
        });
      }
    }
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** A hosted session with a fresh agent, confined to `defaultCwd`. */
  private build(
    id: string,
    messages: readonly ChatMessage[] | undefined,
    restored?: RestoredSessionState,
    seed?: TitleState,
    settings?: SessionSettings,
    log?: SessionLogOptions,
    hop?: true,
    appsProxy?: true,
  ): HostedSession {
    // The agent exists before its session (P4): its link is bound late, and a
    // session is only reachable (hence prompted) once built.
    const bound: { hosted?: HostedSession } = {};
    // Created BEFORE the agent: a "store" policy hands it to the factory, which
    // puts it on the provider's requests (the one place bytes can come from).
    // A `serve` session's store keeps its verified blobs on disk beside its log
    // and is seeded from them — new AND restored sessions, from this one site
    // (docs/feat/attachments-durable.md D2); every other host: memory only.
    const disk = this.opts.persister?.blobs(id);
    const uploads = new AttachmentStore(this.uploadBudget, disk ? { disk } : {});
    // The session's artifact store (docs/feat/model-artifacts.md D4), likewise
    // created BEFORE the agent and owned by the session. Memory only here; the
    // `serve` disk copy is D5, and a resumed WORKER session's gallery comes back
    // from the laptop's copy (`artifactSeed`, D11) — never a pod's.
    const artifacts = new ArtifactStore(this.artifactBudget, {
      ...(this.opts.artifactSeed ? { seed: this.opts.artifactSeed(id) } : {}),
    });
    const {
      agent,
      permissions,
      jobs,
      agentJobs,
      titleModel,
      settingsReport,
      grants,
      workloadShells,
      workflows,
      modelSwitch,
    } = this.opts.createAgent(this.opts.defaultCwd, {
      modelLink: () => bound.hosted?.modelLink() ?? null,
      ...(settings ? { settings } : {}),
      ...(this.opts.images?.source === "store"
        ? { attachments: uploads, toolImages: uploads }
        : {}),
      // A `client` policy: the store holds only what the laptop pushed (the
      // photos the user attached), for the save step — never the provider.
      ...(this.opts.images?.source === "client" ? { attachmentFiles: uploads } : {}),
      artifacts,
      // D8/D9: the client that CREATED this session can ask its owner about a
      // `move_session` proposal, so this factory may offer the tool. Unset →
      // never offered (a `run`/`attach` TUI has no `/move` feed).
      ...(hop ? { hop: true as const } : {}),
      ...(appsProxy
        ? { appsProxy: () => (bound.hosted ? appsProxyLinkOf(bound.hosted) : null) }
        : {}),
      // Lazy like `modelLink`; only where this host schedules (D1).
      ...(this.opts.schedules ? { schedules: () => bound.hosted?.scheduleLink() ?? null } : {}),
      ...(this.opts.apps ? { apps: () => bound.hosted?.appsLink() ?? null } : {}),
      ...(this.opts.previews ? { previews: () => bound.hosted?.previewsLink() ?? null } : {}),
      // D3: the desktop lend is the SESSION's answer, read per call — a switch
      // flipped mid-turn changes the very next action (D2).
      desktopAuto: (turnId: string) => bound.hosted?.desktopAuto(turnId) ?? false,
      desktopOwn: (turnId: string) => bound.hosted?.desktopOwn(turnId) ?? false,
      desktopLocal: (turnId: string) => bound.hosted?.desktopLocal(turnId) ?? false,
      desktopAutoEpoch: () => bound.hosted?.desktopAutoEpoch() ?? 0,
      desktopLend: (turnId: string) => bound.hosted?.desktopLend(turnId) ?? "unavailable",
      desktopGuard: (action, at, signal) =>
        bound.hosted !== undefined
          ? bound.hosted.desktopGuard(action, at, signal)
          : Promise.resolve(guardBlock("unavailable")),
    });
    // core `ChatMessage` is structurally the wire schema.
    const session = new Session(agent, id, messages && messages.length > 0 ? { messages } : {});
    const { exposeTurnErrors, onTurnError, onTitleError } = this.opts;
    const hosted = new HostedSession(
      id,
      session,
      permissions,
      jobs,
      {
        ...(exposeTurnErrors ? { exposeTurnErrors } : {}),
        ...(onTurnError ? { onTurnError } : {}),
        ...(onTitleError ? { onTitleError } : {}),
        // A trust bit, and a CONSTRUCTOR input because a reload's resumed turn
        // re-asks inside the constructor (docs/fix/serve-autoaccept-unattended.md D1).
        ...(this.opts.answersAutoAccept === true ? { answersAutoAccept: true } : {}),
        ...(this.opts.answersAutoAccept === true && this.opts.guard !== undefined
          ? { guard: this.opts.guard }
          : {}),
        // decision-guard D11: the desktop's lend guard — the worker's own, or
        // `serve`'s ask guard.
        ...(this.opts.desktopGuard !== undefined
          ? { desktopGuard: this.opts.desktopGuard }
          : this.opts.answersAutoAccept === true && this.opts.guard !== undefined
            ? { desktopGuard: this.opts.guard }
            : {}),
        ...(this.opts.webGrantAutoAccept !== undefined
          ? { webGrantAutoAccept: this.opts.webGrantAutoAccept }
          : {}),
      },
      this.opts.ringBytes,
      () => this.now(),
      this.opts.persister
        ? {
            persister: this.opts.persister,
            keepFork: (source, capture) => this.keepFork(source, capture),
            ...(restored ? { restored } : {}),
          }
        : undefined,
      {
        ...(titleModel ? { model: titleModel } : {}),
        // A reload's title too: it does not depend on persisting from here on.
        ...((seed ?? restored?.title) ? { seed: seed ?? restored?.title } : {}),
        ...(this.opts.titleTimeoutMs !== undefined ? { timeoutMs: this.opts.titleTimeoutMs } : {}),
        gate: this.titleGate,
      },
      this.opts.wakeOnJobExit
        ? {
            ...(this.opts.onAudit ? { onAudit: this.opts.onAudit } : {}),
            ...(this.opts.workflowWait ? { workflowWait: this.opts.workflowWait } : {}),
          }
        : undefined,
      log,
      agentJobs,
      uploads,
      artifacts,
      this.opts.schedules,
      this.opts.apps,
      this.opts.previews,
      this.opts.shares,
      this.opts.desktop,
    );
    bound.hosted = hosted;
    if (modelSwitch) {
      this.switches.set(hosted, modelSwitch);
    }
    hosted.settingsReport = settingsReport;
    hosted.imagesPolicy = this.opts.images;
    if (this.opts.browser !== undefined) {
      hosted.attachBrowser(this.opts.browser);
    }
    hosted.unavailableGroups = this.opts.unavailableGroups;
    hosted.grants = grants;
    hosted.workloadShells = workloadShells;
    if (workflows) {
      hosted.attachWorkflows(workflows);
    }
    hosted.hop = hop === true;
    hosted.appsProxy = appsProxy === true;
    // The push observer (docs/feat/mobile-push.md P7): `serve` with push on
    // only. A pod daemon and the worker pass no `push`, so nothing observes
    // there — a pod never sees a token and never pushes (AGENTS §7).
    // ONE hook per session (AGENTS §7): the push side's observer when this daemon
    // pushes, else the Live Activity side's. `serve` passes a FAN-OUT when both
    // exist, so this is one object either way — and a daemon with `push.enabled:
    // false` still has NO `push` option, so `device/push_register` stays
    // `MethodNotFound` there (task 16's contract) while activities still run.
    hosted.pushObserver = this.opts.push?.observer ?? this.opts.liveActivity?.observer;
    return hosted;
  }

  /**
   * The daemon is stopping: every published app goes offline before the process
   * leaves (docs/fix/apps-down-on-exit.md), the rows' state still to be saved.
   * One bound for all sessions; never rejects.
   */
  async stopApps(): Promise<void> {
    await this.opts.apps?.takeOffline(APPS_CLOSE_WAIT_MS);
  }

  /**
   * The daemon stopping: every shared port goes offline at once
   * (docs/feat/session-apps-container-ports.md; a share is never persisted).
   */
  async stopShares(): Promise<void> {
    await this.opts.shares?.close?.();
  }

  /**
   * `session/models` (docs/feat/model-switch.md): this daemon's catalogue and
   * `hosted`'s selection (no session → `active` null). Refused with no
   * catalogue, or for a session whose agent has no switch.
   *
   * With discovery (docs/feat/model-providers-s2.md S2-OD2) the answer also
   * carries `groups`: `wait` awaits the servers (bounded), otherwise it answers
   * from the cache at once and refreshes behind. Both are safe here: this
   * handler holds no lock (AGENTS §7).
   */
  async models(hosted?: HostedSession, wait = false): Promise<ModelsResult> {
    const catalogue = this.opts.models?.(this.profileOf(hosted));
    const modelSwitch = hosted ? this.switches.get(hosted) : undefined;
    if (catalogue === undefined || (hosted !== undefined && modelSwitch === undefined)) {
      throw switchingUnavailable();
    }
    const discovery = this.opts.modelDiscovery;
    if (discovery !== undefined) {
      if (wait) {
        await discovery.refresh();
      } else {
        void discovery.refresh();
      }
    }
    const active = modelSwitch?.current() ?? null;
    const target = modelSwitch?.currentTarget?.();
    const groups =
      discovery === undefined
        ? undefined
        : modelGroups({
            ...(catalogue.providers !== undefined ? { providers: catalogue.providers } : {}),
            ...(catalogue.local !== undefined ? { local: catalogue.local } : {}),
            start: catalogue.start,
            entries: catalogue.entries,
            discovered: discovery.snapshot(),
          });
    const startTarget = groups === undefined ? undefined : startTargetOf(catalogue.start, groups);
    return {
      start: catalogue.start,
      entries: [...catalogue.entries],
      active,
      ...(groups !== undefined ? { groups } : {}),
      ...(startTarget !== undefined ? { startTarget } : {}),
      ...(target !== undefined ? { activeTarget: target } : {}),
    };
  }

  /**
   * `session/set_model` (docs/feat/model-switch.md D1/D2). SYNCHRONOUS from the
   * idle check to the select: no turn or compaction can take the slot in
   * between. A refusal or a throw leaves the selection as it was.
   */
  setModel(hosted: HostedSession, name: SetModelParams["name"]): SetModelResult {
    const catalogue = this.opts.models?.(this.profileOf(hosted));
    const modelSwitch = this.switches.get(hosted);
    if (catalogue === undefined || modelSwitch === undefined) {
      throw switchingUnavailable();
    }
    hosted.assertIdle();
    if (typeof name !== "string" && name !== null) {
      // A discovered pick: only an id this daemon's own last answer listed, so a
      // client can never make it call a server (or an id) it did not list itself.
      const discovery = this.opts.modelDiscovery;
      if (discovery === undefined || !discovery.has(name.provider, name.id)) {
        throw new RpcError(
          JsonRpcErrorCode.InvalidParams,
          `${JSON.stringify(name.id)} is not a model ${JSON.stringify(name.provider)} listed — ask /model again`,
        );
      }
      const { model, contextWindow } = modelSwitch.select({ provider: name.provider, id: name.id });
      return {
        active: modelSwitch.current(),
        model,
        contextWindow,
        activeTarget: { provider: name.provider, id: name.id },
      };
    }
    if (name !== null && !catalogue.entries.some((entry) => entry.name === name)) {
      const known = catalogue.entries.map((entry) => entry.name).join(", ");
      throw new RpcError(
        JsonRpcErrorCode.InvalidParams,
        `no models entry ${JSON.stringify(name)} (${known ? `known: ${known}` : "no models defined"})`,
      );
    }
    const { model, contextWindow } = modelSwitch.select(name);
    return { active: modelSwitch.current(), model, contextWindow };
  }

  /**
   * `session/update_settings` (docs/feat/session-settings-apply.md): rebuild
   * the session's agent with the same factory from `settings`, handing it the
   * session's broker, jobs and approvals, and swap it in. SYNCHRONOUS on
   * purpose, from the idle check to the swap: no turn or compaction can take
   * the slot in between (JS is single-threaded), so a turn never runs on half
   * a swap. Anything that throws before the swap leaves the old agent as it
   * was. A factory that reports nothing decides by its own config: the
   * throw-away agent is retired, `applied: false`.
   */
  updateSettings(
    hosted: HostedSession,
    id: string,
    settings: SessionSettings,
  ): UpdateSettingsResult {
    hosted.assertIdle();
    const reuse = hosted.reusable();
    // Settings sync on the session's OWN profile (S4-OD12): a sync must never
    // silently revert the profile the person chose.
    const next = this.buildAgent(hosted, settings, this.profileOf(hosted));
    const foreign = this.discardIfForeign(next, reuse);
    if (!next.settingsReport || foreign) {
      this.retireBuilt(next, reuse);
      if (!next.settingsReport) {
        return { applied: false };
      }
      throw new RpcError(
        JsonRpcErrorCode.InternalError,
        "the agent factory did not reuse the session's broker and jobs",
      );
    }
    hosted.swapAgent(next.agent, {
      settingsReport: next.settingsReport,
      ...(next.titleModel ? { titleModel: next.titleModel } : {}),
      ...((next.grants ?? reuse.grants) ? { grants: next.grants ?? reuse.grants } : {}),
      id,
    });
    // The switch is the agent's: the new one's, or none.
    if (next.modelSwitch) {
      this.switches.set(hosted, next.modelSwitch);
    } else {
      this.switches.delete(hosted);
    }
    return { applied: true, settings: next.settingsReport };
  }

  /**
   * `session/profiles` (docs/feat/model-providers-s4.md D1/D3): the config's
   * profiles, the run's start one and THIS session's (absent → the start's).
   * `wait` awaits discovery so a provider-name model's row can show its id
   * (S4-OD7); the handler holds no lock (AGENTS §7).
   */
  async profiles(hosted?: HostedSession, wait = false): Promise<ProfilesResult> {
    const source = this.opts.profiles;
    if (source === undefined) {
      throw switchingUnavailable();
    }
    const listing = await source.list(wait);
    const chosen = hosted === undefined ? undefined : this.profileNames.get(hosted);
    return {
      start: listing.start,
      active: chosen === undefined ? listing.start : chosen.name,
      ...(listing.migrate ? { migrate: true as const } : {}),
      profiles: [...listing.profiles],
    };
  }

  /**
   * `session/set_profile` (S4-OD1/D3). ASYNC only for `prepare` — folding the
   * profile's config from the start-time copy (no file read, no key command,
   * S4-OD2) — then ONE synchronous stretch (JS is single-threaded): idle check,
   * rebuild on the session's own broker/jobs, swap, switches, map. A refusal or
   * a throw before the swap leaves the old agent and profile as they were. The
   * sync step re-checks idle, so a turn that started while `prepare` awaited
   * refuses here. Two calls both prepare; each sync step checks, last swap wins.
   */
  async setProfile(hosted: HostedSession, name: string | null): Promise<SetProfileResult> {
    const source = this.opts.profiles;
    if (source === undefined) {
      throw switchingUnavailable();
    }
    try {
      await source.prepare(name);
    } catch (error) {
      throw new RpcError(
        JsonRpcErrorCode.InvalidParams,
        error instanceof Error ? error.message : String(error),
      );
    }
    const listing = await source.list(false);
    const restart = listing.profiles.find((row) => row.name === name)?.restart ?? [];
    // ---- ONE synchronous stretch from here to the end of the method. ----
    const current = this.profileNames.get(hosted);
    const currentName = current === undefined ? listing.start : current.name;
    hosted.assertIdle();
    const previousSwitch = this.switches.get(hosted);
    if (currentName === name) {
      // S4-OD11: the active one answers without a rebuild.
      if (previousSwitch === undefined) {
        throw switchingUnavailable();
      }
      const selected = this.selectCurrent(previousSwitch);
      return { active: name, ...selected, restart };
    }
    const reuse = hosted.reusable();
    const next = this.buildAgent(hosted, undefined, { name });
    const foreign = this.discardIfForeign(next, reuse);
    if (foreign) {
      this.retireBuilt(next, reuse);
      throw new RpcError(
        JsonRpcErrorCode.InternalError,
        "the agent factory did not reuse the session's broker and jobs",
      );
    }
    const modelSwitch = next.modelSwitch ?? previousSwitch;
    if (modelSwitch === undefined) {
      this.retireBuilt(next, reuse);
      throw switchingUnavailable();
    }
    let selected: { model: string; contextWindow: number };
    try {
      selected = this.selectCurrent(modelSwitch);
    } catch (error) {
      // Nothing swapped yet: the built agent goes, the session keeps its own.
      this.retireBuilt(next, reuse);
      throw error;
    }
    hosted.swapAgent(next.agent, {
      ...(next.settingsReport ? { settingsReport: next.settingsReport } : {}),
      ...(next.titleModel ? { titleModel: next.titleModel } : {}),
      ...((next.grants ?? reuse.grants) ? { grants: next.grants ?? reuse.grants } : {}),
      // S4-OD4: a profile BRINGS its tool/skill switches; MCP and browser stay.
      caps: "fromBuild",
      id: hosted.id,
    });
    if (next.modelSwitch) {
      this.switches.set(hosted, next.modelSwitch);
    }
    this.profileNames.set(hosted, { name });
    return { active: name, ...selected, restart };
  }

  /** The profile a live session switched to (absent = its start config). */
  private profileOf(hosted?: HostedSession): { readonly name: string | null } | undefined {
    if (hosted === undefined) {
      return undefined;
    }
    return this.profileNames.get(hosted);
  }

  /** The switch's current selection, as `set_profile` reports it. */
  private selectCurrent(modelSwitch: ModelSwitch): { model: string; contextWindow: number } {
    const target = modelSwitch.currentTarget?.();
    const { model, contextWindow } =
      target !== undefined ? modelSwitch.select(target) : modelSwitch.select(modelSwitch.current());
    return { model, contextWindow };
  }

  /**
   * The one rebuild both `updateSettings` and `setProfile` use (never copied):
   * the session's broker/jobs/artifacts and live links, plus the settings and
   * profile overlay this call carries.
   */
  private buildAgent(
    hosted: HostedSession,
    settings: SessionSettings | undefined,
    profile: { readonly name: string | null } | undefined,
  ): ReturnType<AgentFactory> {
    const reuse = hosted.reusable();
    return this.opts.createAgent(this.opts.defaultCwd, {
      modelLink: () => hosted.modelLink(),
      ...(settings !== undefined ? { settings } : {}),
      ...(profile !== undefined ? { profile } : {}),
      reuse,
      // A settings sync must not silently turn every image into a placeholder.
      ...(this.opts.images?.source === "store"
        ? { attachments: hosted.uploads, toolImages: hosted.uploads }
        : {}),
      // The same store a create handed the save step (docs/fix/image-attachment-pod.md).
      ...(this.opts.images?.source === "client" ? { attachmentFiles: hosted.uploads } : {}),
      // The session's artifacts are its own, not the agent's: the same store.
      artifacts: hosted.artifacts,
      // A settings sync rebuilds the agent: the session's `hop` fact is its own
      // (the CREATING client's), so the rebuilt agent offers the tool exactly when
      // the first one did (D8/D9).
      ...(hosted.hop ? { hop: true as const } : {}),
      ...(hosted.appsProxy ? { appsProxy: () => appsProxyLinkOf(hosted) } : {}),
      // The table is the SESSION's (P1): the rebuilt agent gets the same link,
      // so its tools see the same wakes and the timer is untouched.
      ...(this.opts.schedules ? { schedules: () => hosted.scheduleLink() } : {}),
      ...(this.opts.apps ? { apps: () => hosted.appsLink() } : {}),
      ...(this.opts.previews ? { previews: () => hosted.previewsLink() } : {}),
      desktopAuto: (turnId: string) => hosted.desktopAuto(turnId),
      desktopOwn: (turnId: string) => hosted.desktopOwn(turnId),
      desktopLocal: (turnId: string) => hosted.desktopLocal(turnId),
      desktopAutoEpoch: () => hosted.desktopAutoEpoch(),
      desktopLend: (turnId: string) => hosted.desktopLend(turnId),
      desktopGuard: (action, at, signal) => hosted.desktopGuard(action, at, signal),
    });
  }

  /** Whether a rebuilt agent ignored `reuse` (it must share the broker/jobs). */
  private discardIfForeign(
    next: ReturnType<AgentFactory>,
    reuse: NonNullable<AgentContext["reuse"]>,
  ): boolean {
    return (
      next.permissions !== reuse.permissions ||
      next.jobs !== reuse.jobs ||
      next.agentJobs !== reuse.agentJobs ||
      next.workloadShells !== reuse.workloadShells ||
      next.workflows !== reuse.workflows
    );
  }

  /** A rebuilt agent that is discarded leaves the session's own state alone. */
  private retireBuilt(
    next: ReturnType<AgentFactory>,
    reuse: NonNullable<AgentContext["reuse"]>,
  ): void {
    // It leaves the session's jobs; jobs of its own (a factory that ignored
    // `reuse`) go with it.
    next.agent.retire();
    if (next.jobs && next.jobs !== reuse.jobs) {
      next.jobs.dispose();
    }
    if (next.agentJobs && next.agentJobs !== reuse.agentJobs) {
      next.agentJobs.dispose();
    }
    // A rebuilt agent that is discarded leaves the SESSION's shells alone: they
    // are not the agent's, and the next agent takes them over (D4). Only a
    // factory that IGNORED `reuse` and built its own is closed here.
    if (next.workloadShells && next.workloadShells !== reuse.workloadShells) {
      void next.workloadShells.dispose();
    }
    if (next.workflows && next.workflows !== reuse.workflows) {
      next.workflows.dispose();
    }
  }
}
