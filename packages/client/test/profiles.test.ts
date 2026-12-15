/**
 * `/profile` on the client (docs/feat/model-providers-s4.md D4): a trusted
 * daemon is asked (`daemonWakes`, as `models`); a container session is answered
 * by the laptop's own switch (`podModels`, docs/fix/model-switch-in-pod.md D5)
 * and sends it no list or selection. A switch before the first message opens
 * the session first, and an older daemon's `MethodNotFound` says to update it.
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { JsonRpcErrorCode, Method, PROTOCOL_VERSION } from "@tentacle/protocol";
import { RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { type PodModelSwitches, RemoteClient } from "../src/remote-client.ts";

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

async function connect(
  handlers: Record<string, () => unknown> = HANDLERS,
  daemonWakes = true,
  extra: Partial<ConstructorParameters<typeof RemoteClient>[3]> = {},
) {
  const daemon = fakeDaemon(handlers);
  const client = new RemoteClient(daemon.clientCh, new PermissionBroker(), undefined, {
    channelFactory: async () => {
      throw new Error("unused");
    },
    random: () => 0,
    ...(daemonWakes ? { daemonWakes: true } : {}),
    ...extra,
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

/** The laptop-held switch of a container session (`PodModelSwitches`), recorded. */
function podSwitches(overrides: Partial<PodModelSwitches> = {}) {
  const calls: string[] = [];
  const switches: PodModelSwitches & { readonly calls: string[] } = {
    calls,
    async catalogue() {
      throw new Error("unused");
    },
    async prepare() {
      throw new Error("unused");
    },
    commit() {
      throw new Error("unused");
    },
    provider() {
      return undefined;
    },
    async profiles() {
      calls.push("profiles");
      return LIST as never;
    },
    async prepareProfile(_sessionId, name) {
      calls.push(`prepareProfile:${String(name)}`);
      return {
        model: "haiku-id",
        contextWindow: 200,
        kept: ["hooks"],
        settings: { contextWindow: 200 },
      };
    },
    commitProfile(_sessionId, name) {
      calls.push(`commitProfile:${String(name)}`);
      return SWITCHED as never;
    },
    ...overrides,
  };
  return switches;
}

describe("a daemon the client does not trust (a pod)", () => {
  test("without a laptop-side switch it answers in the TUI's generic words, sending nothing", async () => {
    const { client, sent } = await connect(HANDLERS, false);
    const session = client.newSession();
    for (const request of [() => session.profiles(), () => session.setProfile("cheap")]) {
      expect(await message(request())).toBe("switching isn't available on this runtime");
    }
    expect(methods(sent)).toEqual([]);
  });
});

describe("a pod session switches its profile on the laptop", () => {
  test("the list is answered locally: nothing is sent to the pod", async () => {
    const pod = podSwitches();
    const { client, sent } = await connect(HANDLERS, false, { podModels: pod });
    expect(await client.newSession().profiles()).toEqual(LIST);
    expect(pod.calls).toEqual(["profiles"]);
    expect(methods(sent)).toEqual([]);
  });

  test("a switch opens the session, sends the profile's settings, then commits", async () => {
    const pod = podSwitches();
    const { client, sent } = await connect(
      { ...HANDLERS, [Method.UpdateSettings]: () => ({ applied: true }) },
      false,
      { podModels: pod },
    );
    const session = client.newSession();
    expect(await session.setProfile("cheap")).toEqual(SWITCHED);
    expect(methods(sent)).toEqual([Method.Open, Method.UpdateSettings]);
    expect(sent[1]?.params).toMatchObject({
      sessionId: session.sessionId,
      settings: { contextWindow: 200 },
    });
    expect(pod.calls).toEqual(["prepareProfile:cheap", "commitProfile:cheap"]);
  });

  test("a pod refusal commits nothing", async () => {
    const pod = podSwitches();
    const { client } = await connect(
      {
        ...HANDLERS,
        [Method.UpdateSettings]: () => {
          throw new RpcError(JsonRpcErrorCode.InternalError, "a turn is running");
        },
      },
      false,
      { podModels: pod },
    );
    expect(await message(client.newSession().setProfile("cheap"))).toBe("a turn is running");
    expect(pod.calls).toEqual(["prepareProfile:cheap"]);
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
