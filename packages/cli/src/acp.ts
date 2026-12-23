/**
 * `tentacle acp` — the ACP frontend (acp-adapter-daemon step 5). WIRING ONLY:
 * every shape decision is `acp-map.ts`'s, and the one daemon dial is
 * `daemon-dial.ts`'s. This module builds the SDK's agent app on stdio, holds
 * ONE `PermissionBroker` (which the runtime and the editor's asks share,
 * AGENTS §7), and pumps events.
 *
 * No daemon, protocol or agent-loop change. The sessions run in one of two
 * places (`AcpPlace`): the project's daemon — the runtime is exactly what
 * `/remote-control`'s hop builds (`createLocalRuntime` over the daemon's
 * WebSocket, `persist: false` — the daemon owns the session file) — or, with
 * `--local`, this process (`acp-local.ts`: the one-shot's in-process stack,
 * saved on the laptop; docs/feat/acp-in-process.md).
 */
import {
  type AgentContext,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptResponse,
  RequestError,
  type RequestPermissionResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SessionConfigOption,
  type SessionModeState,
  type SessionUpdate,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
  agent,
  methods,
  ndJsonStream,
} from "@agentclientprotocol/sdk";
import type { AgentEvent, AgentStopReason } from "@tentacle/agent";
import { ImagesUnavailableError, type SessionActivity } from "@tentacle/client";
import {
  PermissionBroker as Broker,
  DISMISSED,
  InvalidAttachmentError,
  type Notice,
  type PermissionBroker,
  type PermissionRequester,
  type PermissionResponse,
  autoAcceptOn,
  autoVerdict,
  formatBytes,
  noticePlainText,
  ownRequest,
} from "@tentacle/core";
import type { AttachmentRef, ModelsResult } from "@tentacle/protocol";
import {
  type LocalPlace,
  type LocalPlaceDeps,
  type PlacedSession,
  localPlace,
} from "./acp-local.ts";
import {
  type AcpMcpServer,
  type AcpPlaceKind,
  MODEL_CONFIG_ID,
  MODE_CONFIG_ID,
  type MapState,
  type PromptImage,
  activityLine,
  agentInfo,
  childUpdates,
  configOptions,
  editorOptions,
  eventToUpdates,
  historyUpdates,
  modeOf,
  modeState,
  modelPickOf,
  newMapState,
  noticesAdvertised,
  outOfTurn,
  permissionOutcome,
  permissionRequest,
  promptParts,
  sessionInfoOf,
  settleChildren,
  stopReasonOf,
  subagentsAdvertised,
} from "./acp-map.ts";
import type { TentacleConfig } from "./config.ts";
import { loadConfig as loadConfigOf } from "./config.ts";
import { type DaemonDial, type DaemonDialDeps, dialProjectDaemon } from "./daemon-dial.ts";
import type { LocalRuntime, PersistingController } from "./local-runtime.ts";
import { ensureDaemon as startProjectDaemon } from "./serve-start.ts";
import { SessionSaver } from "./session-saver.ts";
import { untrustedText } from "./untrusted-text.ts";

/** What one `session/prompt` turn leaves for the asks raised inside it (F1). */
interface Turn {
  readonly abort: AbortController;
  /** Resolved by the pump after every event, and at the turn's end. */
  readonly waiters: Set<() => void>;
  ended: boolean;
}

interface Session {
  /** The tentacle uid, which IS the ACP `sessionId` (OD1). */
  readonly uid: string;
  readonly controller: PersistingController;
  /** End this editor's hold: a daemon detach, or (local) the session's end (its place's). */
  readonly close: () => Promise<void>;
  readonly state: MapState;
  /** This editor's own running turn. */
  turn?: Turn;
  /** A turn another client started (or one already running at the attach). */
  foreign?: Turn;
  /** Stop following this session's activities (ACP `close`, `closed`, EOF). */
  unwatch?: () => void;
  /** `session/load` only: the attach's transcript is still to be replayed (v2e). */
  replay?: Replay;
  /** The model catalogue last read here (the `model` config option; absent = none). */
  models?: ModelsResult;
  /** Stop following the switch's changes (ACP `close`, `closed`, EOF). */
  unwatchAutoAccept?: () => void;
}

export interface AcpMainDeps {
  readonly stdin: ReadableStream<Uint8Array>;
  /** The ONE writer of this process's stdout on this path (F6). */
  readonly stdout: WritableStream<Uint8Array>;
  /** Every diagnostic line; never the terminal's data stream (D6). */
  readonly err: (line: string) => void;
  readonly version: string;
  /** Test seam: the config a `session/new` loads (production `loadConfig`, no key commands). */
  readonly loadConfig?: (input: { readonly cwd: string }) => Promise<TentacleConfig>;
  /** Test seam: the daemon dial (production `dialProjectDaemon`). */
  readonly dial?: (deps: DaemonDialDeps) => Promise<DaemonDial>;
  /** Test seam: starts the project daemon when none runs (production `serve-start`'s, `--no-relay`). */
  readonly ensureDaemon?: DaemonDialDeps["ensureDaemon"];
  /** The ONE broker (production: built here, `holdUntilSet`, and given this module's requester). */
  readonly permissions?: PermissionBroker;
  /** The saver the runtime requires; `persist: false` means it is never asked to write (OD4). */
  readonly saver?: SessionSaver;
  /** Test seam: the cwd a `session/list` with no `cwd` of its own lists (production `process.cwd()`). */
  readonly cwd?: string;
  /** Where the sessions run (acp-in-process): the daemon (default) or this process (`--local`). */
  readonly place?: AcpPlaceKind;
  /** Test seams of the local place (MCP transport, model, save target). */
  readonly local?: Omit<LocalPlaceDeps, "permissions" | "err">;
}

/** A saver that cannot save: this frontend writes nothing — the daemon owns the file. */
function unsavingSaver(): SessionSaver {
  const refuse = async (): Promise<never> => {
    throw new Error("tentacle acp saves nothing: the daemon owns the session file");
  };
  return new SessionSaver({ write: refuse, remove: refuse }, () => {});
}

const errorText = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message !== "" ? error.message : fallback;

/** Read through a function: the signal may abort while a handler awaits (no narrowing). */
const abortedNow = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

/** How long `session/close` waits for its own cancelled turn to end (bounded). */
const TURN_END_WAIT_MS = 5000;
/** How long a `session/load` waits for the attach's transcript (like `TURN_END_WAIT_MS`). */
const REPLAY_WAIT_MS = 5000;

/** A one-shot promise `pumpActivity` resolves once the attach's transcript was sent. */
interface Replay {
  readonly wait: Promise<void>;
  settle: () => void;
}

function replayDeferred(): Replay {
  let settle: () => void = () => {};
  const wait = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { wait, settle };
}

/** Wait for the replayed transcript, bounded: a silent daemon must not hang a load. */
function awaitReplay(replay: Replay, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    void replay.wait.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Resolve when this turn ENDS (its `session/prompt` returned), or after `ms`.
 * The waiters are called after every event, so the end is the only resolution.
 */
function awaitTurnEnd(turn: Turn, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    if (turn.ended) {
      resolve();
      return;
    }
    const done = (): void => {
      if (!turn.ended) {
        return;
      }
      turn.waiters.delete(done);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      turn.waiters.delete(done);
      resolve();
    }, ms);
    turn.waiters.add(done);
    // The turn may have ended between the check above and this add.
    done();
  });
}

/** The one line a session's place is told (`session/new`, `session/resume`), untrusted-safe. */
function sessionInfoLine(
  place: AcpPlaceKind,
  config: TentacleConfig,
  mcpServers: readonly unknown[],
): string {
  const where = untrustedText(config.cwd);
  if (place === "local") {
    // F16: the editor's MCP servers ARE attached here (a failed one has its own line).
    return `tentacle runs this session in ${where} · in this editor's process, saved on this computer`;
  }
  const mcp =
    mcpServers.length === 0
      ? ""
      : ` · the editor's ${mcpServers.length} MCP server${mcpServers.length === 1 ? " is" : "s are"} not attached in this place`;
  return `tentacle runs this session in ${where} · a daemon started for it keeps running after this editor closes${mcp}`;
}

/**
 * Serve ACP on stdio until the editor closes the stream, then DETACH every
 * session (F13: `release`, never a close — a `serve` daemon outlives us), or —
 * `--local` — end each one after its last save (the file stays).
 */
export async function acpMain(deps: AcpMainDeps): Promise<number> {
  const permissions = deps.permissions ?? new Broker(undefined, { holdUntilSet: true });
  const saver = deps.saver ?? unsavingSaver();
  const loadConfig =
    deps.loadConfig ??
    ((input: { readonly cwd: string }) =>
      // Local: the model runs HERE, so its key commands must run (no `podDaemon`).
      loadConfigOf({ cwd: input.cwd, scaffold: false, podDaemon: deps.place !== "local" }));

  const sessions = new Map<string, Session>();
  let client: AgentContext | null = null;
  let notices = false;
  let subagents = false;
  let nextAsk = 0;
  // ONE ordered outbound queue (design 4): every frame this process sends is
  // initiated after the previous one was written, and never waits on an answer.
  let tail: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(frame: () => Promise<T>): Promise<T> => {
    const run = tail.then(frame, frame);
    tail = run.catch(() => undefined);
    return run;
  };
  const currentClient = (): AgentContext => {
    if (client === null) {
      throw new Error("the ACP connection is not open");
    }
    return client;
  };
  const notify = (sessionId: string, update: SessionUpdate): Promise<void> =>
    enqueue(() => currentClient().notify(methods.client.session.update, { sessionId, update }));
  /** v2d: the parent list first, then the child's own updates (spec MUST). */
  const pumpUpdates = async (session: Session, event: AgentEvent): Promise<void> => {
    for (const update of eventToUpdates(event, session.state)) {
      await notify(session.uid, update);
    }
    for (const addressed of childUpdates(event, session.state)) {
      await notify(addressed.sessionId, addressed.update);
    }
  };
  /** Settle every open child at the turn's end; a lost editor must not lock the turn. */
  const settle = (session: Session, stop: AgentStopReason): Promise<void> =>
    (async () => {
      for (const addressed of settleChildren(session.state, stop)) {
        await notify(addressed.sessionId, addressed.update);
      }
    })().catch(() => undefined);
  /**
   * Send a REQUEST in order without blocking the queue on its answer: the frame
   * is initiated inside the chain (so it follows the frames already written),
   * and its response is awaited by the caller, outside it.
   */
  const sendRequest = <T>(frame: () => Promise<T>): Promise<T> => {
    let pending: Promise<T> | null = null;
    return enqueue(() => {
      pending = frame();
      return Promise.resolve();
    }).then(() => {
      if (pending === null) {
        throw new Error("no ACP request was started");
      }
      return pending;
    });
  };

  /**
   * OD1: a session IS its tentacle uid, so the daemon's permission asks route
   * here by `options.sessionId` from the first moment (no uid table).
   */
  const sessionOf = (uid: string | undefined): Session | undefined =>
    uid === undefined ? undefined : sessions.get(uid);

  /** F1: wait until that call is announced (or the turn ends / the ask is withdrawn). */
  const awaitAnnounce = async (
    session: Session,
    toolCallId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<void> => {
    const turn = session.turn ?? session.foreign;
    if (turn === undefined || toolCallId === undefined) {
      return;
    }
    while (!turn.ended && !session.state.announced.has(toolCallId) && signal?.aborted !== true) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          turn.waiters.delete(done);
          resolve();
        };
        turn.waiters.add(done);
        signal?.addEventListener("abort", done, { once: true });
      });
    }
  };

  const requester: PermissionRequester = async (request, options) => {
    const session = sessionOf(options?.sessionId);
    if (session === undefined) {
      // F2: an ask for a session this process does not hold is declined and
      // said out loud — never approved, never dropped in silence.
      deps.err(
        `tentacle acp: declined an ask for a session this process does not hold (${untrustedText(request.tool)})`,
      );
      return DISMISSED;
    }
    await awaitAnnounce(session, options?.toolCallId, options?.signal);
    if (abortedNow(options?.signal)) {
      return DISMISSED;
    }
    // v2e: the switch, decided HERE through the ONE rule every surface shares
    // (`autoApproves`, AGENTS §7). On the daemon place the daemon normally
    // answers first — this is the editor's same belt-and-braces check; on the
    // local place it is the only decision.
    if (
      autoVerdict(
        request,
        ownRequest(options?.turnId, (turnId) => session.controller.autoAcceptsTurn(turnId)),
        // The mode itself: ACP holds no guard, so `guarded` is the person's
        // (`"guard"` is not `"auto"`), never read as plain `on`.
        session.controller.autoAccept.current(),
      ) === "auto"
    ) {
      return { allowed: true, scope: "once" };
    }
    const view = options?.ask;
    if (view === undefined) {
      deps.err(
        `tentacle acp: declined an ask that named no choices (${untrustedText(request.tool)})`,
      );
      return DISMISSED;
    }
    const drawn = editorOptions(view);
    if (drawn.options.length === 0) {
      // Still pending daemon-side: another device can answer it.
      deps.err(
        `tentacle acp: an editor cannot answer this ask; answer it on another device (${untrustedText(request.tool)})`,
      );
      return DISMISSED;
    }
    if (drawn.risky) {
      deps.err(
        `tentacle acp: a risky choice is not offered here; use another device for it (${untrustedText(request.tool)})`,
      );
    }
    const frame = permissionRequest(
      session.uid,
      request,
      // F1: the call's own id when the daemon named a known one, else a per-ask
      // id (an ask no `tool_start` preceded stays answerable, never dropped).
      options?.toolCallId !== undefined && session.state.announced.has(options.toolCallId)
        ? options.toolCallId
        : `${session.uid}-ask-${++nextAsk}`,
      session.state.announced,
      drawn.options,
    );
    let answer: RequestPermissionResponse;
    try {
      answer = await sendRequest(() =>
        currentClient().request(methods.client.session.requestPermission, frame, {
          ...(options?.signal === undefined ? {} : { cancellationSignal: options.signal }),
        }),
      );
    } catch (error) {
      // Withdrawn or answered elsewhere (F4): nothing is sent twice.
      deps.err(`tentacle acp: an ask ended without an answer (${errorText(error, "cancelled")})`);
      return DISMISSED;
    }
    const response: PermissionResponse = permissionOutcome(view, answer);
    // F3: the editor withdrawing the dialog is not a person's "deny" — it means
    // this turn must end, so the session's turn is cancelled.
    if (response.dismissed === true && !abortedNow(options?.signal)) {
      session.turn?.abort.abort();
    }
    return response;
  };
  permissions.setRequester(requester);

  const configFor = async (cwd: string): Promise<TentacleConfig> => {
    try {
      return await loadConfig({ cwd });
    } catch (error) {
      throw new RequestError(
        -32603,
        `Couldn't load the config for ${untrustedText(cwd)}: ${errorText(error, "unreadable")}`,
      );
    }
  };

  const place: AcpPlace =
    deps.place === "local"
      ? localPlaceOf(localPlace({ ...deps.local, permissions, err: deps.err }), (uid) =>
          sessions.has(uid),
        )
      : daemonPlace({ deps, permissions, saver, held: (uid) => sessions.has(uid) });

  /** OD1: the controller's uid IS the ACP session id; every real one has it at creation. */
  const uidOf = (controller: PersistingController): string => {
    const uid = controller.sessionId;
    if (uid === null) {
      throw new RequestError(-32603, "the session has no id");
    }
    return uid;
  };

  const dropSession = (session: Session): void => {
    session.unwatch?.();
    session.unwatchAutoAccept?.();
    if (sessions.get(session.uid) === session) {
      sessions.delete(session.uid);
    }
  };

  /**
   * F12: what the session does that no call of this editor started. `history`
   * is the attach's replay (ACP `session/resume` must send none); a foreign
   * turn's events ride the same pump as a prompt's, so its asks stay ordered;
   * nothing is dropped in silence.
   */
  const pumpActivity = async (session: Session, activity: SessionActivity): Promise<void> => {
    if (activity.kind === "history") {
      // v2e: the attach's transcript, replayed once — a `session/load` only.
      // A resume still answers none (v1b), and every later history is dropped.
      const replay = session.replay;
      if (replay !== undefined) {
        session.replay = undefined;
        for (const update of historyUpdates(activity.messages, session.state)) {
          await notify(session.uid, update);
        }
        replay.settle();
      }
      return;
    }
    if (activity.kind === "job_end" || activity.kind === "closed") {
      await notify(session.uid, outOfTurn(activityLine(activity), session.state));
      if (activity.kind === "closed") {
        // A later prompt is an unknown-session error, never a hang.
        dropSession(session);
      }
      return;
    }
    const turn: Turn = { abort: new AbortController(), waiters: new Set(), ended: false };
    session.foreign = turn;
    await notify(
      session.uid,
      outOfTurn("a turn started on another client is running", session.state),
    );
    let stop: AgentStopReason = "end_turn";
    try {
      for await (const event of activity.events) {
        if (sessions.get(session.uid) !== session) {
          break;
        }
        if (event.type === "turn_end") {
          stop = event.reason;
        } else if (event.type === "history_reset") {
          // A turn already running at a `session/load`'s attach: its queue
          // starts with the history, which IS the replay (L3).
          const replay = session.replay;
          if (replay !== undefined) {
            session.replay = undefined;
            for (const update of historyUpdates(event.messages, session.state)) {
              await notify(session.uid, update);
            }
            replay.settle();
          }
        } else if (event.type !== "user_message" && event.type !== "unsupported") {
          await pumpUpdates(session, event);
        }
        for (const waiter of [...turn.waiters]) {
          waiter();
        }
      }
    } finally {
      turn.ended = true;
      for (const waiter of [...turn.waiters]) {
        waiter();
      }
      await settle(session, stop);
      if (session.foreign === turn) {
        session.foreign = undefined;
      }
    }
  };

  const watchSession = (session: Session): void => {
    session.unwatch?.();
    session.unwatch = session.controller.watch((activity) => {
      void pumpActivity(session, activity).catch((error: unknown) => {
        deps.err(`tentacle acp: a session activity went wrong (${errorText(error, "unknown")})`);
      });
    });
  };

  /** Hold one opened session: watched, told its place line and its MCP lines. */
  const hold = async (
    placed: PlacedSession,
    config: TentacleConfig,
    editorMcp: readonly unknown[],
    opts: { readonly replay?: boolean } = {},
  ): Promise<Session> => {
    const uid = uidOf(placed.controller);
    const replay =
      opts.replay === true && placed.history === undefined ? replayDeferred() : undefined;
    const session: Session = {
      uid,
      controller: placed.controller,
      close: placed.close,
      state: newMapState(notices, config.contextWindow, subagents, uid),
      ...(replay === undefined ? {} : { replay }),
    };
    sessions.set(uid, session);
    // The deferred is in place BEFORE the watch: an idle attach delivers its
    // buffered history synchronously.
    watchSession(session);
    watchAutoAccept(session);
    if (opts.replay === true) {
      await replayInto(session, placed.history);
    }
    // F12/F16: one line about this session's place, through the notice rule;
    // the transcript comes first (v2e), and a resume still replays nothing.
    await notify(uid, outOfTurn(sessionInfoLine(place.kind, config, editorMcp), session.state));
    for (const line of placed.lines) {
      await notify(uid, outOfTurn(line, session.state));
    }
    // OD5: the answer carries the CACHED list, read HERE so the editor is TOLD
    // what the session offers — comparing the fresh list with the cache alone
    // hid it on every warm cache (Review round 1). A background wait then sends
    // ONE update, against what was ANSWERED, never against the cache.
    let answered: string | undefined;
    if (place.kind !== "local") {
      try {
        session.models = await session.controller.models();
      } catch (error) {
        deps.err(`tentacle acp: the model list could not be read (${errorText(error, "unknown")})`);
      }
      answered = JSON.stringify(
        configOptions(autoAcceptOn(session.controller.autoAccept.current()), session.models),
      );
    }
    if (answered !== undefined) {
      void refreshModels(session, answered).catch((error: unknown) => {
        deps.err(`tentacle acp: the model list could not be read (${errorText(error, "unknown")})`);
      });
    }
    return session;
  };

  /** The state every `new`/`load`/`resume` answer carries (v2e). */
  const stateOf = (
    session: Session,
  ): {
    readonly modes: SessionModeState;
    readonly configOptions: SessionConfigOption[];
  } => {
    const on = autoAcceptOn(session.controller.autoAccept.current());
    return { modes: modeState(on), configOptions: configOptions(on, session.models) };
  };

  /** v2e: the transcript, before `hold` says the place (L1: the file, then the response). */
  const replayInto = async (session: Session, history: PlacedSession["history"]): Promise<void> => {
    if (history !== undefined) {
      for (const update of historyUpdates(history, session.state)) {
        await notify(session.uid, update);
      }
      return;
    }
    const replay = session.replay;
    if (replay === undefined) {
      return;
    }
    await awaitReplay(replay, REPLAY_WAIT_MS);
    if (session.replay !== replay) {
      return;
    }
    // L4: never a silent empty transcript.
    session.replay = undefined;
    deps.err("tentacle acp: the session's history did not arrive to replay");
    await notify(session.uid, outOfTurn("the history could not be replayed", session.state));
  };

  /** v2e: another device's toggle (or the link's first confirmation) reaches the editor. */
  const watchAutoAccept = (session: Session): void => {
    session.unwatchAutoAccept?.();
    session.unwatchAutoAccept = session.controller.autoAccept.onChange((mode) => {
      // ACP holds no guard (decision-guard D9): `guarded` shows as the editor's
      // auto mode, and every guarded ask still goes to the person.
      const on = autoAcceptOn(mode);
      void (async () => {
        await notify(session.uid, {
          sessionUpdate: "current_mode_update",
          currentModeId: modeState(on).currentModeId,
        });
        await notify(session.uid, {
          sessionUpdate: "config_option_update",
          configOptions: configOptions(on, session.models),
        });
      })().catch((error: unknown) => {
        deps.err(`tentacle acp: the mode update was not sent (${errorText(error, "unknown")})`);
      });
    });
  };

  /**
   * OD5: a daemon's model catalogue, refreshed once behind the answer — one
   * update only when it differs from what the editor was TOLD (`answered`), so a
   * warm cache still delivers the picker the answer could not carry.
   */
  const refreshModels = async (session: Session, answered: string): Promise<void> => {
    if (place.kind === "local") {
      // OD4: the local place advertises no model option.
      return;
    }
    const fresh = await session.controller.models({ wait: true });
    const after = configOptions(autoAcceptOn(session.controller.autoAccept.current()), fresh);
    session.models = fresh;
    if (JSON.stringify(after) === answered) {
      return;
    }
    await notify(session.uid, { sessionUpdate: "config_option_update", configOptions: after });
  };

  /** `session/set_mode` / `set_config_option{mode}`: the ONE switch, then the editor's onChange. */
  const applyMode = async (session: Session, on: boolean): Promise<void> => {
    // A daemon place may not have opened its session yet (the lazy open).
    if (!session.controller.opened()) {
      await session.controller.openSeeded();
    }
    // The editor knows two modes; `guarded` shows as its auto mode. An editor
    // that re-applies auto never turns `guarded` into plain `on` (decision-guard
    // D10, review S1+S2 F3): an auto over an auto-accept already on is kept.
    if (on && autoAcceptOn(session.controller.autoAccept.current())) {
      return;
    }
    try {
      const pending = session.controller.autoAccept.set(on ? "on" : "off");
      if (pending !== undefined) {
        await pending;
      }
    } catch (error) {
      throw new RequestError(-32603, untrustedText(errorText(error, "the mode could not be set")));
    }
  };

  const setMode = async (params: SetSessionModeRequest): Promise<SetSessionModeResponse> => {
    const session = sessions.get(params.sessionId);
    if (session === undefined) {
      throw new RequestError(-32602, `unknown session ${untrustedText(params.sessionId)}`);
    }
    const on = modeOf(params.modeId);
    if (on === undefined) {
      throw new RequestError(-32602, `unknown mode ${untrustedText(params.modeId)}`);
    }
    await applyMode(session, on);
    return {};
  };

  const setConfigOption = async (
    params: SetSessionConfigOptionRequest,
  ): Promise<SetSessionConfigOptionResponse> => {
    const session = sessions.get(params.sessionId);
    if (session === undefined) {
      throw new RequestError(-32602, `unknown session ${untrustedText(params.sessionId)}`);
    }
    if (params.configId === MODE_CONFIG_ID) {
      const on = typeof params.value === "string" ? modeOf(params.value) : undefined;
      if (on === undefined) {
        throw new RequestError(-32602, `unknown mode ${untrustedText(String(params.value))}`);
      }
      await applyMode(session, on);
      return {
        configOptions: configOptions(
          autoAcceptOn(session.controller.autoAccept.current()),
          session.models,
        ),
      };
    }
    if (params.configId === MODEL_CONFIG_ID) {
      if (place.kind === "local") {
        // OD4: widening the in-process runtime's trust bits is its own task.
        throw new RequestError(-32602, "model switching isn't available with --local");
      }
      if (typeof params.value !== "string") {
        throw new RequestError(-32602, "the model option takes a model value, not a boolean");
      }
      const pick = modelPickOf(params.value, session.models);
      if (pick === undefined) {
        throw new RequestError(-32602, `unknown model ${untrustedText(params.value)}`);
      }
      try {
        await session.controller.setModel(pick);
      } catch (error) {
        throw new RequestError(
          -32603,
          untrustedText(errorText(error, "the model could not be switched")),
        );
      }
      try {
        session.models = await session.controller.models();
      } catch {
        // The list stays the last one read: the switch itself landed.
      }
      return {
        configOptions: configOptions(
          autoAcceptOn(session.controller.autoAccept.current()),
          session.models,
        ),
      };
    }
    throw new RequestError(-32602, `unknown config option ${untrustedText(params.configId)}`);
  };

  const newSession = async (params: NewSessionRequest): Promise<NewSessionResponse> => {
    const config = await configFor(params.cwd);
    const placed = await place.open(config, params.mcpServers);
    const session = await hold(placed, config, params.mcpServers);
    return { sessionId: session.uid, ...stateOf(session) };
  };

  const listSessions = async (params: ListSessionsRequest): Promise<ListSessionsResponse> => {
    const config = await configFor(params.cwd ?? deps.cwd ?? process.cwd());
    return place.list(config, params.cursor ?? undefined);
  };

  const resumeSession = async (params: ResumeSessionRequest): Promise<ResumeSessionResponse> => {
    // A session this process already holds needs no second attach.
    if (sessions.has(params.sessionId)) {
      const held = sessions.get(params.sessionId);
      return held === undefined ? {} : stateOf(held);
    }
    const config = await configFor(params.cwd);
    const placed = await place.resume(config, params.sessionId, params.mcpServers ?? []);
    if (placed === "held") {
      return {};
    }
    if (placed === "missing") {
      throw RequestError.sessionNotFound(params.sessionId);
    }
    return stateOf(await hold(placed, config, params.mcpServers ?? []));
  };

  /**
   * v2e `session/load`: the transcript first, then the answer. Refused for a
   * session this editor already holds (OD3): a hand-off would race its own turn.
   */
  const loadSession = async (params: LoadSessionRequest): Promise<LoadSessionResponse> => {
    const alreadyOpen = (): RequestError =>
      new RequestError(
        -32602,
        untrustedText(`session ${params.sessionId} is already open in this editor`),
      );
    if (sessions.has(params.sessionId)) {
      throw alreadyOpen();
    }
    const config = await configFor(params.cwd);
    const placed = await place.resume(config, params.sessionId, params.mcpServers ?? []);
    if (placed === "held") {
      throw alreadyOpen();
    }
    if (placed === "missing") {
      throw RequestError.sessionNotFound(params.sessionId);
    }
    const session = await hold(placed, config, params.mcpServers ?? [], { replay: true });
    return stateOf(session);
  };

  const closeSession = async (params: CloseSessionRequest): Promise<CloseSessionResponse> => {
    const session = sessions.get(params.sessionId);
    if (session === undefined) {
      throw new RequestError(-32602, `unknown session ${untrustedText(params.sessionId)}`);
    }
    // OD3: cancel only THIS editor's own turn; another device's belongs to that device.
    const own = session.turn;
    own?.abort.abort();
    // The detach below SEALS the controller: it may not run before the
    // cancelled turn reached its `turn_end`, or the editor's pending
    // `session/prompt` would never answer. Bounded: a silent daemon must not
    // hang the close.
    if (own !== undefined) {
      await awaitTurnEnd(own, TURN_END_WAIT_MS);
    }
    dropSession(session);
    // Daemon: a detach, never `session/close` daemon-side (eval F13, D3 (a)).
    // Local: the session ends here; its file stays (acp-in-process OD4).
    await session.close();
    return {};
  };

  /**
   * acp-images: a prompt's images, checked and then attached one after the
   * other. The whole prompt is checked BEFORE one frame (OD2), so a refusal
   * never leaves an orphan blob in the session's store. `cancelled` = the
   * editor cancelled during the upload: no turn may start, and the blobs
   * already sent stay unnamed, as a cancelled TUI attach leaves them.
   */
  const uploadImages = async (
    session: Session,
    images: readonly PromptImage[],
    turn: Turn,
  ): Promise<readonly AttachmentRef[] | "cancelled"> => {
    if (images.length === 0) {
      return [];
    }
    const mode = session.controller.imageInput();
    if (mode.kind === "off") {
      // The daemon's own sentence (a model without vision, or a daemon older
      // than the capability): a user reads it, and nothing is uploaded.
      throw new RequestError(-32602, untrustedText(mode.reason));
    }
    for (const image of images) {
      if (image.bytes.length > mode.maxBytes) {
        throw new RequestError(
          -32602,
          `image ${image.mimeType} is ${formatBytes(image.bytes.length)}, over the ${formatBytes(mode.maxBytes)} limit`,
        );
      }
    }
    const refs: AttachmentRef[] = [];
    try {
      for (const image of images) {
        refs.push(
          await session.controller.attachImage(
            image.bytes,
            { mimeType: image.mimeType },
            { signal: turn.abort.signal },
          ),
        );
      }
    } catch (error) {
      if (
        error instanceof ImagesUnavailableError ||
        error instanceof RangeError ||
        error instanceof InvalidAttachmentError
      ) {
        throw new RequestError(-32602, untrustedText(errorText(error, "the image was refused")));
      }
      if (abortedNow(turn.abort.signal)) {
        return "cancelled";
      }
      // The link dropped mid-upload: the turn slot is cleared in `finally`, and
      // the next prompt redials (F9).
      throw new RequestError(-32603, untrustedText(errorText(error, "the image upload failed")));
    }
    return refs;
  };

  const prompt = async (
    params: {
      readonly sessionId: string;
      readonly prompt: readonly Parameters<typeof promptParts>[0][number][];
    },
    signal: AbortSignal,
  ): Promise<PromptResponse> => {
    const session = sessions.get(params.sessionId);
    if (session === undefined) {
      throw new RequestError(-32602, `unknown session ${untrustedText(params.sessionId)}`);
    }
    if (session.turn !== undefined || session.foreign !== undefined) {
      // F11: one turn at a time, as the daemon itself enforces — another
      // client's turn is not ours to join.
      throw new RequestError(-32603, "a turn is already running in this session");
    }
    const parts = promptParts(params.prompt);
    if (!parts.ok) {
      throw new RequestError(-32602, `the prompt carries ${parts.what}`);
    }
    const turn: Turn = { abort: new AbortController(), waiters: new Set(), ended: false };
    session.turn = turn;
    // The editor's own cancellation (`session/cancel`) and the request's abort
    // both end the daemon-side turn.
    const onAbort = (): void => turn.abort.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let stop: AgentStopReason = "end_turn";
    try {
      const attachments = await uploadImages(session, parts.images, turn);
      if (attachments === "cancelled") {
        // acp-images: a cancel during the upload is the editor's own prompt
        // ending — ACP answers it `cancelled`, and nothing reached the daemon.
        return { stopReason: "cancelled" };
      }
      const opts =
        parts.skill === undefined && attachments.length === 0
          ? undefined
          : {
              ...(parts.skill === undefined ? {} : { skill: parts.skill }),
              ...(attachments.length === 0 ? {} : { attachments }),
            };
      for await (const event of session.controller.send(parts.text, turn.abort.signal, opts)) {
        if (event.type === "turn_end") {
          stop = event.reason;
        } else if (
          event.type !== "history_reset" &&
          event.type !== "user_message" &&
          event.type !== "unsupported"
        ) {
          await pumpUpdates(session, event);
        }
        for (const waiter of [...turn.waiters]) {
          waiter();
        }
      }
    } catch (error) {
      // A refusal this module raised (`-32602`, naming the image or the reason)
      // is already the answer: never re-wrapped as a turn failure.
      if (error instanceof RequestError) {
        throw error;
      }
      throw new RequestError(-32603, untrustedText(errorText(error, "the turn failed")));
    } finally {
      signal.removeEventListener("abort", onAbort);
      turn.ended = true;
      for (const waiter of [...turn.waiters]) {
        waiter();
      }
      await settle(session, stop);
      session.turn = undefined;
    }
    return { stopReason: stopReasonOf(stop) };
  };

  const app = agent({ name: "tentacle" })
    .onConnect((connection) => {
      client = connection.client;
    })
    .onRequest(methods.agent.initialize, ({ params }) => {
      // F7: no config read, no dial, no model — the answer is a constant.
      notices = noticesAdvertised(params.clientCapabilities);
      subagents = subagentsAdvertised(params.clientCapabilities);
      return agentInfo(deps.version, place.kind);
    })
    .onRequest(methods.agent.session.new, ({ params }) => newSession(params))
    .onRequest(methods.agent.session.list, ({ params }) => listSessions(params))
    .onRequest(methods.agent.session.resume, ({ params }) => resumeSession(params))
    .onRequest(methods.agent.session.load, ({ params }) => loadSession(params))
    .onRequest(methods.agent.session.setMode, ({ params }) => setMode(params))
    .onRequest(methods.agent.session.setConfigOption, ({ params }) => setConfigOption(params))
    .onRequest(methods.agent.session.close, ({ params }) => closeSession(params))
    .onRequest(methods.agent.session.prompt, ({ params, signal }) => prompt(params, signal))
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      sessions.get(params.sessionId)?.turn?.abort.abort();
    });

  const connection = app.connect(ndJsonStream(deps.stdout, deps.stdin));
  await connection.closed;
  if (place.kind === "local") {
    // F13, local: the sessions end with this process — each own turn is
    // cancelled and reaches its end (bounded) before the place saves and closes.
    await Promise.all(
      [...sessions.values()].map(async (session) => {
        const own = session.turn;
        own?.abort.abort();
        if (own !== undefined) {
          await awaitTurnEnd(own, TURN_END_WAIT_MS);
        }
      }),
    );
  }
  // F13: daemon — detach (the daemon keeps the sessions and the file); local —
  // close every session after its last save, then report what did not land.
  await place.release();
  return 0;
}

/** Where `acpMain` runs its sessions: the five calls that differ by place. */
interface AcpPlace {
  readonly kind: AcpPlaceKind;
  open(config: TentacleConfig, editorMcp: readonly AcpMcpServer[]): Promise<PlacedSession>;
  list(config: TentacleConfig, cursor: string | undefined): Promise<ListSessionsResponse>;
  /** `held`: already this process's (answer `{}`); `missing`: `sessionNotFound`. */
  resume(
    config: TentacleConfig,
    id: string,
    editorMcp: readonly AcpMcpServer[],
  ): Promise<PlacedSession | "held" | "missing">;
  release(): Promise<void>;
}

/** `--local` (acp-in-process): `acp-local.ts`'s place, its sessions one page, ids held once. */
function localPlaceOf(local: LocalPlace, held: (uid: string) => boolean): AcpPlace {
  /** Ids an open or resume of THIS process is building or holds: two resumes build once. */
  const claimed = new Set<string>();
  const claim = (placed: PlacedSession): PlacedSession => {
    const uid = placed.controller.sessionId;
    if (uid === null) {
      return placed;
    }
    claimed.add(uid);
    return {
      ...placed,
      close: async () => {
        await placed.close();
        claimed.delete(uid);
      },
    };
  };
  return {
    kind: "local",
    open: async (config, editorMcp) => claim(await local.open(config, editorMcp)),
    // ONE page: a laptop directory is listed whole (no `nextCursor`).
    list: async (config) => ({ sessions: await local.list(config) }),
    resume: async (config, id, editorMcp) => {
      if (held(id) || claimed.has(id)) {
        return "held";
      }
      claimed.add(id);
      let placed: PlacedSession | null;
      try {
        placed = await local.resume(config, id, editorMcp);
      } catch (error) {
        claimed.delete(id);
        throw new RequestError(
          -32603,
          untrustedText(errorText(error, "could not resume the session")),
        );
      }
      if (placed === null) {
        claimed.delete(id);
        return "missing";
      }
      return claim(placed);
    },
    release: () => local.release(),
  };
}

/** The project's `serve` daemon (v1a/v1b, D3 (a)): the code before acp-in-process, moved. */
function daemonPlace(input: {
  readonly deps: AcpMainDeps;
  readonly permissions: PermissionBroker;
  readonly saver: SessionSaver;
  readonly held: (uid: string) => boolean;
}): AcpPlace {
  const { deps, permissions, saver } = input;
  const dial = deps.dial ?? dialProjectDaemon;
  const runtimes = new Map<string, Promise<DaemonDial>>();

  const dialFor = (config: TentacleConfig): Promise<DaemonDial> => {
    const key = config.cwd;
    const known = runtimes.get(key);
    if (known !== undefined) {
      return known;
    }
    const started = dial({
      config,
      permissions,
      saver,
      relay: false,
      // F8/F10: no daemon runs for this folder -> start one, detached and
      // local-only (`--no-relay`) as the hop does; without it the dial refuses.
      ensureDaemon: deps.ensureDaemon ?? startProjectDaemon,
      // D2 (a): a project-hooks trust ask is declined with a notice, never a prompt.
      interactive: false,
      status: (line) => deps.err(untrustedText(line)),
      notify: (notice: Notice) => deps.err(untrustedText(noticePlainText(notice))),
    });
    runtimes.set(key, started);
    return started;
  };

  const openChains = new Map<string, Promise<unknown>>();
  /**
   * ONE local open at a time per dialled runtime: `attachTo` keeps a single
   * slot, so a racing `session/new` could take a resumed controller. This
   * serializes only the local opens — never a prompt or an RPC handler (§7).
   */
  const serializedOpen = <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const previous = openChains.get(key) ?? Promise.resolve();
    const next = previous.then(run, run);
    openChains.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  };

  const runtimeFor = async (config: TentacleConfig): Promise<LocalRuntime> => {
    const dialed = await dialFor(config);
    if (dialed.kind === "failed") {
      // A later call may retry: the refusal is not cached.
      runtimes.delete(config.cwd);
      throw new RequestError(-32603, untrustedText(dialed.reason));
    }
    return dialed.runtime;
  };

  /** A detach, never `session/close` daemon-side (eval F13, D3 (a)). */
  const placed = (runtime: LocalRuntime, controller: PersistingController): PlacedSession => ({
    controller,
    lines: [],
    close: async () => {
      const uid = controller.sessionId;
      if (uid !== null) {
        await runtime.detachSession(uid);
      }
    },
  });

  return {
    kind: "daemon",
    async open(config) {
      const runtime = await runtimeFor(config);
      const controller = await serializedOpen(config.cwd, async () => runtime.createSession());
      return placed(runtime, controller);
    },
    async list(config, cursor) {
      const runtime = await runtimeFor(config);
      let page: Awaited<ReturnType<LocalRuntime["sessionList"]>>;
      try {
        page = await runtime.sessionList(cursor === undefined ? {} : { cursor });
      } catch (error) {
        throw new RequestError(
          -32603,
          untrustedText(errorText(error, "could not list the daemon's sessions")),
        );
      }
      return {
        sessions: page.sessions.map(sessionInfoOf),
        ...(page.cursor === undefined ? {} : { nextCursor: page.cursor }),
      };
    },
    async resume(config, id) {
      const runtime = await runtimeFor(config);
      let opened: PersistingController | null | false;
      try {
        opened = await serializedOpen(config.cwd, async () => {
          // Re-checked INSIDE the chain: two racing resumes of one id attach once.
          if (input.held(id)) {
            return null;
          }
          const attached = await runtime.attachTo(id, null, { reopen: true });
          return attached ? runtime.createSession() : false;
        });
      } catch (error) {
        throw new RequestError(
          -32603,
          untrustedText(errorText(error, "could not resume the session")),
        );
      }
      if (opened === null) {
        return "held";
      }
      return opened === false ? "missing" : placed(runtime, opened);
    },
    async release() {
      // F13: detach — the daemon keeps the sessions and the file.
      for (const dialed of await Promise.all([...runtimes.values()])) {
        if (dialed.kind === "built") {
          await dialed.runtime.release();
        }
      }
    },
  };
}
