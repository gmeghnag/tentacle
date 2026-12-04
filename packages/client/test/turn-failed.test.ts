/**
 * The turn failure the DAEMON stated, as its own throwable class
 * (docs/fix/mobile-turn-error.md).
 *
 * `turn_end{stopReason:"error", error:{code, message}}` is the one failure the
 * daemon can NAME. It has to be tellable apart from a cut link, a closed session
 * and a cancelled send-now — all of which also arrive as `RpcError`s — because a
 * phone / TUI shows a model error where a lost link has to keep saying so. The
 * discriminator is the CLASS, so these tests are about the class: the code and
 * the message travel unchanged (a `RpcError` consumer sees no difference), the
 * `name` is the new one, and a failure with no code still says `InternalError`.
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  Method,
  Notification,
  PROTOCOL_VERSION,
} from "@tentacle/protocol";
import { RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import type { SessionEvent } from "../src/mapping.ts";
import { RemoteClient } from "../src/remote-client.ts";

type TurnError = { readonly code?: number; readonly message: string };

/**
 * A raw daemon that acks `prompt`, then states the turn's failure on the stream
 * (the real daemon's order). Nothing else is served: the client under test only
 * opens a session, prompts and reads.
 */
function failingDaemon(turnError: TurnError) {
  const [daemonCh, clientCh] = createChannelPair();
  let seq = 0;
  let promptTurn = "";
  const notify = (update: unknown): void =>
    daemon.notify(Notification.SessionUpdate, {
      sessionId: "s1",
      seq: ++seq,
      mandatory: true,
      update,
    });
  const daemon: RpcPeer = new RpcPeer(daemonCh, {
    onRequest: async (method, params) => {
      if (method === Method.Initialize) {
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { tools: true, permissions: true },
        };
      }
      if (method === Method.Open) {
        return { sessionId: "s1", epoch: "e", created: true, resync: false };
      }
      if (method === Method.Prompt) {
        promptTurn = (params as { turnId: string }).turnId;
        setTimeout(() => {
          notify({ type: "turn_start", turnId: promptTurn, prompt: "go" });
          notify({
            type: "turn_end",
            turnId: promptTurn,
            stopReason: "error",
            error: turnError,
          });
        });
        return { turnId: promptTurn };
      }
      throw new RpcError(JsonRpcErrorCode.MethodNotFound, `unknown method: ${method}`);
    },
  });
  return { clientCh, daemon };
}

/** Drain the turn's stream into the error it threw (or "ended"). */
async function drained(iter: AsyncIterable<SessionEvent>): Promise<unknown> {
  try {
    for await (const _event of iter) {
      // every event before the throw is irrelevant here
    }
    return "ended";
  } catch (error) {
    return error;
  }
}

/** The `serve`-restart shape (`RESTART_TURN_END`, `persisted-session.ts:429`). */
const RESTART = {
  stopReason: "error",
  error: {
    code: DomainErrorCode.DaemonRestarted,
    message: "interrupted: the daemon restarted during this turn",
  },
} as const;

/**
 * A raw daemon that ACKS `prompt` with the turn's end and states nothing on the
 * stream: what a restart answers a re-sent prompt (`session/prompt {ended}`).
 */
function restartAckDaemon() {
  const [daemonCh, clientCh] = createChannelPair();
  const daemon: RpcPeer = new RpcPeer(daemonCh, {
    onRequest: async (method, params) => {
      if (method === Method.Initialize) {
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { tools: true, permissions: true },
        };
      }
      if (method === Method.Open) {
        return { sessionId: "s1", epoch: "e", created: true, resync: false };
      }
      if (method === Method.Prompt) {
        return { turnId: (params as { turnId: string }).turnId, ended: RESTART };
      }
      throw new RpcError(JsonRpcErrorCode.MethodNotFound, `unknown method: ${method}`);
    },
  });
  return { clientCh, daemon };
}

/** One turn against a daemon that states `turnError`, and what it threw. */
async function run(turnError: TurnError): Promise<{ thrown: unknown; client: RemoteClient }> {
  const d = failingDaemon(turnError);
  const client = new RemoteClient(d.clientCh, new PermissionBroker());
  await client.initialize();
  const session = client.newSession();
  const thrown = await drained(session.send("go"));
  return { thrown, client };
}

describe("a `turn_end` that states an error fails the turn with its own class", () => {
  test("the code and the message travel unchanged, under the new name", async () => {
    const reason = "model request failed with status 429: rate limited";
    const { thrown, client } = await run({ code: JsonRpcErrorCode.InternalError, message: reason });
    expect(thrown).toBeInstanceOf(Error);
    const error = thrown as RpcError;
    // The discriminator the phone reads (a name, not a sniffed message).
    expect(error.name).toBe("TurnFailedError");
    // Every existing consumer is an `RpcError` consumer: unchanged.
    expect(error).toBeInstanceOf(RpcError);
    expect(error.code).toBe(JsonRpcErrorCode.InternalError);
    expect(error.message).toBe(reason);
    // The message went through `laptopText` (identity here: the daemon named no
    // pod-safe text to swap back).
    expect(error.message).toBe(client.laptopText(reason));
    client.close();
  });

  test("the daemon's own code is kept when it names one", async () => {
    const { thrown, client } = await run({ code: -32011, message: "the model refused" });
    expect((thrown as RpcError).code).toBe(-32011);
    expect((thrown as RpcError).name).toBe("TurnFailedError");
    client.close();
  });

  test("a turn the DAEMON cut (a serve restart) is no model error: a plain RpcError", async () => {
    // docs/fix/mobile-turn-error.md review round 1, finding 1: `end()` stated
    // every `stopReason:"error"` as a model failure. A restart is the DAEMON
    // cutting the turn (`RESTART_TURN_END`, `persisted-session.ts:429`): a phone
    // must keep reading it as «the stream was lost», never «the model failed».
    const { thrown, client } = await run(RESTART.error);
    const error = thrown as RpcError;
    expect(error).toBeInstanceOf(RpcError);
    expect(error.name).toBe("RpcError");
    expect(error.code).toBe(DomainErrorCode.DaemonRestarted);
    expect(error.message).toBe(RESTART.error.message);
    client.close();
  });

  test("and the cached end a restart ACKS (no stream) is a plain RpcError too", async () => {
    // The real shape of a restart: the re-sent `prompt` is answered with the
    // turn's cached end instead of a stream (`finish` → `end`).
    const ack = restartAckDaemon();
    const client = new RemoteClient(ack.clientCh, new PermissionBroker());
    await client.initialize();
    const thrown = await drained(client.newSession().send("go"));
    const error = thrown as RpcError;
    expect(error).toBeInstanceOf(RpcError);
    expect(error.name).toBe("RpcError");
    expect(error.code).toBe(DomainErrorCode.DaemonRestarted);
    client.close();
  });

  test("an older daemon with no code still fails as an InternalError", async () => {
    const { thrown, client } = await run({ message: "the model endpoint answered 500" });
    expect((thrown as RpcError).code).toBe(JsonRpcErrorCode.InternalError);
    expect((thrown as RpcError).message).toBe("the model endpoint answered 500");
    client.close();
  });
});
