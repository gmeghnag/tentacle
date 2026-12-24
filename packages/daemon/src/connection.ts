/**
 * One client connection: an `RpcPeer` bound to a `SessionHost`. Handles the
 * handshake and the `session/*` methods, holds this client's ATTACHMENTS to the
 * host's sessions (each streams `session/update` notifications here — permission
 * requests included, answered with `session/resolve_permission`), and detaches
 * them — never ends a session — when the connection goes away.
 *
 * Methods other than `initialize` are refused until the handshake completes, and
 * an incompatible protocol major is rejected — security/versioning live here.
 */
import { randomUUID } from "node:crypto";
import type { AskHooksTrust } from "@tentacle/agent";
import {
  type AgentKillParams,
  type AppRepublishParams,
  type AppSyncParams,
  type AppUnpublishParams,
  type AppsOfflineParams,
  type AppsProxyResult,
  type AppsPublishParams,
  type AppsUnpublishParams,
  type ArtifactListParams,
  type ArtifactReadParams,
  type AttachmentRef,
  BLOCKING_UPDATE_TYPES,
  type BlobCloseParams,
  type BlobOpenParams,
  type BrowserStatusParams,
  type CancelParams,
  type ClearParams,
  type ClearResult,
  type CloseParams,
  type CloseResult,
  type CompactParams,
  type CompactResult,
  type DaemonDiscovery,
  type DeleteParams,
  type DeleteResult,
  type DetachParams,
  type DetachResult,
  type DeviceLiveActivityEndedParams,
  type DeviceLiveActivityEndedResult,
  type DeviceLiveActivityRegisterParams,
  type DeviceLiveActivityRegisterResult,
  type DeviceLiveActivityTokenParams,
  type DeviceLiveActivityTokenResult,
  type DevicePairParams,
  type DevicePairResult,
  type DevicePushRegisterParams,
  type DevicePushRegisterResult,
  type DevicePushUnregisterParams,
  type DevicePushUnregisterResult,
  type DeviceWebGrantAutoAcceptParams,
  type DeviceWebGrantAutoAcceptResult,
  type DeviceWebGrantParams,
  type DeviceWebGrantResult,
  type DeviceWebGrantsResult,
  type DeviceWebRevokeParams,
  type DeviceWebRevokeResult,
  type EnqueueParams,
  type EnqueueResult,
  type HoldParams,
  type HoldResult,
  type HooksTrustParams,
  type HooksTrustResult,
  type InitializeParams,
  type InitializeResult,
  type JobKillParams,
  type JobOutputParams,
  JsonRpcErrorCode,
  KNOWN_UPDATE_TYPES,
  type LogParams,
  MIN_PROTOCOL_VERSION,
  type McpStatusResult,
  type MessageMedia,
  Method,
  type ModelCountTokensResult,
  type ModelPurpose,
  type ModelStreamChunkedResult,
  type ModelStreamResult,
  type ModelsParams,
  Notification,
  type OpenParams,
  type OpenResult,
  PROTOCOL_VERSION,
  type PinParams,
  type PinResult,
  type PreviewAckParams,
  type PreviewCloseParams,
  type PreviewConnectParams,
  type PreviewConnectResult,
  type PreviewDataParams,
  type PreviewLinkParams,
  type PreviewLinkResult,
  type PreviewStopParams,
  type ProfilesParams,
  type PromptParams,
  type PromptResult,
  type QueuedEntry,
  type ReclaimParams,
  type ReclaimResult,
  type RecordGuardParams,
  type ReleaseParams,
  type ReleaseResult,
  type RenameParams,
  type RenameResult,
  type ResolvePermissionParams,
  type ResolvePermissionResult,
  type ScheduleCreateParams,
  type ScheduleDeleteParams,
  type SendNowParams,
  type SensorPushParams,
  type SensorPushResult,
  type SensorStateResult,
  type SessionContextParams,
  type SessionContextResult,
  type SessionListParams,
  type SessionSkillsParams,
  type SessionSkillsResult,
  type SessionToolsParams,
  type SessionToolsResult,
  type SessionTtlParams,
  type SetAutoAcceptParams,
  type SetCapabilityParams,
  type SetModelParams,
  type SetProfileParams,
  type SnapshotParams,
  type SnapshotResult,
  type SubagentMessageParams,
  type SubagentMessageResult,
  type UnarchiveParams,
  type UnarchiveResult,
  type UnqueueParams,
  type UnqueueResult,
  type UnwatchParams,
  type UnwatchResult,
  type UpdateSettingsParams,
  WAKE_TURN_PREFIX,
  WEB_GRANTS_LIST_MAX,
  type WatchNextParams,
  type WatchNextResult,
  type WatchParams,
  type WatchResult,
  WebGrantRefusal,
  type WireChatRequest,
  type WorkflowApproveParams,
  type WorkflowCatalogueParams,
  type WorkflowCatalogueResult,
  type WorkflowDeleteParams,
  type WorkflowParams,
  type WorkflowSaveParams,
  type WorkflowSourceParams,
  type WorkflowStepParams,
  codecFor,
  decodeBase64Url,
  isWakeTurnId,
  servesVersion,
} from "@tentacle/protocol";
import type {
  DesktopLeaseExtendParams,
  DesktopLeaseStopParams,
  DesktopLiveIceParams,
  DesktopLiveReportParams,
  DesktopLiveStartParams,
  DesktopLiveStopParams,
  DesktopPauseAnswerParams,
  DesktopThumbnailParams,
  DesktopViewOpenParams,
  DesktopWindowsParams,
} from "@tentacle/protocol";
import {
  DomainErrorCode,
  type DuplexChannel,
  ErrorCode,
  type RequestContext,
  RpcError,
  RpcPeer,
} from "@tentacle/transport";
import { artifactListResult } from "./artifact-store.ts";
import { BlobIntake } from "./blob-intake.ts";
import type { WebGrantIssuer } from "./device-authority.ts";
import type { Attachment, HostedSession } from "./hosted-session.ts";
import { type PairHandler, pairingRefusedError } from "./pairing-handler.ts";
import { type PreviewDial, PreviewTunnels, dialLoopback } from "./preview-tunnels.ts";
import {
  type ResolvedSteer,
  hasDocuments,
  resolvePromptDocuments,
  resolveSteer,
  splitSteer,
} from "./prompt-documents.ts";
import type { SessionHost } from "./session-host.ts";
import { setterNameOf } from "./setter-name.ts";
import { versionMismatch } from "./version-mismatch.ts";
import { type WebPrincipal, assertWebAllowed, webNotificationAllowed } from "./web-allowlist.ts";

/**
 * Per-connection resource limits (the daemon's exposure boundary sets these).
 * Session counts are daemon-wide, on `SessionHost`: sessions outlive connections.
 */
export interface ConnectionOptions {
  /** Reject an inbound frame larger than this (bytes) before parsing it. */
  readonly maxFrameBytes?: number;
  /**
   * Surface the real message + stack of a non-`RpcError` handler throw to the
   * client instead of an opaque "internal error". Only for a LOCAL, trusted
   * connection (the in-process worker) — NOT the remote ws-server. See
   * `RpcPeerOptions.exposeInternalErrors`.
   */
  readonly exposeInternalErrors?: boolean;
  /**
   * This connection serves the model (`--model-proxy`): the sessions it opens
   * may send their model calls through it (`HostedSession.modelLink`, the most
   * recently attached serving connection wins). When the LAST serving
   * connection of a session goes away, its turn is cancelled (its next model
   * call would fail obscurely) — the session itself stays for re-attach.
   */
  readonly servesModel?: boolean;
  /** The dial of a preview tunnel (default: TCP to `127.0.0.1`). */
  readonly previewDial?: PreviewDial;
  /**
   * WHO this connection is (docs/feat/device-pairing.md 9b/9c). Absent = a token
   * client, today's behaviour: every method. A `device` has exactly the same
   * rights (one user, many devices — decision 5): the socket's key already
   * decided it, and revocation lives in the ws-server's per-device map, not
   * here. A `pairing` connection may do ONE thing — `device/pair` (9c) — and
   * `initialize`; everything else is `Unauthorized`, which is what makes an
   * unregistered peer during a pairing window harmless (F16). Its `pair`
   * handler is per connection: the attempt cap belongs to the socket.
   */
  readonly principal?: ConnectionPrincipal;
  /**
   * The transport-vouched name of the COMPUTER this peer is on
   * (docs/fix/auto-accept-news-device.md): set by `ws-server` for a plain-route
   * peer that is loopback, `undefined` otherwise. It names an `auto_accept`'s
   * `by` for a token client, in place of the host that client DECLARED — the
   * daemon vouches for a local peer and not for a remote one.
   */
  readonly peerName?: string;
  /**
   * The HOST's own answer for project hooks, checked BEFORE the prompting
   * client is asked (docs/feat/serve-mcp.md S4): `trusted` = this folder and
   * this hooks hash are already trusted on the machine the daemon runs on, so
   * no client is bothered and no lasting approval is created from a remote's
   * answer; `declined` = that machine's own explicit `never`, which is a
   * decision about the FOLDER and is not overridable from a phone ("ask" is
   * what the prompting client sees). Read-only: it answers early, it never
   * grants (AGENTS §7, never let a pod-originated prompt create a lasting
   * approval).
   */
  readonly hooksTrustPrecheck?: HooksTrustPrecheck;
  /**
   * This connection is an EXTERNAL caller's (A2A/MCP), never a person's: set by
   * `external/session-driver.ts` ALONE (docs/feat/desktop-auto-accept.md D2). A
   * turn it starts is not recorded as the person's own, so the session's
   * auto-accept lends it nothing — its asks stay `owner-only`.
   */
  readonly external?: true;
  /**
   * The peer is ON THIS COMPUTER (feat/desktop-whole-pc D4): set by the plain
   * route for a loopback peer and by the in-process worker, never by the device
   * route. It counts only for a token principal's own turns.
   */
  readonly local?: boolean;
  /**
   * The phone's browser-grant API (docs/feat/web-grant-pairing.md §3): set by
   * the device route ALONE (`device-accept.ts`). Absent (the plain route, a
   * pod's `serve --stdio`, the worker) → `device/web_*` is `MethodNotFound`;
   * present, only a `device` principal may call it.
   */
  readonly webGrants?: WebGrantIssuer;
  /**
   * List + revoke for the laptop (docs/feat/devices-web-grants.md D1), never
   * mint: set by the host `serve`'s PLAIN route alone (`ws-server.ts`, when it
   * has the device route). Honoured for a `token` principal only.
   */
  readonly webGrantAdmin?: WebGrantAdmin;
}

/** The narrow half of `WebGrantIssuer` the laptop reaches: no mint. */
type WebGrantAdmin = Pick<WebGrantIssuer, "listWebGrants" | "revokeWebGrant">;

/**
 * A host's own project-hooks answer before any client is asked (S4):
 * `trusted` / `declined` are the host's decisions, `ask` defers to the client.
 */
export type HooksTrustPrecheck = (
  request: Pick<HooksTrustParams, "folder" | "hash">,
) => "trusted" | "declined" | "ask";

/**
 * A connection's authenticated role, decided once at the handshake — never
 * upgraded in place (a privilege is a property of the socket, §7).
 */
export type ConnectionPrincipal =
  | { readonly kind: "token" }
  | { readonly kind: "device"; readonly id: string; readonly name?: string }
  /** An unregistered key admitted during a pairing window: only `device/pair`. */
  | { readonly kind: "pairing"; readonly pair: PairHandler }
  /**
   * A browser a phone-issued web grant admits (docs/feat/web-grant-core.md):
   * the least trusted client — the allowlist (`web-allowlist.ts`) gates every
   * call, its turns are never auto-answered, it is never asked anything.
   */
  | WebPrincipal;

/** The two tunnel requests of a model-serving connection (the pod reverse-tunnel). */
export type ModelLink = Pick<Connection, "requestModelStream" | "requestModelStreamChunked"> &
  Partial<
    Pick<Connection, "requestModelCountTokens" | "requestAppsPublish" | "requestAppsUnpublish">
  >;

/** One session this connection opened. */
interface Attached {
  readonly hosted: HostedSession;
  readonly attachment: Attachment;
}

/**
 * One session this connection WATCHES (docs/feat/logs-cmd.md sub-task 2): a
 * read-only follower. It is deliberately NOT in `attached` — no attachment
 * exists, so it cannot become a model link, answer an ask or count in
 * `session/list`'s `attached`.
 */
interface Watched {
  readonly hosted: HostedSession;
  readonly watchId: string;
}

export class Connection {
  private readonly peer: RpcPeer;
  private readonly host: SessionHost;
  private readonly principal: ConnectionPrincipal;
  private readonly webGrants: WebGrantIssuer | undefined;
  private readonly webGrantAdmin: WebGrantAdmin | undefined;
  private readonly attached = new Map<string, Attached>();
  /** This connection's watchers, by `watchId`; released when it goes away. */
  private readonly watches = new Map<string, Watched>();
  /**
   * The live streams this connection started (docs/feat/live-lv1c.md), keyed
   * `sessionId\0leaseId`; `close()` stops each one, owner-scoped, so a newer
   * connection's stream on the same lease survives.
   */
  private readonly liveStreams = new Map<string, { hosted: HostedSession; leaseId: string }>();
  /** Sessions where this socket opened a person's view: `close()` ends its views. */
  private readonly viewSessions = new Set<HostedSession>();
  /** `close()` ran: a view whose open was still in flight ends as soon as it returns. */
  private closed = false;
  /** This connection's opaque live-stream owner id (one device may hold two connections). */
  private readonly liveOwner = randomUUID();
  /** The `daemon/discovery` subscription of THIS connection (at most one, F13). */
  private discoveryUnsubscribe: (() => void) | undefined;
  /**
   * This connection belongs to an EXTERNAL caller (A2A/MCP) —
   * `external/session-driver.ts` is its only setter, from in-process
   * `ConnectionOptions` no wire frame can set (docs/feat/desktop-auto-accept.md
   * D2/P5). Its turns are never "the person's own": nothing this daemon may LEND
   * (auto-accept's desktop loans) reaches a remote's request.
   */
  private readonly external: boolean;
  private readonly servesModel: boolean;
  /** The host's own project-hooks answer, before any client is asked (S4). */
  private readonly hooksTrustPrecheck: HooksTrustPrecheck | undefined;
  private initialized = false;
  /** The update types the client declared at `initialize`; undefined = the v10 base set. */
  private updateTypes: readonly string[] | undefined;
  /**
   * This connection's client declared `hop` (D8/D9): it can ask its owner about a
   * `move_session` proposal. Read once at `initialize`; a session this connection
   * CREATES is offered the tool only then, so a pod daemon serving a `run`/`attach`
   * TUI never lets the model propose a move nobody is asked about.
   */
  private hop = false;
  /** `initialize` `clientCapabilities.guard` (decision-guard D7). */
  private guard = false;
  /** This connection's client declared `appsProxy` (docs/feat/app-publish-in-pod.md O4). */
  private appsProxy = false;
  /**
   * The label `auto_accept` (and `capabilities`) carries as `by`: WHO this
   * connection is, named from the authenticated principal — a device's registry
   * name, else this computer's own name for a loopback peer, else the host the
   * owner's own token client declared. Read once at `initialize`; display only,
   * decides nothing (docs/fix/auto-accept-news-device.md).
   */
  private setterName: string | undefined;
  /** The transport-vouched computer name for a loopback peer (see `ConnectionOptions.peerName`). */
  private readonly peerName: string | undefined;
  /** The transport saw this peer on this computer (see `ConnectionOptions.local`). */
  private readonly onThisComputer: boolean;
  /**
   * This connection's declared device name (`ClientInfo.host`), stamped into
   * every ask's `askedOn` (docs/feat/session-auto-accept.md D7). Display only.
   */
  private clientHost: string | undefined;
  /**
   * This client's declared name (`clientInfo.name`), read once at `initialize`
   * and stamped on every Attachment: `session/list`'s `clients` is a count of
   * these (docs/feat/tentacle-ps.md Design 3). Display only — a self-declared
   * name decides no permission.
   */
  private clientName: string | undefined;
  /**
   * This client's IANA time zone (`initialize` `clientCapabilities.timeZone`,
   * docs/fix/prompt-current-date.md): the clock the model's date stamp is
   * rendered in. Per connection, like `hop` — a pod daemon serves several
   * clients and each session keeps the zone of the one that attached last.
   */
  private timeZone: string | undefined;

  /** This connection's preview tunnels (docs/feat/container-apps-devices.md). */
  private readonly tunnels: PreviewTunnels;
  /** This connection's open uploads: the byte frames' only owner (docs/feat/blob-upload.md). */
  private readonly intake: BlobIntake;
  private readonly previewDial: PreviewDial;

  constructor(
    channel: DuplexChannel,
    host: SessionHost,
    onError?: (error: Error) => void,
    options: ConnectionOptions = {},
  ) {
    this.host = host;
    this.servesModel = options.servesModel === true;
    this.external = options.external === true;
    this.onThisComputer = options.local === true;
    this.principal = options.principal ?? { kind: "token" };
    this.peerName = options.peerName;
    this.webGrants = options.webGrants;
    this.webGrantAdmin = options.webGrantAdmin;
    this.hooksTrustPrecheck = options.hooksTrustPrecheck;
    this.previewDial = options.previewDial ?? dialLoopback;
    this.tunnels = new PreviewTunnels((method, params) => this.peer.notify(method, params));
    this.intake = new BlobIntake({
      store: (sessionId) => this.lookup(sessionId).uploads,
      notify: (have) => this.peer.notify(Notification.BlobHave, have),
      violation: (reason) => {
        onError?.(new Error(`blob frame violation (${reason}): closing the connection`));
        this.close();
      },
      ...(onError ? { onError } : {}),
      ...(options.exposeInternalErrors ? { exposeInternalErrors: true } : {}),
    });
    this.peer = new RpcPeer(channel, {
      onRequest: (method, params, context) => this.onRequest(method, params, context),
      onNotification: (method, params) => this.onNotification(method, params),
      // N-1 (docs/feat/protocol-n-minus-1.md D4a): a neutralized call whose
      // no-op handler succeeded (so every caller check passed) re-announces the
      // session's TRUE state on the session itself (a real `seq`, every client:
      // a per-connection update would break the others' `seq`), before the peer
      // sends the result. A mode moved since is already announced by its move.
      onNeutralized: (updates) => {
        for (const { sessionId, update } of updates) {
          const hosted = this.lookup(sessionId);
          if (update.type === "auto_accept" && update.mode !== hosted.autoAccept) continue;
          hosted.reannounce(update);
        }
      },
      ...(options.maxFrameBytes !== undefined ? { maxFrameBytes: options.maxFrameBytes } : {}),
      ...(options.exposeInternalErrors ? { exposeInternalErrors: true } : {}),
      ...(onError ? { onError } : {}),
    });
    // Registered in the same tick as the peer's text handler (BF3 D4). The
    // frame goes straight to the intake, synchronously: never through `RpcPeer`.
    channel.setOnBytes((bytes) => this.intake.accept(bytes));
  }

  /**
   * The connection went away: DETACH from every session — they keep running
   * (and keep their jobs) for a client to re-attach; only `session/close` (or
   * the process ending) stops them. Exception: the last model-serving
   * connection of a session cancels its turn, which cannot reach the model
   * without one.
   */
  close(): void {
    this.closed = true;
    // Uploads first: nobody is left to hear why their streams end.
    this.intake.closeAll();
    // Live video this connection started: stop it, owner-scoped (a no-op when
    // a newer connection already replaced it).
    for (const { hosted, leaseId } of this.liveStreams.values()) {
      try {
        hosted.desktopLiveStop(leaseId, this.liveOwner, "detached");
      } catch {
        // Best effort: the lease's own end stops the stream regardless.
      }
    }
    this.liveStreams.clear();
    // feat/desktop-live-view-manual (O6): the person's views this socket opened end `detached`.
    for (const hosted of this.viewSessions) {
      try {
        hosted.desktopViewClose(this.liveOwner);
      } catch {
        // Best effort: the view's own idle end closes it regardless.
      }
    }
    this.viewSessions.clear();
    for (const entry of this.attached.values()) {
      this.release(entry);
    }
    this.attached.clear();
    // A watch leaves no state on the session (nothing was attached); releasing
    // it stops the queue's timer and ends a held poll. Never a session change.
    for (const watch of this.watches.values()) {
      watch.hosted.unwatch(watch.watchId);
    }
    this.watches.clear();
    // The ONE teardown (P3): the poller stops at zero subscribers, so nothing
    // is left running for a connection that is gone (F11).
    this.discoveryUnsubscribe?.();
    this.discoveryUnsubscribe = undefined;
    // Every preview socket of this link closes with it (the previews stay).
    this.tunnels.closeAll();
    this.peer.close();
  }

  /** Stop listening to one session (a close's or a `session/detach`'s per-session step). */
  private release({ hosted, attachment }: Attached): void {
    this.intake.closeSession(hosted.id);
    hosted.detach(attachment);
    // Another serving connection still attached takes the next model call
    // (protocol 14); with none left, the turn could not reach the model.
    if (this.servesModel && hosted.modelLink() === null) {
      hosted.cancel();
    }
  }

  /**
   * Ask the connected client to run a model turn on our behalf (the pod
   * reverse-tunnel), batch cut: the client returns the whole turn's events in
   * one response. Outbound daemon→client request (the only kind, with the chunked cut).
   * `purpose` marks a non-turn call (a title): the CLIENT picks its model.
   * `model`: a name the laptop published (docs/feat/models-map-pod.md); the
   * laptop decides whether to serve it, this side only asks.
   * `sessionId`: the session the call belongs to (`HostedSession.modelLink`
   * stamps it), so the laptop can serve it from that session's own switch
   * (docs/fix/model-switch-in-pod.md D2).
   */
  requestModelStream(
    request: WireChatRequest,
    purpose?: ModelPurpose,
    model?: string,
    sessionId?: string,
  ): Promise<ModelStreamResult> {
    return this.peer
      .request(Method.ModelStream, {
        request,
        ...(purpose ? { purpose } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(sessionId !== undefined ? { sessionId } : {}),
      })
      .then((result) => result as ModelStreamResult);
  }

  /**
   * Ask the connected client to run a model turn on our behalf (the pod
   * reverse-tunnel), streaming the events as `$/progress` as they are produced
   * (the chunked cut). `signal` cancels it; `onProgress` receives each event
   * in `seq` order. Outbound daemon→client request. `purpose`, `model`,
   * `sessionId`: as `requestModelStream`.
   */
  requestModelStreamChunked(
    request: WireChatRequest,
    handlers: {
      readonly signal?: AbortSignal;
      readonly onProgress: (value: unknown, seq: number) => void;
    },
    purpose?: ModelPurpose,
    model?: string,
    sessionId?: string,
  ): Promise<ModelStreamChunkedResult> {
    return this.peer
      .request(
        Method.ModelStreamChunked,
        {
          request,
          ...(purpose ? { purpose } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(sessionId !== undefined ? { sessionId } : {}),
        },
        handlers,
      )
      .then((result) => result as ModelStreamChunkedResult);
  }

  /**
   * Ask the connected client to count a request's prompt with its LOCAL
   * provider, without generating (`model/countTokens`, the pod reverse-tunnel:
   * the model and its key stay on the laptop). Outbound daemon→client request;
   * an older client answers `MethodNotFound`. `signal` cancels it (a
   * `$/cancelRequest` reaches the laptop, which aborts its provider's fetch).
   */
  requestModelCountTokens(
    request: WireChatRequest,
    signal?: AbortSignal,
    sessionId?: string,
  ): Promise<ModelCountTokensResult> {
    return this.peer
      .request(
        Method.ModelCountTokens,
        { request, ...(sessionId !== undefined ? { sessionId } : {}) },
        signal ? { signal } : undefined,
      )
      .then((result) => result as ModelCountTokensResult);
  }

  /**
   * Ask the connected laptop to publish an app of this session (`apps/publish`):
   * it checks, asks its owner and uploads (docs/feat/app-publish-in-pod.md). An
   * older laptop answers `MethodNotFound` (the rejection). `signal` cancels it.
   */
  requestAppsPublish(params: AppsPublishParams, signal?: AbortSignal): Promise<AppsProxyResult> {
    return this.peer
      .request(Method.AppsPublish, params, signal ? { signal } : undefined)
      .then((result) => result as AppsProxyResult);
  }

  /** Ask the connected laptop to take one of this session's apps offline. */
  requestAppsUnpublish(
    params: AppsUnpublishParams,
    signal?: AbortSignal,
  ): Promise<AppsProxyResult> {
    return this.peer
      .request(Method.AppsUnpublish, params, signal ? { signal } : undefined)
      .then((result) => result as AppsProxyResult);
  }

  private async onRequest(
    method: string,
    params: unknown,
    context?: RequestContext,
  ): Promise<unknown> {
    if (method === Method.Initialize) {
      return this.initialize(params as InitializeParams);
    }
    if (!this.initialized) {
      throw new RpcError(DomainErrorCode.NotInitialized, "initialize before any other method");
    }
    // A browser (web grant) may call only its allowlist, on its granted
    // session (docs/feat/web-grant-core.md §4) — daemon-side, synchronous, no
    // lock (AGENTS §7), like the pairing gate below.
    if (this.principal.kind === "web") {
      assertWebAllowed(this.principal, method, params);
    }
    if (method === Method.DevicePair) {
      return this.devicePair(this.principal, params as DevicePairParams, context?.signal);
    }
    // A pairing connection may do exactly nothing else (F16): its peer is an
    // UNREGISTERED key, admitted only so it can prove the one-time code. The
    // method gate is here, on the daemon's own side (never the pod's, never
    // the client's).
    if (this.principal.kind === "pairing") {
      throw new RpcError(
        DomainErrorCode.Unauthorized,
        "a pairing connection may only call device/pair",
      );
    }
    switch (method) {
      case Method.Open:
        return this.open(params as OpenParams);
      case Method.Close:
        return this.closeSession(params as CloseParams);
      case Method.Detach:
        return this.detachSession(params as DetachParams);
      case Method.SessionDelete:
        return this.deleteSession(params as DeleteParams);
      case Method.Unarchive:
        // A person's explicit act (docs/feat/sessions-swipe.md D3): live and
        // DETACHED — this connection is not attached, no history is sent.
        return this.host
          .unarchive((params as UnarchiveParams).sessionId)
          .then((unarchived): UnarchiveResult => ({ unarchived }));
      case Method.Release:
        return this.releaseSession(params as ReleaseParams);
      // Synchronous, holds no lock (AGENTS §7): it pauses or re-arms ONE timer
      // (docs/feat/hop-carry-schedules.md D3). Only the in-process worker calls it.
      case Method.Hold: {
        const { sessionId, on } = params as HoldParams;
        const carry: HoldResult = this.lookup(sessionId).hold(on === true);
        return carry;
      }
      case Method.Prompt:
        return this.prompt(params as PromptParams, context?.signal);
      case Method.Compact:
        return this.compact(params as CompactParams, context?.signal);
      // Synchronous, holds no lock (AGENTS §7): `HostedSession.clear` never awaits.
      case Method.Clear:
        return this.clear(params as ClearParams);
      // Synchronous from the idle check to the agent swap; holds no lock (AGENTS §7).
      case Method.UpdateSettings: {
        const { sessionId, id, settings } = params as UpdateSettingsParams;
        return this.host.updateSettings(this.lookup(sessionId), id, settings);
      }
      // `/model` (docs/feat/model-switch.md). Both hold no lock (AGENTS §7):
      // `models` may await discovery (S2-OD2), `set_model` never awaits.
      case Method.Models: {
        const { sessionId, wait } = params as ModelsParams;
        return this.host.models(
          sessionId === undefined ? undefined : this.lookup(sessionId),
          wait === true,
        );
      }
      case Method.SetModel: {
        const { sessionId, name } = params as SetModelParams;
        return this.host.setModel(this.lookup(sessionId), name);
      }
      // `/profile` (docs/feat/model-providers-s4.md D3). No lock either: `profiles`
      // may await discovery, `set_profile` awaits only `prepare` (a sync rebuild).
      case Method.Profiles: {
        const { sessionId, wait } = params as ProfilesParams;
        return this.host.profiles(
          sessionId === undefined ? undefined : this.lookup(sessionId),
          wait === true,
        );
      }
      case Method.SetProfile: {
        const { sessionId, name } = params as SetProfileParams;
        return this.host.setProfile(this.lookup(sessionId), name);
      }
      // Synchronous, holds no lock (AGENTS §7): it never awaits a turn, and the
      // fan-out is synchronous, so two sets keep one total order (P2).
      case Method.SetAutoAccept: {
        const { sessionId, mode } = params as SetAutoAcceptParams;
        return this.lookup(sessionId).setAutoAccept(mode, this.setterName, this.guard);
      }
      // decision-guard R5.1: a laptop's verdict, recorded only by the worker
      // shape (shares the switch, answers nothing itself). Synchronous.
      case Method.RecordGuard: {
        const { sessionId, entry } = params as RecordGuardParams;
        if (!this.host.sharedAutoAccept || this.host.answersAutoAccept) {
          throw new RpcError(
            JsonRpcErrorCode.InvalidParams,
            "this host does not record a laptop's guard verdicts",
          );
        }
        this.lookup(sessionId).recordGuard(entry);
        return {};
      }
      // Same shape (docs/feat/session-capabilities.md F4): synchronous, no lock,
      // one total order. Every daemon holds it, a pod included: it only REMOVES
      // what that daemon's own model is offered, so nothing is gated laptop-side.
      case Method.SetCapability: {
        const { sessionId, kind, name, enabled } = params as SetCapabilityParams;
        return this.lookup(sessionId).setCapability({ kind, name, enabled }, this.setterName);
      }
      // A READ of the user's Chrome for one session (docs/feat/browser-inspect.md
      // B5b): async, no lock (AGENTS §7 peer); never claims the browser.
      case Method.BrowserStatus: {
        const { sessionId } = params as BrowserStatusParams;
        return this.lookup(sessionId).browserStatus();
      }
      case Method.Snapshot:
        return this.snapshot(params as SnapshotParams);
      // Synchronous, served from the derived log: no lock, no await (AGENTS §7).
      // Also allowed for a session this connection only WATCHES (a `logs -f`
      // --tail cold read, sub-task 2): reading the committed log needs no open.
      case Method.Log: {
        const { sessionId, after, maxChars } = params as LogParams;
        return this.readable(sessionId).logRead(after, maxChars);
      }
      case Method.Enqueue:
        return this.enqueue(params as EnqueueParams, context?.signal);
      case Method.SendNow:
        return this.sendNow(params as SendNowParams, context?.signal);
      case Method.Reclaim:
        return this.reclaim(params as ReclaimParams);
      case Method.Unqueue:
        return this.unqueue(params as UnqueueParams);
      case Method.ResolvePermission:
        return this.resolvePermission(params as ResolvePermissionParams);
      // Both synchronous, holding no lock (AGENTS §7): they never await a turn.
      case Method.SubagentMessage: {
        const { sessionId, agentId, text } = params as SubagentMessageParams;
        return this.messageSubagent(this.lookup(sessionId), agentId, text);
      }
      // A run starts / stops and returns at once (its approval is the run's
      // first wait, never this request's): no lock, no turn awaited (AGENTS §7).
      case Method.Workflow: {
        const workflowParams = params as WorkflowParams;
        return this.lookup(workflowParams.sessionId).workflow(workflowParams);
      }
      // Daemon-wide read: attaches this connection to nothing.
      case Method.WorkflowList:
        return this.host.workflowList();
      // Likewise synchronous from the retained log (AGENTS §7): one step's
      // detail, never a turn awaited (docs/feat/workflows-ui.md D1).
      case Method.WorkflowStep: {
        const step = params as WorkflowStepParams;
        return this.lookup(step.sessionId).workflowStep(step);
      }
      // Likewise a READ (docs/feat/workflows-ui.md slice 5a): one walk of the
      // project's workflow folder, no ask, no run (AGENTS §7 — it never awaits a
      // turn, though the walk itself is async off the event loop). No session id
      // → the catalogue a session created now would read (`session/skills`'s
      // precedent): a client opens its session lazily, at the first prompt.
      case Method.WorkflowCatalogue: {
        const catalogue = params as WorkflowCatalogueParams;
        return this.workflowCatalogue(catalogue.sessionId);
      }
      // An EDITOR's read and write (docs/feat/workflow-editor.md D3/D4): the read
      // never awaits a turn; the write is the writer's one synchronous block, so
      // two saves through this daemon cannot interleave (the second gets
      // `changed`). No lock on either (AGENTS §7).
      case Method.WorkflowSource: {
        const source = params as WorkflowSourceParams;
        return this.lookup(source.sessionId).workflowSource(source);
      }
      case Method.WorkflowSave: {
        const save = params as WorkflowSaveParams;
        return this.lookup(save.sessionId).workflowSave(save);
      }
      // docs/feat/mobile-workflows-landing.md D4. Approve answers once its ask is
      // RAISED (never awaited: it may sit unanswered for the file's whole
      // `budget.wait`); delete is one synchronous block. No lock (AGENTS §7).
      case Method.WorkflowApprove: {
        const approve = params as WorkflowApproveParams;
        return this.lookup(approve.sessionId).workflowApprove(approve);
      }
      case Method.WorkflowDelete: {
        const remove = params as WorkflowDeleteParams;
        return this.lookup(remove.sessionId).workflowDelete(remove);
      }
      case Method.AgentKill: {
        const { sessionId, agentId } = params as AgentKillParams;
        return this.lookup(sessionId).killSubagent(agentId);
      }
      // Likewise synchronous from the registry (AGENTS §7): a UI's read of one
      // job's tail, and the user's stop of one shell job.
      case Method.JobOutput: {
        const { sessionId, jobId, lines, maxChars } = params as JobOutputParams;
        return this.lookup(sessionId).jobOutput(jobId, { lines, maxChars });
      }
      case Method.JobKill: {
        const { sessionId, jobId } = params as JobKillParams;
        return this.lookup(sessionId).jobKill(jobId);
      }
      case Method.ScheduleDelete: {
        // Synchronous (docs/feat/cron-tool.md D5): never waits on a turn.
        const { sessionId, scheduleId } = params as ScheduleDeleteParams;
        return this.lookup(sessionId).deleteSchedule(scheduleId);
      }
      case Method.AppUnpublish: {
        // Synchronous validation (the session open here); only this request
        // awaits the host's `DELETE` (§7 "don't serialize the peer").
        const { sessionId, app } = params as AppUnpublishParams;
        return this.lookup(sessionId).unpublishApp(app);
      }
      case Method.AppSync: {
        // It only stops: any client with the session open here.
        const { sessionId, app } = params as AppSyncParams;
        return this.lookup(sessionId).stopAppSync(app);
      }
      case Method.AppRepublish: {
        // It PUBLISHES: the owner's own clients only. Only this request awaits.
        const { sessionId, app } = params as AppRepublishParams;
        const hosted = this.lookup(sessionId);
        if (this.principal.kind !== "device" && this.principal.kind !== "token") {
          throw new RpcError(
            DomainErrorCode.Unauthorized,
            "only the owner's own clients may publish an app again",
          );
        }
        return hosted.republishApp(app);
      }
      case Method.AppsOffline: {
        // Like the stop above: only this request waits for the host.
        const { sessionId } = params as AppsOfflineParams;
        return this.lookup(sessionId).appsOffline();
      }
      case Method.PreviewConnect:
        return this.connectPreview(params as PreviewConnectParams);
      case Method.PreviewStop: {
        const { sessionId, previewId } = params as PreviewStopParams;
        const hosted = this.lookup(sessionId);
        // Stopping opens nothing: any owner client, the `connect` TUI included.
        this.requirePreviewOwner();
        return hosted.stopPreview(previewId);
      }
      case Method.DesktopLeaseStop: {
        const { sessionId, leaseId } = params as DesktopLeaseStopParams;
        const hosted = this.lookup(sessionId);
        // Stopping is always safe: any owner client.
        if (this.principal.kind !== "device" && this.principal.kind !== "token") {
          throw new RpcError(
            DomainErrorCode.Unauthorized,
            "only the owner's own clients may stop desktop control",
          );
        }
        return hosted.desktopStop(leaseId);
      }
      case Method.DesktopLeaseExtend: {
        const { sessionId, leaseId, seen, minutes } = params as DesktopLeaseExtendParams;
        const hosted = this.lookup(sessionId);
        // The person: the SOCKET's device, never a frame's claim (D4 O3).
        const deviceId = this.requireDesktopDevice("extend desktop control");
        return hosted.desktopExtend(leaseId, { kind: "device", deviceId }, seen, minutes);
      }
      case Method.DesktopPauseAnswer: {
        const { sessionId, pauseId, answer } = params as DesktopPauseAnswerParams;
        const hosted = this.lookup(sessionId);
        if (answer === "resume") {
          // feat/desktop-person-pause: a RESUME is a person's — the SOCKET's
          // device, never a frame's claim, never a token (as extend, D4 O3).
          const deviceId = this.requireDesktopDevice("resume desktop control");
          return hosted.desktopPauseAnswer(pauseId, "resume", { kind: "device", deviceId });
        }
        // Stopping is always safe: any owner client (as `DesktopLeaseStop`).
        if (this.principal.kind !== "device" && this.principal.kind !== "token") {
          throw new RpcError(
            DomainErrorCode.Unauthorized,
            "only the owner's own clients may stop desktop control",
          );
        }
        const by =
          this.principal.kind === "device"
            ? { kind: "device" as const, deviceId: this.principal.id }
            : null;
        return hosted.desktopPauseAnswer(pauseId, "stop", by);
      }
      case Method.DesktopThumbnail: {
        const { sessionId, of, have } = params as DesktopThumbnailParams;
        const hosted = this.lookup(sessionId);
        this.requireDesktopDevice("see the computer's windows");
        return hosted.desktopThumbnail(of, have);
      }
      case Method.DesktopLiveStart: {
        const { sessionId, leaseId, offer, quality } = params as DesktopLiveStartParams;
        const hosted = this.lookup(sessionId);
        // A paired device only: the SDP rides this E2E-authenticated socket.
        const deviceId = this.requireDesktopDevice("watch the computer live");
        // `close()` stops the stream. A picture kept with the model stopped then waits
        // 2 minutes for this same device on another socket.
        this.liveStreams.set(`${sessionId}\0${leaseId}`, { hosted, leaseId });
        const started = await hosted.desktopLiveStart(
          leaseId,
          offer,
          this.liveOwner,
          quality,
          deviceId,
        );
        // Closed before the start had a stream for `close()` to stop: nobody watches it.
        if (this.closed) hosted.desktopLiveStop(leaseId, this.liveOwner, "detached");
        return started;
      }
      case Method.DesktopLiveIce: {
        const { sessionId, leaseId } = params as DesktopLiveIceParams;
        const hosted = this.lookup(sessionId);
        // A paired device only: a TURN credential goes to nobody else (OD4-2).
        this.requireDesktopDevice("watch the computer live");
        return hosted.desktopLiveIce(leaseId);
      }
      case Method.DesktopLiveStop: {
        const { sessionId, leaseId, reason, report } = params as DesktopLiveStopParams;
        const hosted = this.lookup(sessionId);
        this.requireDesktopDevice("stop the live view");
        this.liveStreams.delete(`${sessionId}\0${leaseId}`);
        return hosted.desktopLiveStop(leaseId, this.liveOwner, reason, report);
      }
      case Method.DesktopWindows: {
        const { sessionId } = params as DesktopWindowsParams;
        const hosted = this.lookup(sessionId);
        // feat/desktop-live-view-manual: a paired device only (titles ride this E2E socket).
        this.requireDesktopDevice("see the computer's windows");
        return hosted.desktopWindows();
      }
      case Method.DesktopViewOpen: {
        const { sessionId, windowId, app } = params as DesktopViewOpenParams;
        const hosted = this.lookup(sessionId);
        // The person: the SOCKET's device (its name too), never a frame's claim.
        const deviceId = this.requireDesktopDevice("watch the computer live");
        const name = this.principal.kind === "device" ? this.principal.name : undefined;
        const opened = await hosted.desktopViewOpen(
          windowId,
          app,
          { id: deviceId, ...(name === undefined ? {} : { name }) },
          this.liveOwner,
        );
        // A view never outlives the socket that opened it (O6), also when it
        // closed while the helper was answering (`close()` had nothing to end).
        if (this.closed) hosted.desktopViewClose(this.liveOwner);
        else if (opened.ok) this.viewSessions.add(hosted);
        return opened;
      }
      case Method.DesktopLiveReport: {
        const { sessionId, leaseId, report } = params as DesktopLiveReportParams;
        const hosted = this.lookup(sessionId);
        // A paired device only, as the stream it reports on.
        this.requireDesktopDevice("watch the computer live");
        return hosted.desktopLiveReport(leaseId, this.liveOwner, report);
      }
      case Method.PreviewLink: {
        const { sessionId, previewId } = params as PreviewLinkParams;
        const hosted = this.lookup(sessionId);
        this.requirePreviewOwner();
        const url = hosted.previewLink(previewId);
        if (url === undefined) {
          throw new RpcError(DomainErrorCode.PreviewGone, "no such shared preview");
        }
        // The ONE place a share's secret leaves the daemon: to the asker alone.
        return { url } satisfies PreviewLinkResult;
      }
      case Method.ScheduleCreate: {
        // agent-workflows slice 10: answers up to the create (reads the file);
        // the approval ask is raised, never awaited (§7).
        const create = params as ScheduleCreateParams;
        return this.lookup(create.sessionId).scheduleCreateRpc(create);
      }
      case Method.McpStatus:
        return this.mcpStatus();
      case Method.SessionSkills:
        return this.sessionSkills(params as SessionSkillsParams);
      case Method.SessionTools:
        return this.sessionTools(params as SessionToolsParams);
      case Method.SessionContext:
        return this.sessionContext(params as SessionContextParams, context?.signal);
      // Opens (or probes) an upload; the bytes follow as blob frames. Runs
      // synchronously up to the stream's allocation (AGENTS §7: no lock, no
      // await), so the stream exists before the next inbound frame. The store
      // belongs to the SESSION, not this connection, so a re-attach resumes
      // where it stopped. A blob still landing on a `serve` disk answers with a
      // promise (the ack waits for the file to be durable,
      // docs/feat/attachments-durable.md D2), which serializes nothing.
      case Method.BlobOpen:
        return this.intake.open(params as BlobOpenParams);
      // The session's artifacts (docs/feat/model-artifacts.md D4). Only a session
      // open on THIS connection (P8), never a lock: a 20 MiB read is many
      // independent chunk requests, interleaving with prompts and answers.
      case Method.ArtifactList: {
        const { sessionId } = params as ArtifactListParams;
        return artifactListResult(this.lookup(sessionId).artifacts.list());
      }
      case Method.ArtifactRead: {
        const { sessionId, sha256, offset } = params as ArtifactReadParams;
        const out = await this.lookup(sessionId).artifacts.read(sha256, offset);
        // A grant revoked or a detach while the chunk loaded: no bytes leave a
        // connection that no longer holds the session (docs/fix/web-artifact-read.md).
        this.lookup(sessionId);
        return out;
      }
      // A read of the registry: does not attach this connection to anything.
      case Method.SessionList:
        return this.host.list(params as SessionListParams);
      // Host-level, like `close`: needs no `open` here (an archived session can be renamed).
      case Method.Rename: {
        const { sessionId, title } = params as RenameParams;
        return { title: this.host.rename(sessionId, title) } satisfies RenameResult;
      }
      // Host-level and synchronous, like `rename`: no `open`, live or archived.
      case Method.Pin: {
        const { sessionId, pinned } = params as PinParams;
        return this.host.pin(sessionId, pinned) satisfies PinResult;
      }
      // Daemon-wide: reads/sets the reaper's TTL, attaches this connection to nothing.
      case Method.SessionTtl:
        return this.host.sessionTtl(params as SessionTtlParams);
      // A read-only follower (docs/feat/logs-cmd.md sub-task 2). `watch` and
      // `unwatch` are synchronous and attach nothing; `watch_next` HOLDS its
      // request — which blocks no other handler, because the peer dispatches
      // every inbound request concurrently (AGENTS §7).
      case Method.Watch:
        return this.watchSession(params as WatchParams);
      case Method.WatchNext:
        return this.watchNext(params as WatchNextParams);
      case Method.Unwatch:
        return this.unwatch(params as UnwatchParams);
      // Daemon-wide: this computer's live siblings and their addresses. It also
      // SUBSCRIBES this connection to `daemon/discovery` — the notification is
      // never sent unsolicited (an unknown one reaches an older client's
      // `onError`, docs/feat/sibling-discovery.md). Synchronous: subscribe,
      // then snapshot, nothing awaited (AGENTS §7).
      case Method.DaemonDiscover:
        return this.discover();
      // Push registration (docs/feat/mobile-push.md Design 3, slice P7): a DEVICE's
      // own business — the token and the push key are its, and the connection's
      // principal is what names it. A `token` or `pairing` connection gets the
      // usual refusal (the gate above), so a pod-facing plain client can never
      // register a token this computer would push to.
      //
      // Both are synchronous (one atomic rename / one unlink) and hold no lock:
      // a registration must never queue behind a long `session/prompt` (AGENTS §7
      // "don't serialize the RPC peer").
      case Method.DevicePushRegister: {
        if (this.principal.kind !== "device") {
          throw new RpcError(
            DomainErrorCode.Unauthorized,
            "only a paired device may register for push",
          );
        }
        return this.host.registerPush(
          this.principal.id,
          params as DevicePushRegisterParams,
        ) satisfies DevicePushRegisterResult;
      }
      case Method.DevicePushUnregister: {
        if (this.principal.kind !== "device") {
          throw new RpcError(
            DomainErrorCode.Unauthorized,
            "only a paired device may unregister for push",
          );
        }
        this.host.unregisterPush(this.principal.id);
        return {} satisfies DevicePushUnregisterResult;
      }
      // Live Activities (docs/feat/mobile-live-activity.md Design 4, L7): the SAME
      // device-principal rule as push, for the same reason — a `token`/`pairing`
      // connection is refused above, so a pod-facing plain client can never place
      // a token that lights up a lock screen. All three are synchronous and hold
      // no lock (AGENTS §7 "don't serialize the RPC peer").
      case Method.DeviceLiveActivityRegister: {
        if (this.principal.kind !== "device") {
          throw new RpcError(
            DomainErrorCode.Unauthorized,
            "only a paired device may register for live activities",
          );
        }
        return this.host.registerLiveActivity(
          this.principal.id,
          params as DeviceLiveActivityRegisterParams,
        ) satisfies DeviceLiveActivityRegisterResult;
      }
      case Method.DeviceLiveActivityToken: {
        if (this.principal.kind !== "device") {
          throw new RpcError(
            DomainErrorCode.Unauthorized,
            "only a paired device may report an activity token",
          );
        }
        return this.host.setLiveActivityToken(
          this.principal.id,
          params as DeviceLiveActivityTokenParams,
        ) satisfies DeviceLiveActivityTokenResult;
      }
      case Method.DeviceLiveActivityEnded: {
        if (this.principal.kind !== "device") {
          throw new RpcError(
            DomainErrorCode.Unauthorized,
            "only a paired device may report an activity ended",
          );
        }
        return this.host.endLiveActivity(
          this.principal.id,
          params as DeviceLiveActivityEndedParams,
        ) satisfies DeviceLiveActivityEndedResult;
      }
      // Live sensor data (docs/feat/mobile-sensors-daemon-store.md §3). Device
      // principal only, checked HERE on the daemon's side; the device id is the
      // principal's, never a parameter. Both are synchronous host calls (no
      // `await`), so a push is atomic and never queued behind a turn. A host
      // built without a store answers `MethodNotFound` (pod daemon, worker).
      case Method.SensorPush: {
        if (this.principal.kind !== "device") {
          throw new RpcError(
            DomainErrorCode.Unauthorized,
            "only a paired device may push sensor data",
          );
        }
        return this.host.sensorPush(
          this.principal.id,
          params as SensorPushParams,
        ) satisfies SensorPushResult;
      }
      case Method.SensorState: {
        if (this.principal.kind !== "device") {
          throw new RpcError(
            DomainErrorCode.Unauthorized,
            "only a paired device may read its sensor state",
          );
        }
        return this.host.sensorState(this.principal.id) satisfies SensorStateResult;
      }
      // Browser grants (docs/feat/web-grant-pairing.md §3): a paired PHONE mints,
      // lists and revokes them; the laptop (`webGrantAdmin`) lists and revokes
      // only. The principal is checked HERE (a `web` principal is already
      // stopped by its allowlist, a `pairing` one by the gate above: two
      // layers). The issuer is the principal's id, never a parameter.
      // Synchronous, no lock (AGENTS §7 "don't serialize the peer").
      case Method.DeviceWebGrant:
        return this.webGrant(params as DeviceWebGrantParams) satisfies DeviceWebGrantResult;
      case Method.DeviceWebGrantAutoAccept:
        return this.webGrantAutoAccept(
          params as DeviceWebGrantAutoAcceptParams,
        ) satisfies DeviceWebGrantAutoAcceptResult;
      case Method.DeviceWebGrants:
        return this.webGrantList() satisfies DeviceWebGrantsResult;
      case Method.DeviceWebRevoke: {
        const { issuer } = this.webGrantManager();
        return {
          revoked: issuer.revokeWebGrant((params as DeviceWebRevokeParams).grantId),
        } satisfies DeviceWebRevokeResult;
      }
      default:
        throw new RpcError(DomainErrorCode.NotInitialized, `unexpected method: ${method}`);
    }
  }

  // A live probe (up to its ping timeout): concurrent with every other request,
  // like all handlers here (AGENTS §7) — never awaited under a lock.
  private async mcpStatus(): Promise<McpStatusResult> {
    return { servers: [...(await this.host.mcpStatus())] };
  }

  /**
   * `daemon/discover`: subscribe this connection to changes, THEN return the
   * snapshot — in that order, so no change can fall between the two (F12; the
   * client's `rev` guard covers a frame that overtakes the response). A second
   * call REPLACES the subscription rather than adding one (F13). Synchronous:
   * one listener registration plus a cached read, nothing awaited, so a long
   * `session/prompt` on this connection never delays it (AGENTS §7).
   */
  /**
   * List/revoke callers (docs/feat/devices-web-grants.md D1): the phone, as
   * `webGrantCaller`; or the laptop — a `token` principal on a connection the
   * host `serve` wired `webGrantAdmin` into, under the id `""`, which issued no
   * grant. Everyone else, and a `token` without the admin, is `Unauthorized`.
   */
  private webGrantManager(): { readonly id: string; readonly issuer: WebGrantAdmin } {
    if (this.principal.kind === "token" && this.webGrantAdmin !== undefined) {
      return { id: "", issuer: this.webGrantAdmin };
    }
    return this.webGrantCaller();
  }

  /**
   * The grant API's two gates, in order: a `device` principal (else
   * `Unauthorized` — the check that keeps a pod / plain-route / worker
   * connection out even if an issuer were wired), then the capability (absent
   * → `MethodNotFound`, a host without the device route). The ONLY way to mint.
   */
  private webGrantCaller(): { readonly id: string; readonly issuer: WebGrantIssuer } {
    if (this.principal.kind !== "device") {
      throw new RpcError(
        DomainErrorCode.Unauthorized,
        "only a paired device may manage browser grants",
      );
    }
    if (this.webGrants === undefined) {
      throw new RpcError(
        JsonRpcErrorCode.MethodNotFound,
        "browser grants are not available on this daemon",
      );
    }
    return { id: this.principal.id, issuer: this.webGrants };
  }

  private webGrant(params: DeviceWebGrantParams): DeviceWebGrantResult {
    const { id, issuer } = this.webGrantCaller();
    const browserKey = decodeBase64Url(params.browserKey);
    const browserPqId = decodeBase64Url(params.browserPqId);
    if (browserKey?.length !== 32 || browserPqId?.length !== 32) {
      throw new RpcError(ErrorCode.InvalidParams, "browser key and fingerprint must be 32 bytes");
    }
    // A browser attaches only to a LIVE daemon-hosted session (S2 refuses
    // reopen/create), so a grant for any other would admit to nothing.
    if (this.host.get(params.sessionId) === undefined) {
      return { status: "refused", reason: WebGrantRefusal.SessionNotLive };
    }
    const outcome = issuer.issueWebGrant(id, {
      browserKey,
      browserPqId,
      sessionId: params.sessionId,
      scope: params.scope,
      label: params.label,
      origin: params.origin,
      ttlMs: params.ttlMs,
      ...(params.autoAccept === true ? { autoAccept: true } : {}),
    });
    return outcome.ok
      ? {
          status: "granted",
          grantId: outcome.grantId,
          expiresAt: outcome.expiresAt,
          ...(outcome.autoAccept ? { autoAccept: true } : {}),
        }
      : { status: "refused", reason: outcome.reason };
  }

  /**
   * Switch one live grant's auto-accept (docs/feat/web-grant-auto-accept.md).
   * Device principal only (`webGrantCaller`); a browser is refused by the web
   * allowlist before reaching here, and no token principal either.
   */
  private webGrantAutoAccept(
    params: DeviceWebGrantAutoAcceptParams,
  ): DeviceWebGrantAutoAcceptResult {
    const { id, issuer } = this.webGrantCaller();
    const outcome = issuer.setWebGrantAutoAccept(id, params.grantId, params.autoAccept);
    if (outcome === "ok") return { status: "set", autoAccept: params.autoAccept };
    return {
      status: "refused",
      reason:
        outcome === "unknown"
          ? "unknown-grant"
          : outcome === "scope"
            ? "auto-accept-scope"
            : outcome,
    };
  }

  private webGrantList(): DeviceWebGrantsResult {
    const { id, issuer } = this.webGrantManager();
    const grants = issuer
      .listWebGrants(id)
      .slice(0, WEB_GRANTS_LIST_MAX)
      .map((grant) => {
        const title = this.host.get(grant.sessionId)?.summary("").title;
        return {
          ...grant,
          ...(title !== undefined && title.length > 0 ? { sessionTitle: title.slice(0, 200) } : {}),
        };
      });
    return { grants };
  }

  private discover(): DaemonDiscovery {
    const source = this.host.discoverySource();
    this.discoveryUnsubscribe?.();
    // A paired PHONE learns only this daemon's own entry (its current
    // addresses): a pairing is per project (docs/feat/mobile-projects.md §4,
    // Owner Q4), so the siblings are projects it was never paired to and must
    // not be told about. A token client (`connect`) keeps the whole list.
    // Local and synchronous — no await, no lock (§7 "don't serialize the peer").
    const scope =
      this.principal.kind === "device"
        ? (discovery: DaemonDiscovery): DaemonDiscovery => ({
            ...discovery,
            daemons: discovery.daemons.filter((daemon) => daemon.self === true),
          })
        : (discovery: DaemonDiscovery): DaemonDiscovery => discovery;
    const unsubscribe = source.subscribe((discovery) => {
      // Fire-and-forget: `notify` on a closed peer is a no-op (P4), so a change
      // racing a disconnect cannot throw here.
      this.peer.notify(Notification.DaemonDiscovery, scope(discovery));
    });
    this.discoveryUnsubscribe = unsubscribe;
    return scope(source.current());
  }

  // The count may take up to its cap (a couple of seconds); like every request
  // it is concurrent with the others and holds no lock. No session id → the
  // conversation a session created now would send (the `messages` seed of a
  // resume, else the fresh one), counted through THIS connection's model link
  // (a pod daemon reaches the model only through it).
  private sessionContext(
    params: SessionContextParams,
    signal?: AbortSignal,
  ): Promise<SessionContextResult> {
    if (params.sessionId === undefined) {
      return this.host.newSessionContext(
        this.servesModel ? this : null,
        signal,
        params.messages,
        params.settings,
      );
    }
    return this.lookup(params.sessionId).context(signal);
  }

  // A disk scan: concurrent with every other request (AGENTS §7), never under
  // a lock. A session id must be one this connection opened (like every
  // command); none → the skills a session created now would have (a client
  // opens its session lazily, at the first prompt).
  private sessionSkills(params: SessionSkillsParams): Promise<SessionSkillsResult> {
    if (params.sessionId === undefined) {
      return this.host.newSessionSkills(params.settings);
    }
    return this.lookup(params.sessionId).skills();
  }

  // No lock (AGENTS §7). A session id must be one this connection opened; none
  // → the built-ins a session created now would have (docs/feat/tool-toggles.md).
  private async sessionTools(params: SessionToolsParams): Promise<SessionToolsResult> {
    if (params.sessionId === undefined) {
      return this.host.newSessionTools(this.servesModel ? this : null, params.settings);
    }
    return this.lookup(params.sessionId).tools();
  }

  // No lock (AGENTS §7). A session id must be one this connection opened; none
  // → the project's catalogue a session created now would read (the
  // `session/skills`/`session/tools` precedent, docs/fix/workflows-ux.md S8b):
  // the TUI's `/workflow` panel is asked before the first message creates one.
  private async workflowCatalogue(sessionId: string | undefined): Promise<WorkflowCatalogueResult> {
    if (sessionId === undefined) {
      return this.host.newSessionWorkflowCatalogue(this.servesModel ? this : null);
    }
    return this.lookup(sessionId).workflowCatalogue();
  }

  private snapshot(params: SnapshotParams): SnapshotResult {
    const hosted = this.lookup(params.sessionId);
    return hosted.snapshotPage(params.cursor, params.limit);
  }

  // The push into the steering queue is synchronous (AGENTS §7 — requests
  // dispatch concurrently; the running check and the push are one step). The
  // model sees the text at the next model-round boundary, which streams back as
  // a `steer` update. Idempotency and the "this turn is running" check live in
  // `HostedSession`. Only the ACK waits: on `serve`, until the steer is on disk
  // (an acked steer survives a restart); elsewhere it is immediate. A failed
  // write does not fail the ack — the steer is queued; the daemon log has it.
  private async enqueue(params: EnqueueParams, signal?: AbortSignal): Promise<EnqueueResult> {
    let hosted = this.lookup(params.sessionId);
    // Attachments (docs/feat/attachments-mid-turn.md): split like a prompt's. A
    // document is extracted BEFORE the steer is accepted (async, no lock — AGENTS
    // §7), after a retry of an accepted id is answered; with none, no await
    // happens before `hosted.enqueue`, so the running check and the push stay
    // one synchronous step.
    let text = params.text;
    let extra: { refs: AttachmentRef[]; media: MessageMedia[] } | undefined;
    if (params.attachments !== undefined) {
      let resolved: ResolvedSteer;
      if (hasDocuments(params.attachments)) {
        if (hosted.knownEnqueue(params.id)) {
          return {};
        }
        resolved = await resolveSteer(params.text, params.attachments, {
          policy: this.host.documents,
          store: hosted.uploads,
          ...(signal ? { signal } : {}),
        });
        // Looked up AGAIN: the session may have closed while the extraction ran.
        hosted = this.lookup(params.sessionId);
      } else {
        resolved = splitSteer(params.text, params.attachments);
      }
      text = resolved.text;
      extra = { refs: resolved.refs, media: resolved.media };
    }
    // No `own` here, on purpose (D2 review 1, finding 1): a steer does not START
    // a turn — it can only belong to the one already running, whose origin was
    // decided when it was accepted. Marking here would lend an external caller's
    // running turn to this connection's idle owner.
    // A browser's steer marks the turn it enters (web-grant-core §5): its
    // remaining asks go to a person's client.
    // An empty text needs attachments (the schema cannot say it: no refine in the JSON Schema export).
    if (text === "" && (extra?.refs.length ?? 0) === 0) {
      throw new RpcError(ErrorCode.InvalidParams, "text: an empty message needs an attachment");
    }
    // feat/desktop-whole-pc D5: a steer from elsewhere means the person drives from there.
    hosted.enqueue(
      params.id,
      params.turnId,
      text,
      params.voice,
      this.webOrigin,
      extra,
      !this.local,
      !this.own,
    );
    await hosted.persisted();
    return {};
  }

  // Synchronous like `enqueue` (one step, no lock); only the ACK waits — on
  // `serve`, until the reclaim is on disk (a reclaimed row never comes back
  // after a restart). Who reclaims is not checked: one token, one principal.
  // A session no longer live (closed, archived — its close handed the rows
  // back just before) needs no open: its record is rewritten, never reopened
  // (owner F2); a deleted id is `SessionDeleted`.
  private async reclaim(params: ReclaimParams): Promise<ReclaimResult> {
    if (this.host.get(params.sessionId) === undefined) {
      await this.host.reclaimArchived(params.sessionId, params.ids);
      return {};
    }
    const hosted = this.lookup(params.sessionId);
    hosted.reclaim(params.ids);
    await hosted.persisted();
    return {};
  }

  // Synchronous like `enqueue` (AGENTS §7: one step, no lock — it must land
  // strictly before or after a drain); only the ACK waits, on `serve` until
  // the removal is on disk (a removed row never comes back after a restart).
  // A live session only: an archived one's rows are `returned`, which a
  // `session/reclaim` drops (docs/feat/queue-unqueue.md).
  private async unqueue(params: UnqueueParams): Promise<UnqueueResult> {
    const hosted = this.lookup(params.sessionId);
    const result = hosted.unqueue(params.ids);
    await hosted.persisted();
    return result;
  }

  // Synchronous and lock-free (AGENTS §7): `HostedSession.clear` never awaits.
  private clear(params: ClearParams): ClearResult {
    return this.lookup(params.sessionId).clear();
  }

  // `signal` is the request's own: a `$/cancelRequest` for it stops the
  // compaction, like `session/cancel` does — the client was told "cancelled".
  private compact(params: CompactParams, signal?: AbortSignal): Promise<CompactResult> {
    const hosted = this.lookup(params.sessionId);
    return hosted.compact(signal);
  }

  // Synchronous, like `enqueue`'s push: the first valid answer settles the
  // request in this step (first-wins lives in `HostedSession`); a loser gets
  // `PermissionNotPending` and learns the outcome from `permission_resolved`.
  private resolvePermission(params: ResolvePermissionParams): ResolvePermissionResult {
    const hosted = this.lookup(params.sessionId);
    hosted.resolvePermission(
      params.requestId,
      params.optionId,
      params.message,
      params.value,
      !this.local,
    );
    return {};
  }

  /** `session/subagent_message`, in the shape `ResolvePermission` takes (a typed refusal, not a throw). */
  private messageSubagent(
    hosted: HostedSession,
    agentId: string,
    text: string,
  ): SubagentMessageResult {
    return hosted.messageSubagent(agentId, text);
  }

  /**
   * `device/pair` — the ONLY request a pairing connection may make (9c). It is
   * answered from the principal's own handler, so the key that gets registered
   * is the one THIS socket authenticated as, and the attempt cap is this
   * socket's. A token or `device` principal has nothing to pair: refused with
   * `already_paired` (a paired phone re-pairing is a new key or `revoke`).
   */
  private async devicePair(
    principal: ConnectionPrincipal,
    params: DevicePairParams,
    signal: AbortSignal | undefined,
  ): Promise<DevicePairResult> {
    if (principal.kind !== "pairing") {
      throw pairingRefusedError("already_paired");
    }
    const outcome = await principal.pair.pair(params, signal);
    if (!outcome.ok) {
      throw pairingRefusedError(outcome.reason);
    }
    return outcome.result;
  }

  private initialize(params: InitializeParams): InitializeResult {
    if (this.initialized) {
      throw new RpcError(DomainErrorCode.AlreadyInitialized, "already initialized");
    }
    // N-1 (docs/feat/protocol-n-minus-1.md D3): any version from the oldest app
    // build still served up to ours. An older one is spoken to through the
    // `compat/` steps above its number, installed on THIS connection's peer.
    if (!servesVersion(params.protocolVersion)) {
      // Worded from facts, with `data` ALWAYS: a client deduces "the daemon
      // predates this" from its absence (docs/feat/version-mismatch-notice.md).
      const { message, data } = versionMismatch(
        {
          protocol: params.protocolVersion,
          ...(params.clientInfo
            ? { tentacle: params.clientInfo.version, name: params.clientInfo.name }
            : {}),
        },
        {
          protocol: PROTOCOL_VERSION,
          min: MIN_PROTOCOL_VERSION,
          ...(this.host.identity ? { identity: this.host.identity } : {}),
        },
      );
      throw new RpcError(DomainErrorCode.VersionMismatch, message, data);
    }
    const negotiated = params.protocolVersion;
    this.initialized = true;
    // `undefined` for a native client: identity, zero cost. The step reads a
    // session's mode the way the request's handler resolves it (`lookup`): a
    // session not open here reads `undefined`, so its request falls through to
    // the handler's `UnknownSession` (round 4, nit 1).
    this.peer.setCodec(
      codecFor(negotiated, {
        autoAcceptMode: (sessionId) => {
          const entry = this.attached.get(sessionId);
          return entry && this.host.get(sessionId) === entry.hosted
            ? entry.hosted.autoAccept
            : undefined;
        },
      }),
    );
    // The update types this client understands (protocol 10): gates BLOCKING
    // ones per attachment (docs/feat/protocol-v10-forward-compat.md).
    if (params.clientCapabilities.updates) {
      this.updateTypes = params.clientCapabilities.updates;
    }
    // A browser never counts as a client that can ANSWER an ask (web-grant-core
    // §4): its blocking kinds are dropped (absent = the base set, which has
    // them), so asks reach it as display; its attachment is `displayOnly`, so
    // it does not count as a client for the no-client fallback either — the ask
    // waits for the phone (docs/fix/web-asks-wait-phone.md).
    if (this.principal.kind === "web") {
      const declared: readonly string[] = this.updateTypes ?? KNOWN_UPDATE_TYPES;
      this.updateTypes = declared.filter(
        (type) => !(BLOCKING_UPDATE_TYPES as ReadonlySet<string>).has(type),
      );
    }
    // D8/D9: this client can put a `move_session` proposal to its owner, so a
    // session IT creates may be offered the tool. Per connection (a pod daemon
    // serves a `run`, an `attach` and a hop target alike), and absent = no hop.
    this.hop = params.clientCapabilities.hop === true;
    // decision-guard D7: this client holds a guard of its own.
    this.guard = params.clientCapabilities.guard === true;
    this.appsProxy = params.clientCapabilities.appsProxy === true;
    // The label an `auto_accept` update carries: who this connection is, from
    // the AUTHENTICATED principal — a device's registry name, else (a token
    // client) the computer's own name for a loopback peer, else the host the
    // owner's client declared. Picked ONCE, here, so a later frame cannot claim
    // another device's name (docs/fix/auto-accept-news-device.md).
    this.setterName = setterNameOf(this.principal, this.peerName, params.clientInfo?.host);
    this.clientHost = params.clientInfo?.host;
    this.clientName = params.clientInfo?.name;
    // The laptop's clock for the model's date stamp (prompt-current-date):
    // absent from an older client, which then gets this daemon host's zone.
    this.timeZone = params.clientCapabilities.timeZone;
    return {
      // The version THIS connection speaks (what an older client reads back).
      protocolVersion: negotiated,
      agentCapabilities: {
        tools: true,
        permissions: true,
        // What a client may send as an image (docs/feat/attachments-prompt.md
        // D2): absent when this daemon takes none, so an older daemon and a
        // model without vision read the same way.
        ...(this.host.images
          ? {
              images:
                this.host.images.source === "store"
                  ? { input: "upload", maxBytes: this.host.images.maxBytes }
                  : { input: "client" },
            }
          : {}),
        // What a client may attach as a document (docs/feat/pdf-read.md D4):
        // absent when this daemon takes none; `client` on a pod, which takes
        // text only (no PDF bytes into a pod, AGENTS §7).
        ...(this.host.documents
          ? {
              documents:
                this.host.documents.source === "store"
                  ? { input: "upload", maxBytes: this.host.documents.maxBytes, kinds: ["pdf"] }
                  : { input: "client", kinds: ["pdf"] },
            }
          : {}),
      },
      ...(this.host.identity
        ? {
            agentInfo: {
              version: this.host.identity.tentacle,
              // The daemon's OWN model, for a client's display: a name and a
              // window, never an id or a key (AGENTS §7).
              ...(this.host.modelInfo
                ? {
                    model: this.host.modelInfo.name,
                    contextWindow: this.host.modelInfo.contextWindow,
                  }
                : {}),
            },
          }
        : {}),
    };
  }

  /**
   * A session this connection opened, still the live one under that id. The
   * identity check catches "closed (by anyone) and recreated under the same id":
   * this connection must not silently drive the new session, whose stream it
   * does not receive. Commands need an `open` first, for the same reason.
   */
  private lookup(sessionId: string): HostedSession {
    const entry = this.attached.get(sessionId);
    if (entry && this.host.get(sessionId) === entry.hosted) {
      return entry.hosted;
    }
    this.dropStale();
    throw new RpcError(
      DomainErrorCode.UnknownSession,
      `unknown session: ${sessionId} (not open on this connection)`,
    );
  }

  /**
   * Extend and thumbnails are a paired device's alone: a `token` socket is
   * reachable by a shell command running as the user — potentially the model's.
   * Returns the device's id, from the socket's principal.
   */
  private requireDesktopDevice(what: string): string {
    if (this.principal.kind !== "device") {
      throw new RpcError(DomainErrorCode.Unauthorized, `only a paired device may ${what}`);
    }
    return this.principal.id;
  }

  /** Previews are viewed by paired devices only (OD5): a token client answers the ask, no more. */
  private requirePreviewDevice(): void {
    if (this.principal.kind !== "device") {
      throw new RpcError(DomainErrorCode.Unauthorized, "only a paired device may open a preview");
    }
  }

  /** The person's own clients: a paired device or a token (never a pairing one). */
  private requirePreviewOwner(): void {
    if (this.principal.kind !== "device" && this.principal.kind !== "token") {
      throw new RpcError(
        DomainErrorCode.Unauthorized,
        "only the owner's own clients may stop a preview or read its link",
      );
    }
  }

  /**
   * `session/preview_connect`: ask the engine again, dial the loopback port it
   * names now, and tie the tunnel to the preview. Only this request awaits (§7
   * "don't serialize the peer"); the slot is held meanwhile, for the cap.
   */
  private async connectPreview(params: PreviewConnectParams): Promise<PreviewConnectResult> {
    const { sessionId, previewId } = params;
    const hosted = this.lookup(sessionId);
    this.requirePreviewDevice();
    const slot = this.tunnels.reserve();
    if (!slot) {
      throw new RpcError(
        DomainErrorCode.PreviewUnavailable,
        "too many open preview tunnels on this connection",
      );
    }
    try {
      const target = await hosted.connectPreview(previewId);
      if (!target.ok) {
        throw new RpcError(
          target.gone ? DomainErrorCode.PreviewGone : DomainErrorCode.PreviewUnavailable,
          target.reason,
        );
      }
      const socket = await this.previewDial(target.hostPort).catch((error: Error) => {
        throw new RpcError(
          DomainErrorCode.PreviewUnavailable,
          `the container's port is not answering: ${error.message}`,
        );
      });
      // The session may have ended, or the preview been stopped, during the dial.
      // Filled below, in the same synchronous step: the watcher cannot run before.
      const opened: { tunnelId?: string } = {};
      const unwatch = hosted.watchPreview(previewId, (reason) => {
        if (opened.tunnelId !== undefined) this.tunnels.close(opened.tunnelId, reason, true);
      });
      if (!unwatch) {
        socket.destroy();
        throw new RpcError(DomainErrorCode.PreviewGone, "the preview was stopped");
      }
      const tunnelId = slot.open(socket, unwatch);
      if (tunnelId === undefined) {
        unwatch();
        throw new RpcError(DomainErrorCode.PreviewUnavailable, "the connection is closing");
      }
      opened.tunnelId = tunnelId;
      return { tunnelId };
    } finally {
      slot.release();
    }
  }

  /**
   * `session/watch`: a read-only follower. A session must be LIVE (a `serve`
   * daemon's archived one is `UnknownSession`, never revived by a watch), and
   * this connection needs no `open` — a follower attaches nothing.
   */
  private watchSession(params: WatchParams): WatchResult {
    const hosted = this.host.get(params.sessionId);
    if (hosted === undefined) {
      throw new RpcError(
        DomainErrorCode.UnknownSession,
        `unknown or archived session: ${params.sessionId} (a watch never revives a session)`,
      );
    }
    const result = hosted.watch(params.only);
    this.dropStaleWatches();
    this.watches.set(result.watchId, { hosted, watchId: result.watchId });
    return result;
  }

  // Held until the watcher has something (or the hold times out): concurrent
  // with every other request here, never under a lock (AGENTS §7).
  private watchNext(params: WatchNextParams): Promise<WatchNextResult> {
    const watch = this.watches.get(params.watchId);
    if (watch === undefined) {
      throw new RpcError(
        DomainErrorCode.UnknownWatch,
        `unknown watch: ${params.watchId} (not on this connection)`,
      );
    }
    return watch.hosted.watchNext(params.watchId, params.timeoutMs);
  }

  // Idempotent: an id this connection does not hold is a no-op success.
  private unwatch(params: UnwatchParams): UnwatchResult {
    const watch = this.watches.get(params.watchId);
    if (watch !== undefined) {
      this.watches.delete(params.watchId);
      watch.hosted.unwatch(params.watchId);
    }
    return {};
  }

  /** Forget every watcher whose session is no longer the live one under its id (a close, then a recreate). */
  private dropStaleWatches(): void {
    for (const [watchId, watch] of this.watches) {
      // The map key is a WATCH id; the identity check is per SESSION id.
      if (this.host.get(watch.hosted.id) !== watch.hosted) {
        watch.hosted.unwatch(watchId);
        this.watches.delete(watchId);
      }
    }
  }

  /** The ids of the sessions this connection watches (a copy; read-only, for tests/diagnostics). */
  get watchedSessionIds(): readonly string[] {
    return [...new Set([...this.watches.values()].map((watch) => watch.hosted.id))];
  }

  /**
   * A session this connection may READ the committed log of: one it opened
   * (`lookup`), or one it only watches — the `logs --tail` cold read a follower
   * does, which must not force an `open` (an open would attach and count). The
   * identity check is `lookup`'s: a session closed and recreated under the same
   * id is not the one this connection reads.
   */
  private readable(sessionId: string): HostedSession {
    const entry = this.attached.get(sessionId);
    if (entry && this.host.get(sessionId) === entry.hosted) {
      return entry.hosted;
    }
    const watched = [...this.watches.values()].find((watch) => watch.hosted.id === sessionId);
    if (watched !== undefined && this.host.get(sessionId) === watched.hosted) {
      return watched.hosted;
    }
    this.dropStale();
    this.dropStaleWatches();
    throw new RpcError(
      DomainErrorCode.UnknownSession,
      `unknown session: ${sessionId} (not open or watched on this connection)`,
    );
  }

  // One await FIRST — an explicit reopen of an archived session may read its
  // record from disk (`prepareOpen`; no lock: other requests run meanwhile) —
  // then a synchronous body, like the host's `open` it wraps (see there): no
  // update falls between the replay and the live stream, and two opens of one
  // id never build two agents (the host re-checks live / archived there). The
  // replay goes out as notifications BEFORE the response.
  private async open(params: OpenParams): Promise<OpenResult> {
    const prepared = await this.host.prepareOpen(params);
    // A session closed by another client must not stay referenced here.
    this.dropStale();
    const previous =
      params.sessionId !== undefined ? this.attached.get(params.sessionId) : undefined;
    // A retried open from this connection: drop the old attachment first, or
    // every update would arrive twice.
    if (previous && params.sessionId !== undefined) {
      previous.hosted.detach(previous.attachment);
      this.attached.delete(params.sessionId);
    }
    const attachment: Attachment = {
      send: (update) => this.peer.notify(Notification.SessionUpdate, update),
      ...(this.updateTypes ? { updates: this.updateTypes } : {}),
      ...(this.hop ? { hop: true } : {}),
      ...(this.guard ? { guard: true as const } : {}),
      ...(this.appsProxy ? { appsProxy: true } : {}),
      ...(this.servesModel ? { model: this } : {}),
      ...(this.clientHost !== undefined ? { host: this.clientHost } : {}),
      ...(this.clientName !== undefined ? { client: this.clientName } : {}),
      ...(this.timeZone !== undefined ? { timeZone: this.timeZone } : {}),
      // The socket's own principal names the device (never a frame's claim): the
      // push rules exclude a device attached to this session — it is showing the
      // sheet already (docs/feat/mobile-push.md Design 1).
      ...(this.principal.kind === "device" ? { deviceId: this.principal.id } : {}),
      // A browser is never asked: it does not count for the no-client fallback
      // (docs/fix/web-asks-wait-phone.md). From the socket principal only.
      ...(this.principal.kind === "web" ? { displayOnly: true as const } : {}),
    };
    const { hosted, created, resync, epoch } = this.host.open(params, attachment, prepared);
    this.attached.set(hosted.id, { hosted, attachment });
    return {
      sessionId: hosted.id,
      epoch,
      created,
      resync,
      ...(hosted.settingsReport ? { settings: hosted.settingsReport } : {}),
      // Present iff THIS daemon shares auto-accept (docs/feat/session-auto-accept.md
      // D2): a pod omits it, so no laptop client reads or sets it there.
      ...(this.host.sharedAutoAccept ? { autoAccept: hosted.autoAccept } : {}),
      // decision-guard D3: this host guards its own automatic answers (`serve`
      // with a guard client). Offered only; a client never guards because of it.
      ...(this.host.sharedAutoAccept ? { guard: hosted.holdsGuard() } : {}),
      // The switches' snapshot on every open/attach (F5), read in the same
      // synchronous segment as the attach: no update can fall between them.
      capabilities: hosted.capabilities(),
      // Read in this same synchronous segment as the replay: omitted when 0.
      ...(hosted.unflushedExits > 0 ? { unflushedExits: hosted.unflushedExits } : {}),
    };
  }

  /** The ids of the sessions this connection holds open (a copy; read-only, for tests/diagnostics). */
  get openSessionIds(): readonly string[] {
    return [...this.attached.keys()];
  }

  /** Forget every attachment whose session is no longer the live one under its id. */
  private dropStale(): void {
    for (const [id, entry] of this.attached) {
      if (this.host.get(id) !== entry.hosted) {
        entry.hosted.detach(entry.attachment);
        this.attached.delete(id);
      }
    }
  }

  // Needs no `open` (an exit path closes what it may never have re-opened);
  // an unknown id is a no-op success. `ifLast` (a quit): with another client
  // still attached, only detach — the session (and its model link) stays theirs.
  // `closed`: did THIS request end a live session (a quit's delete hangs on it).
  private closeSession(params: CloseParams): CloseResult | Promise<CloseResult> {
    if (params.ifLast === true) {
      const live = this.host.get(params.sessionId);
      const mine = this.attached.get(params.sessionId);
      const own = mine !== undefined && mine.hosted === live ? 1 : 0;
      if (live !== undefined && live.attachedCount > own) {
        this.detachSession(params);
        return { closed: false };
      }
    }
    this.attached.delete(params.sessionId);
    const ending = this.host.get(params.sessionId);
    const closed = this.host.close(params.sessionId);
    // The close itself is done; the reply gives the apps' `DELETE`s a bounded
    // chance first, so a quitting TUI's pages go with it (session apps D9). Only
    // this request waits — the peer dispatches the others meanwhile (§7).
    const drained = ending?.appsDrained();
    return drained ? drained.then(() => ({ closed })) : { closed };
  }

  // This connection only stops listening: the session runs on for any client.
  // Synchronous, no lock (AGENTS §7). An id not open here is a no-op success;
  // a stale entry (closed and recreated meanwhile) is released the same way —
  // its attachment belongs to the old object, which is what we stop.
  private detachSession(params: DetachParams): DetachResult {
    const entry = this.attached.get(params.sessionId);
    if (entry) {
      this.release(entry);
      this.attached.delete(params.sessionId);
    }
    return {};
  }

  // Like `close`: needs no `open`; an unknown id is a no-op success. Attached
  // clients (this one included) get `session_closed{deleted}` first.
  private deleteSession(params: DeleteParams): DeleteResult {
    this.attached.delete(params.sessionId);
    this.host.delete(params.sessionId);
    return {};
  }

  // `session/release` (docs/feat/remote-access-u0c.md design 5): the session
  // must be live AND attached here — a release asks on behalf of a person
  // looking at it, and its own attachment is what `others` excludes (D7c). The
  // host awaits the flip's write; the peer dispatches other requests meanwhile
  // (AGENTS §7). A refusal changes nothing, so the attachment STAYS; a release
  // closed this connection's attachment (success, or the restored-live failure)
  // and the map is dropped with it.
  private async releaseSession(params: ReleaseParams): Promise<ReleaseResult> {
    this.lookup(params.sessionId);
    try {
      const released = await this.host.release(params.sessionId, 1);
      this.attached.delete(params.sessionId);
      return released;
    } catch (error) {
      const refusedUntouched =
        error instanceof RpcError &&
        (error.code === DomainErrorCode.ReleaseRefused ||
          error.code === DomainErrorCode.UnknownSession ||
          error.code === JsonRpcErrorCode.InvalidParams);
      if (!refusedUntouched) {
        this.attached.delete(params.sessionId);
      }
      throw error;
    }
  }

  // Acks at once: the turn runs daemon-side and ends with `turn_end` in the
  // stream, so its outcome survives a lost response.
  private prompt(params: PromptParams, signal?: AbortSignal): PromptResult | Promise<PromptResult> {
    refuseWakeTurnId(params.turnId);
    const hosted = this.lookup(params.sessionId);
    if (hasDocuments(params.content)) {
      return this.promptWithDocuments(params, hosted, signal);
    }
    // The PROMPTING connection is asked about project hooks: it is the client
    // with a human behind this turn (docs/feat/hooks-project-trust.md). The
    // laptop decides; a rejection (an old laptop's `MethodNotFound`, a drop)
    // is "declined" in the runner.
    //
    // `own` (D2): passed with the call, so the session marks it only if it
    // ACCEPTS the turn — a retry of a finished turn changes nothing.
    return hosted.prompt(
      params.turnId,
      params.content,
      params.skill,
      this.askHooksTrust,
      params.voice,
      undefined,
      undefined,
      this.own,
      this.webOrigin,
      this.local,
    );
  }

  // Attached documents (docs/feat/pdf-read.md D4): extracted BEFORE the turn is
  // accepted — `hosted.prompt` stays synchronous (its ack admits one turn) and
  // gets plain `<file>` text. A failure refuses the prompt, nothing recorded.
  // Holds no lock (AGENTS §7): requests stay concurrent while it extracts.
  private async promptWithDocuments(
    params: PromptParams,
    hosted: HostedSession,
    signal: AbortSignal | undefined,
  ): Promise<PromptResult> {
    // A retry of an accepted turn is answered BEFORE extracting: a fresh
    // extraction could fail and refuse a turn that is live (review P4 #1).
    const known = hosted.knownTurn(params.turnId);
    if (known) {
      return known;
    }
    const { content, media } = await resolvePromptDocuments(params.content, {
      policy: this.host.documents,
      store: hosted.uploads,
      ...(signal ? { signal } : {}),
    });
    // Looked up AGAIN: the session may have been closed (or replaced) while
    // the extraction ran — a closed one refuses here, never takes a turn.
    const live = this.lookup(params.sessionId);
    return live.prompt(
      params.turnId,
      content,
      params.skill,
      this.askHooksTrust,
      params.voice,
      undefined,
      media,
      this.own,
      this.webOrigin,
      this.local,
    );
  }

  // Acks at once, like `prompt`: the cancel and the new turn happen daemon-side
  // in one step; the new turn is asked about hooks through THIS connection.
  private sendNow(
    params: SendNowParams,
    signal?: AbortSignal,
  ): PromptResult | Promise<PromptResult> {
    refuseWakeTurnId(params.turnId);
    const hosted = this.lookup(params.sessionId);
    if (params.messages.some((m) => m.text === "" && m.attachments === undefined)) {
      throw new RpcError(ErrorCode.InvalidParams, "text: an empty message needs an attachment");
    }
    // A message's documents are extracted BEFORE the cancel (docs/feat/attachments-mid-turn.md
    // D4): a retry is answered first, a failure refuses the whole call with
    // nothing cancelled. With none, the call stays synchronous.
    if (params.messages.some((m) => hasDocuments(m.attachments ?? []))) {
      return this.sendNowWithDocuments(params, hosted, signal);
    }
    return hosted.sendNow(
      params.turnId,
      params.interrupt,
      params.messages.map((m) => queuedOf(m.id, splitSteer(m.text, m.attachments))),
      this.askHooksTrust,
      this.own,
      this.webOrigin,
      this.local,
    );
  }

  private async sendNowWithDocuments(
    params: SendNowParams,
    hosted: HostedSession,
    signal: AbortSignal | undefined,
  ): Promise<PromptResult> {
    const known = hosted.knownTurn(params.turnId);
    if (known) {
      return known;
    }
    const entries: QueuedEntry[] = [];
    for (const m of params.messages) {
      const resolved = await resolveSteer(m.text, m.attachments, {
        policy: this.host.documents,
        store: hosted.uploads,
        ...(signal ? { signal } : {}),
      });
      entries.push(queuedOf(m.id, resolved));
    }
    return this.lookup(params.sessionId).sendNow(
      params.turnId,
      params.interrupt,
      entries,
      this.askHooksTrust,
      this.own,
      this.webOrigin,
      this.local,
    );
  }

  /**
   * D2 (docs/feat/desktop-auto-accept.md): a turn this connection's call ACCEPTS
   * is the person's own — UNLESS this connection is an external caller's, which
   * is never the person and is never lent anything. Fail closed: a turn nobody
   * recorded (a wake, a resumed one, a sub-agent call) asks as today. Passed WITH
   * the call (`prompt`, `sendNow`), never set beforehand: only `HostedSession`
   * knows whether the turn was accepted.
   */
  private get own(): boolean {
    // A browser's turn is never lent the desktop (web-grant-core §4).
    return this.external !== true && this.principal.kind !== "web";
  }

  /**
   * feat/desktop-whole-pc D4: the turn this call ACCEPTS was started at this
   * computer. A paired device never is, whatever its socket's address (the phone
   * may reach us through something running here).
   */
  private get local(): boolean {
    return this.onThisComputer && this.own && this.principal.kind === "token";
  }

  /**
   * A browser's call (web-grant-core §5): the grant whose turn it starts or
   * steers. The session decides whether that grant may follow its auto-accept
   * (docs/feat/web-grant-auto-accept.md); `undefined` = a person's turn.
   */
  private get webOrigin(): readonly string[] | undefined {
    return this.principal.kind === "web" ? [this.principal.grantId] : undefined;
  }

  private readonly askHooksTrust: AskHooksTrust = (request, signal) => {
    // The host's own store first (a `serve` on the machine the folder lives on):
    // already trusted there = no prompt, and nothing to store from a remote. A
    // `declined` is that host's own "never" — a decision about the FOLDER, so a
    // remote does not get to re-ask it (S4 review 1, finding 2).
    const mine = this.hooksTrustPrecheck?.(request);
    if (mine === "trusted") {
      return Promise.resolve(true);
    }
    if (mine === "declined") {
      return Promise.resolve(false);
    }
    // A browser is never asked (web-grant-core §4): its answer would be a
    // LASTING folder-trust decision from the least trusted client (AGENTS §7).
    if (this.principal.kind === "web") {
      return Promise.resolve(false);
    }
    // Otherwise the PROMPTING client decides (it has the human behind this turn).
    return this.peer
      .request(Method.HooksTrust, request, signal ? { signal } : undefined)
      .then((result) => (result as HooksTrustResult).trusted === true);
  };

  private onNotification(method: string, params: unknown): void {
    // A browser may send only `session/cancel` of its session and `blob/close`
    // of its own upload stream, chat scope (web-grant-core §4,
    // web-attachments OD1): no tunnel frame.
    if (this.principal.kind === "web" && !webNotificationAllowed(this.principal, method, params)) {
      return;
    }
    if (method === Notification.Cancel) {
      const { sessionId, turnId } = params as CancelParams;
      const entry = this.attached.get(sessionId);
      if (entry && this.host.get(sessionId) === entry.hosted) {
        entry.hosted.cancel(turnId);
      }
      return;
    }
    // Uploads are not device-only: before the gate below.
    if (method === Notification.BlobClose) {
      this.intake.close((params as BlobCloseParams).stream);
      return;
    }
    // Tunnel traffic, synchronous and in frame order. A tunnel only exists on a
    // device connection; any other principal's frames are ignored.
    if (this.principal.kind !== "device") return;
    if (method === Notification.PreviewData) {
      const { tunnelId, data } = params as PreviewDataParams;
      this.tunnels.data(tunnelId, data);
    } else if (method === Notification.PreviewAck) {
      const { tunnelId, bytes } = params as PreviewAckParams;
      this.tunnels.ack(tunnelId, bytes);
    } else if (method === Notification.PreviewClose) {
      this.tunnels.close((params as PreviewCloseParams).tunnelId, "phone", false);
    }
  }
}

/**
 * `wake-` is the daemon's own: a client that names one in `session/prompt` or
 * `session/send_now` is refused (docs/fix/autoaccept-wake-turns.md A2).
 *
 * This is SECURITY, not UX, on `serve` (AGENTS §7: the `serve` daemon is
 * trusted, and a TUI with auto-accept on answers a wake turn's asks as its own
 * session's). Without it, any other client of the same daemon could start a turn
 * whose id looks like a wake and ride that auto-accept for one `once` approval —
 * which is exactly the foreign-turn guard (docs/feat/tui-foreign-turns.md C5)
 * this prefix reservation exists to keep. `HostedSession.prompt` stays
 * unguarded: the daemon's own wake calls it directly.
 */
function queuedOf(id: string, resolved: ResolvedSteer): QueuedEntry {
  return {
    id,
    text: resolved.text,
    ...(resolved.refs.length > 0 ? { attachments: resolved.refs } : {}),
    ...(resolved.media.length > 0 ? { media: resolved.media } : {}),
  };
}

function refuseWakeTurnId(turnId: string): void {
  if (isWakeTurnId(turnId)) {
    throw new RpcError(
      ErrorCode.InvalidParams,
      `turnId: the ${JSON.stringify(WAKE_TURN_PREFIX)} prefix is reserved for the daemon's own wake turns`,
    );
  }
}
