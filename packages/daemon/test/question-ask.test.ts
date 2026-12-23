/**
 * docs/feat/generic-ask-questions.md (generic-ask S6): a remote agent's question
 * rides the daemon's ONE ask machine as an ORDINARY `permission_request` — kind
 * `question` under the fixed tool `a2a_question`, Skip (quick deny) + Answer…
 * (reply) — answered by `session/resolve_permission`. Real `SessionHost` +
 * `Connection`; the asking "child" is a tool that calls the session's broker with
 * the request `askRemoteQuestion` raises. Each test names its mutation.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type PermissionResponse,
  QUESTION_REPLY_COPY,
  REMOTE_QUESTION_TOOL,
  type StreamEvent,
  questionChoices,
} from "@tentacle/core";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { Connection } from "../src/connection.ts";
import { askOf, callerMayAnswer } from "../src/external/asks.ts";
import { SessionHost } from "../src/session-host.ts";

class OneCall implements ModelProvider {
  readonly id = "one-call";
  private called = false;
  async *stream(): AsyncIterable<StreamEvent> {
    if (!this.called) {
      this.called = true;
      yield { type: "tool_call", toolCall: { id: "c1", name: "ask_remote", arguments: "{}" } };
    }
    yield { type: "done" };
  }
}

const env = {} as ExecutionEnvironment;
const QUESTION = {
  kind: "question" as const,
  tool: REMOTE_QUESTION_TOOL,
  level: "ask" as const,
  title: "acme asks",
  detail: "Remote question (https://agents.acme.dev): Which branch?",
  input: {},
  reply: { maxChars: 4000, ...QUESTION_REPLY_COPY },
  options: questionChoices(),
};

const WF = { name: "rassegna", runId: "wf-1", stepId: "generate", index: 1, count: 5 };

/** A daemon whose one tool raises a remote question through the session's broker. */
function daemon(
  opts: {
    background?: boolean;
    answersAutoAccept?: boolean;
    workflow?: boolean;
    /** Raise an ordinary tool ask (the standard set, reply 2000) instead. */
    plain?: boolean;
  } = {},
) {
  const responses: PermissionResponse[] = [];
  const childSignal = new AbortController();
  /** The asker's own withdrawal (a `both` race lost): `options.withdraw`. */
  const askerWithdraw = new AbortController();
  const host = new SessionHost({
    defaultCwd: "/tmp/question-ask",
    sharedAutoAccept: true,
    ...(opts.answersAutoAccept ? { answersAutoAccept: true } : {}),
    createAgent: () => {
      const permissions = new PermissionBroker();
      const tool = {
        name: "ask_remote",
        description: "a child whose remote agent asks the person",
        inputSchema: z.object({}).passthrough(),
        permission: "none" as const,
        execute: async () => {
          const request = opts.plain
            ? { tool: "shell", level: "ask" as const, title: "Run", input: {} }
            : QUESTION;
          const response = await permissions.request(request, {
            toolCallId: "c1",
            origin: "subagent",
            ...(opts.workflow ? { workflow: WF } : {}),
            agent: opts.background
              ? { type: "a2a:acme", description: "review", id: "sa-1" }
              : { type: "a2a:acme", description: "review" },
            ...(opts.background ? { signal: childSignal.signal } : {}),
            withdraw: askerWithdraw.signal,
          });
          responses.push(response);
          return { content: "ok" };
        },
      };
      const agent = new Agent({
        model: new OneCall(),
        tools: new ToolRegistry().register(tool),
        env,
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  const connect = async (updatesDeclared?: readonly string[]) => {
    const [d, c] = createChannelPair();
    new Connection(d, host);
    const updates: KnownSessionUpdateParams[] = [];
    const client = new RpcPeer(c, {
      onNotification: (method, params) => {
        if (method === "session/update") updates.push(params as KnownSessionUpdateParams);
      },
      onRequest: async (method) => {
        throw new Error(`unexpected request ${method}`);
      },
    });
    await client.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        streaming: true,
        ...(updatesDeclared ? { updates: [...updatesDeclared] } : {}),
      },
    });
    const questions = () =>
      updates
        .map((u) => u.update)
        .filter((u): u is PermissionRequestUpdate => u.type === "permission_request");
    const resolved = () =>
      updates.map((u) => u.update).filter((u) => u.type === "permission_resolved");
    return { client, updates, questions, resolved };
  };
  return { host, connect, responses, childSignal, askerWithdraw };
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`until: timed out waiting for ${String(cond)}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

const prompt = (client: RpcPeer) =>
  client.request("session/prompt", {
    sessionId: "S",
    turnId: "t1",
    content: [{ type: "text", text: "go" }],
  });

async function codeOf(p: Promise<unknown>): Promise<number | undefined> {
  try {
    await p;
    return undefined;
  } catch (err) {
    return err instanceof RpcError ? err.code : -1;
  }
}

const answer = (client: RpcPeer, requestId: string, optionId: string, message?: string) =>
  client.request("session/resolve_permission", {
    sessionId: "S",
    requestId,
    optionId,
    ...(message !== undefined ? { message } : {}),
  });

const WITHOUT_ASK = KNOWN_UPDATE_TYPES.filter((t) => t !== "permission_request");

describe("a remote question: an ordinary ask, raised, replayed, answered", () => {
  test("streamed as permission_request (kind question, human, Skip/Answer…, 4000), answered by resolve_permission", async () => {
    // Mutation: drop the `role === "reply"` reply set → the message is refused → red.
    const d = daemon();
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    expect(a.updates.some((u) => (u.update.type as string) === "question_request")).toBe(false);
    const [q] = a.questions();
    if (!q) throw new Error("no question");
    expect(q.tool).toBe("a2a_question");
    expect(q.kind).toBe("question");
    expect(q.human).toBe(true);
    expect(q.title).toBe("acme asks");
    expect(q.explanation).toBe("Remote question (https://agents.acme.dev): Which branch?");
    expect(q.toolCallId).toBe("c1");
    expect(q.agent).toEqual({ type: "a2a:acme", description: "review" });
    expect(q.options.map((o) => [o.optionId, o.role, o.quick === true])).toEqual([
      ["skip", "deny", true],
      ["answer", "reply", false],
    ]);
    expect(q.reply).toEqual({ maxChars: 4000, placeholder: "Your answer", send: "Send answer" });
    await answer(a.client, q.requestId, "answer", "release-1");
    await turn;
    await until(() => d.responses.length === 1);
    expect(d.responses).toEqual([{ allowed: false, message: "release-1" }]);
    expect(a.resolved()).toEqual([
      {
        type: "permission_resolved",
        requestId: q.requestId,
        outcome: { outcome: "selected", optionId: "answer" },
      },
    ]);
    // First wins: a second, different answer is not pending, no effect.
    expect(await codeOf(answer(a.client, q.requestId, "skip"))).toBe(
      DomainErrorCode.PermissionNotPending,
    );
  });

  test("malformed answers leave it pending: words with Skip, past its bound, blank", async () => {
    // Mutation: drop the per-ask `reply.maxChars` check in `resolvePermission` → 4001 accepted → red.
    const d = daemon();
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    const requestId = a.questions()[0]?.requestId ?? "";
    expect(await codeOf(answer(a.client, requestId, "skip", "words"))).toBe(
      JsonRpcErrorCode.InvalidParams,
    );
    expect(await codeOf(answer(a.client, requestId, "answer", "x".repeat(4001)))).toBe(
      JsonRpcErrorCode.InvalidParams,
    );
    expect(await codeOf(answer(a.client, requestId, "answer", "   "))).toBe(
      JsonRpcErrorCode.InvalidParams,
    );
    expect(d.responses).toEqual([]);
    // Still pending: a 4000-char answer is taken whole.
    await answer(a.client, requestId, "answer", "y".repeat(4000));
    await turn;
    await until(() => d.responses.length === 1);
    expect(d.responses[0]?.message?.length).toBe(4000);
  });

  test("an ordinary refusal's reply keeps its own 2000 bound (OD3)", async () => {
    // Mutation: check every message against the wire ceiling only → 2001 accepted → red.
    const d = daemon({ plain: true });
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    const q = a.questions()[0];
    if (!q) throw new Error("no ask");
    expect(q.reply?.maxChars).toBe(2000);
    const reply = q.options.find((o) => o.role === "reply")?.optionId ?? "";
    expect(await codeOf(answer(a.client, q.requestId, reply, "x".repeat(2001)))).toBe(
      JsonRpcErrorCode.InvalidParams,
    );
    await answer(a.client, q.requestId, reply, "x".repeat(2000));
    await turn;
    await until(() => d.responses.length === 1);
    expect(d.responses[0]?.message?.length).toBe(2000);
  });

  test("a skip → a refusal with no words", async () => {
    const d = daemon();
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    await answer(a.client, a.questions()[0]?.requestId ?? "", "skip");
    await turn;
    await until(() => d.responses.length === 1);
    expect(d.responses).toEqual([{ allowed: false }]);
  });

  test("session/answer_question is gone: MethodNotFound", async () => {
    const d = daemon();
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    const requestId = a.questions()[0]?.requestId ?? "";
    expect(
      await codeOf(
        a.client.request("session/answer_question", { sessionId: "S", requestId, answer: "x" }),
      ),
    ).toBe(JsonRpcErrorCode.MethodNotFound);
    await answer(a.client, requestId, "skip");
    await turn;
  });

  test("a workflow step's question keeps its run attribution on the wire", async () => {
    const d = daemon({ workflow: true });
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    const q = a.questions()[0];
    if (!q) throw new Error("no question");
    expect(q.workflow).toEqual(WF);
    await answer(a.client, q.requestId, "answer", "release-1");
    await turn;
    await until(() => d.responses.length === 1);
    expect(d.responses[0]?.message).toBe("release-1");
  });

  test("replayed to a client that attaches while it is pending", async () => {
    const d = daemon();
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    const b = await d.connect();
    await b.client.request("session/open", { sessionId: "S" });
    await until(() => b.questions().length === 1);
    expect(b.questions()[0]?.requestId).toBe(a.questions()[0]?.requestId ?? "missing");
    await answer(b.client, b.questions()[0]?.requestId ?? "", "answer", "from b");
    await turn;
    await until(() => d.responses.length === 1);
    expect(d.responses[0]?.message).toBe("from b");
  });

  test("a background child's question is held apart, and settled when the child ends", async () => {
    const d = daemon({ background: true });
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    expect(a.questions()[0]?.agent?.id).toBe("sa-1");
    d.childSignal.abort();
    await turn;
    await until(() => d.responses.length === 1);
    expect(d.responses).toEqual([{ allowed: false }]);
    await until(() => a.resolved().length === 1);
  });

  test("a background question that lost a `both` race is withdrawn by the asker's own signal", async () => {
    // Mutation: the background path ignores `options.withdraw` → red (times out).
    const d = daemon({ background: true });
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    d.askerWithdraw.abort();
    await turn;
    await until(() => d.responses.length === 1);
    expect(d.responses).toEqual([{ allowed: false, dismissed: true }]);
    await until(() => a.resolved().length === 1);
    expect(d.childSignal.signal.aborted).toBe(false);
  });
});

describe("the blocking fallback: no client able to show it (one class now)", () => {
  test("at raise: an attached client that did not declare permission_request → refused at once", async () => {
    const d = daemon();
    const a = await d.connect(WITHOUT_ASK);
    await a.client.request("session/open", { sessionId: "S", create: true });
    await prompt(a.client);
    await until(() => d.responses.length === 1);
    expect(d.responses).toEqual([
      { allowed: false, reason: "client does not support permission_request; update tentacle" },
    ]);
    expect(a.questions()).toEqual([]);
  });

  test("on detach: the last client able to show it leaves → refused with the reason", async () => {
    const d = daemon();
    const a = await d.connect();
    const b = await d.connect(WITHOUT_ASK);
    await a.client.request("session/open", { sessionId: "S", create: true });
    await b.client.request("session/open", { sessionId: "S" });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    await a.client.request("session/detach", { sessionId: "S" });
    await until(() => d.responses.length === 1);
    expect(d.responses[0]).toEqual({
      allowed: false,
      reason: "client does not support permission_request; update tentacle",
    });
    await turn.catch(() => undefined);
  });

  test("nobody attached → it waits for a client (the push reaches the phone)", async () => {
    const d = daemon();
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    await a.client.request("session/detach", { sessionId: "S" });
    const b = await d.connect();
    await b.client.request("session/open", { sessionId: "S" });
    await until(() => b.questions().length >= 1);
    await answer(b.client, b.questions()[0]?.requestId ?? "", "answer", "later");
    await turn.catch(() => undefined);
    await until(() => d.responses.length === 1);
    expect(d.responses[0]?.message).toBe("later");
  });
});

describe("never answered by the computer or a caller", () => {
  test("serve auto-accept ON never answers a question", async () => {
    // Mutation: give the answer option `role: "allow", quick: true` → the daemon's
    // quick allow answers it → the human answer is `PermissionNotPending` → red.
    const d = daemon({ answersAutoAccept: true });
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    await a.client.request("session/set_auto_accept", { sessionId: "S", mode: "on" });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    expect(a.questions()[0]?.autoAnswer).toBeUndefined();
    expect(a.resolved()).toEqual([]);
    await answer(a.client, a.questions()[0]?.requestId ?? "", "answer", "human");
    await turn;
    await until(() => d.responses.length === 1);
    expect(d.responses[0]?.message).toBe("human");
  });

  test("an external caller never answers a question, in any mode (OD1)", async () => {
    // Mutation: drop the `a2a_question` entry in `KINDS` → kind `tool` → answerable → red.
    const d = daemon();
    const a = await d.connect();
    await a.client.request("session/open", { sessionId: "S", create: true });
    const turn = prompt(a.client);
    await until(() => a.questions().length === 1);
    const q = a.questions()[0];
    if (!q) throw new Error("no question");
    const ask = askOf(q, true);
    expect(ask.kind).toBe("question");
    expect(callerMayAnswer(ask, "both")).toBe(false);
    await answer(a.client, q.requestId, "skip");
    await turn;
  });

  test("an external caller never answers an agent_add ask, in any mode", () => {
    const ask = askOf(
      {
        type: "permission_request",
        requestId: "p1",
        toolCallId: "c1",
        tool: "a2a_add_agent",
        title: "Use a new remote agent?",
        options: [
          { optionId: "allow_once", name: "Allow once", role: "allow", quick: true },
          { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
        ],
      },
      true,
    );
    expect(ask.kind).toBe("agent_add");
    expect(callerMayAnswer(ask, "both")).toBe(false);
  });
});
