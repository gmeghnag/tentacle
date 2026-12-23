/**
 * docs/fix/ask-flash.md — an ask the HOST answers itself (a browser act on a
 * site the person allowed for this session — rule `scope`,
 * docs/feat/browser-asks-simplify.md — or a trusted daemon's auto-accept) is
 * streamed MARKED (`autoAnswer: <rule>`) and resolved in the
 * same tick, so no client draws an approval UI that closes at once. An ask a
 * person must answer is never marked. Real `HostedSession` (through
 * `SessionHost`), real browser toolset, fake hub; the journey adds a real
 * `RemoteClient` on a real `Connection`. Each test names its mutation (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import type { HubOp } from "@tentacle/browser";
import {
  BROWSER_ACTION_TOOL,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type PermissionRequest,
  type StreamEvent,
  type Tool,
} from "@tentacle/core";
import type { KnownSessionUpdateParams, SessionUpdate } from "@tentacle/protocol";
import { ToolRegistry, createBrowserToolset } from "@tentacle/tools";
import { createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { RemoteClient } from "../../client/src/index.ts";
import type { Attachment } from "../src/hosted-session.ts";
import { Connection } from "../src/index.ts";
import { type BrowserHostPort, SessionHost } from "../src/session-host.ts";

const CWD = "/tmp/ask-flash";
const env = {} as ExecutionEnvironment;
const go = [{ type: "text" as const, text: "go" }];
const done: StreamEvent = { type: "done" };
const call = (id: string, name: string, args: unknown): StreamEvent => ({
  type: "tool_call",
  toolCall: { id, name, arguments: JSON.stringify(args) },
});

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${String(cond)}`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

class Scripted implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(): AsyncIterable<StreamEvent> {
    for (const event of this.script[this.turn++] ?? [done]) yield event;
  }
}

const PORT: BrowserHostPort = {
  status: async () => ({ available: true, tabs: [] }),
  retitle: () => {},
};

const FACTS: Record<string, Record<string, unknown>> = {
  password: { tag: "input", type: "password" },
};

function hub() {
  const acted: string[] = [];
  const reply = async (op: HubOp): Promise<unknown> => {
    if (op.op === "claim") return {};
    if (op.op === "open") {
      acted.push("open");
      return { tab: 5, url: "https://other.test/", title: "O", loading: false };
    }
    if (op.op === "click" || op.op === "type") {
      const facts = FACTS[(op as { ref?: string }).ref ?? ""] ?? {};
      if (op.probe === true) return { facts };
      acted.push(`${op.op}:${(op as { ref?: string }).ref ?? ""}`);
      return { facts, typed: "x" };
    }
    return {};
  };
  return { acted, reply };
}

/** A tool that raises a `hard` browser ask (always a person's). */
function hard(broker: PermissionBroker): Tool {
  return {
    name: "hard",
    description: "hard",
    inputSchema: z.object({}).passthrough(),
    permission: "none",
    async execute(_input, ctx) {
      const req: PermissionRequest = {
        kind: "browser_action",
        tool: BROWSER_ACTION_TOOL,
        level: "ask",
        title: "Click “Pay” on other.test",
        input: {},
        human: true,
        browserHard: "payment",
      };
      const answer = await broker.request(req, {
        ...(ctx.toolCallId !== undefined ? { toolCallId: ctx.toolCallId } : {}),
        origin: "call",
        signal: ctx.signal,
      });
      return answer.allowed ? { content: "ok" } : { content: "declined", isError: true };
    },
  };
}

/** A plain tool that asks (the session auto-accept's kind). */
const askme: Tool = {
  name: "askme",
  description: "askme",
  inputSchema: z.object({}).passthrough(),
  permission: "ask",
  async execute() {
    return { content: "askme ok" };
  },
};

function rig(script: readonly (readonly StreamEvent[])[], answers = false) {
  const h = hub();
  const set = createBrowserToolset({ backend: { call: h.reply } });
  const model = new Scripted(script);
  const host = new SessionHost({
    defaultCwd: CWD,
    browser: PORT,
    ...(answers ? { answersAutoAccept: true } : {}),
    createAgent: () => {
      const permissions = new PermissionBroker();
      const registry = new ToolRegistry();
      for (const tool of set.tools({
        maxEdge: 1568,
        maxImageBytes: 1_000_000,
        ask: (req, opts) => permissions.request(req, opts),
      })) {
        registry.register(tool);
      }
      registry.register(hard(permissions));
      registry.register(askme);
      const agent = new Agent({
        model,
        tools: registry,
        env,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  return { host, acted: h.acted };
}

type Req = Extract<SessionUpdate, { type: "permission_request" }>;
const markOf = (u: Req): unknown => (u as { autoAnswer?: unknown }).autoAnswer;

function client(onFrame?: (u: SessionUpdate) => void) {
  const frames: KnownSessionUpdateParams[] = [];
  const attachment: Attachment = {
    send: (u) => {
      frames.push(u);
      onFrame?.(u.update);
    },
  };
  const updates = () => frames.map((u) => u.update);
  const of = <T extends SessionUpdate["type"]>(type: T) =>
    updates().filter((u): u is Extract<SessionUpdate, { type: T }> => u.type === type);
  const pending = () => {
    const resolved = new Set(of("permission_resolved").map((u) => u.requestId));
    return of("permission_request").filter((u) => !resolved.has(u.requestId));
  };
  /** Every marked request is IMMEDIATELY followed by its own allow_once resolution. */
  const markedPaired = (): string[] => {
    const bad: string[] = [];
    const all = updates();
    all.forEach((u, i) => {
      if (u.type !== "permission_request" || markOf(u) === undefined) return;
      const next = all[i + 1];
      if (
        next?.type !== "permission_resolved" ||
        next.requestId !== u.requestId ||
        JSON.stringify(next.outcome) !==
          JSON.stringify({ outcome: "selected", optionId: "allow_once" })
      ) {
        bad.push(u.requestId);
      }
    });
    return bad;
  };
  const resultOf = (toolCallId: string): string =>
    of("tool_call_update")
      .filter((u) => u.toolCallId === toolCallId && u.content !== undefined)
      .flatMap((u) => u.content ?? [])
      .map((b) => ("text" in b ? String(b.text) : ""))
      .join("\n");
  return { attachment, of, pending, markedPaired, resultOf };
}

const OPEN = call("c1", "browser_open", { url: "https://other.test/" });
const OPEN2 = call("c2", "browser_open", { url: "https://other.test/b" });
const PASSWORD = call("c3", "browser_type", { tab: 5, ref: "password", text: "hunter2" });
const OK: StreamEvent = { type: "text", delta: "ok" };

describe("D1/D2: an ask the host answers itself is marked and resolved in the same tick", () => {
  test("D1 auto-accept on a trusted daemon: the browser open's request carries autoAnswer and is resolved next", async () => {
    // Mutation: emit `update` unmarked at the emit site → red on the mark.
    const r = rig(
      [
        [OPEN, done],
        [OK, done],
      ],
      true,
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setAutoAccept(true, "phone");
    hosted.prompt("T1", go);
    await until(() => !hosted.running);
    expect(r.acted).toEqual(["open"]);
    const asked = c.of("permission_request");
    expect(asked.length).toBeGreaterThan(0);
    for (const u of asked) expect(markOf(u)).toBe("autoAccept");
    expect(c.markedPaired()).toEqual([]);
    expect(c.pending()).toEqual([]);
  });

  test("D2 every rule marks: a site the person allowed (scope) and a trusted daemon's auto-accept", async () => {
    // Mutation: compute the mark only for the auto-accept → red on «scope».
    const sw = rig([
      [OPEN, done],
      [OPEN2, done],
      [OK, done],
    ]);
    const a = client();
    const s1 = sw.host.open({ create: true }, a.attachment).hosted;
    s1.prompt("T1", go);
    await until(() => a.pending().length === 1);
    const first = a.pending()[0];
    expect(first && markOf(first)).toBeUndefined();
    s1.resolvePermission(first?.requestId ?? "", "allow_site");
    await until(() => !s1.running);
    expect(sw.acted).toEqual(["open", "open"]);
    expect(a.of("permission_request").map(markOf)).toEqual([undefined, "scope"]);
    expect(a.markedPaired()).toEqual([]);

    const aa = rig(
      [
        [call("k1", "askme", {}), done],
        [OK, done],
      ],
      true,
    );
    const b = client();
    const s2 = aa.host.open({ create: true }, b.attachment).hosted;
    s2.setAutoAccept(true, "phone");
    s2.prompt("T1", go);
    await until(() => !s2.running);
    expect(b.of("permission_request").map(markOf)).toEqual(["autoAccept"]);
    expect(b.markedPaired()).toEqual([]);
  });

  test("D2 load-bearing: auto-accept flipped OFF while the marked ask is being emitted — it is still answered", async () => {
    // Mutation: make `autoAnswer` re-evaluate the rule instead of using the one
    // it was handed → the marked ask stays pending (hidden from every person).
    const aa = rig(
      [
        [call("k1", "askme", {}), done],
        [OK, done],
      ],
      true,
    );
    const ref: { hosted?: ReturnType<SessionHost["open"]>["hosted"] } = {};
    const c = client((u) => {
      if (u.type === "permission_request" && markOf(u) !== undefined) {
        ref.hosted?.setAutoAccept(false);
      }
    });
    const h = aa.host.open({ create: true }, c.attachment).hosted;
    ref.hosted = h;
    h.setAutoAccept(true, "phone");
    h.prompt("T1", go);
    await until(() => !h.running || c.pending().length > 0);
    const marked = c.of("permission_request").filter((u) => markOf(u) !== undefined);
    expect(marked).toHaveLength(1);
    const resolved = c.of("permission_resolved").map((u) => u.requestId);
    expect(resolved).toEqual(marked.map((u) => u.requestId));
    await until(() => !h.running);
  });
});

describe("D3: a person's ask is never marked and stays pending", () => {
  async function waitsUnmarked(
    r: ReturnType<typeof rig>,
    start: (hosted: ReturnType<SessionHost["open"]>["hosted"]) => void,
  ) {
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    start(hosted);
    await until(() => c.pending().length === 1);
    await new Promise((res) => setTimeout(res, 20));
    const p = c.pending()[0];
    expect(p).toBeDefined();
    if (p) expect(markOf(p)).toBeUndefined();
    expect(c.pending()).toHaveLength(1);
    hosted.resolvePermission(p?.requestId ?? "", "reject_once");
    await until(() => !hosted.running);
  }

  test("a password field under auto-accept (the browser's hard set)", async () => {
    const r = rig(
      [
        [call("p0", "browser_open", { url: "https://other.test/" }), PASSWORD, done],
        [OK, done],
      ],
      true,
    );
    const c = client();
    const { hosted } = r.host.open({ create: true }, c.attachment);
    hosted.setAutoAccept(true, "phone");
    hosted.prompt("T1", go);
    await until(() => c.pending().length === 1);
    await new Promise((res) => setTimeout(res, 20));
    const p = c.pending()[0];
    expect(p?.title).toContain("not shown");
    expect((p as { human?: unknown } | undefined)?.human).toBe(true);
    if (p) expect(markOf(p)).toBeUndefined();
    hosted.resolvePermission(p?.requestId ?? "", "reject_once");
    await until(() => !hosted.running);
  });

  test("a `hard` browser ask under auto-accept", async () => {
    const r = rig(
      [
        [call("f1", "hard", {}), done],
        [OK, done],
      ],
      true,
    );
    await waitsUnmarked(r, (h) => {
      h.setAutoAccept(true, "phone");
      h.prompt("T1", go);
    });
  });

  test("an untrusted (web) turn under auto-accept", async () => {
    const r = rig(
      [
        [OPEN, done],
        [OK, done],
      ],
      true,
    );
    await waitsUnmarked(r, (h) => {
      h.setAutoAccept(true, "phone");
      h.prompt("W1", go, undefined, undefined, undefined, undefined, undefined, undefined, ["g1"]);
    });
  });

  test("auto-accept off on a trusted daemon", async () => {
    const r = rig(
      [
        [call("k1", "askme", {}), done],
        [OK, done],
      ],
      true,
    );
    await waitsUnmarked(r, (h) => h.prompt("T1", go));
  });
});

describe("journey: a real RemoteClient draws no approval for an auto-accepted browser open", () => {
  test("the client's broker requester is never called; the open runs", async () => {
    // Mutation: drop the router's marked-ask skip → the requester is called.
    const r = rig(
      [
        [OPEN, done],
        [OK, done],
      ],
      true,
    );
    const [d, ch] = createChannelPair();
    new Connection(d, r.host);
    const asked: string[] = [];
    const broker = new PermissionBroker((req, options) => {
      asked.push(req.title);
      return new Promise((resolve) => {
        options?.signal?.addEventListener("abort", () => resolve({ allowed: false }));
      });
    });
    const rc = new RemoteClient(ch, broker);
    await rc.initialize();
    await rc.openSession(undefined, undefined, "S");
    const hosted = r.host.get("S");
    expect(hosted).toBeDefined();
    if (!hosted) return;
    const c = client();
    hosted.attach(c.attachment);
    hosted.setAutoAccept(true, "phone");
    await rc.prompt("S", "T1", "go");
    await until(() => !hosted.running);
    await new Promise((res) => setTimeout(res, 20));
    expect(r.acted).toEqual(["open"]);
    expect(c.markedPaired()).toEqual([]);
    expect(c.of("permission_request").map(markOf)).toEqual(["autoAccept"]);
    expect(asked).toEqual([]);
    rc.close();
  });
});
