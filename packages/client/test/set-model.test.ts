/**
 * `/model` on the client (docs/feat/model-switch.md T4): a trusted daemon is
 * asked (`daemonWakes`: the worker, `connect`); a container session is answered
 * by the laptop's own switch (`podModels`) and sends it no catalogue or
 * selection (docs/fix/model-switch-in-pod.md D4).
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { DomainErrorCode, JsonRpcErrorCode, Method, PROTOCOL_VERSION } from "@tentacle/protocol";
import { RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { type PodModelSwitches, RemoteClient } from "../src/remote-client.ts";

const CATALOGUE = {
  start: { model: "start-id", contextWindow: 1000 },
  entries: [{ name: "haiku", model: "haiku-id", contextWindow: 200 }],
  active: null,
};
const SWITCHED = { active: "haiku", model: "haiku-id", contextWindow: 200 };

/** A fake daemon: the handshake, `session/open`, and `handlers`; the rest is unknown. */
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
  [Method.Models]: () => CATALOGUE,
  [Method.SetModel]: () => SWITCHED,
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

describe("a daemon the client does not trust (a pod)", () => {
  test("without a laptop-side switch it answers in the TUI's generic words, sending nothing", async () => {
    const { client, sent } = await connect(HANDLERS, false);
    const session = client.newSession();
    for (const request of [() => session.setModel("haiku"), () => session.models()]) {
      expect(await message(request())).toBe("switching isn't available on this runtime");
    }
    expect(methods(sent)).toEqual([]);
  });
});

/**
 * A container session's switch, held on the laptop (docs/fix/model-switch-in-pod.md
 * D1): the injected `PodModelSwitches`, recorded.
 */
function podSwitches(overrides: Partial<PodModelSwitches> = {}) {
  const calls: string[] = [];
  const switches: PodModelSwitches & { readonly calls: string[] } = {
    calls,
    async catalogue() {
      calls.push("catalogue");
      return CATALOGUE as never;
    },
    async prepare(_sessionId, pick) {
      calls.push(`prepare:${String(pick)}`);
      return { model: "b-id", contextWindow: 200, settings: { contextWindow: 200 } };
    },
    commit(_sessionId, pick) {
      calls.push(`commit:${String(pick)}`);
      return SWITCHED as never;
    },
    provider() {
      return undefined;
    },
    async profiles() {
      throw new Error("unused");
    },
    async prepareProfile() {
      throw new Error("unused");
    },
    commitProfile() {
      throw new Error("unused");
    },
    ...overrides,
  };
  return switches;
}

const UPDATE_HANDLER = {
  ...HANDLERS,
  [Method.UpdateSettings]: () => ({ applied: true }),
};

describe("a pod session switches on the laptop", () => {
  test("the list is answered locally: nothing is sent to the pod", async () => {
    const pod = podSwitches();
    const { client, sent } = await connect(HANDLERS, false, { podModels: pod });
    expect(await client.newSession().models()).toEqual(CATALOGUE);
    expect(pod.calls).toEqual(["catalogue"]);
    expect(methods(sent)).toEqual([]);
  });

  test("a switch opens the session, tells the pod the window, then commits", async () => {
    const pod = podSwitches();
    const { client, sent } = await connect(UPDATE_HANDLER, false, { podModels: pod });
    const session = client.newSession();
    expect(await session.setModel("haiku")).toEqual(SWITCHED);
    expect(methods(sent)).toEqual([Method.Open, Method.UpdateSettings]);
    expect(sent[1]?.params).toMatchObject({
      sessionId: session.sessionId,
      settings: { contextWindow: 200 },
    });
    expect(pod.calls).toEqual(["prepare:haiku", "commit:haiku"]);
  });

  test("a pod refusal (turn running) commits nothing: the selection stays the start model", async () => {
    const pod = podSwitches();
    const { client } = await connect(
      {
        ...HANDLERS,
        [Method.UpdateSettings]: () => {
          throw new RpcError(DomainErrorCode.TurnInProgress, "a turn is already running");
        },
      },
      false,
      { podModels: pod },
    );
    let code: number | undefined;
    try {
      await client.newSession().setModel("haiku");
    } catch (error) {
      code = (error as RpcError).code;
    }
    expect(code).toBe(DomainErrorCode.TurnInProgress);
    expect(pod.calls).toEqual(["prepare:haiku"]);
  });

  test("a sync after a switch re-sends the committed window, not the run's start", async () => {
    // Mutation: applySettings sends `this.carried.settings` → the pod's window reverts to 1000.
    const pod = podSwitches();
    const { client, sent } = await connect(
      { ...HANDLERS, [Method.UpdateSettings]: () => ({ applied: true }) },
      false,
      { podModels: pod, sessionSettings: { contextWindow: 1000 } },
    );
    const session = client.newSession();
    await session.setModel("haiku");
    expect(await session.applySettings()).toMatchObject({ applied: true });
    const windows = sent
      .filter((frame) => frame.method === Method.UpdateSettings)
      .map(
        (frame) => (frame.params as { settings: { contextWindow: number } }).settings.contextWindow,
      );
    expect(windows).toEqual([200, 200]);
  });

  test("a refused update records no window the pod never took", async () => {
    // Mutation: record `sentSettings` before the call and never roll back → 200 (a false drift-free claim).
    const pod = podSwitches();
    const { client } = await connect(
      {
        ...HANDLERS,
        [Method.UpdateSettings]: () => {
          throw new RpcError(DomainErrorCode.TurnInProgress, "a turn is already running");
        },
      },
      false,
      { podModels: pod, sessionSettings: { contextWindow: 1000 } },
    );
    const session = client.newSession();
    expect(await message(session.setModel("haiku"))).toBe("a turn is already running");
    const id = session.sessionId;
    expect(id).not.toBeNull();
    expect(client.settingsSentTo(id as string)).toBeUndefined();
  });

  test("an update the pod did not apply records nothing either", async () => {
    // Mutation: only the rejection path rolls back → `applied: false` keeps the pick.
    const pod = podSwitches();
    const { client } = await connect(
      { ...HANDLERS, [Method.UpdateSettings]: () => ({ applied: false }) },
      false,
      { podModels: pod, sessionSettings: { contextWindow: 1000 } },
    );
    const session = client.newSession();
    expect(await message(session.setModel("haiku"))).toBe(
      "the container did not apply the new context window: the model was not switched",
    );
    const id = session.sessionId;
    expect(id).not.toBeNull();
    expect(client.settingsSentTo(id as string)).toBeUndefined();
  });

  test("a local refusal sends no update_settings and commits nothing", async () => {
    const pod = podSwitches({
      async prepare() {
        throw new Error('no models entry "nope" (known: haiku)');
      },
    });
    const { client, sent } = await connect(UPDATE_HANDLER, false, { podModels: pod });
    expect(await message(client.newSession().setModel("nope"))).toBe(
      'no models entry "nope" (known: haiku)',
    );
    expect(methods(sent)).toEqual([Method.Open]);
  });
});

describe("before the first message", () => {
  test("the list is a sessionless call: nothing is opened", async () => {
    const { client, sent } = await connect();
    expect(await client.newSession().models()).toEqual(CATALOGUE);
    expect(sent).toEqual([{ method: Method.Models, params: {} }]);
  });

  test("a switch opens the session first, then selects on it", async () => {
    const { client, sent } = await connect();
    const session = client.newSession();
    expect(await session.setModel("haiku")).toEqual(SWITCHED);
    expect(methods(sent)).toEqual([Method.Open, Method.SetModel]);
    const id = session.sessionId;
    expect(id).not.toBeNull();
    expect(sent[1]?.params).toEqual({ sessionId: id, name: "haiku" });
  });
});

describe("an open session", () => {
  test("lists with its id, and null goes on the wire as the start model", async () => {
    const { client, sent } = await connect();
    const session = client.newSession();
    await session.setModel("haiku");
    await session.models();
    await session.setModel(null);
    const id = session.sessionId;
    expect(sent.slice(2)).toEqual([
      { method: Method.Models, params: { sessionId: id } },
      { method: Method.SetModel, params: { sessionId: id, name: null } },
    ]);
  });

  test("a refusal keeps its code and words", async () => {
    const { client } = await connect({
      ...HANDLERS,
      [Method.SetModel]: () => {
        throw new RpcError(DomainErrorCode.TurnInProgress, "a turn is already running");
      },
    });
    let code: number | undefined;
    try {
      await client.newSession().setModel("haiku");
    } catch (error) {
      code = (error as RpcError).code;
    }
    expect(code).toBe(DomainErrorCode.TurnInProgress);
  });
});

describe("an older daemon", () => {
  test("MethodNotFound says to update it, for the list and the switch", async () => {
    const { client } = await connect({});
    const session = client.newSession();
    const wanted = "this daemon's tentacle predates /model switching — update it";
    expect(await message(session.models())).toBe(wanted);
    expect(await message(session.setModel("haiku"))).toBe(wanted);
    // Open now: the same words with a session id.
    expect(await message(session.models())).toBe(wanted);
  });

  test("an object pick refused by its schema says to update it (S2-OD3)", async () => {
    const { client } = await connect({
      ...HANDLERS,
      [Method.SetModel]: () => {
        throw new RpcError(
          JsonRpcErrorCode.InvalidParams,
          "name: Expected string, received object",
        );
      },
    });
    const session = client.newSession();
    expect(await message(session.setModel({ provider: "home", id: "qwen3:14b" }))).toBe(
      "this computer's tentacle predates picking a server model — update it",
    );
    // A string name keeps the daemon's own words.
    expect(await message(session.setModel("haiku"))).toBe("name: Expected string, received object");
  });
});

describe("a daemon with discovery (S2)", () => {
  test("wait goes on the wire only when asked", async () => {
    const { client, sent } = await connect();
    const session = client.newSession();
    await session.models({ wait: true });
    await session.models();
    expect(sent).toEqual([
      { method: Method.Models, params: { wait: true } },
      { method: Method.Models, params: {} },
    ]);
  });

  test("this daemon's refusal of an unlisted pair keeps its words", async () => {
    const words = '"x" is not a model "home" listed — ask /model again';
    const { client } = await connect({
      ...HANDLERS,
      [Method.SetModel]: () => {
        throw new RpcError(JsonRpcErrorCode.InvalidParams, words);
      },
    });
    expect(await message(client.newSession().setModel({ provider: "home", id: "x" }))).toBe(words);
  });
});
