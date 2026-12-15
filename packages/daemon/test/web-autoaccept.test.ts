/**
 * docs/feat/web-grant-core.md §5 (the MANDATORY red test): a turn a BROWSER
 * (a `web` principal) started or steered is never auto-answered by the daemon,
 * even on `serve` with auto-accept ON — its asks wait for a person's client
 * (the phone). Pattern: `serve-autoaccept-unattended.test.ts` (U1). Each test
 * names the mutation that turns it red (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import { Agent, Session, createSubagentRunner } from "@tentacle/agent";
import {
  AgentJobs,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type PermissionRequest,
  type StreamEvent,
  type Tool,
} from "@tentacle/core";
import {
  BLOCKING_UPDATE_TYPES,
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
  type SessionUpdate,
} from "@tentacle/protocol";
import { ToolRegistry, createTaskTool } from "@tentacle/tools";
import { DomainErrorCode, RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { type Attachment, HostedSession } from "../src/hosted-session.ts";
import type { DaemonSessionRecord } from "../src/persisted-session.ts";
import { SessionHost } from "../src/session-host.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

const tick = (ms = 1): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${String(cond)}`);
    await tick();
  }
}
async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) await tick();
}

const done: StreamEvent = { type: "done" };
const text = (delta: string): StreamEvent => ({ type: "text", delta });
const call = (id: string, name: string, args: unknown = {}): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name, arguments: JSON.stringify(args) },
});
const go = [{ type: "text" as const, text: "go" }];

class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(): AsyncIterable<StreamEvent> {
    for (const event of this.script[this.turn++] ?? [done]) yield event;
  }
}

const env = {} as ExecutionEnvironment;
const anyInput = z.object({}).passthrough();

function counted(name: string, runs: string[], permission: Tool["permission"] = "ask"): Tool {
  return {
    name,
    description: name,
    inputSchema: anyInput,
    permission,
    async execute() {
      runs.push(name);
      return { content: `${name} ok` };
    },
  };
}

/** A `serve`-shaped host (`answersAutoAccept`), optionally persisting. */
function rig(
  script: readonly (readonly StreamEvent[])[],
  opts: {
    tools?: (runs: string[]) => Tool[];
    store?: SpyDaemonStore;
    answers?: boolean;
    /** docs/feat/web-grant-auto-accept.md: the session's live read of a grant. */
    grants?: (grantId: string) => boolean;
  } = {},
) {
  const runs: string[] = [];
  const model = new Scripted(script);
  const persister = opts.store
    ? new SessionPersister({
        store: opts.store,
        cwd: "/tmp/web-autoaccept",
        model: "m",
        onError: () => {},
      })
    : undefined;
  const host = new SessionHost({
    defaultCwd: "/tmp/web-autoaccept",
    sharedAutoAccept: true,
    ...(opts.answers === false ? {} : { answersAutoAccept: true }),
    ...(opts.grants ? { webGrantAutoAccept: opts.grants } : {}),
    ...(persister ? { persister } : {}),
    createAgent: () => {
      const permissions = new PermissionBroker();
      const registry = new ToolRegistry();
      for (const tool of (opts.tools ?? ((r) => [counted("askme", r)]))(runs))
        registry.register(tool);
      const agent = new Agent({
        model,
        tools: registry,
        env,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  return { host, runs };
}

/** An in-process client (the phone): base update set, so it declares `permission_request`. */
function client() {
  const frames: KnownSessionUpdateParams[] = [];
  const attachment: Attachment = { send: (u) => frames.push(u) };
  const of = <T extends SessionUpdate["type"]>(type: T) =>
    frames
      .map((u) => u.update)
      .filter((u): u is Extract<SessionUpdate, { type: T }> => u.type === type);
  const pending = (): PermissionRequestUpdate[] => {
    const resolved = new Set(of("permission_resolved").map((u) => u.requestId));
    return of("permission_request").filter((u) => !resolved.has(u.requestId));
  };
  return {
    attachment,
    of,
    get asks() {
      return pending();
    },
  };
}

/**
 * A real `Connection` with `principal`, initialized and attached to session `S`.
 * `updates`: the update types it declares at `initialize` (absent = the base set).
 */
async function dial(host: SessionHost, principal: ConnectionPrincipal, updates?: string[]) {
  const [d, ch] = createChannelPair();
  new Connection(d, host, undefined, { principal });
  const requests: string[] = [];
  const frames: KnownSessionUpdateParams[] = [];
  const peer = new RpcPeer(ch, {
    onNotification: (method, params) => {
      if (method === "session/update") frames.push(params as KnownSessionUpdateParams);
    },
    onRequest: async (method) => {
      requests.push(method);
      throw new Error(`unexpected request ${method}`);
    },
  });
  await peer.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true, ...(updates ? { updates } : {}) },
    clientInfo: { name: "web", version: "1.0.0" },
  });
  await peer.request("session/open", { sessionId: "S" });
  return { peer, requests, frames, hangUp: () => ch.close() };
}

const WEB: ConnectionPrincipal = { kind: "web", grantId: "g1", sessionId: "S", scope: "chat" };
const PHONE: ConnectionPrincipal = { kind: "device", id: "phone1" };

const priv = (hosted: HostedSession) =>
  hosted as unknown as {
    autoAnswers(req: PermissionRequest, turnId: string | undefined): boolean;
    fireSchedule(job: unknown, table: readonly unknown[]): void;
    caps: Record<string, unknown>;
  };

describe("W1-W2: a browser's turn is never auto-answered", () => {
  test("W1 web prompt, auto-accept ON: the ask goes to the phone; the tool runs only after its answer", async () => {
    // Mutation: delete the `untrustedTurns` check in `autoAnswers` → the daemon
    // answers it, the tool runs before the phone says anything.
    const r = rig([
      [call("c1", "askme"), done],
      [text("end"), done],
    ]);
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.setAutoAccept(true, "phone");
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => phone.asks.length === 1);
    await settle();
    expect(r.runs).toEqual([]);
    expect(hosted.running).toBe(true);
    hosted.resolvePermission(phone.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
  });

  test("W2 the same prompt through a phone (device principal) is still auto-answered", async () => {
    // Guard (no regression): mutation — mark every turn untrusted → red.
    const r = rig([
      [call("c1", "askme"), done],
      [text("end"), done],
    ]);
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.setAutoAccept(true, "phone");
    const dev = await dial(r.host, PHONE);
    await dev.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
  });
});

describe("W3: a browser's steer into the phone's turn", () => {
  test("W3 the turn's next ask goes to the phone", async () => {
    // Mutation: drop the `taint` in `enqueue` (or pass no `untrusted` from
    // `Connection.enqueue`) → the next ask is auto-answered.
    const gate = Promise.withResolvers<void>();
    const r = rig(
      [
        [call("h1", "hold"), done],
        [call("c1", "askme"), done],
        [text("end"), done],
      ],
      {
        tools: (runs) => [
          counted("askme", runs),
          {
            name: "hold",
            description: "hold",
            inputSchema: anyInput,
            permission: "none",
            async execute() {
              await gate.promise;
              return { content: "held" };
            },
          },
        ],
      },
    );
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.setAutoAccept(true, "phone");
    hosted.prompt("T1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    await until(() => hosted.running);
    const web = await dial(r.host, WEB);
    await web.peer.request("session/enqueue", {
      sessionId: "S",
      id: "s1",
      turnId: "T1",
      text: "also do x",
    });
    gate.resolve();
    await until(() => phone.asks.length === 1);
    await settle();
    expect(r.runs).toEqual([]);
    hosted.resolvePermission(phone.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
  });
});

describe("W4: browser AUTO mode", () => {
  test("W4 does not answer a web turn's browser action (checked first)", async () => {
    // Mutation: move the `untrustedTurns` check after `browserAutoAnswers` → red.
    const r = rig([[text("hi"), done]]);
    const { hosted } = r.host.open({ sessionId: "S", create: true }, client().attachment);
    priv(hosted).caps = { ...priv(hosted).caps, browser: { actions: "auto" } };
    const req = {
      tool: "browser",
      level: "ask" as const,
      title: "click",
      input: {},
      kind: "browser_action" as const,
      browserAuto: true,
    } as PermissionRequest;
    hosted.prompt("P1", go);
    expect(priv(hosted).autoAnswers(req, "P1")).toBe(true); // control: AUTO mode answers a person's turn
    await until(() => !hosted.running);
    hosted.prompt("W1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    expect(priv(hosted).autoAnswers(req, "W1")).toBe(false);
  });
});

describe("W5: the wake chain", () => {
  const job = (id: string) => ({ id, spec: "every 1h", prompt: "tick", fires: 1 });

  test("W5 a wake after a web turn asks; after a later phone turn a wake is answered again", async () => {
    // Mutation: pass `undefined` instead of `this.untrustedChain` in
    // `fireSchedule` → the first wake is auto-answered.
    const r = rig([
      [text("web turn"), done],
      [call("c1", "askme"), done],
      [text("end"), done],
      [text("phone turn"), done],
      [call("c2", "askme"), done],
      [text("end"), done],
    ]);
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.setAutoAccept(true, "phone");
    hosted.prompt("W1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    await until(() => !hosted.running);
    priv(hosted).fireSchedule(job("j1"), []);
    await until(() => phone.asks.length === 1);
    await settle();
    expect(r.runs).toEqual([]);
    hosted.resolvePermission(phone.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
    // A person's turn clears the chain: the next wake is the computer's again.
    hosted.prompt("P1", go);
    await until(() => !hosted.running);
    priv(hosted).fireSchedule(job("j2"), []);
    await until(() => r.runs.length === 2);
    await until(() => !hosted.running);
    expect(phone.asks).toEqual([]);
  });
});

describe("W6: a background child of a web turn", () => {
  test("W6 its ask, after the turn ended, waits (the spawn turn's mark is never pruned)", async () => {
    // Mutation: drop marks at turn end (`untrustedTurns.delete` in the turn's
    // end) or remove the check → answered.
    const runs: string[] = [];
    const parent = new Scripted([
      [call("c1", "agent_task", { description: "map", prompt: "go", background: true }), done],
      [text("started"), done],
    ]);
    const child = new Scripted([
      [call("k1", "needs_ok"), done],
      [text("CHILD DONE"), done],
    ]);
    const permissions = new PermissionBroker();
    const requestPermission = permissions.request.bind(permissions);
    const agentJobs = new AgentJobs(2);
    const { run, types } = createSubagentRunner({
      model: child,
      env,
      tools: new ToolRegistry().register(counted("needs_ok", runs)),
      requestPermission,
    });
    const agent = new Agent({
      model: parent,
      tools: new ToolRegistry()
        .register(counted("needs_ok", runs))
        .register(createTaskTool(run, types, { background: agentJobs })),
      env,
      agentJobs,
      maxIterations: 8,
      requestPermission,
    });
    const hosted = new HostedSession(
      "s1",
      new Session(agent, "s1", {}),
      permissions,
      undefined,
      { answersAutoAccept: true },
      undefined,
      undefined,
      undefined,
      {},
      {},
      {},
      agentJobs,
    );
    const frames: KnownSessionUpdateParams[] = [];
    hosted.attach({ send: (u) => frames.push(u) });
    const asks = () => frames.filter((p) => p.update.type === "permission_request").length;
    const resolved = () => frames.filter((p) => p.update.type === "permission_resolved").length;
    hosted.setAutoAccept(true);
    hosted.prompt("T1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    await until(() => asks() === 1);
    await settle();
    expect(runs).toEqual([]);
    expect(resolved()).toBe(0);
  });
});

describe("W7: a reload of a suspended web turn", () => {
  // What landed, decoded through the REAL decoders (`durable` parses the
  // written files; `filesOf` is a fixture builder that knows no `untrusted`).
  const reread = (store: SpyDaemonStore, id: string): DaemonSessionRecord => {
    const record = store.durable.get(id);
    if (!record) throw new Error("nothing durable");
    return record;
  };

  test("W7 the v7 sidecar keeps the mark: the resumed turn re-asks and is NOT auto-answered", async () => {
    // Mutation: drop the constructor's seed from `restored.untrusted` → the
    // restarted daemon auto-answers the resumed web turn.
    const store = new SpyDaemonStore();
    const first = rig([[call("c1", "askme"), done]], { store, answers: false });
    const phone = client();
    const { hosted } = first.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.setAutoAccept(true, "phone");
    hosted.prompt("T1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    await until(() => phone.asks.length === 1);
    await hosted.persisted();
    const record = reread(store, hosted.id);
    expect(record.untrusted).toEqual({ turns: ["T1"], chain: true });
    expect(record.turn?.pending?.[0]).toMatchObject({ toolCallId: "c1", resumable: true });

    const second = rig([[text("all done"), done]], { store: new SpyDaemonStore() });
    const restored = second.host.restore(record);
    expect(restored.autoAccept).toBe(true);
    await settle(10);
    expect(restored.running).toBe(true);
    expect(second.runs).toEqual([]);
  });
});

/**
 * docs/feat/web-grant-auto-accept.md T1-T8: a browser grant may FOLLOW the
 * session's auto-accept (switched on per grant by the phone). The flag is read
 * LIVE at each ask, never cached on the turn; only a NON-EMPTY set of grants
 * that are ALL live and flagged is answerable, and a mark restored from disk
 * carries no grant (a restart is a person's turn). Each test names the mutation
 * that turns it red (AGENTS §9).
 */
describe("T1-T8: a browser grant's auto-accept flag", () => {
  const markOf = (u: PermissionRequestUpdate): unknown =>
    (u as { autoAnswer?: unknown }).autoAnswer;
  const WEB2: ConnectionPrincipal = {
    kind: "web",
    grantId: "g2",
    sessionId: "S",
    scope: "chat",
  };
  const baseAsk = { tool: "t", level: "ask" as const, title: "t", input: {} };
  const oneAsk = () => [
    [call("c1", "askme"), done],
    [text("end"), done],
  ];

  test("T1 the flag is OFF (the grant was minted without it): the ask still reaches the phone", async () => {
    // Mutation: answer any marked turn (drop the every/flag loop) → red (the
    // tool runs before the phone says anything).
    const flags = new Set<string>();
    const r = rig(oneAsk(), { grants: (id) => flags.has(id) });
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.setAutoAccept(true, "phone");
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => phone.asks.length === 1);
    await settle();
    expect(r.runs).toEqual([]);
    expect(hosted.running).toBe(true);
    expect(phone.of("permission_request").map(markOf)).toEqual([undefined]);
    hosted.resolvePermission(phone.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
  });

  test("T2 flag ON + session auto-accept ON: the ask is answered as the computer, no phone attached", async () => {
    // Mutation: never consult the lookup (return undefined for any marked turn)
    // → red (the turn hangs, the tool never runs).
    const flags = new Set(["g1"]);
    const r = rig(oneAsk(), { grants: (id) => flags.has(id) });
    const watcher = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, watcher.attachment);
    hosted.setAutoAccept(true, "phone");
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
    // Shown MARKED and resolved in the same tick (ask-flash), never left pending.
    const asked = watcher.of("permission_request");
    expect(asked.length).toBe(1);
    expect(asked.map(markOf)).toEqual(["autoAccept"]);
    expect(watcher.of("permission_resolved")).toHaveLength(1);
    expect(watcher.asks).toEqual([]);
  });

  test("T2b flag ON but the session's auto-accept OFF: it waits (the flag is permission, not an auto-accept)", async () => {
    // Mutation: `return "autoAccept"` for a flagged turn instead of falling
    // through to the laptop rules → red.
    const flags = new Set(["g1"]);
    const r = rig(oneAsk(), { grants: (id) => flags.has(id) });
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => phone.asks.length === 1);
    await settle();
    expect(r.runs).toEqual([]);
    expect(hosted.running).toBe(true);
    hosted.resolvePermission(phone.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
  });

  test("T5 a restart has no grant: the resumed web turn re-asks and is NOT auto-answered", async () => {
    // Mutation: drop the empty-set guard in `autoRule` → red (the lookup below
    // says true, so only the empty set keeps the resumed turn human).
    const store = new SpyDaemonStore();
    const first = rig([[call("c1", "askme"), done]], {
      store,
      grants: () => false,
    });
    const phone = client();
    const { hosted } = first.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.setAutoAccept(true, "phone");
    hosted.prompt("T1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    await until(() => phone.asks.length === 1);
    await hosted.persisted();
    const record = store.durable.get(hosted.id);
    if (!record) throw new Error("nothing durable");
    expect(record.untrusted).toEqual({ turns: ["T1"], chain: true });

    // The worst case for the guard: the restarted daemon's lookup says ON.
    const second = rig([[text("all done"), done]], {
      store: new SpyDaemonStore(),
      grants: () => true,
    });
    const restored = second.host.restore(record);
    await settle(10);
    expect(restored.running).toBe(true);
    expect(second.runs).toEqual([]);
  });

  test("T5b a live flagged grant STEERING the resumed turn does not revive it", async () => {
    // Mutation: seed a restored mark with an empty set (the shape before fix
    // round 1) instead of the never-live sentinel → red (the steer adds `g2`
    // to that same set, and the lookup below says every grant is ON).
    const store = new SpyDaemonStore();
    const first = rig([[call("c1", "askme"), done]], { store, grants: () => false });
    const phone = client();
    const { hosted } = first.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.setAutoAccept(true, "phone");
    hosted.prompt("T1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    await until(() => phone.asks.length === 1);
    await hosted.persisted();
    const record = store.durable.get(hosted.id);
    if (!record) throw new Error("nothing durable");
    expect(record.untrusted).toEqual({ turns: ["T1"], chain: true });

    // The restarted daemon's lookup says EVERY grant is live and flagged.
    const second = rig([[call("c1", "askme"), done]], {
      store: new SpyDaemonStore(),
      grants: () => true,
    });
    const restored = second.host.restore(record);
    await settle(10);
    expect(restored.running).toBe(true);
    const web2 = await dial(second.host, WEB2);
    await web2.peer.request("session/enqueue", {
      sessionId: "S",
      id: "s1",
      turnId: "T1",
      text: "also do x",
    });
    await settle(10);
    // The exact property: the steer joined the mark, it is still a person's.
    expect(priv(restored).autoAnswers(baseAsk, "T1")).toBe(false);
    await settle(10);
    expect(second.runs).toEqual([]);
    expect(restored.running).toBe(true);
  });

  test("T5c a carried chain stays tainted after a live flagged browser turn", async () => {
    // Mutation: seed a restored `chain` without the sentinel in `chainGrants`
    // → red (a later wake is marked with `g2` alone and is auto-answered).
    const store = new SpyDaemonStore();
    const first = rig(
      [
        [call("c1", "askme"), done],
        [text("end"), done],
      ],
      {
        store,
        grants: () => false,
      },
    );
    const phone = client();
    const { hosted } = first.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.setAutoAccept(true, "phone");
    hosted.prompt("T1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    await until(() => phone.asks.length === 1);
    hosted.resolvePermission(phone.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    await hosted.persisted();
    const record = store.durable.get(hosted.id);
    if (!record) throw new Error("nothing durable");
    // The turn ended, the chain it tainted is what the sidecar keeps.
    expect(record.untrusted).toEqual({ turns: [], chain: true });

    const second = rig(
      [
        [text("hi"), done],
        [call("c1", "askme"), done],
        [text("end"), done],
      ],
      { store: new SpyDaemonStore(), grants: () => true },
    );
    const restored = second.host.restore(record);
    await settle(10);
    expect(restored.running).toBe(false);
    const web2 = await dial(second.host, WEB2);
    await web2.peer.request("session/prompt", { sessionId: "S", turnId: "t2", content: go });
    await until(() => !restored.running);
    // A wake after that browser's turn inherits the chain — and the sentinel.
    priv(restored).fireSchedule({ id: "j1", spec: "every 1h", prompt: "tick", fires: 1 }, []);
    await settle(30);
    expect(second.runs).toEqual([]);
    expect(restored.running).toBe(true);
  });

  test("T6 switching OFF mid-turn: the first ask is answered, the next one of the SAME turn waits", async () => {
    // Mutation: cache the flag on the turn (read once in `markOrigin`) → red
    // (the second ask is answered too).
    const flags = new Set(["g1"]);
    const r = rig([[call("c1", "askme"), call("c2", "askme"), done]], {
      grants: (id) => flags.has(id),
      tools: (runs) => [
        {
          name: "askme",
          description: "askme",
          inputSchema: anyInput,
          permission: "ask",
          async execute() {
            runs.push("askme");
            // The phone switches the grant OFF while the turn runs.
            flags.delete("g1");
            return { content: "ok" };
          },
        },
      ],
    });
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.setAutoAccept(true, "phone");
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => phone.asks.length === 1);
    await settle();
    expect(r.runs).toEqual(["askme"]);
    expect(hosted.running).toBe(true);
    expect(phone.of("permission_request").map(markOf)).toEqual(["autoAccept", undefined]);
    hosted.resolvePermission(phone.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme", "askme"]);
  });

  test("T7 human-only kinds stay human with the flag ON", async () => {
    // Guard: mutation — answer a flagged turn before `autoApproves` → red.
    const r = rig([[text("hi"), done]], { grants: () => true });
    const { hosted } = r.host.open({ sessionId: "S", create: true }, client().attachment);
    hosted.setAutoAccept(true, "phone");
    hosted.prompt("W1", go, undefined, undefined, undefined, undefined, undefined, undefined, [
      "g1",
    ]);
    await until(() => !hosted.running);
    const auto = (req: PermissionRequest) => priv(hosted).autoAnswers(req, "W1");
    expect(auto(baseAsk)).toBe(true);
    expect(auto({ ...baseAsk, kind: "hooks_trust" })).toBe(false);
    expect(auto({ ...baseAsk, kind: "desktop_action" })).toBe(false);
    expect(auto({ ...baseAsk, kind: "workflow_approve" })).toBe(false);
    expect(auto({ ...baseAsk, kind: "session_hop" })).toBe(false);
  });

  test("T8 a flagged browser's turn steered by an UNFLAGGED one: its next ask waits", async () => {
    // Mutation: taint with the LAST grant only (or a boolean) → red.
    const flags = new Set(["g1"]);
    const gate = Promise.withResolvers<void>();
    const r = rig(
      [
        [call("h1", "hold"), done],
        [call("c1", "askme"), done],
        [text("end"), done],
      ],
      {
        grants: (id) => flags.has(id),
        tools: (runs) => [
          counted("askme", runs),
          {
            name: "hold",
            description: "hold",
            inputSchema: anyInput,
            permission: "none",
            async execute() {
              await gate.promise;
              return { content: "held" };
            },
          },
        ],
      },
    );
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.setAutoAccept(true, "phone");
    const web1 = await dial(r.host, WEB);
    void web1.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => hosted.running);
    const web2 = await dial(r.host, WEB2);
    await web2.peer.request("session/enqueue", {
      sessionId: "S",
      id: "s1",
      turnId: "t1",
      text: "also do x",
    });
    gate.resolve();
    await until(() => phone.asks.length === 1);
    await settle();
    expect(r.runs).toEqual([]);
    hosted.resolvePermission(phone.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
  });
});

/**
 * docs/fix/web-asks-wait-phone.md: a browser is a display-only attachment — it
 * never counts as a client for the "no client can answer" fallback, so its
 * asks WAIT for the phone (eval D1) instead of being refused at raise.
 */
describe("A: a browser attachment does not refuse an ask the phone can answer", () => {
  const refusals = (hosted: HostedSession): string[] =>
    JSON.stringify((hosted as unknown as { session: Session }).session.messages).match(
      /client does not support [a-z_]+/g,
    ) ?? [];
  const NON_BLOCKING: string[] = KNOWN_UPDATE_TYPES.filter((t) => !BLOCKING_UPDATE_TYPES.has(t));
  const askScript = () => [
    [call("c1", "askme"), done],
    [text("end"), done],
  ];
  const seen = (frames: KnownSessionUpdateParams[], type: SessionUpdate["type"]) =>
    frames.some((f) => f.update.type === type);

  test("A1 web only attached: the ask waits; a phone attaching later answers it, the tool runs", async () => {
    // Mutation: drop the `displayOnly` skip in `blockingUnsupported` → refused at raise.
    const r = rig(askScript());
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.detach(phone.attachment);
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => seen(web.frames, "permission_request") || !hosted.running);
    expect(refusals(hosted)).toEqual([]);
    await settle();
    expect(refusals(hosted)).toEqual([]);
    expect(hosted.running).toBe(true);
    expect(r.runs).toEqual([]);
    const phone2 = client();
    r.host.open({ sessionId: "S" }, phone2.attachment);
    await until(() => phone2.asks.length > 0);
    await settle();
    expect(phone2.asks).toHaveLength(1);
    hosted.resolvePermission(phone2.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
  });

  test("A2 the phone detaches mid-ask with the browser still attached: the ask is not settled", async () => {
    // Mutation: as A1 — `recheckAsks` on the detach then refuses the ask.
    const r = rig(askScript());
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => phone.asks.length === 1);
    hosted.detach(phone.attachment);
    await settle();
    expect(seen(web.frames, "permission_resolved")).toBe(false);
    expect(refusals(hosted)).toEqual([]);
    expect(hosted.running).toBe(true);
    const phone2 = client();
    r.host.open({ sessionId: "S" }, phone2.attachment);
    await until(() => phone2.asks.length === 1);
    hosted.resolvePermission(phone2.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
  });

  test("A3 browser + an older client that cannot show the ask: refused with the forward-compat reason", async () => {
    // Guard. Mutation: "count only attachments that declared a blocking kind"
    // → the older client no longer counts, the ask waits → red.
    const r = rig(askScript());
    const older: Attachment = { send: () => {}, updates: NON_BLOCKING };
    const { hosted } = r.host.open({ sessionId: "S", create: true }, older);
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => !hosted.running);
    expect(refusals(hosted)).toEqual(["client does not support permission_request"]);
    expect(r.runs).toEqual([]);
  });

  test("A4 the browser is shown the ask as display and cannot answer it", async () => {
    // Guard: the frame carries no `mandatory`; `resolve_permission` is not in
    // the web allowlist → Unauthorized, the ask stays pending for the phone.
    const r = rig(askScript());
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => seen(web.frames, "permission_request") && phone.asks.length === 1);
    const frame = web.frames.find((f) => f.update.type === "permission_request");
    expect(frame?.mandatory).toBeUndefined();
    await expect(
      web.peer.request("session/resolve_permission", {
        sessionId: "S",
        requestId: phone.asks[0]?.requestId ?? "",
        optionId: "allow_once",
      }),
    ).rejects.toMatchObject({ code: DomainErrorCode.Unauthorized });
    await settle();
    expect(hosted.running).toBe(true);
    expect(phone.asks).toHaveLength(1);
    expect(r.runs).toEqual([]);
  });

  test("A5 a DEVICE principal that cannot show the ask still counts: refused", async () => {
    // Guard: the flag comes from the web principal only. Mutation: set
    // `displayOnly` for every principal → the ask waits → red.
    const r = rig(askScript());
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.detach(phone.attachment);
    const dev = await dial(r.host, PHONE, NON_BLOCKING);
    await dev.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => !hosted.running);
    expect(refusals(hosted)).toEqual(["client does not support permission_request"]);
    expect(r.runs).toEqual([]);
  });

  test("A6 the browser cancels the waiting turn: the ask settles, the tool never runs", async () => {
    const r = rig(askScript());
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.detach(phone.attachment);
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => seen(web.frames, "permission_request") || !hosted.running);
    expect(refusals(hosted)).toEqual([]);
    await settle();
    expect(hosted.running).toBe(true);
    web.peer.notify("session/cancel", { sessionId: "S", turnId: "t1" });
    await until(() => !hosted.running);
    expect(seen(web.frames, "permission_resolved")).toBe(true);
    expect(r.runs).toEqual([]);
  });

  test("A7 the browser hangs up while the ask waits: it still waits for the phone", async () => {
    const r = rig(askScript());
    const phone = client();
    const { hosted } = r.host.open({ sessionId: "S", create: true }, phone.attachment);
    hosted.detach(phone.attachment);
    const web = await dial(r.host, WEB);
    await web.peer.request("session/prompt", { sessionId: "S", turnId: "t1", content: go });
    await until(() => seen(web.frames, "permission_request") || !hosted.running);
    expect(refusals(hosted)).toEqual([]);
    web.hangUp();
    await settle();
    expect(refusals(hosted)).toEqual([]);
    expect(hosted.running).toBe(true);
    const phone2 = client();
    r.host.open({ sessionId: "S" }, phone2.attachment);
    await until(() => phone2.asks.length === 1);
    hosted.resolvePermission(phone2.asks[0]?.requestId ?? "", "allow_once");
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
  });
});
