/**
 * `tentacle acp` — the ACP frontend (acp-adapter-daemon step 5). WIRING ONLY:
 * every shape decision is `acp-map.ts`'s, and the one daemon dial is
 * `daemon-dial.ts`'s. This module builds the SDK's agent app on stdio, holds
 * ONE `PermissionBroker` (which the runtime and the editor's asks share,
 * AGENTS §7), and pumps events.
 *
 * No daemon, protocol or agent-loop change: the runtime is exactly what
 * `/remote-control`'s hop builds (`createLocalRuntime` over the daemon's
 * WebSocket, `persist: false` — the daemon owns the session file).
 */
import {
  type AgentContext,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptResponse,
  RequestError,
  type RequestPermissionResponse,
  type SessionUpdate,
  agent,
  methods,
  ndJsonStream,
} from "@agentclientprotocol/sdk";
import type { AgentStopReason } from "@tentacle/agent";
import {
  PermissionBroker as Broker,
  DISMISSED,
  type Notice,
  type PermissionBroker,
  type PermissionRequester,
  type PermissionResponse,
  noticePlainText,
} from "@tentacle/core";
import {
  type MapState,
  agentInfo,
  eventToUpdates,
  newMapState,
  noticesAdvertised,
  outOfTurn,
  permissionOutcome,
  permissionRequest,
  promptText,
  stopReasonOf,
} from "./acp-map.ts";
import type { TentacleConfig } from "./config.ts";
import { loadConfig as loadConfigOf } from "./config.ts";
import { type DaemonDial, type DaemonDialDeps, dialProjectDaemon } from "./daemon-dial.ts";
import type { PersistingController } from "./local-runtime.ts";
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
  /** The id the EDITOR uses (minted here: the controller's uid exists only once the daemon opened it). */
  readonly acpId: string;
  readonly controller: PersistingController;
  readonly state: MapState;
  /** The tentacle uid, bound the moment the controller reports one (OD1). */
  uid?: string;
  turn?: Turn;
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

/** The one line a new session is told (`session/new`), untrusted-safe. */
function sessionInfoLine(config: TentacleConfig, request: NewSessionRequest): string {
  const where = untrustedText(config.cwd);
  const mcp =
    request.mcpServers.length === 0
      ? ""
      : ` · the editor's ${request.mcpServers.length} MCP server${request.mcpServers.length === 1 ? " is" : "s are"} not attached in this place`;
  return `tentacle runs this session in ${where} · a daemon started for it keeps running after this editor closes${mcp}`;
}

/**
 * Serve ACP on stdio until the editor closes the stream, then DETACH every
 * session (F13: `release`, never a close — a `serve` daemon outlives us).
 */
export async function acpMain(deps: AcpMainDeps): Promise<number> {
  const permissions = deps.permissions ?? new Broker(undefined, { holdUntilSet: true });
  const saver = deps.saver ?? unsavingSaver();
  const dial = deps.dial ?? dialProjectDaemon;
  const loadConfig =
    deps.loadConfig ??
    ((input: { readonly cwd: string }) =>
      loadConfigOf({ cwd: input.cwd, scaffold: false, podDaemon: true }));

  const sessions = new Map<string, Session>();
  const runtimes = new Map<string, Promise<DaemonDial>>();
  let client: AgentContext | null = null;
  let notices = false;
  let nextId = 0;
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
   * OD1: bind each session's tentacle uid the moment its controller knows one.
   * It MUST run before the first event AND before any ask: the daemon raises a
   * tool's permission BEFORE it announces the call, so a lookup that waited for
   * an event would decline the turn's own first ask (F2 would fire on a session
   * this process does hold).
   */
  const bindUids = (): void => {
    for (const session of sessions.values()) {
      if (session.controller.sessionId !== null) {
        session.uid = session.controller.sessionId;
      }
    }
  };

  const sessionByUid = (uid: string): Session | undefined => {
    for (const session of sessions.values()) {
      if (session.uid === uid) {
        return session;
      }
    }
    return undefined;
  };

  /** F1: wait until that call is announced (or the turn ends / the ask is withdrawn). */
  const awaitAnnounce = async (
    session: Session,
    toolCallId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<void> => {
    const turn = session.turn;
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
    bindUids();
    const session = options?.sessionId === undefined ? undefined : sessionByUid(options.sessionId);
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
    const frame = permissionRequest(
      session.acpId,
      request,
      // F1: the call's own id when the daemon named a known one, else a per-ask
      // id (an ask no `tool_start` preceded stays answerable, never dropped).
      options?.toolCallId !== undefined && session.state.announced.has(options.toolCallId)
        ? options.toolCallId
        : `${session.acpId}-ask-${++nextAsk}`,
      session.state.announced,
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
    const response: PermissionResponse = permissionOutcome(answer);
    // F3: the editor withdrawing the dialog is not a person's "deny" — it means
    // this turn must end, so the session's turn is cancelled.
    if (response.dismissed === true && !abortedNow(options?.signal)) {
      session.turn?.abort.abort();
    }
    return response;
  };
  permissions.setRequester(requester);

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

  const newSession = async (params: NewSessionRequest): Promise<NewSessionResponse> => {
    let config: TentacleConfig;
    try {
      config = await loadConfig({ cwd: params.cwd });
    } catch (error) {
      throw new RequestError(
        -32603,
        `Couldn't load the config for ${untrustedText(params.cwd)}: ${errorText(error, "unreadable")}`,
      );
    }
    const dialed = await dialFor(config);
    if (dialed.kind === "failed") {
      // A later session/new may retry: the refusal is not cached.
      runtimes.delete(config.cwd);
      throw new RequestError(-32603, untrustedText(dialed.reason));
    }
    const controller = dialed.runtime.createSession();
    const acpId = `acp-${++nextId}`;
    const session: Session = {
      acpId,
      controller,
      state: newMapState(notices, config.contextWindow),
    };
    sessions.set(acpId, session);
    // F12/F16: one line about this session's place, through the notice rule.
    await notify(acpId, outOfTurn(sessionInfoLine(config, params), session.state));
    return { sessionId: acpId };
  };

  const prompt = async (
    params: {
      readonly sessionId: string;
      readonly prompt: readonly Parameters<typeof promptText>[0][number][];
    },
    signal: AbortSignal,
  ): Promise<PromptResponse> => {
    const session = sessions.get(params.sessionId);
    if (session === undefined) {
      throw new RequestError(-32602, `unknown session ${untrustedText(params.sessionId)}`);
    }
    if (session.turn !== undefined) {
      // F11: one turn at a time, as the daemon itself enforces.
      throw new RequestError(-32603, "a turn is already running in this session");
    }
    const text = promptText(params.prompt);
    if (!text.ok) {
      throw new RequestError(-32602, `the prompt carries ${text.what}`);
    }
    const turn: Turn = { abort: new AbortController(), waiters: new Set(), ended: false };
    session.turn = turn;
    // OD1: this session's uid is known once `send` opened it — bind it before
    // the loop, so an ask raised before the first event finds its session.
    bindUids();
    // The editor's own cancellation (`session/cancel`) and the request's abort
    // both end the daemon-side turn.
    const onAbort = (): void => turn.abort.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let stop: AgentStopReason = "end_turn";
    try {
      for await (const event of session.controller.send(
        text.text,
        turn.abort.signal,
        text.skill === undefined ? undefined : { skill: text.skill },
      )) {
        bindUids();
        if (event.type === "turn_end") {
          stop = event.reason;
        } else if (
          event.type !== "history_reset" &&
          event.type !== "user_message" &&
          event.type !== "unsupported"
        ) {
          for (const update of eventToUpdates(event, session.state)) {
            await notify(session.acpId, update);
          }
        }
        for (const waiter of [...turn.waiters]) {
          waiter();
        }
      }
    } catch (error) {
      throw new RequestError(-32603, untrustedText(errorText(error, "the turn failed")));
    } finally {
      signal.removeEventListener("abort", onAbort);
      turn.ended = true;
      for (const waiter of [...turn.waiters]) {
        waiter();
      }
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
      return agentInfo(deps.version);
    })
    .onRequest(methods.agent.session.new, ({ params }) => newSession(params))
    .onRequest(methods.agent.session.prompt, ({ params, signal }) => prompt(params, signal))
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      sessions.get(params.sessionId)?.turn?.abort.abort();
    });

  const connection = app.connect(ndJsonStream(deps.stdout, deps.stdin));
  await connection.closed;
  // F13: detach — the daemon keeps the sessions and the file.
  for (const dialed of await Promise.all([...runtimes.values()])) {
    if (dialed.kind === "built") {
      await dialed.runtime.release();
    }
  }
  return 0;
}
