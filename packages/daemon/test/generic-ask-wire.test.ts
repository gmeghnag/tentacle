/**
 * The daemon side of docs/feat/generic-ask-wire.md: the id table an answer is
 * mapped back through, the declared set served and checked at raise time, the
 * `message` / `value` / id checks of `session/resolve_permission`, `human`,
 * and the push / Live Activity projections (role + flags since S2).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type AskChoice,
  type ModelProvider,
  PermissionBroker,
  type PermissionRequest,
  type PermissionResponse,
  type StreamEvent,
  standardOptions,
  validateAskChoices,
} from "@tentacle/core";
import {
  JsonRpcErrorCode,
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
  type PermissionOption,
  type PermissionRequestUpdate,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { until } from "../../client/test/support/fakes.ts";
import { Connection } from "../src/connection.ts";
import {
  choicesOf,
  liveActivityAskOptions,
  pushAskOptions,
  responseFor,
  toPermissionRequestUpdate,
} from "../src/permission-map.ts";
import { SessionHost } from "../src/session-host.ts";

const base: PermissionRequest = { tool: "shell", level: "ask", title: "Run", input: {} };
const pick = (req: PermissionRequest, optionId: string, value?: number) =>
  responseFor(choicesOf(req), { outcome: "selected", optionId }, value);

describe("responseFor: every standard id → the old outcomeToResponse answer", () => {
  test("the table", () => {
    expect(pick(base, "allow_once")).toEqual({ allowed: true, scope: "once" });
    expect(pick(base, "allow_always")).toEqual({ allowed: true, scope: "session" });
    expect(pick(base, "reject_once")).toEqual({ allowed: false });
    expect(pick(base, "reply")).toEqual({ allowed: false });
    const share = { ...base, kind: "container_share" as const };
    expect(pick(share, "share_link")).toEqual({ allowed: true, scope: "once" });
    expect(pick(share, "share_public")).toEqual({ allowed: true, scope: "once", choice: "public" });
    const grant = { ...base, kind: "desktop_action" as const, desktopLease: true as const };
    expect(pick(grant, "desktop_lease")).toEqual({ allowed: true, scope: "once", choice: "lease" });
    expect(pick(grant, "desktop_lease", 30)).toEqual({
      allowed: true,
      scope: "once",
      choice: "lease",
      value: 30,
    });
    // A value on a non-field option never becomes minutes.
    expect(pick(grant, "allow_once", 30)).toEqual({ allowed: true, scope: "once" });
    const publish = { ...base, kind: "app_publish" as const, appSync: true as const };
    expect(pick(publish, "app_sync")).toEqual({ allowed: true, scope: "once", choice: "sync" });
  });

  test("an id the ask did not offer, and a cancel, are refusals", () => {
    expect(pick(base, "share_public")).toEqual({ allowed: false });
    expect(responseFor(choicesOf(base), { outcome: "cancelled" })).toEqual({ allowed: false });
  });
});

describe("toPermissionRequestUpdate", () => {
  test("human iff auto-accept may not answer it; kind when the request names one", () => {
    const plain = toPermissionRequestUpdate("r", "c", base);
    expect(plain.human).toBeUndefined();
    expect(plain.kind).toBeUndefined();
    for (const kind of ["container_share", "desktop_action"] as const) {
      const u = toPermissionRequestUpdate("r", "c", { ...base, kind });
      expect(u.human).toBe(true);
      expect(u.kind).toBe(kind);
    }
    // browser-asks-simplify D1: a browser act is human only when the browser marks it so.
    const act = toPermissionRequestUpdate("r", "c", { ...base, kind: "browser_action" });
    expect(act.human).toBeUndefined();
    expect(act.kind).toBe("browser_action");
    const hard = { ...base, kind: "browser_action" as const, human: true as const };
    expect(toPermissionRequestUpdate("r", "c", hard).human).toBe(true);
  });

  test("the wire options carry meaning, never a response", () => {
    const u = toPermissionRequestUpdate("r", "c", base);
    expect(u.options).toEqual([
      { optionId: "allow_once", name: "Allow once", role: "allow", quick: true },
      {
        optionId: "allow_always",
        name: "Allow for the rest of this session",
        role: "allow",
        lasting: true,
      },
      { optionId: "reject_once", name: "Deny", role: "deny", quick: true },
      { optionId: "reply", name: "No, let's talk about it", role: "reply" },
    ]);
    expect(u.reply).toBeDefined();
    // No reply-role option → the update says the daemon takes no reply.
    const silent = toPermissionRequestUpdate("r", "c", {
      ...base,
      options: standardOptions(base, false),
    });
    expect(silent.reply).toBeUndefined();
  });
});

describe("what the phone draws by (generic-ask-phone)", () => {
  test("the reply words ride the update", () => {
    expect(toPermissionRequestUpdate("r", "c", base).reply).toEqual({
      maxChars: expect.any(Number),
      placeholder: "Tell it what to do instead",
      send: "Send reply",
    });
  });

  test("the desktop lease is the accent option, and only it", () => {
    const u = toPermissionRequestUpdate("r", "c", {
      ...base,
      kind: "desktop_action",
      desktopLease: true,
    });
    expect(u.options.filter((o) => o.primary).map((o) => o.optionId)).toEqual(["desktop_lease"]);
  });

  test("every standard set is still a valid set", () => {
    const sets: PermissionRequest[] = [
      base,
      { ...base, kind: "container_share" },
      { ...base, kind: "desktop_action" },
      { ...base, kind: "desktop_action", desktopLease: true },
      { ...base, kind: "app_publish", appSync: true },
      { ...base, kind: "browser_action" },
    ];
    for (const req of sets) {
      expect(validateAskChoices(standardOptions(req))).toBeNull();
    }
  });
});

describe("the two lock-screen projections (role + flags since generic-ask-quick)", () => {
  const o = (extra: Partial<PermissionOption>): PermissionOption => ({
    optionId: "x",
    name: "X",
    role: "allow",
    ...extra,
  });

  test("a danger, reply or unknown-role option is never carried", () => {
    for (const bad of [
      o({ danger: { risk: "r" } }),
      o({ role: "reply" }),
      o({ role: "escalate" }),
    ]) {
      expect(pushAskOptions([bad])).toEqual([]);
      expect(liveActivityAskOptions([bad])).toEqual([]);
    }
  });

  test("every standard set keeps today's members, with their flags (reply dropped)", () => {
    const rows = (req: PermissionRequest) =>
      pushAskOptions(toPermissionRequestUpdate("r", "c", req).options).map((p) => [
        p.optionId,
        p.role,
        p.quick === true,
        p.lasting === true,
        p.field === true,
      ]);
    expect(rows(base)).toEqual([
      ["allow_once", "allow", true, false, false],
      ["allow_always", "allow", false, true, false],
      ["reject_once", "deny", true, false, false],
    ]);
    expect(rows({ ...base, kind: "container_share" })).toEqual([
      ["share_link", "allow", true, false, false],
      ["share_public", "allow", false, false, false],
      ["reject_once", "deny", true, false, false],
    ]);
    expect(rows({ ...base, kind: "desktop_action", desktopLease: true })).toEqual([
      ["allow_once", "allow", true, false, false],
      ["desktop_lease", "allow", false, false, true],
      ["reject_once", "deny", true, false, false],
    ]);
    // «Keep updated» is lasting: it leaves the lock screen (stricter than before).
    expect(
      liveActivityAskOptions(
        toPermissionRequestUpdate("r", "c", { ...base, kind: "app_publish", appSync: true })
          .options,
      ).map((p) => p.optionId),
    ).toEqual(["allow_once", "reject_once"]);
  });
});

// --- over the real Connection --------------------------------------------

const GO = { turnId: "t1", content: [{ type: "text", text: "go" }] };
const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

const DECLARED: AskChoice[] = [
  { id: "no", role: "deny", label: "No", quick: true, response: { allowed: false } },
  { id: "why", role: "reply", label: "Talk", response: { allowed: false } },
  {
    id: "mins",
    role: "allow",
    label: "For a while",
    field: { kind: "minutes", min: 5, max: 60, default: 10, unit: "min" },
    response: { allowed: true, scope: "once", choice: "lease" },
  },
  {
    id: "risky",
    role: "allow",
    label: "Anyway…",
    danger: { risk: "r" },
    response: { allowed: true, scope: "once" },
  },
];

function rig(request: PermissionRequest) {
  const answers: PermissionResponse[] = [];
  let calls = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      if (calls++ === 0) {
        yield { type: "tool_call", toolCall: { id: "c1", name: "ask", arguments: "{}" } };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/p",
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      tools.register({
        name: "ask",
        description: "asks with a declared set",
        inputSchema: z.object({}),
        permission: "none",
        execute: async (_input, ctx) => {
          answers.push(
            await permissions.request(request, {
              toolCallId: ctx.toolCallId ?? "c1",
              origin: "call",
              signal: ctx.signal,
            }),
          );
          return { content: "done" };
        },
      });
      const agent = new Agent({
        model,
        tools,
        env: {
          id: "noop",
          exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
          readFile: async () => "",
          writeFile: async () => {},
        },
        requestPermission: (req, options) => permissions.request(req, options),
      });
      return { agent, permissions };
    },
  });
  const connect = async () => {
    const [d, c] = createChannelPair();
    connections.push(new Connection(d, host));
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
      clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
    });
    const call = <T>(method: string, params: Record<string, unknown> = {}) =>
      client.request(method, { sessionId: "S", ...params }) as Promise<T>;
    const ask = () =>
      updates.flatMap((u) =>
        u.update.type === "permission_request" ? [u.update as PermissionRequestUpdate] : [],
      )[0];
    const resolved = () => updates.some((u) => u.update.type === "permission_resolved");
    await call("session/open", { create: true });
    await call("session/prompt", GO);
    return { call, ask, resolved, updates };
  };
  return { answers, connect };
}

const invalidParams = async (p: Promise<unknown>) => {
  const error = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error instanceof RpcError && error.code).toBe(JsonRpcErrorCode.InvalidParams);
};

describe("a declared set over the wire", () => {
  test("served as declared; malformed answers are InvalidParams and the ask stays pending", async () => {
    const { answers, connect } = rig({ ...base, kind: "container_share", options: DECLARED });
    const s = await connect();
    await until(() => s.ask() !== undefined);
    const ask = s.ask() as PermissionRequestUpdate;
    expect(ask.options.map((o) => o.optionId)).toEqual(["no", "why", "mins", "risky"]);
    const answer = (optionId: string, extra: Record<string, unknown> = {}) =>
      s.call("session/resolve_permission", { requestId: ask.requestId, optionId, ...extra });
    await invalidParams(answer("allow_once")); // not offered
    await invalidParams(answer("no", { message: "because" })); // words on a non-reply option
    await invalidParams(answer("risky", { value: 10 })); // a value on a non-field option
    await invalidParams(answer("mins", { value: 61 })); // out of the field's bounds
    await invalidParams(answer("mins", { value: 4 }));
    await invalidParams(answer("mins", { value: 7.5 })); // not an integer
    expect(s.resolved()).toBe(false);
    expect(answers).toEqual([]);
    await answer("mins", { value: 30 });
    await until(() => answers.length === 1);
    expect(answers[0]).toEqual({ allowed: true, scope: "once", choice: "lease", value: 30 });
  });

  test("the reply option carries the words with its declared refusal", async () => {
    const { answers, connect } = rig({ ...base, kind: "container_share", options: DECLARED });
    const s = await connect();
    await until(() => s.ask() !== undefined);
    const ask = s.ask() as PermissionRequestUpdate;
    await s.call("session/resolve_permission", {
      requestId: ask.requestId,
      optionId: "why",
      message: "not now",
    });
    await until(() => answers.length === 1);
    expect(answers[0]).toEqual({ allowed: false, message: "not now" });
  });

  test("an invalid set is never raised: the call is refused with the reason", async () => {
    const bad: AskChoice[] = [
      { id: "no", role: "deny", label: "No", response: { allowed: false } },
      {
        id: "risky",
        role: "allow",
        label: "Anyway",
        quick: true,
        danger: { risk: "r" },
        response: { allowed: true, scope: "once" },
      },
    ];
    const { answers, connect } = rig({ ...base, options: bad });
    const s = await connect();
    await until(() => answers.length === 1);
    expect(answers[0]?.allowed).toBe(false);
    expect(answers[0]?.reason).toContain("invalid ask options");
    expect(s.ask()).toBeUndefined();
  });
});
