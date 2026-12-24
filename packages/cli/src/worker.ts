/**
 * Worker entry point: the local agent daemon, running off the render thread.
 *
 * The main thread posts the resolved `TentacleConfig` + its version
 * (`WorkerBootstrap`) as the bootstrap message (an object — distinct from the string JSON-RPC frames the `Connection` then
 * exchanges over this same port). We build a `SessionHost` from it and bind one
 * `Connection` to the worker port; the main thread drives it with a
 * `RemoteClient`. Model streaming and tool execution happen here, so the TUI
 * stays responsive.
 *
 * MCP servers are connected ONCE here (subprocesses spawned on the worker side)
 * and their tools registered into every session's registry — including any that
 * resolve after the first session is built, so a race between the handshake and
 * a slow MCP server can never drop tools. Object messages (never strings) are
 * used to report MCP connection errors back to the main thread for display;
 * `messagePortChannel` ignores non-string frames, so they don't reach the RPC.
 */
import { type TentacleConfig, modelCatalogue } from "@tentacle/config";
import type {
  AppsLink,
  ArtifactSink,
  AttachmentSource,
  ScheduleLink,
  ToolImageStore,
} from "@tentacle/core";
import { type GuardActionSpec, type GuardResult, TurnTaints } from "@tentacle/core";
import {
  type AgentReuse,
  type BrowserHostPort,
  Connection,
  SessionHost,
  type SessionHostOptions,
} from "@tentacle/daemon";
import { setGroupForwarder } from "@tentacle/exec";
import type { McpServerStatus } from "@tentacle/mcp";
import { type DuplexChannel, type MessageEndpoint, messagePortChannel } from "@tentacle/transport";
import { logDaemonError } from "./daemon-log.ts";
import { laptopGuard } from "./laptop-guard.ts";
import { createProfileSwitch } from "./profile-switch.ts";
import "./pdf-worker-url.ts";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import type { BrowserToolset, DesktopOffer } from "@tentacle/tools";
import { browserToolsetOf, createBrowserLink, wireBrowserStop } from "./browser-link.ts";
import {
  type BrowserOffer,
  browserOffer,
  createBrowserHostPort,
  defaultBrowserLinkProbes,
} from "./browser-status.ts";
import { createDesktopLink, desktopToolsetOf } from "./desktop-link.ts";
import { desktopTraceOf } from "./desktop-trace-sink.ts";
import { daemonDocumentPolicy, daemonImagePolicy } from "./image-policy.ts";
import { storeSeedFrom } from "./laptop-artifacts.ts";
import { createMcpHub } from "./mcp-hub.ts";
import { modelDiscoveryFor } from "./model-discovery.ts";
import type { ProviderFactory } from "./model-provider.ts";
import { unavailableGroupsOf } from "./unavailable-groups.ts";
import {
  type A2ACardCache,
  type A2ACards,
  type DesktopToolsetOption,
  type SkillScan,
  type WiredAgent,
  appsServiceOf,
  buildAgent,
  createSkillScan,
  scheduleLimitsOf,
  startA2ACards,
  sweepToolOutput,
  toolOutputStore,
  workerSessionBuild,
} from "./wiring.ts";
import type { WorkerBootstrap } from "./worker-bootstrap.ts";
import { LaptopWorkloadShellBackend } from "./workload-shell-backend.ts";

/**
 * The worker's per-session wiring, exported so a test can drive it with an
 * injected `createProvider` (docs/feat/attachments-prompt.md T10): the ONE
 * place that shows this host hands the session's image store to its agent.
 * Extracted from the `createAgent` body — no behaviour change.
 */
export function workerAgentFactory(
  config: TentacleConfig,
  ctx: {
    readonly attachments?: AttachmentSource;
    readonly artifacts?: ArtifactSink;
    /** The session's tool-image store (docs/feat/image-view.md D1): the worker forwards it. */
    readonly toolImages?: ToolImageStore;
    /** The session's scheduled wakes (docs/feat/cron-tool.md D1): the worker schedules. */
    readonly schedules?: () => ScheduleLink | null;
    /** The session's published apps (docs/feat/session-apps-publish.md D1). */
    readonly apps?: () => AppsLink | null;
    /**
     * May THIS turn's desktop actions be lent without asking (docs/feat/
     * desktop-auto-accept.md D3)? The session's own answer, read per call.
     */
    readonly desktopAuto?: (turnId: string) => boolean;
    /** Is the running turn the person's own, auto-accept on or off (feat/desktop-whole-pc P4)? */
    readonly desktopOwn?: (turnId: string) => boolean;
    /** Was the running turn started at this computer (feat/desktop-whole-pc D4)? */
    readonly desktopLocal?: (turnId: string) => boolean;
    /**
     * The session's auto-accept generation (docs/feat/desktop-auto-accept.md
     * D4/amend. 1), read beside `desktopAuto`: grants cannot outlive a switch-off.
     */
    readonly desktopAutoEpoch?: () => number;
    /** How this turn's desktop lend is decided (docs/feat/decision-guard.md D11). */
    readonly desktopLend?: (turnId: string) => "auto" | "guard" | "unavailable";
    /** The desktop's lend put to the session's decision guard (D11). */
    readonly desktopGuard?: (
      action: GuardActionSpec,
      at: { readonly callId?: string },
      signal?: AbortSignal,
    ) => Promise<GuardResult>;
    /**
     * A live session's own broker/jobs/approvals: a rebuild must reuse them
     * (docs/feat/session-settings-apply.md; one broker, AGENTS §7).
     */
    readonly reuse?: AgentReuse;
  },
  options: {
    readonly skillScan?: SkillScan;
    readonly createProvider?: ProviderFactory;
    /** The browser tools (B4): only the laptop's own hosts pass them, never a pod. */
    readonly browser?: BrowserToolset;
    /** The read-only desktop tools (desktop-control D1): only when the helper probed `ok`. */
    readonly desktop?: DesktopToolsetOption;
    /** The `a2a` cards' snapshot this build freezes (docs/feat/a2a-client.md C5, (c)). */
    readonly a2aCards?: A2ACards;
  } = {},
): WiredAgent {
  return buildAgent(
    config,
    // Hook failures go to the daemon error log, never the terminal Ink owns.
    {
      log: (line) => logDaemonError(config.configDir, line),
      ...(ctx.reuse ? { permissions: ctx.reuse.permissions } : {}),
      ...(ctx.reuse?.jobs ? { jobs: ctx.reuse.jobs } : {}),
      ...(ctx.reuse?.agentJobs ? { agentJobs: ctx.reuse.agentJobs } : {}),
      ...(ctx.reuse?.grants ? { grants: ctx.reuse.grants } : {}),
      ...(ctx.reuse?.workflows ? { workflowDriver: ctx.reuse.workflows } : {}),
      ...(options.skillScan ? { skillScan: options.skillScan } : {}),
      // A test's recorder, so a turn's request can be inspected (T10).
      ...(options.createProvider ? { createProvider: options.createProvider } : {}),
      // The session's store: this host runs the laptop's own model in this
      // process, so it holds an image's bytes (docs/feat/attachments-prompt.md D4).
      ...(ctx.attachments ? { attachments: ctx.attachments } : {}),
      // The SAME store, write-capable, for fs_read/image_view (docs/feat/image-view.md D1).
      ...(ctx.toolImages ? { toolImages: ctx.toolImages } : {}),
      // The session's artifact store: the model may `present` (model-artifacts D4).
      ...(ctx.artifacts ? { artifacts: ctx.artifacts } : {}),
      // A worker session may hop (docs/feat/session-hop.md D8/D9): this is one of
      // the two kinds that offers the model `move_session`, and the laptop's TUI
      // is right here to ask its owner about a proposal.
      moveSession: true,
      // Scheduled wakes (docs/feat/cron-tool.md D1): this host keeps a table (in
      // memory only — it lives as long as the TUI), so its agent is offered the tools.
      ...(ctx.schedules ? { schedules: ctx.schedules } : {}),
      // Session apps: only where the host handed the link (`apps.enabled`).
      ...(ctx.apps ? { apps: ctx.apps } : {}),
      // `workload_shell` (docs/feat/workload-shell.md D3): the worker IS the
      // user's own host, so it holds the kubeconfig / docker endpoint the tool
      // dials. A pod daemon never passes this.
      workloadShell: {
        backend: new LaptopWorkloadShellBackend(),
        ...(ctx.reuse?.workloadShells ? { reuse: ctx.reuse.workloadShells } : {}),
      },
      // Workflows (docs/feat/agent-workflows.md D3): the laptop runs them; a run
      // lives as long as this worker (a TUI quit cuts it, closed at next load).
      workflows: true,
      // Harness sub-agents (docs/feat/subagent-harness-runners.md D5): the
      // laptop runs `claude` with its own login. A pod daemon never passes this.
      harnesses: options.a2aCards ? { a2aCards: options.a2aCards } : {},
      // The laptop's own Chrome (browser-inspect B4); a pod daemon never passes this.
      ...(options.browser ? { browser: options.browser } : {}),
      // The laptop's own desktop (desktop-control D1), only when a helper is
      // installed AND its probe said `ok`; a pod daemon never passes this.
      ...(options.desktop ? { desktop: options.desktop } : {}),
      // D3: auto-accept's desktop lend, when the session reports it (per call).
      ...(ctx.desktopAuto ? { desktopAuto: ctx.desktopAuto } : {}),
      ...(ctx.desktopOwn ? { desktopOwn: ctx.desktopOwn } : {}),
      ...(ctx.desktopLocal ? { desktopLocal: ctx.desktopLocal } : {}),
      ...(ctx.desktopAutoEpoch ? { desktopAutoEpoch: ctx.desktopAutoEpoch } : {}),
      ...(ctx.desktopLend ? { desktopLend: ctx.desktopLend } : {}),
      ...(ctx.desktopGuard ? { desktopGuard: ctx.desktopGuard } : {}),
    },
  );
}

/**
 * The worker's `SessionHost`, exported so a test can drive a real turn through
 * it with an injected provider (docs/feat/attachments-prompt.md T10): the
 * policy line (`daemonImagePolicy` → `images:`) and the `ctx.attachments`
 * forwarding are both in here, so neither can be dropped silently. The caller
 * keeps what only the entry point owns — the MCP registries, the tracker and
 * the bootstrap `version`. Extracted from the host's construction; no
 * behaviour change.
 */
export function workerSessionHost(
  config: TentacleConfig,
  deps: {
    readonly version: string;
    /** The entry point's shared scan (one for every session and `/name` listing). */
    readonly skillScan?: SkillScan;
    readonly mcpStatus?: () => Promise<readonly McpServerStatus[]>;
    readonly toolsReady?: () => boolean;
    /** Register a freshly built agent's tools (the MCP late-arrival path). */
    readonly onBuilt?: (wired: WiredAgent) => void;
    /** A test's provider recorder: a turn's `ChatRequest` then never leaves the machine. */
    readonly createProvider?: ProviderFactory;
    /**
     * A RESUMED session's artifacts, from THIS laptop's copy (docs/feat/
     * model-artifacts.md D11): the worker keeps nothing on disk, so its gallery
     * would be empty after `--resume`. Absent → memory-only, as before (and a
     * pod daemon never passes one: AGENTS §7).
     */
    readonly artifactSeed?: SessionHostOptions["artifactSeed"];
    /** The worker's browser toolset (docs/feat/browser-inspect.md B4): the laptop's own Chrome. */
    readonly browser?: BrowserToolset;
    /**
     * Is the browser set up on this host? Probed at EVERY agent build, so
     * `tentacle browser setup` / `remove` takes effect at the next new session
     * (docs/fix/browser-tools-need-extension.md D1). A test injects its answer.
     */
    readonly browserOffer?: () => BrowserOffer;
    /** The desktop link's start-time verdict, for the `unavailable` reason (never `deps.desktop`'s toolset: its reason can name a path). */
    readonly desktopOffer?: DesktopOffer;
    /** The worker's read-only desktop toolset (desktop-control D1), when the probe said `ok`. */
    readonly desktop?: DesktopToolsetOption;
    /** Its host port (B5b: switches, `browser/status`, group titles), passed beside `browser`. */
    readonly browserPort?: BrowserHostPort;
    /**
     * The `a2a` cards, read ONCE before this host (owner decision (c),
     * docs/feat/a2a-client.md): every build freezes `cards()`, then refreshes.
     */
    readonly a2aCards?: A2ACardCache;
  },
): SessionHost {
  const skillScan = deps.skillScan ?? createSkillScan(config);
  const offerNow =
    deps.browserOffer ??
    (() => browserOffer({ configDir: config.configDir, home: homedir(), env: process.env }));
  // This worker runs the laptop's own model in this process, so it holds an
  // image's bytes (docs/feat/attachments-prompt.md D4). `undefined` = off.
  const images = daemonImagePolicy(config);
  const apps = appsServiceOf(config, (line) => logDaemonError(config.configDir, line));
  // `/profile` (docs/feat/model-providers-s4.md D5): the start config by
  // reference; a prepared profile overlay for a switched session.
  const profiles = createProfileSwitch(config, { discovery: modelDiscoveryFor(config) });
  // A failing guard is said by the MAIN thread (its one notifier, its hub): this
  // thread posts only the failure's fixed fields, never a text (a worker is not
  // trusted with the words of a notice).
  const desktopGuard = laptopGuard(config, undefined, {
    failed: (failure) => postObject({ type: "guard-failure", ...failure }),
    ok: () => postObject({ type: "guard-ok" }),
  });
  return new SessionHost({
    defaultCwd: config.cwd,
    onSessionDeleted: (id) => void toolOutputStore().removeSession(id),
    // The laptop's own code in this process: the session's auto-accept is
    // shared with every TUI on it (docs/feat/session-auto-accept.md D1).
    sharedAutoAccept: true,
    // D11: the RESUMED session's gallery comes back from the laptop's own copy
    // (this daemon writes nothing). Only this host ever sets it.
    ...(deps.artifactSeed ? { artifactSeed: deps.artifactSeed } : {}),
    // Scheduled wakes (docs/feat/cron-tool.md D1, owner Q4): the worker keeps the
    // session's table and fires it itself, with THIS laptop's `schedules.*` limits.
    // Never persisted (pods and the worker never persist, AGENTS §7).
    schedules: { limits: scheduleLimitsOf(config) },
    // Session apps (docs/feat/session-apps-publish.md D1): with `apps.enabled`,
    // this host publishes with THIS laptop's key; the rows live in memory only.
    // A resume's records come from the laptop's log (`session/open{apps}`).
    ...(apps ? { apps } : {}),
    acceptsAppsSeed: true,
    // The wakes a `/remote-control` hand-over carries BACK from the daemon
    // (docs/feat/hop-carry-schedules.md D5): only this host takes them, under
    // its OWN `schedules.*` limits (the same table its link armed).
    acceptsSchedulesSeed: true,
    // The client's own build: no skew possible, named for completeness.
    identity: { tentacle: deps.version, kind: "worker" },
    newSessionSkills: () => skillScan.newSession(),
    // `/model` (docs/feat/model-switch.md): this host runs its own config's model.
    models: (profile) => modelCatalogue(profiles.configFor(profile)),
    // `/profile` (docs/feat/model-providers-s4.md): the config's profiles.
    profiles,
    // The picker's groups (docs/feat/model-providers-s2.md D3): this host asks its own servers.
    modelDiscovery: modelDiscoveryFor(config),
    ...(deps.mcpStatus ? { mcpStatus: deps.mcpStatus } : {}),
    // A fresh session's context count lacks the MCP tools until they connect:
    // shown as an estimate (`~`) till then (docs/feat/tui-target-badge.md).
    ...(deps.toolsReady ? { toolsReady: deps.toolsReady } : {}),
    // The worker runs its own config's model on this machine, so it holds the
    // bytes (docs/feat/attachments-prompt.md D4). `undefined` = images off.
    ...(images ? { images } : {}),
    documents: daemonDocumentPolicy("host"),
    // The laptop's own Chrome (B5b): the switches and `browser/status` exist here.
    ...(deps.browserPort ? { browser: deps.browserPort } : {}),
    // decision-guard D11: the desktop's lend in `guarded` goes through THIS
    // laptop's guard, built from the laptop's own config (the bootstrap this
    // worker was handed; its key never reaches the tool context).
    ...(desktopGuard.state === "ok" ? { desktopGuard: desktopGuard.guard } : {}),
    // The toolset is also the host's desktop port, as in `serve`: without it no
    // `desktop_lease` leaves this daemon, and the bar never shows the
    // whole-computer consent (feat/desktop-whole-pc D7).
    ...(deps.desktop ? { desktop: deps.desktop.toolset } : {}),
    // A failed turn now ends in the stream (`turn_end.error`), not as a handler
    // throw: same policy as below — the real message to this LOCAL client, the
    // full error (with stack) to the daemon error log.
    exposeTurnErrors: true,
    onTurnError: (error) => {
      logDaemonError(config.configDir, error);
    },
    // Its own channel (OD5): a background title that failed is not a failed
    // turn, but it is not silent either — the worker's log file takes it.
    onTitleError: (error) => {
      logDaemonError(config.configDir, error);
    },
    // Live, not a start-time verdict (owner decision 1): a few file reads, and
    // a setup run while this daemon runs shows at the next new session.
    unavailableGroups: () => unavailableGroupsOf(offerNow(), deps.desktopOffer),
    createAgent: (_cwd, ctx) => {
      const wired = workerAgentFactory(profiles.configFor(ctx.profile), ctx, {
        skillScan,
        ...(deps.createProvider ? { createProvider: deps.createProvider } : {}),
        // The browser group is offered only where its native host is set up
        // (docs/fix/browser-tools-need-extension.md): otherwise no token is spent
        // on ten definitions the model can only fail with.
        ...(deps.browser !== undefined && offerNow().offered ? { browser: deps.browser } : {}),
        ...(deps.desktop ? { desktop: deps.desktop } : {}),
        ...(deps.a2aCards ? { a2aCards: deps.a2aCards.cards() } : {}),
      });
      // The NEXT build sees a card that changed (C5 «between sessions», one build late).
      void deps.a2aCards?.refresh();
      deps.onBuilt?.(wired);
      // One mapping, so `grants` (emptied by `/clear`) cannot be dropped again.
      return workerSessionBuild(wired);
    },
  });
}

/** A frame held before its handler existed: text or bytes, in arrival order. */
type HeldFrame =
  | { readonly kind: "text"; readonly data: string }
  | { readonly kind: "bytes"; readonly data: Uint8Array };

/**
 * A channel that HOLDS the frames that arrive before its handler is set, then
 * hands them over in order: the worker awaits the `a2a` cards (owner decision
 * (c), ≤ 2 s) before its `Connection` exists, and the main thread's
 * `initialize` must not be dropped meanwhile. Delivered on a microtask, so
 * the `Connection` constructor has finished before its first frame.
 *
 * Both kinds share one queue, so their order survives (BF3); each kind waits
 * for its own handler, and the microtask runs once both are set. A byte frame
 * the owner never registers a handler for CLOSES the channel (D4) instead of
 * blocking the queue head forever — the text behind it must not overtake it
 * either, so the same close drops what is still held.
 */
export function heldChannel(channel: DuplexChannel): DuplexChannel {
  const early: HeldFrame[] = [];
  let deliverText: ((data: string) => void) | undefined;
  let deliverBytes: ((data: Uint8Array) => void) | undefined;
  let onClose: (() => void) | undefined;
  let closedEarly = false;
  let closed = false;
  /** The owner has begun registering: from here, a kind it skips never comes. */
  let ownerStarted = false;
  /** `setOnBytes` was called and its microtask has not run yet. */
  let bytesPending = false;
  let flushScheduled = false;

  /** D4: nobody will ever own this byte frame — close, and drop what is held. */
  const closeUnowned = (): void => {
    if (closed) return;
    closed = true;
    early.length = 0;
    channel.close(); // our own close handler marks us closed and tells the owner
  };

  const drain = (): void => {
    while (early.length > 0) {
      const frame = early[0];
      if (frame === undefined) return;
      if (frame.kind === "text") {
        if (!deliverText) return;
        early.shift();
        deliverText(frame.data);
      } else {
        if (!deliverBytes) {
          // Still to come (a handler registered later in this tick, or no
          // owner yet) ⇒ keep holding. Otherwise nobody will ever own it: D4,
          // close rather than sit on the queue head.
          if (bytesPending || !ownerStarted) return;
          closeUnowned();
          return;
        }
        early.shift();
        deliverBytes(frame.data);
      }
    }
  };
  const scheduleFlush = (): void => {
    if (flushScheduled) return;
    flushScheduled = true;
    queueMicrotask(() => {
      flushScheduled = false;
      drain();
    });
  };

  channel.setOnMessage((data) => {
    if (closed) return;
    if (deliverText) {
      deliverText(data);
    } else {
      early.push({ kind: "text", data });
    }
  });
  channel.setOnBytes((data) => {
    if (closed) return;
    if (deliverBytes) {
      deliverBytes(data);
    } else {
      early.push({ kind: "bytes", data });
      scheduleFlush(); // an owner that skipped bytes must close, not hoard
    }
  });
  channel.setOnClose(() => {
    closed = true;
    early.length = 0;
    if (onClose) {
      onClose();
    } else {
      closedEarly = true;
    }
  });
  return {
    send: (data) => channel.send(data),
    sendBytes: (data) => channel.sendBytes(data),
    close: () => channel.close(),
    setOnMessage(handler) {
      ownerStarted = true;
      queueMicrotask(() => {
        deliverText = handler;
        drain();
      });
    },
    setOnBytes(handler) {
      ownerStarted = true;
      bytesPending = true;
      queueMicrotask(() => {
        deliverBytes = handler;
        bytesPending = false;
        drain();
      });
    },
    setOnClose(handler) {
      onClose = handler;
      if (closedEarly) {
        closedEarly = false;
        queueMicrotask(handler);
      }
    },
  };
}

// `globalThis` in a worker exposes postMessage/addEventListener at runtime; the
// non-DOM TS lib doesn't type them, so go through the endpoint shape.
const port = globalThis as unknown as MessageEndpoint;
// Post a structured-cloned OBJECT back to the main thread (status/errors). The
// `MessageEndpoint` type only admits string RPC frames; object messages are
// ignored by `messagePortChannel`, so they never reach the RPC peer.
const postObject = (message: unknown): void =>
  (port as unknown as { postMessage(m: unknown): void }).postMessage(message);

// The process-exit net that kills background jobs' process groups must run on
// the MAIN thread (this worker's exit handler never fires while it holds a live
// child, nor on `terminate()`), so forward every job group there. Set before
// any session exists, so no job can be spawned unforwarded.
setGroupForwarder((op, pgid) => postObject({ type: "job-group", op, pgid }));

let started = false;
port.addEventListener("message", (event: { data: unknown }) => {
  // First object message = the config bootstrap. RPC frames are strings and are
  // handled by the Connection's own channel listener, set up just below.
  if (started || typeof event.data !== "object" || event.data === null) {
    return;
  }
  started = true;
  // The version comes from the main thread, NOT from `version.ts`: importing it
  // would inline the compile-time marker into this second bundle too (two
  // markers in the binary; scripts/build.ts demands exactly one).
  const { config, version, artifactsDir } = event.data as WorkerBootstrap;
  // Subscribed NOW, before any await: the RPC frames right behind the bootstrap wait here.
  const channel = heldChannel(messagePortChannel(port));
  void startWorker(config, version, artifactsDir, channel);
});

async function startWorker(
  config: WorkerBootstrap["config"],
  version: string,
  artifactsDir: string | undefined,
  channel: DuplexChannel,
): Promise<void> {
  // Owner decision (c) (docs/feat/a2a-client.md C5): the `a2a` cards, read ONCE
  // before the host (≤ 2 s; none configured ⇒ no wait), frozen into every build.
  const a2aCards = await startA2ACards(config);

  // Connect MCP once, in the background. Until it resolves the hub keeps every
  // freshly-built registry, so it can register the tools into them the moment
  // they arrive (the first session is created lazily, on the first prompt, so in
  // practice MCP is ready well before then). Connection errors go to the main
  // thread for display — the same object-message path as the job groups above.
  // The logic itself is `mcp-hub.ts`, shared with `serve` (docs/feat/serve-mcp.md).
  const hub = createMcpHub(config.mcpServers, {
    onErrors: (errors) => postObject({ type: "mcp-errors", errors }),
  });
  hub.start();
  // The per-daemon browser link (docs/feat/browser-inspect.md §1): lazy — it
  // dials the Chrome host's hub only when a B4 tool calls it. The worker dies
  // with its process, which closes the socket and releases its leases.
  const browserLink = createBrowserLink({
    configDir: config.configDir,
    daemonId: randomUUID(),
    neverCaptureOrigins: config.browser.neverCaptureOrigins,
  });
  // feat/turn-taint D5: the DESKTOP's store only — browser reads never taint a
  // desktop ask (owner rule 2026-12-22, separate scopes; browser-asks-simplify D3).
  const taint = new TurnTaints();
  /** Filled once the session host exists (below): the extension's «Ferma» reads it late. */
  const hostRef: { current: SessionHost | undefined } = { current: undefined };
  const browser = browserToolsetOf(
    browserLink,
    undefined,
    config.browser.neverCaptureOrigins,
    // «Ferma» = Esc (docs/feat/browser-asks-simplify.md R2-1): the same call, the same id.
    (uid) => hostRef.current?.get(uid)?.cancelCurrent() === true,
  );
  wireBrowserStop(browserLink, browser);
  // Its host port (B5b), over the SAME link and toolset (one lease holder).
  const browserPort = createBrowserHostPort({
    link: browserLink,
    toolset: browser,
    probes: defaultBrowserLinkProbes({ configDir: config.configDir, home: homedir() }),
  });

  // The read-only desktop tools (docs/feat/desktop-control-d1.md F): the ONE
  // link for this worker, probed ONCE and bounded before the host exists (a
  // build is synchronous, a probe is not). No helper installed — every user in
  // D1 — costs one `existsSync` and no spawn.
  const desktopLink = createDesktopLink({
    configDir: config.configDir,
    execPath: process.execPath,
  });
  const desktopOffer = await desktopLink.ready();
  const desktopToolset = desktopOffer.offered
    ? desktopToolsetOf(desktopLink, config.desktop.neverCapture, {
        actions: desktopOffer.actions,
        cwd: config.cwd,
        os: desktopOffer.os,
        autoAllowApps: config.desktop.autoAllowApps,
        ...desktopTraceOf(config.configDir),
        pause: desktopOffer.pause === true,
        judge: desktopOffer.judge === true,
        taint,
      })
    : undefined;

  // One skill scan for every session and for the `/name` list of a session
  // not created yet (docs/feat/skills-hot-reload.md).
  const skillScan = createSkillScan(config);
  sweepToolOutput(config);
  const host = workerSessionHost(config, {
    version,
    skillScan,
    mcpStatus: () => hub.status(),
    toolsReady: () => hub.ready(),
    onBuilt: (wired) => hub.onBuilt(wired.tools),
    browser,
    browserPort,
    // Why a group is missing (docs/fix/browser-tools-need-extension.md): the
    // start-time desktop verdict, in fixed words.
    desktopOffer,
    // Only when the helper answered `ok`: otherwise the group does not exist at
    // all (the reason surfaces in D2's `tentacle desktop status`).
    ...(desktopToolset !== undefined
      ? { desktop: { toolset: desktopToolset, offered: true as const } }
      : {}),
    a2aCards,
    // D11: a RESUMED session's gallery, from the copy the MAIN thread keeps
    // beside the log. READ ONLY here — the main thread owns that dir (§7).
    ...(artifactsDir ? { artifactSeed: storeSeedFrom(artifactsDir) } : {}),
  });
  hostRef.current = host;
  // Bind one Connection to this worker's port; the main thread is the client.
  // A handler crash (previously surfaced as a bare "RpcError: internal error"
  // with the real cause dropped) is now BOTH persisted with its stack to
  // `<configDir>/logs/daemon-errors.log` AND, because this is a local trusted
  // peer, sent to the client so the TUI shows the actual message.
  new Connection(
    channel,
    host,
    (error) => {
      logDaemonError(config.configDir, error);
    },
    // `local`: the TUI is this very process (feat/desktop-whole-pc D4).
    { exposeInternalErrors: true, local: true },
  );
}
