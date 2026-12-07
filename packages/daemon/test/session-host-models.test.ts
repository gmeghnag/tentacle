/**
 * `session/models` and `session/set_model` with discovery
 * (docs/feat/model-providers-s2.md D3): a discovered pick is checked against
 * the daemon's OWN last answer inside one synchronous step, `groups` carry the
 * servers' models, and `wait` is the only place discovery is awaited.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import type { ModelCatalogue } from "@tentacle/config";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import { DomainErrorCode, JsonRpcErrorCode, PROTOCOL_VERSION } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection } from "../src/connection.ts";
import type { DiscoveryRow } from "../src/model-groups.ts";
import { type ModelSwitch, SessionHost } from "../src/session-host.ts";

const env: ExecutionEnvironment = {
  id: "noop",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

/** A new-shape config: one local provider with one alias, one cloud with none. */
const CATALOGUE = {
  start: { model: "qwen3:8b", contextWindow: 32768 },
  entries: [{ name: "qwen", model: "qwen3:8b", contextWindow: 32768 }],
  local: true,
  providers: [
    {
      provider: "home",
      local: true,
      aliases: [{ alias: "qwen", id: "qwen3:8b", contextWindow: 32768 }],
    },
    { provider: "anthropic", local: false, aliases: [] },
  ],
};

const FACTS = { "qwen3:14b": { contextWindow: 40000, images: false } };

function rig(
  options: {
    gateRefresh?: boolean;
    discovery?: boolean;
    catalogue?: ModelCatalogue;
    discovered?: DiscoveryRow[];
  } = {},
) {
  const requests: string[] = [];
  let release: () => void = () => {};
  let gate: Promise<void> | undefined;
  const provider = (id: string): ModelProvider => ({
    id,
    async *stream(_request: ChatRequest): AsyncIterable<StreamEvent> {
      requests.push(id);
      await gate;
      yield { type: "text", delta: "ok" };
      yield { type: "done" };
    },
  });
  const start = provider("start");
  const picked = provider("picked");
  const switches: ModelSwitch[] = [];
  const picks: string[] = [];
  /** What the daemon's own last answer said; `asking` until released. */
  let said: "asking" | "ok" = "asking";
  const snapshot = (): DiscoveryRow[] =>
    options.discovered ?? [
      {
        provider: "home",
        local: true,
        state: said,
        ids: said === "ok" ? ["qwen3:8b", "qwen3:14b"] : [],
        facts: FACTS,
      },
      {
        provider: "anthropic",
        local: false,
        state: "no-key",
        keyVariable: "ANTHROPIC_API_KEY",
        ids: [],
      },
    ];
  const held = Promise.withResolvers<void>();
  const discoveryGate = options.gateRefresh ? held.promise : Promise.resolve();
  let refreshes = 0;
  const host = new SessionHost({
    defaultCwd: "/tmp/session-host-models",
    models: () => options.catalogue ?? CATALOGUE,
    ...(options.discovery === false
      ? {}
      : {
          modelDiscovery: {
            snapshot,
            refresh: async () => {
              refreshes += 1;
              await discoveryGate;
              said = "ok";
            },
            has: (providerName: string, id: string) =>
              providerName === "home" && id === "qwen3:14b",
          },
        }),
    createAgent: () => {
      let selected: string | null = null;
      let target: { provider: string; id: string } | undefined;
      const modelSwitch: ModelSwitch = {
        current: () => selected,
        select: (pick) => {
          picks.push(JSON.stringify(pick));
          if (pick !== null && typeof pick !== "string" && pick.id !== "qwen3:14b") {
            throw new Error("the provider cannot serve that id");
          }
          selected = typeof pick === "string" ? pick : (pick?.id ?? null);
          target = typeof pick === "object" && pick !== null ? pick : undefined;
          return selected === null
            ? { model: "qwen3:8b", contextWindow: 32768 }
            : { model: `${selected}-id`, contextWindow: selected === "qwen3:14b" ? 40000 : 32768 };
        },
        currentTarget: () => target,
      };
      switches.push(modelSwitch);
      return {
        agent: new Agent({
          model: {
            get id() {
              return selected === null ? start.id : picked.id;
            },
            stream: (request) => (selected === null ? start : picked).stream(request),
          },
          tools: new ToolRegistry(),
          env,
        }),
        permissions: new PermissionBroker(),
        modelSwitch,
      };
    },
  });
  const [d, c] = createChannelPair();
  new Connection(d, host);
  let turnEnds = 0;
  const client = new RpcPeer(c, {
    onNotification: (_method, params) => {
      if ((params as { update?: { type?: string } }).update?.type === "turn_end") {
        turnEnds += 1;
      }
    },
    onRequest: async (method) => {
      throw new Error(`unexpected request ${method}`);
    },
  });
  const until = async (done: () => boolean): Promise<void> => {
    for (let i = 0; i < 500; i++) {
      if (done()) {
        return;
      }
      await new Promise((r) => setTimeout(r, 2));
    }
    throw new Error("timed out");
  };
  return {
    requests,
    switches,
    picks,
    host,
    release: () => held.resolve(),
    refreshesSoFar: () => refreshes,
    said: () => said,
    open: async () => {
      await client.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { streaming: true },
      });
      await client.request("session/open", { sessionId: "S", create: true });
    },
    request: (method: string, params: unknown) => client.request(method, params),
    turn: async (turnId: string) => {
      const before = turnEnds;
      await client.request("session/prompt", {
        sessionId: "S",
        turnId,
        content: [{ type: "text", text: "go" }],
      });
      await until(() => turnEnds > before);
    },
    hold: () => {
      const heldGate = Promise.withResolvers<void>();
      gate = heldGate.promise;
      release = heldGate.resolve;
    },
    until,
  };
}

const failure = async (request: Promise<unknown>) => {
  try {
    await request;
  } catch (error) {
    return error as { code?: number; message: string };
  }
  throw new Error("expected a refusal");
};

describe("session/set_model with discovery", () => {
  test("an alias and null still switch, and carry no activeTarget", async () => {
    const r = rig();
    await r.open();
    expect(await r.request("session/set_model", { sessionId: "S", name: "qwen" })).toEqual({
      active: "qwen",
      model: "qwen-id",
      contextWindow: 32768,
    });
    expect(await r.request("session/set_model", { sessionId: "S", name: null })).toEqual({
      active: null,
      model: "qwen3:8b",
      contextWindow: 32768,
    });
  });

  test("a pair the daemon itself listed switches, and is the active target", async () => {
    const r = rig();
    await r.open();
    expect(
      await r.request("session/set_model", {
        sessionId: "S",
        name: { provider: "home", id: "qwen3:14b" },
      }),
    ).toEqual({
      active: "qwen3:14b",
      model: "qwen3:14b-id",
      contextWindow: 40000,
      activeTarget: { provider: "home", id: "qwen3:14b" },
    });
    const listed = (await r.request("session/models", {
      sessionId: "S",
      wait: true,
    })) as {
      active?: string;
      activeTarget?: unknown;
      groups?: { provider: string; models: { id: string }[] }[];
    };
    expect(listed.active).toBe("qwen3:14b");
    expect(listed.activeTarget).toEqual({ provider: "home", id: "qwen3:14b" });
    expect(listed.groups?.[0]?.models.map((row) => row.id)).toEqual(["qwen3:8b", "qwen3:14b"]);
  });

  test("a pair the daemon did NOT list is InvalidParams, and nothing moves", async () => {
    const r = rig();
    await r.open();
    await r.request("session/set_model", { sessionId: "S", name: "qwen" });
    const error = await failure(
      r.request("session/set_model", { sessionId: "S", name: { provider: "home", id: "made-up" } }),
    );
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(error.message).toContain("made-up");
    expect(r.picks).toEqual(['"qwen"']);
    expect(r.switches.map((s) => s.current())).toEqual(["qwen"]);
  });

  test("a provider the daemon never discovered is refused too", async () => {
    const r = rig();
    await r.open();
    const error = await failure(
      r.request("session/set_model", {
        sessionId: "S",
        name: { provider: "elsewhere", id: "qwen3:14b" },
      }),
    );
    expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(r.switches.map((s) => s.current())).toEqual([null]);
  });

  test("a discovered pick is refused while a turn runs", async () => {
    const r = rig();
    await r.open();
    r.hold();
    await r.request("session/prompt", {
      sessionId: "S",
      turnId: "t1",
      content: [{ type: "text", text: "go" }],
    });
    await r.until(() => r.requests.length === 1);
    const error = await failure(
      r.request("session/set_model", {
        sessionId: "S",
        name: { provider: "home", id: "qwen3:14b" },
      }),
    );
    expect(error.code).toBe(DomainErrorCode.TurnInProgress);
    expect(r.picks).toEqual([]);
    r.release();
  });

  test("a pick needs no discovery: it lands while refresh() is still pending", async () => {
    const r = rig({ gateRefresh: true });
    await r.open();
    const result = await r.request("session/set_model", {
      sessionId: "S",
      name: { provider: "home", id: "qwen3:14b" },
    });
    expect(result).toMatchObject({ active: "qwen3:14b" });
    expect(r.said()).toBe("asking");
    r.release();
  });

  test("setModel is never an async function: one step from the idle check to the select", () => {
    expect(Object.prototype.toString.call(SessionHost.prototype.setModel)).toBe(
      "[object Function]",
    );
  });
});

describe("session/models with discovery", () => {
  test("without wait: answers at once from the cache, and refreshes behind", async () => {
    const r = rig({ gateRefresh: true });
    await r.open();
    const listed = (await r.request("session/models", { sessionId: "S" })) as {
      groups?: { provider: string; state: string; keyVariable?: string; models: unknown[] }[];
    };
    expect(r.refreshesSoFar()).toBe(1);
    expect(r.said()).toBe("asking");
    expect(listed.groups?.map((group) => [group.provider, group.state])).toEqual([
      ["home", "asking"],
      ["anthropic", "no-key"],
    ]);
    expect(listed.groups?.[1]?.keyVariable).toBe("ANTHROPIC_API_KEY");
    r.release();
    await r.until(() => r.said() === "ok");
  });

  test("with wait: the servers' answer is in the result", async () => {
    const r = rig({ gateRefresh: true });
    await r.open();
    const pending = r.request("session/models", { sessionId: "S", wait: true }) as Promise<{
      groups?: {
        provider: string;
        state: string;
        models: { id: string; contextWindow?: number; alias?: string; images?: boolean }[];
      }[];
    }>;
    await r.until(() => r.refreshesSoFar() === 1);
    r.release();
    const listed = await pending;
    expect(listed.groups?.[0]?.state).toBe("ok");
    expect(listed.groups?.[0]?.models).toEqual([
      { alias: "qwen", id: "qwen3:8b", contextWindow: 32768 },
      { id: "qwen3:14b", contextWindow: 40000, images: false },
    ]);
  });

  test("the start model's {provider,id} names the ONE row /model default is", async () => {
    const r = rig();
    await r.open();
    const listed = (await r.request("session/models", { sessionId: "S" })) as {
      startTarget?: { provider: string; id: string };
    };
    expect(listed.startTarget).toEqual({ provider: "home", id: "qwen3:8b" });
  });

  test("a provider-named start is marked on THAT server, not on one that also lists the id", async () => {
    const catalogue: ModelCatalogue = {
      start: { model: "qwen3:8b", contextWindow: 32768, provider: "work" },
      entries: [],
      providers: [
        {
          provider: "home",
          local: true,
          aliases: [{ alias: "h", id: "qwen3:8b", contextWindow: 1 }],
        },
        { provider: "work", local: true, aliases: [] },
      ],
    };
    const r = rig({
      catalogue,
      discovered: [
        { provider: "home", local: true, state: "ok", ids: ["qwen3:8b"] },
        { provider: "work", local: true, state: "ok", ids: ["qwen3:8b"] },
      ],
    });
    await r.open();
    const listed = (await r.request("session/models", { sessionId: "S" })) as {
      startTarget?: { provider: string; id: string };
    };
    expect(listed.startTarget).toEqual({ provider: "work", id: "qwen3:8b" });
  });

  test("a host with no discovery keeps today's answer: no groups", async () => {
    const r = rig({ discovery: false });
    await r.open();
    const listed = (await r.request("session/models", { sessionId: "S" })) as Record<
      string,
      unknown
    >;
    expect("groups" in listed).toBe(false);
    expect(Object.keys(listed).sort()).toEqual(["active", "entries", "start"]);
  });
});
