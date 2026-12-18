/**
 * docs/feat/generic-ask-questions.md (S6) and docs/feat/a2a-client.md C11: a
 * remote agent's question and a model-proposed agent on the laptop, both
 * directions. A question is an ORDINARY ask now.
 * - wire → broker: a `permission_request` with tool `a2a_question` →
 *   `PermissionRequest{kind:"question", reply}` into the ONE broker (the kind is
 *   the TOOL's, OD1); `a2a_add_agent` → `kind: "agent_add"`. Neither is ever
 *   auto-accepted.
 * - broker → wire: the words of the reply option → `session/resolve_permission
 *   {optionId: "answer", message}`; Skip → `{optionId: "skip"}`; never
 *   `session/answer_question` (gone).
 * Mutations: map `a2a_add_agent` / `a2a_question` to no kind → the kind tests are
 * red; send an answer by any other method → the RemoteClient tests are red.
 */
import { describe, expect, test } from "bun:test";
import {
  A2A_ADD_AGENT_TOOL,
  DISMISSED,
  PermissionBroker,
  type PermissionRequest,
  type PermissionResponse,
  REMOTE_QUESTION_TOOL,
  autoApproves,
  onceOnlyAsk,
} from "@tentacle/core";
import {
  JsonRpcErrorCode,
  Method,
  Notification,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
} from "@tentacle/protocol";
import { DomainErrorCode, RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { PermissionRouter, toPermissionRequest } from "../src/permission-router.ts";
import { RemoteClient } from "../src/remote-client.ts";
import { until } from "./support/fakes.ts";

const question = (
  requestId = "q1",
  over: Partial<PermissionRequestUpdate> = {},
): PermissionRequestUpdate => ({
  type: "permission_request",
  requestId,
  toolCallId: "c1",
  tool: REMOTE_QUESTION_TOOL,
  kind: "question",
  human: true,
  title: "acme asks",
  explanation: "Remote question (https://agents.acme.dev): Which branch?",
  agent: { type: "a2a:acme", description: "review the PR", id: "sa-1" },
  turnId: "t-spawn",
  options: [
    { optionId: "skip", name: "Skip", role: "deny", quick: true },
    { optionId: "answer", name: "Answer…", role: "reply" },
  ],
  reply: { maxChars: 4000, placeholder: "Your answer", send: "Send answer" },
  ...over,
});

const addAgent: PermissionRequestUpdate = {
  type: "permission_request",
  requestId: "p1",
  toolCallId: "c2",
  tool: A2A_ADD_AGENT_TOOL,
  title: "Use a new remote agent?",
  options: [
    { optionId: "allow_once", name: "Allow once", role: "allow", quick: true },
    { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
  ],
};

describe("wire → broker", () => {
  test("a question becomes kind `question` (by its tool) with its reply bound; auto-accept never answers it", () => {
    const req = toPermissionRequest(question());
    expect(req).toEqual({
      kind: "question",
      tool: "a2a_question",
      level: "ask",
      title: "acme asks",
      detail: "Remote question (https://agents.acme.dev): Which branch?",
      input: {},
      reply: { maxChars: 4000 },
      human: true,
    });
    expect(autoApproves(req, true)).toBe(false);
    // The floor is the tool's: a daemon that says nothing still gets `question`.
    const { kind: _k, human: _h, ...bare } = question();
    expect(toPermissionRequest(bare).kind).toBe("question");
  });

  test("the router prompts it with its sub-agent and its spawning turn", () => {
    const r = new PermissionRouter();
    const [action] = r.request("s1", question(), "t-other");
    expect(action?.kind).toBe("prompt");
    if (action?.kind === "prompt") {
      expect(action.request.kind).toBe("question");
      expect(action.turnId).toBe("t-spawn");
      expect(action.agent).toEqual({ type: "a2a:acme", description: "review the PR", id: "sa-1" });
    }
  });

  test("a2a_add_agent becomes kind `agent_add`: never auto-accepted, once-only", () => {
    const req: PermissionRequest = toPermissionRequest(addAgent);
    expect(req.kind).toBe("agent_add");
    expect(autoApproves(req, true)).toBe(false);
    expect(onceOnlyAsk(req)).toBe(true);
  });
});

describe("broker → wire (router)", () => {
  const answer = (response: PermissionResponse) => {
    const r = new PermissionRouter();
    r.request("s1", question());
    return r.answered("s1", "q1", response);
  };

  test("the reply option's words → an `answer` send, normalized", () => {
    expect(answer({ allowed: false, optionId: "answer", message: "  main\r\n" })).toEqual([
      { kind: "send", sessionId: "s1", requestId: "q1", optionId: "answer", message: "main" },
    ]);
  });

  test("a plain refusal → Skip (no message)", () => {
    expect(answer({ allowed: false })).toEqual([
      { kind: "send", sessionId: "s1", requestId: "q1", optionId: "skip" },
    ]);
  });

  test("an approval selects nothing (no allow option): not sent", () => {
    expect(answer({ allowed: true, message: "main" })).toEqual([
      { kind: "unoffered", sessionId: "s1", requestId: "q1", optionId: "allow" },
    ]);
  });

  test("a withdrawn prompt sends nothing (stays pending for another device)", () => {
    expect(answer(DISMISSED)).toEqual([]);
  });

  test("an over-long answer is clamped to the question's bound", () => {
    const r = new PermissionRouter();
    r.request("s1", question("q1", { reply: { maxChars: 5 } }));
    const [send] = r.answered("s1", "q1", {
      allowed: false,
      optionId: "answer",
      message: "abcdefgh",
    });
    expect(send?.kind === "send" ? send.message : undefined).toBe("abcde");
  });
});

describe("RemoteClient: a question's answer rides session/resolve_permission", () => {
  async function rig(
    respond: (req: PermissionRequest) => Promise<PermissionResponse>,
    answerWith: () => unknown = () => ({}),
  ) {
    const [daemonCh, clientCh] = createChannelPair();
    const calls: { method: string; params: unknown }[] = [];
    let seq = 0;
    const daemon = new RpcPeer(daemonCh, {
      onRequest: async (method, params) => {
        if (method === Method.Initialize) {
          return {
            protocolVersion: PROTOCOL_VERSION,
            agentCapabilities: { tools: true, permissions: true },
          };
        }
        if (method === Method.Open) {
          return { sessionId: "s1", epoch: "e", created: true, resync: false };
        }
        // Every method recorded: an answer by any other method shows up here.
        if (method !== Method.Initialize) {
          calls.push({ method, params });
          return method === Method.ResolvePermission ? answerWith() : {};
        }
        throw new RpcError(JsonRpcErrorCode.MethodNotFound, method);
      },
    });
    const errors: Error[] = [];
    const seen: PermissionRequest[] = [];
    const client = new RemoteClient(
      clientCh,
      new PermissionBroker((req) => {
        seen.push(req);
        return respond(req);
      }),
      undefined,
      { onError: (e) => errors.push(e) },
    );
    await client.initialize();
    await client.openSession(undefined, undefined, "s1");
    const send = (update: Record<string, unknown>) =>
      daemon.notify(Notification.SessionUpdate, {
        sessionId: "s1",
        seq: ++seq,
        mandatory: true,
        update,
      });
    return { client, calls, errors, seen, send };
  }

  test("answered → resolve_permission {answer, message}; the ONE broker saw a `question`", async () => {
    const r = await rig(async () => ({ allowed: false, optionId: "answer", message: "release-1" }));
    r.send(question());
    await until(() => r.calls.length === 1);
    expect(r.seen.map((q) => q.kind)).toEqual(["question"]);
    expect(r.calls).toEqual([
      {
        method: Method.ResolvePermission,
        params: { sessionId: "s1", requestId: "q1", optionId: "answer", message: "release-1" },
      },
    ]);
    expect(r.errors).toEqual([]);
    r.client.close();
  });

  test("skipped → resolve_permission {skip}, no message", async () => {
    const r = await rig(async () => ({ allowed: false }));
    r.send(question());
    await until(() => r.calls.length === 1);
    expect(r.calls).toEqual([
      {
        method: Method.ResolvePermission,
        params: { sessionId: "s1", requestId: "q1", optionId: "skip" },
      },
    ]);
    r.client.close();
  });

  test("answered elsewhere first (PermissionNotPending): the words are handed back, no error", async () => {
    const lost: string[] = [];
    const r = await rig(
      async () => ({
        allowed: false,
        optionId: "answer",
        message: "main",
        onAnswerLost: (cause) => lost.push(cause),
      }),
      () => {
        throw new RpcError(DomainErrorCode.PermissionNotPending, "not pending");
      },
    );
    r.send(question());
    await until(() => lost.length === 1);
    expect(lost).toEqual(["settled"]);
    expect(r.errors).toEqual([]);
    r.client.close();
  });
});
