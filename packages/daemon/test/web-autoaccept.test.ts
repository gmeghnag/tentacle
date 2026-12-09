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
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
  type SessionUpdate,
} from "@tentacle/protocol";
import { ToolRegistry, createTaskTool } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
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
  opts: { tools?: (runs: string[]) => Tool[]; store?: SpyDaemonStore; answers?: boolean } = {},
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

/** A real `Connection` with `principal`, initialized and attached to session `S`. */
async function dial(host: SessionHost, principal: ConnectionPrincipal) {
  const [d, ch] = createChannelPair();
  new Connection(d, host, undefined, { principal });
  const requests: string[] = [];
  const peer = new RpcPeer(ch, {
    onNotification: () => {},
    onRequest: async (method) => {
      requests.push(method);
      throw new Error(`unexpected request ${method}`);
    },
  });
  await peer.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true },
    clientInfo: { name: "web", version: "1.0.0" },
  });
  await peer.request("session/open", { sessionId: "S" });
  return { peer, requests };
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
    hosted.prompt("T1", go, undefined, undefined, undefined, undefined, undefined, true);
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
    hosted.prompt("W1", go, undefined, undefined, undefined, undefined, undefined, undefined, true);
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
    hosted.prompt("W1", go, undefined, undefined, undefined, undefined, undefined, undefined, true);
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
    hosted.prompt("T1", go, undefined, undefined, undefined, undefined, undefined, undefined, true);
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
    hosted.prompt("T1", go, undefined, undefined, undefined, undefined, undefined, undefined, true);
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
