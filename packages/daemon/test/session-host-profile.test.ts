/**
 * `session/profiles` and `session/set_profile` on the daemon
 * (docs/feat/model-providers-s4.md D3): the list carries this session's active
 * profile; a switch is prepared async and applied in ONE synchronous stretch on
 * the session's own broker/jobs, with the build's tool/skill switches (S4-OD4).
 * Fake providers only.
 */
import { describe, expect, test } from "bun:test";
import { Agent, SessionGrants } from "@tentacle/agent";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  type JobController,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import {
  DomainErrorCode,
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
  type ProfilesResult,
  type SetProfileResult,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection } from "../src/connection.ts";
import {
  type AgentContext,
  type ModelSwitch,
  type ProfilesListing,
  SessionHost,
} from "../src/session-host.ts";

const env: ExecutionEnvironment = {
  id: "noop",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};
const INIT = { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { streaming: true } };
const tick = (ms = 2): Promise<void> => new Promise((r) => setTimeout(r, ms));

const LISTING: ProfilesListing = {
  start: "work",
  profiles: [
    { name: null, label: "default", model: "qwen", restart: ["hooks"] },
    { name: "work", label: "work", model: "sonnet", restart: [] },
    { name: "cheap", label: "cheap", model: "haiku", restart: [] },
  ],
};

interface Built {
  readonly context: AgentContext;
  readonly model: string;
  readonly permissions: PermissionBroker;
  readonly grants: SessionGrants;
  readonly jobs?: JobController;
}

function harness(
  options: {
    /** No `profiles` source (a pod host). */
    pod?: boolean;
    /** The n-th `prepare` (1-based) rejects. */
    prepareThrows?: number;
    /** Hold `prepare` until `releasePrepare()`. */
    deferPrepare?: boolean;
  } = {},
) {
  const built: Built[] = [];
  const prepared: (string | null)[] = [];
  const listed: boolean[] = [];
  /** A held provider stream keeps the turn's controller set. */
  const gate: { wait: Promise<void> | null } = { wait: null };
  let releasePrepare: () => void = () => {};
  let deferred: Promise<void> | undefined;
  if (options.deferPrepare) {
    const held = Promise.withResolvers<void>();
    deferred = held.promise;
    releasePrepare = held.resolve;
  }
  const modelSwitch = (name: string): ModelSwitch => {
    let selected: string | null = null;
    return {
      current: () => selected,
      select: (pick) => {
        if (pick !== null && typeof pick !== "string") {
          throw new Error("no discovered picks here");
        }
        selected = pick;
        return pick === null
          ? { model: `${name}-start`, contextWindow: 1000 }
          : { model: `${name}-${pick}`, contextWindow: 200 };
      },
    };
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/profiles",
    models: (profile) => ({
      start: { model: profile === undefined ? "work-start" : "cheap-start", contextWindow: 1000 },
      entries: [{ name: "haiku", model: "haiku-id", contextWindow: 200 }],
    }),
    ...(options.pod
      ? {}
      : {
          profiles: {
            list: async (wait: boolean) => {
              listed.push(wait);
              return LISTING;
            },
            prepare: async (name: string | null) => {
              prepared.push(name);
              if (options.prepareThrows === prepared.length) {
                throw new Error("the profile's key did not succeed at start — restart to use it");
              }
              if (deferred) {
                await deferred;
              }
            },
          },
        }),
    createAgent: (_cwd, context) => {
      const reuse = context.reuse;
      const model = context.profile?.name ?? "work";
      const permissions = reuse?.permissions ?? new PermissionBroker();
      const grants = reuse?.grants ?? new SessionGrants();
      const agent = new Agent({
        model: {
          id: model,
          stream: async function* (_request: ChatRequest): AsyncIterable<StreamEvent> {
            if (gate.wait) {
              await gate.wait;
            }
            yield { type: "text", delta: "ok" };
            yield { type: "done" };
          },
        },
        tools: new ToolRegistry(),
        env,
        grants,
      });
      // The build's own switches (a profile's `tools.enabled` / `skills`): only
      // `cheap` turns the shell group off.
      agent.setCapabilities({
        disabledMcp: [],
        disabledSkills: model === "cheap" ? ["builtin"] : [],
        disabledTools: model === "cheap" ? ["shell"] : [],
      });
      built.push({ context, model, permissions, grants, jobs: reuse?.jobs });
      return { agent, permissions, grants, modelSwitch: modelSwitch(model) };
    },
  });
  const [d, c] = createChannelPair();
  new Connection(d, host);
  const updates: KnownSessionUpdateParams[] = [];
  const client = new RpcPeer(c, {
    onNotification: (method, params) => {
      if (method === "session/update") {
        updates.push(params as KnownSessionUpdateParams);
      }
    },
  });
  return {
    built,
    prepared,
    listed,
    updates,
    client,
    releasePrepare: () => releasePrepare(),
    hold: () => {
      const held = Promise.withResolvers<void>();
      gate.wait = held.promise;
      return held;
    },
    open: async () => {
      await client.request("initialize", INIT);
      await client.request("session/open", { sessionId: "S", create: true });
    },
    profiles: (wait = false) =>
      client.request("session/profiles", { sessionId: "S", wait }) as Promise<ProfilesResult>,
    setProfile: (name: string | null) =>
      client.request("session/set_profile", { sessionId: "S", name }) as Promise<SetProfileResult>,
    prompt: (turnId: string) =>
      client.request("session/prompt", {
        sessionId: "S",
        turnId,
        content: [{ type: "text", text: "go" }],
      }),
    until: async (done: () => boolean) => {
      for (let i = 0; i < 500; i++) {
        if (done()) {
          return;
        }
        await tick();
      }
      throw new Error("timed out");
    },
    codeOf: (error: unknown) => (error instanceof RpcError ? error.code : error),
  };
}

const capsUpdates = (updates: KnownSessionUpdateParams[]) =>
  updates.filter((u) => u.update.type === "capabilities");

describe("session/profiles + set_profile (docs/feat/model-providers-s4.md D3)", () => {
  test("the list carries the run's start profile and this session's active one", async () => {
    const h = harness();
    await h.open();
    const result = await h.profiles();
    expect(result.start).toBe("work");
    expect(result.active).toBe("work");
    expect(result.profiles[0]?.label).toBe("default");
    expect(h.listed).toEqual([false]);
    expect((await h.profiles(true)).active).toBe("work");
    expect(h.listed).toEqual([false, true]);
  });

  test("a switch rebuilds on the SAME broker/jobs/grants and the next turn runs the new agent", async () => {
    const h = harness();
    await h.open();
    const result = await h.setProfile("cheap");
    expect(h.prepared).toEqual(["cheap"]);
    expect(h.built).toHaveLength(2);
    expect(h.built[1]?.context.profile).toEqual({ name: "cheap" });
    expect<PermissionBroker | undefined>(h.built[1]?.permissions).toBe(h.built[0]?.permissions);
    expect<SessionGrants | undefined>(h.built[1]?.grants).toBe(h.built[0]?.grants);
    expect(result).toEqual({
      active: "cheap",
      model: "cheap-start",
      contextWindow: 1000,
      restart: [],
    });
    expect((await h.profiles()).active).toBe("cheap");
  });

  test("the build's tool/skill switches replace the session's; an MCP switch stays", async () => {
    const h = harness();
    await h.open();
    const before = await h.client.request("session/set_capability", {
      sessionId: "S",
      kind: "mcp",
      name: "server-a",
      enabled: false,
    });
    expect(
      (before as { capabilities: { disabledMcp: string[] } }).capabilities.disabledMcp,
    ).toContain("server-a");
    const at = h.updates.length;
    await h.setProfile("cheap");
    const updates = capsUpdates(h.updates.slice(at));
    expect(updates).toHaveLength(1);
    const caps = (
      updates[0]?.update as {
        capabilities: { disabledTools: string[]; disabledMcp: string[]; disabledSkills: string[] };
      }
    ).capabilities;
    expect(caps.disabledTools).toEqual(["shell"]);
    expect(caps.disabledSkills).toEqual(["builtin"]);
    expect(caps.disabledMcp).toContain("server-a");
    // No session_settings update: a profile switch carries no settings report.
    expect(h.updates.slice(at).filter((u) => u.update.type === "session_settings")).toHaveLength(0);
  });

  test("switching to the active profile answers without a rebuild", async () => {
    const h = harness();
    await h.open();
    const result = await h.setProfile("work");
    expect(h.built).toHaveLength(1);
    expect(result.active).toBe("work");
    expect(result.restart).toEqual([]);
  });

  test("a turn running refuses the switch and leaves the agent as it was", async () => {
    const h = harness();
    await h.open();
    const held = h.hold();
    void h.prompt("t1");
    await h.until(() => h.built.length === 1);
    const error = await h.setProfile("cheap").catch((e: unknown) => e);
    expect(h.codeOf(error)).toBe(DomainErrorCode.TurnInProgress);
    expect(h.built).toHaveLength(1);
    held.resolve();
  });

  test("prepare throws: InvalidParams naming the cause, nothing changed", async () => {
    const h = harness({ prepareThrows: 1 });
    await h.open();
    const error = await h.setProfile("cheap").catch((e: unknown) => e);
    expect(h.codeOf(error)).toBe(-32602);
    expect((error as Error).message).toMatch(/restart to use it/);
    expect(h.built).toHaveLength(1);
    expect((await h.profiles()).active).toBe("work");
  });

  test("a turn started while prepare awaits is refused at the sync step", async () => {
    const h = harness({ deferPrepare: true });
    await h.open();
    const held = h.hold();
    const switched = h.setProfile("cheap");
    // Let prepare enter, then start a turn before it finishes.
    await h.until(() => h.prepared.length === 1);
    void h.prompt("t1");
    h.releasePrepare();
    const error = await switched.catch((e: unknown) => e);
    expect(h.codeOf(error)).toBe(DomainErrorCode.TurnInProgress);
    expect(h.built).toHaveLength(1);
    held.resolve();
  });

  test("a pod host (no profiles) refuses both methods", async () => {
    const h = harness({ pod: true });
    await h.open();
    const list = await h.profiles().catch((e: unknown) => e);
    const set = await h.setProfile("cheap").catch((e: unknown) => e);
    expect(h.codeOf(list)).toBe(-32600);
    expect(h.codeOf(set)).toBe(-32600);
    expect(h.built).toHaveLength(1);
  });

  test("a new session starts on the start profile; update_settings keeps a chosen one", async () => {
    const h = harness();
    await h.open();
    expect(h.built[0]?.context.profile).toBeUndefined();
    await h.setProfile("cheap");
    await h.client.request("session/update_settings", {
      sessionId: "S",
      id: "a1",
      settings: { maxIterations: 2 },
    });
    expect(h.built[2]?.context.profile).toEqual({ name: "cheap" });
    // Mutation: drop `profile` from updateSettings' ctx → undefined here (red).
    expect(h.built[2]?.context.settings).toEqual({ maxIterations: 2 });
  });
});
