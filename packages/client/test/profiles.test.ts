/**
 * `/profile` on the client (docs/feat/model-providers-s4.md D4): only a
 * trusted daemon is asked (`daemonWakes`, as `models` — a pod session sends
 * NOTHING), a switch before the first message opens the session first, and an
 * older daemon's `MethodNotFound` says to update it.
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { JsonRpcErrorCode, Method, PROTOCOL_VERSION } from "@tentacle/protocol";
import { RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { RemoteClient } from "../src/remote-client.ts";

const LIST = {
  start: "work",
  active: "work",
  profiles: [{ name: "cheap", label: "cheap", model: "haiku", restart: ["hooks"] }],
};
const SWITCHED = { active: "cheap", model: "haiku-id", contextWindow: 200, restart: ["hooks"] };

function fakeDaemon(handlers: Record<string, () => unknown>) {
  const [daemonCh, clientCh] = createChannelPair();
  const sent: { method: string; params: unknown }[] = [];
  new RpcPeer(daemonCh, {
    onRequest: async (method: string, params: unknown) => {
      if (method === Method.Initialize) {
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { tools: true, permissions: true },
        };
      }
      sent.push({ method, params });
      if (method === Method.Open) {
        const { sessionId } = params as { sessionId?: string };
        return { sessionId: sessionId ?? "s1", epoch: "e", created: true, resync: false };
      }
      const handler = handlers[method];
      if (handler) {
        return handler();
      }
      throw new RpcError(JsonRpcErrorCode.MethodNotFound, method);
    },
  });
  return { sent, clientCh };
}

const HANDLERS = {
  [Method.Profiles]: () => LIST,
  [Method.SetProfile]: () => SWITCHED,
};

async function connect(handlers: Record<string, () => unknown> = HANDLERS, daemonWakes = true) {
  const daemon = fakeDaemon(handlers);
  const client = new RemoteClient(daemon.clientCh, new PermissionBroker(), undefined, {
    channelFactory: async () => {
      throw new Error("unused");
    },
    random: () => 0,
    ...(daemonWakes ? { daemonWakes: true } : {}),
  });
  await client.initialize();
  return { ...daemon, client };
}

const methods = (sent: readonly { method: string }[]) => sent.map((s) => s.method);

const message = async (request: Promise<unknown>): Promise<string> => {
  try {
    await request;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected a rejection");
};

describe("a daemon the client does not trust (a pod)", () => {
  test("rejects locally and sends nothing, not even an open", async () => {
    const { client, sent } = await connect(HANDLERS, false);
    const session = client.newSession();
    for (const request of [() => session.profiles(), () => session.setProfile("cheap")]) {
      expect(await message(request())).toBe("profiles can't be switched in a container session");
    }
    expect(methods(sent)).toEqual([]);
  });
});

describe("before the first message", () => {
  test("the list is a sessionless call: nothing is opened", async () => {
    const { client, sent } = await connect();
    expect(await client.newSession().profiles()).toEqual(LIST);
    expect(sent).toEqual([{ method: Method.Profiles, params: {} }]);
  });

  test("a switch opens the session first, then sets the profile on it", async () => {
    const { client, sent } = await connect();
    const session = client.newSession();
    expect(await session.setProfile("cheap")).toEqual(SWITCHED);
    expect(methods(sent)).toEqual([Method.Open, Method.SetProfile]);
    expect(sent[1]?.params).toEqual({ sessionId: session.sessionId, name: "cheap" });
  });
});

describe("an older daemon", () => {
  test("MethodNotFound → update it, on both methods", async () => {
    const { client } = await connect({});
    const session = client.newSession();
    expect(await message(session.profiles())).toBe(
      "this computer's tentacle predates profiles — update it",
    );
    expect(await message(session.setProfile(null))).toBe(
      "this computer's tentacle predates profiles — update it",
    );
  });
});
