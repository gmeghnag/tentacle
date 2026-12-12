/**
 * The demo's computer (docs/feat/mobile-demo-mode.md Design 2, OD1): a
 * scripted `RpcPeer` SERVER on one end of an in-memory `createChannelPair()`,
 * so the app's ordinary `RemoteClient` stack drives it unchanged (AGENTS §7
 * "one session path": only a transport is added, never a second session path).
 *
 * It answers the methods the demo journey uses; every other method is
 * `MethodNotFound`, which the app already handles as an older daemon (§7
 * forward compat). A blocking `permission_request` is sent mandatory only to a
 * client that declared it, and when no attached client did, the ask is skipped
 * and the denied branch runs (F5) — never a hang.
 *
 * Nothing here can do I/O: no `fetch`, no `WebSocket`, no `expo-*`, no disk.
 * State lives in this object and dies with it (OD4). Time is injected.
 */
import {
  type ArtifactMeta,
  DomainErrorCode,
  type InitializeParams,
  JsonRpcErrorCode,
  Method,
  Notification,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
  type SessionListEntry,
  type SessionUpdate,
  UPDATE_CLASS,
  type WireChatMessage,
  clientSupportsUpdate,
} from "@tentacle/protocol";
import {
  type DuplexChannel,
  RpcError,
  RpcPeer,
  createChannelPair,
  encodeBase64,
} from "@tentacle/transport";
import {
  DEMO_EPOCH,
  DEMO_HISTORY,
  DEMO_PROJECT_CWD,
  DEMO_SESSION_ID,
  DEMO_SESSION_TITLE,
  type DemoStep,
  demoCancelled,
  demoChartBytes,
  demoChartMeta,
  demoReplyTurn,
  demoTourTurn,
} from "./demo-script.ts";

/** The peer's clock (tests drive it; the app passes the real timers). */
export interface DemoClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

export const SYSTEM_CLOCK: DemoClock = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export interface DemoWorldDeps {
  readonly clock?: DemoClock;
  /** sha-256 hex of the artifact bytes (`hash.ts` in the app). */
  readonly sha256: (bytes: Uint8Array) => string;
}

/** The demo computer: every `dial()` is a fresh in-memory channel to the SAME state. */
export interface DemoWorld {
  /** The `channelFactory` the demo link dials (and redials) with. */
  dial(): Promise<DuplexChannel>;
  /** Ends the demo: every channel closed, every timer cancelled, state dropped. */
  close(): void;
  /** Timers armed right now (T6: zero after `close`). */
  pendingTimers(): number;
}

interface PendingAsk {
  readonly requestId: string;
  readonly update: PermissionRequestUpdate;
  readonly allowed: readonly DemoStep[];
  readonly denied: readonly DemoStep[];
}

interface Turn {
  readonly turnId: string;
  queue: DemoStep[];
  timer: unknown;
  ask: PendingAsk | undefined;
  /** Runs once the queue drains (the ask, for the tour's lead). */
  onDrained: (() => void) | undefined;
}

interface DemoSession {
  readonly id: string;
  title: string;
  readonly createdAt: number;
  updatedAt: number;
  readonly messages: WireChatMessage[];
  /** Assistant text streamed since the last flush into `messages`. */
  pending: string;
  seq: number;
  turn: Turn | undefined;
  readonly ended: Map<string, "end_turn" | "cancelled">;
  toured: boolean;
  readonly artifacts: ArtifactMeta[];
}

interface Conn {
  readonly peer: RpcPeer;
  declared: readonly string[] | undefined;
  readonly attached: Set<string>;
}

const CHUNK = 256 * 1024;

const textOf = (blocks: readonly { type: string; text?: string }[] | undefined): string =>
  (blocks ?? [])
    .map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("");

/**
 * The history a reload shows, folded from the same updates the live stream
 * carried (so a re-attach after a redial shows what was seen live).
 */
function fold(session: DemoSession, update: SessionUpdate): void {
  const flush = (): void => {
    if (session.pending !== "") {
      session.messages.push({ role: "assistant", content: session.pending });
      session.pending = "";
    }
  };
  switch (update.type) {
    case "turn_start":
      session.messages.push({ role: "user", content: update.prompt });
      return;
    case "agent_message_chunk":
      session.pending += update.content.type === "text" ? update.content.text : "";
      return;
    case "tool_call":
      session.messages.push({
        role: "assistant",
        content: session.pending,
        toolCalls: [
          {
            id: update.toolCallId,
            name: update.title,
            arguments: JSON.stringify(update.rawInput ?? {}),
          },
        ],
      });
      session.pending = "";
      return;
    case "tool_call_update":
      if (update.status === "completed" || update.status === "failed") {
        session.messages.push({
          role: "tool",
          toolCallId: update.toolCallId,
          content: textOf(update.content),
          ...(update.status === "failed" ? { isError: true as const } : {}),
        });
      }
      if (update.artifact !== undefined) {
        session.artifacts.push(update.artifact);
      }
      return;
    case "turn_end":
      flush();
      return;
    default:
      return;
  }
}

export function createDemoWorld(deps: DemoWorldDeps): DemoWorld {
  const clock = deps.clock ?? SYSTEM_CLOCK;
  const chartBytes = demoChartBytes();
  const chartSha = deps.sha256(chartBytes);
  const bytesBySha = new Map<string, Uint8Array>([[chartSha, chartBytes]]);
  const conns = new Set<Conn>();
  const timers = new Set<unknown>();
  const sessions = new Map<string, DemoSession>();
  let closed = false;

  const newSession = (
    id: string,
    title: string,
    messages: readonly WireChatMessage[],
  ): DemoSession => {
    const now = clock.now();
    const session: DemoSession = {
      id,
      title,
      createdAt: now,
      updatedAt: now,
      messages: [...messages],
      pending: "",
      seq: 0,
      turn: undefined,
      ended: new Map(),
      toured: false,
      artifacts: [],
    };
    sessions.set(id, session);
    return session;
  };
  newSession(DEMO_SESSION_ID, DEMO_SESSION_TITLE, DEMO_HISTORY);

  const arm = (fn: () => void, ms: number): unknown => {
    const handle = clock.setTimeout(() => {
      timers.delete(handle);
      fn();
    }, ms);
    timers.add(handle);
    return handle;
  };

  const attachedTo = (session: DemoSession): Conn[] =>
    [...conns].filter((conn) => conn.attached.has(session.id));

  /** One update to every attached client, classed as a daemon classes it (§7 protocol). */
  const emit = (session: DemoSession, update: SessionUpdate, only?: Conn): void => {
    session.seq += 1;
    session.updatedAt = clock.now();
    fold(session, update);
    const klass = UPDATE_CLASS[update.type];
    for (const conn of only === undefined ? attachedTo(session) : [only]) {
      const mandatory =
        klass === "mandatory" ||
        (klass === "blocking" && clientSupportsUpdate(conn.declared, update.type));
      conn.peer.notify(Notification.SessionUpdate, {
        sessionId: session.id,
        seq: session.seq,
        ...(mandatory ? { mandatory: true } : {}),
        update,
      });
    }
  };

  const endTurn = (session: DemoSession, turn: Turn, reason: "end_turn" | "cancelled"): void => {
    session.ended.set(turn.turnId, reason);
    if (session.turn === turn) {
      session.turn = undefined;
    }
  };

  const pump = (session: DemoSession, turn: Turn): void => {
    if (closed || session.turn !== turn) {
      return;
    }
    const step = turn.queue.shift();
    if (step === undefined) {
      turn.timer = undefined;
      const next = turn.onDrained;
      turn.onDrained = undefined;
      next?.();
      return;
    }
    turn.timer = arm(() => {
      turn.timer = undefined;
      if (closed || session.turn !== turn) {
        return;
      }
      emit(session, step.update);
      if (step.update.type === "turn_end") {
        endTurn(session, turn, step.update.stopReason === "cancelled" ? "cancelled" : "end_turn");
        return;
      }
      pump(session, turn);
    }, step.delayMs);
  };

  const run = (
    session: DemoSession,
    turn: Turn,
    steps: readonly DemoStep[],
    onDrained?: () => void,
  ): void => {
    turn.queue = [...steps];
    turn.onDrained = onDrained;
    pump(session, turn);
  };

  /** Some attached client can answer a blocking ask (else the daemon's fallback: deny). */
  const askable = (session: DemoSession): boolean =>
    attachedTo(session).some((conn) => clientSupportsUpdate(conn.declared, "permission_request"));

  let askCounter = 0;
  const startTurn = (session: DemoSession, turnId: string, prompt: string): void => {
    const turn: Turn = {
      turnId,
      queue: [],
      timer: undefined,
      ask: undefined,
      onDrained: undefined,
    };
    session.turn = turn;
    if (session.toured) {
      run(session, turn, demoReplyTurn(turnId, prompt));
      return;
    }
    session.toured = true;
    const chart = demoChartMeta(chartSha, chartBytes.length, clock.now());
    const tour = demoTourTurn(turnId, prompt, chart);
    run(session, turn, tour.lead, () => {
      if (!askable(session)) {
        run(session, turn, tour.denied); // F5: nobody can answer → the daemon's fallback
        return;
      }
      askCounter += 1;
      const requestId = `demo-ask-${askCounter}`;
      const update = { ...tour.ask, requestId };
      turn.ask = { requestId, update, allowed: tour.allowed, denied: tour.denied };
      emit(session, update);
    });
  };

  const cancelTurn = (session: DemoSession, turnId: string | undefined): void => {
    const turn = session.turn;
    if (turn === undefined || (turnId !== undefined && turnId !== turn.turnId)) {
      return;
    }
    if (turn.timer !== undefined) {
      clock.clearTimeout(turn.timer);
      timers.delete(turn.timer);
      turn.timer = undefined;
    }
    if (turn.ask !== undefined) {
      emit(session, {
        type: "permission_resolved",
        requestId: turn.ask.requestId,
        outcome: { outcome: "cancelled" },
      });
      turn.ask = undefined;
    }
    emit(session, demoCancelled(turn.turnId));
    endTurn(session, turn, "cancelled");
  };

  const lookup = (conn: Conn, sessionId: unknown): DemoSession => {
    const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    if (session === undefined || !conn.attached.has(session.id)) {
      throw new RpcError(DomainErrorCode.UnknownSession, "unknown session");
    }
    return session;
  };

  const listEntry = (session: DemoSession): SessionListEntry => ({
    sessionId: session.id,
    title: session.title,
    cwd: DEMO_PROJECT_CWD,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    running: session.turn !== undefined,
    attached: 0,
    archived: false,
    asks: session.turn?.ask === undefined ? 0 : 1,
  });

  const handle = (conn: Conn, method: string, raw: unknown): unknown => {
    const params = (raw ?? {}) as Record<string, unknown>;
    switch (method) {
      case Method.Initialize: {
        const init = params as unknown as InitializeParams;
        conn.declared = init.clientCapabilities?.updates;
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { tools: true, permissions: true },
          agentInfo: { version: "demo", model: "demo (scripted)" },
        };
      }
      case Method.SessionList:
        return {
          sessions: [...sessions.values()]
            .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
            .map(listEntry),
        };
      case Method.Open: {
        const id = params.sessionId;
        if (typeof id !== "string") {
          throw new RpcError(JsonRpcErrorCode.InvalidParams, "sessionId");
        }
        let session = sessions.get(id);
        const created = session === undefined;
        if (session === undefined) {
          if (params.create !== true) {
            throw new RpcError(DomainErrorCode.UnknownSession, "unknown session");
          }
          session = newSession(id, "New session", []);
        }
        conn.attached.add(id);
        const open = session;
        // A pending ask is re-raised to a client that (re)attaches: its sheet must show it.
        const ask = open.turn?.ask;
        if (ask !== undefined) {
          queueMicrotask(() => {
            if (!closed && open.turn?.ask === ask) {
              emit(open, ask.update, conn);
            }
          });
        }
        return { sessionId: id, epoch: DEMO_EPOCH, created, resync: true };
      }
      case Method.Snapshot: {
        const session = lookup(conn, params.sessionId);
        return {
          messages:
            session.pending === ""
              ? session.messages
              : [...session.messages, { role: "assistant", content: session.pending }],
          since: { epoch: DEMO_EPOCH, seq: session.seq },
          title: { text: session.title, source: "user" },
          ...(session.turn === undefined ? {} : { turn: { turnId: session.turn.turnId } }),
        };
      }
      case Method.Prompt: {
        const session = lookup(conn, params.sessionId);
        const turnId = String(params.turnId ?? "");
        const ended = session.ended.get(turnId);
        if (ended !== undefined) {
          return { turnId, ended: { stopReason: ended } };
        }
        if (session.turn !== undefined) {
          if (session.turn.turnId === turnId) {
            return { turnId };
          }
          throw new RpcError(DomainErrorCode.TurnInProgress, "a turn is running");
        }
        const prompt = textOf(params.content as { type: string; text?: string }[] | undefined);
        startTurn(session, turnId, prompt === "" ? "(empty)" : prompt);
        return { turnId };
      }
      case Method.Enqueue:
        lookup(conn, params.sessionId); // a steer: the scripted turn does not read it
        return {};
      case Method.ResolvePermission: {
        const session = lookup(conn, params.sessionId);
        const turn = session.turn;
        const ask = turn?.ask;
        if (turn === undefined || ask === undefined || ask.requestId !== params.requestId) {
          throw new RpcError(
            DomainErrorCode.PermissionNotPending,
            "permission request not pending",
          );
        }
        const optionId = String(params.optionId ?? "");
        turn.ask = undefined;
        emit(session, {
          type: "permission_resolved",
          requestId: ask.requestId,
          outcome: { outcome: "selected", optionId },
        });
        run(session, turn, optionId.startsWith("allow") ? ask.allowed : ask.denied);
        return {};
      }
      case Method.Detach: {
        if (typeof params.sessionId === "string") {
          conn.attached.delete(params.sessionId);
        }
        return {};
      }
      case Method.ArtifactList: {
        const session = lookup(conn, params.sessionId);
        return { artifacts: [...session.artifacts] };
      }
      case Method.ArtifactRead: {
        lookup(conn, params.sessionId);
        const bytes = typeof params.sha256 === "string" ? bytesBySha.get(params.sha256) : undefined;
        const offset = typeof params.offset === "number" ? params.offset : -1;
        if (bytes === undefined || offset < 0 || offset >= bytes.length) {
          throw new RpcError(JsonRpcErrorCode.InvalidParams, "artifact unavailable");
        }
        return {
          data: encodeBase64(bytes.subarray(offset, offset + CHUNK)),
          size: bytes.length,
        };
      }
      default:
        throw new RpcError(JsonRpcErrorCode.MethodNotFound, `method not found: ${method}`);
    }
  };

  return {
    async dial(): Promise<DuplexChannel> {
      if (closed) {
        throw new Error("the demo has ended");
      }
      const [server, client] = createChannelPair();
      const conn: Conn = {
        peer: new RpcPeer(server, {
          onRequest: (method, params) => handle(conn, method, params),
          onNotification: (method, params) => {
            if (method === Notification.Cancel) {
              const p = (params ?? {}) as { sessionId?: unknown; turnId?: unknown };
              const session =
                typeof p.sessionId === "string" ? sessions.get(p.sessionId) : undefined;
              if (session !== undefined) {
                cancelTurn(session, typeof p.turnId === "string" ? p.turnId : undefined);
              }
            }
          },
          onClose: () => {
            conns.delete(conn);
          },
        }),
        declared: undefined,
        attached: new Set(),
      };
      conns.add(conn);
      return client;
    },
    close(): void {
      closed = true;
      for (const handle of timers) {
        clock.clearTimeout(handle);
      }
      timers.clear();
      for (const conn of [...conns]) {
        conn.peer.close();
      }
      conns.clear();
      sessions.clear();
    },
    pendingTimers: () => timers.size,
  };
}
