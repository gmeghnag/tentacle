/**
 * docs/feat/decision-guard.md S4 (D8): a `serve` session in `guarded` puts each
 * ask it would answer itself to ITS OWN guard BEFORE the ask is shown. An allow
 * is answered as the guard (marked `autoAnswer: "guard"`); a block is the
 * person's ordinary ask, carrying `guard{blocked, reason}`. D2 and OD5 are read
 * after the await, a cancel during it shows nothing, and the verdict is in the
 * session's log. Each test names the mutation that turns it red (AGENTS §9).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type DecisionAnswer,
  type DecisionClient,
  type DecisionQuestion,
  type ExecutionEnvironment,
  type Guard,
  type GuardResult,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
  type Tool,
  createGuard,
  guardReason,
} from "@tentacle/core";
import {
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  type LogResult,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
  type SessionUpdate,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { Connection } from "../src/connection.ts";
import type { Attachment, HostedSession } from "../src/hosted-session.ts";
import { SessionHost } from "../src/session-host.ts";

const tick = (ms = 1): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000): Promise<void> {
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
const call = (id: string, name: string, args: unknown = {}): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name, arguments: JSON.stringify(args) },
});
const go = (text = "please run it") => [{ type: "text" as const, text }];

class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(): AsyncIterable<StreamEvent> {
    for (const event of this.script[this.turn++] ?? [done]) yield event;
  }
}

const env = {} as ExecutionEnvironment;
function counted(name: string, runs: string[]): Tool {
  return {
    name,
    description: name,
    inputSchema: z.object({}).passthrough(),
    permission: "ask",
    async execute() {
      runs.push(name);
      return { content: `${name} ok` };
    },
  };
}

const ENDPOINT = "0123456789ab";
const ALLOW: GuardResult = {
  verdict: "allow",
  cause: "model",
  reason: "",
  pAllow: 0.97,
  latencyMs: 12,
  endpoint: ENDPOINT,
};
const BLOCK: GuardResult = {
  verdict: "block",
  cause: "timeout",
  reason: guardReason("timeout"),
  latencyMs: 2000,
  endpoint: ENDPOINT,
};

/** A guard whose answers the test releases, one at a time, in order. */
function heldGuard() {
  const questions: DecisionQuestion[] = [];
  const waiting: ((r: GuardResult) => void)[] = [];
  const guard: Guard = {
    endpoint: ENDPOINT,
    check: (q) => {
      questions.push(q);
      return new Promise((resolve) => waiting.push(resolve));
    },
  };
  return {
    guard,
    questions,
    get held() {
      return waiting.length;
    },
    release(result: GuardResult) {
      waiting.shift()?.(result);
    },
  };
}

interface Rig {
  host: SessionHost;
  runs: string[];
}

function rig(
  script: () => readonly (readonly StreamEvent[])[],
  guard: () => Guard | undefined,
  extra: { webGrantAutoAccept?: (grantId: string) => boolean } = {},
): Rig {
  const runs: string[] = [];
  const host = new SessionHost({
    defaultCwd: "/tmp/serve-guard",
    sharedAutoAccept: true,
    answersAutoAccept: true,
    guard,
    ...extra,
    createAgent: () => {
      const permissions = new PermissionBroker();
      const registry = new ToolRegistry();
      registry.register(counted("askme", runs));
      const agent = new Agent({
        model: new Scripted(script()),
        tools: registry,
        env,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  return { host, runs };
}

function client(updates?: readonly string[]) {
  const frames: KnownSessionUpdateParams[] = [];
  const attachment: Attachment = { send: (u) => frames.push(u), ...(updates ? { updates } : {}) };
  const of = <T extends SessionUpdate["type"]>(type: T) =>
    frames
      .map((u) => u.update)
      .filter((u): u is Extract<SessionUpdate, { type: T }> => u.type === type);
  return {
    attachment,
    of,
    get asks(): PermissionRequestUpdate[] {
      const resolved = new Set(of("permission_resolved").map((u) => u.requestId));
      return of("permission_request").filter((u) => !resolved.has(u.requestId));
    },
  };
}

const oneAsk = () => [[call("c1", "askme"), done]] as const;
const guardEntries = (hosted: HostedSession) =>
  (hosted.logRead() as LogResult).entries.filter((e) => e.type === "guard");

describe("decision-guard S4: a `serve` guards before the emit", () => {
  test("an allow: the ask is shown once, marked `guard`, answered; the tool runs; the verdict is logged", async () => {
    // Mutation: skip `guardBeforeEmit` (show at once) → the ask is shown to the
    // person unmarked and waits (red).
    const g = heldGuard();
    const r = rig(oneAsk, () => g.guard);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setAutoAccept("guarded", "phone");
    hosted.prompt("T1", go(), undefined, undefined, undefined, undefined, undefined, true);
    await until(() => g.held === 1);
    await settle();
    // Nothing is shown while the guard decides.
    expect(c.of("permission_request")).toEqual([]);
    g.release(ALLOW);
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
    const asked = c.of("permission_request");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.autoAnswer).toBe("guard");
    expect(c.of("permission_resolved")).toHaveLength(1);
    // The person's prompt is the guard's input, labelled `person` (D5).
    expect(g.questions[0]?.context).toMatchObject({
      requests: [{ author: "person", text: "please run it" }],
      noPersonRequest: false,
    });
    expect(guardEntries(hosted)).toEqual([
      expect.objectContaining({ type: "guard", critical: false, turnId: "T1", callId: "c1" }),
    ]);
    expect(guardEntries(hosted)[0]).toMatchObject({ verdict: "allow", endpoint: ENDPOINT });
  });

  test("a block: the person's ordinary ask, with the marker and the reason; nothing is answered", async () => {
    // Mutation: drop the marker in `guardBeforeEmit` → no `guard` field (red).
    const g = heldGuard();
    const r = rig(oneAsk, () => g.guard);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setAutoAccept("guarded", "phone");
    hosted.prompt("T1", go());
    await until(() => g.held === 1);
    g.release(BLOCK);
    await until(() => c.asks.length === 1);
    await settle();
    expect(c.asks[0]?.guard).toEqual({ blocked: true, reason: guardReason("timeout") });
    expect(c.asks[0]?.autoAnswer).toBeUndefined();
    expect(hosted.running).toBe(true);
    expect(r.runs).toEqual([]);
    // A fresh attach is re-offered the same marked ask.
    const late = client();
    hosted.attach(late.attachment);
    expect(late.asks[0]?.guard).toEqual({ blocked: true, reason: guardReason("timeout") });
    // No person request: the wake-style prompt is `model`, and the guard is told.
    expect(g.questions[0]?.context).toMatchObject({ noPersonRequest: true });
    expect(guardEntries(hosted)[0]).toMatchObject({ verdict: "block", cause: "timeout" });
  });

  test("a guard gone mid-session: «guardrail unavailable», the person's ask, never plain on", async () => {
    let held: Guard | undefined = heldGuard().guard;
    const r = rig(oneAsk, () => held);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setAutoAccept("guarded", "phone");
    held = undefined;
    hosted.prompt("T1", go());
    await until(() => c.asks.length === 1);
    await settle();
    expect(c.asks[0]?.guard).toEqual({ blocked: true, reason: "guardrail unavailable" });
    expect(r.runs).toEqual([]);
    expect(hosted.autoAccept).toBe("guarded");
  });

  test("a cancel during the await: nothing is shown or answered", async () => {
    // Mutation: show the ask before the guard answers (skip `guardBeforeEmit`) →
    // a request for the cancelled call reaches the client (red).
    const g = heldGuard();
    const r = rig(oneAsk, () => g.guard);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setAutoAccept("guarded", "phone");
    hosted.prompt("T1", go());
    await until(() => g.held === 1);
    hosted.cancel("T1");
    await until(() => !hosted.running);
    g.release(ALLOW);
    await settle();
    expect(c.of("permission_request")).toEqual([]);
    expect(r.runs).toEqual([]);
  });

  test("D2: the switch moved to off during the await → the person's ask, even on an allow", async () => {
    // Mutation: no live read after the await (`live: () => "guarded"` AND the
    // `autoAccept === "guarded"` re-check in `guardBeforeEmit`; each alone is
    // covered by the other) → the tool runs with the switch off (red).
    const g = heldGuard();
    const r = rig(oneAsk, () => g.guard);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setAutoAccept("guarded", "phone");
    hosted.prompt("T1", go());
    await until(() => g.held === 1);
    hosted.setAutoAccept("off", "phone");
    g.release(ALLOW);
    await until(() => c.asks.length === 1);
    await settle();
    expect(c.asks[0]?.autoAnswer).toBeUndefined();
    expect(c.asks[0]?.guard).toBeUndefined();
    expect(r.runs).toEqual([]);
  });

  test("D2: the switch moved to on during the await → plain on answers, even on a block", async () => {
    const g = heldGuard();
    const r = rig(oneAsk, () => g.guard);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setAutoAccept("guarded", "phone");
    hosted.prompt("T1", go());
    await until(() => g.held === 1);
    hosted.setAutoAccept("on", "phone");
    g.release(BLOCK);
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
    expect(c.of("permission_request")[0]?.autoAnswer).toBe("autoAccept");
    expect(c.of("permission_request")[0]?.guard).toBeUndefined();
  });

  test("OD5 after the await: a client that cannot show asks gets a block refused, an allow answered", async () => {
    // Mutation: run the OD5 skip on an allow too → the allowed call is refused (red).
    const noAsks = KNOWN_UPDATE_TYPES.filter((t) => t !== "permission_request");
    for (const [result, ran] of [
      [ALLOW, ["askme"]],
      [BLOCK, []],
    ] as const) {
      const g = heldGuard();
      const r = rig(oneAsk, () => g.guard);
      const c = client(noAsks);
      const { hosted } = r.host.open({ create: true }, c.attachment);
      hosted.setAutoAccept("guarded", "phone");
      hosted.prompt("T1", go());
      await until(() => g.held === 1);
      g.release(result);
      await until(() => !hosted.running);
      expect(r.runs).toEqual([...ran]);
    }
  });

  test("the sweep: switched to guarded with an ask on screen → the guard answers it", async () => {
    // Mutation: drop the guarded sweep in `setAutoAccept` → the ask waits (red).
    const g = heldGuard();
    const r = rig(oneAsk, () => g.guard);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.prompt("T1", go());
    await until(() => c.asks.length === 1);
    expect(g.held).toBe(0);
    hosted.setAutoAccept("guarded", "phone");
    await until(() => g.held === 1);
    g.release(ALLOW);
    await until(() => !hosted.running);
    expect(r.runs).toEqual(["askme"]);
  });

  test("the sweep, blocked: the ask stays with the person", async () => {
    const g = heldGuard();
    const r = rig(oneAsk, () => g.guard);
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.prompt("T1", go());
    await until(() => c.asks.length === 1);
    hosted.setAutoAccept("guarded", "phone");
    await until(() => g.held === 1);
    g.release(BLOCK);
    await settle();
    expect(c.asks).toHaveLength(1);
    expect(r.runs).toEqual([]);
  });

  test("a web principal's turn: its prompt is labelled `web`, and an unflagged grant is never guarded", async () => {
    // Mutation: label every prompt `person` → the guard sees `person` (red).
    const g = heldGuard();
    const flagged = new Set(["G1"]);
    const r = rig(oneAsk, () => g.guard, { webGrantAutoAccept: (id) => flagged.has(id) });
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setAutoAccept("guarded", "phone");
    hosted.prompt(
      "W1",
      go("send the file"),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ["G1"],
    );
    await until(() => g.held === 1);
    expect(g.questions[0]?.context).toMatchObject({
      requests: [{ author: "web", text: "send the file" }],
      noPersonRequest: true,
    });
    g.release(ALLOW);
    await until(() => !hosted.running);

    // The grant rule runs FIRST: an unflagged grant's turn is the person's, the
    // guard is never asked.
    const g2 = heldGuard();
    const r2 = rig(oneAsk, () => g2.guard, { webGrantAutoAccept: () => false });
    const c2 = client();
    const s2 = r2.host.open({ create: true }, c2.attachment).hosted;
    s2.setAutoAccept("guarded", "phone");
    s2.prompt("W1", go(), undefined, undefined, undefined, undefined, undefined, undefined, ["G2"]);
    await until(() => c2.asks.length === 1);
    await settle();
    expect(g2.questions).toEqual([]);
    expect(r2.runs).toEqual([]);
  });
});

describe("decision-guard S4: the cap and the peer", () => {
  const connections: Connection[] = [];
  afterEach(() => {
    for (const c of connections.splice(0)) c.close();
  });

  test("6 guarded asks at once: 4 in flight at most, and a `session/enqueue` is answered meanwhile", async () => {
    // Mutation: `maxConcurrent: 6` → 6 in flight (red). An awaited guard on the
    // request path would hang the enqueue (red).
    let inFlight = 0;
    let most = 0;
    const answers: ((a: DecisionAnswer) => void)[] = [];
    const decision: DecisionClient = {
      endpoint: ENDPOINT,
      decide: () => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        return new Promise((resolve) =>
          answers.push((a) => {
            inFlight -= 1;
            resolve(a);
          }),
        );
      },
    };
    const guard = createGuard(decision, { allowAt: 0.9, timeoutMs: 5000, maxConcurrent: 4 });
    const r = rig(oneAsk, () => guard);
    const [d, cc] = createChannelPair();
    connections.push(new Connection(d, r.host));
    const peer = new RpcPeer(cc, {
      onNotification: () => {},
      onRequest: async (method) => {
        throw new Error(`unexpected ${method}`);
      },
    });
    await peer.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
    });
    const ids = ["S1", "S2", "S3", "S4", "S5", "S6"];
    for (const sessionId of ids) {
      await peer.request("session/open", { sessionId, create: true, autoAccept: "guarded" });
      await peer.request("session/prompt", {
        sessionId,
        turnId: `T-${sessionId}`,
        content: go(),
      });
    }
    await until(() => answers.length === 4);
    await settle();
    expect(most).toBe(4);
    // The peer is not serialized behind the guard's awaits.
    expect(
      await peer.request("session/enqueue", {
        sessionId: "S1",
        id: "e1",
        turnId: "T-S1",
        text: "and then stop",
      }),
    ).toBeDefined();
    const allow = { probs: { allow: 0.99, block: 0.01 } };
    while (r.runs.length < 6) {
      answers.shift()?.(allow);
      await tick();
    }
    expect(most).toBe(4);
    expect(r.runs).toHaveLength(6);
  });
});
