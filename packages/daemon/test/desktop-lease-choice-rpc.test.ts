/**
 * The desktop lease's ANSWER, end to end (docs/feat/desktop-control-d4b.md):
 * through a real `Connection` and `SessionHost`, a raw
 * `session/resolve_permission` carrying `desktop_lease` must reach the asking
 * tool as `choice:"lease"`, `allow_once` must reach it with NO choice, and
 * `desktop_lease` on a HARD ask must be refused with the ask left pending.
 *
 * The three surfaces (TUI, phone, relay) all send an option id; this is the one
 * place that id becomes the response the tool's gate reads, so the mapping is
 * pinned here rather than in each UI.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  DESKTOP_ACTION_TOOL,
  type ModelProvider,
  PermissionBroker,
  type PermissionResponse,
  type StreamEvent,
} from "@tentacle/core";
import {
  DESKTOP_LEASE_OPTION,
  DomainErrorCode,
  JsonRpcErrorCode,
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { until } from "../../client/test/support/fakes.ts";
import { Connection } from "../src/connection.ts";
import { SessionHost } from "../src/session-host.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

const GO = { turnId: "t1", content: [{ type: "text", text: "go" }] };

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

/**
 * A session whose one tool asks a desktop action — a GRANT ask by default (the
 * shape `desktopAskRequest` builds when a lease may be opened), or a HARD one
 * (`lease: false`, no `desktopLease`, so the daemon offers two options).
 */
function rig(lease = true) {
  const store = new SpyDaemonStore();
  const persister = new SessionPersister({ store, cwd: "/tmp/p", model: "m", onError: () => {} });
  /** Every answer the asking tool's gate received, in order. */
  const answers: PermissionResponse[] = [];
  let calls = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      if (calls++ === 0) {
        yield { type: "tool_call", toolCall: { id: "c1", name: "peek", arguments: "{}" } };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/p",
    persister,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      tools.register({
        name: "peek",
        description: "asks like a desktop tool",
        inputSchema: z.object({}),
        permission: "none",
        execute: async (_input, ctx) => {
          // `desktopLease` is process-internal (never on the wire): the offered
          // `desktop_lease` option is the only thing a client can see.
          answers.push(
            await permissions.request(
              {
                kind: "desktop_action",
                tool: DESKTOP_ACTION_TOOL,
                level: "ask",
                title: lease ? "Click" : "Click — asked every time: password",
                input: {},
                ...(lease ? { desktopLease: true as const } : {}),
              },
              { toolCallId: ctx.toolCallId ?? "c1", origin: "call", signal: ctx.signal },
            ),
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
    const connection = new Connection(d, host);
    connections.push(connection);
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
    const request = <T>(method: string, params: Record<string, unknown> = {}) =>
      client.request(method, { sessionId: "S", ...params }) as Promise<T>;
    const ask = () =>
      updates.flatMap((u) =>
        u.update.type === "permission_request" ? [u.update as PermissionRequestUpdate] : [],
      )[0];
    /** Open the session and drive its one ask onto the wire. */
    const asking = async (): Promise<PermissionRequestUpdate> => {
      await request("session/open", { create: true });
      await request("session/prompt", GO);
      await until(() => ask() !== undefined);
      return ask() as PermissionRequestUpdate;
    };
    return { request, ask, asking };
  };
  return { answers, connect };
}

describe("the option id the surfaces send, as the daemon reads it", () => {
  test("a grant ask offers Allow once · Allow 10 min · Deny, in that order", async () => {
    // Mutation: put the lease FIRST in `permissionOptions` → the Live Activity's
    // Approve (the first `allow_once`-kind option) would lend the window.
    const { connect } = rig();
    const phone = await connect();
    const ask = await phone.asking();
    expect(ask.options.map((o) => o.optionId)).toEqual([
      "allow_once",
      DESKTOP_LEASE_OPTION,
      "reject_once",
    ]);
    expect(ask.options.find((o) => o.optionId === DESKTOP_LEASE_OPTION)?.name).toBe("Allow 10 min");
    void phone.request("session/close");
  });

  test("`desktop_lease` reaches the tool as choice «lease»", async () => {
    // Mutation: `outcomeToResponse` maps `desktop_lease` like `allow_once` (no
    // choice) → the tool opens no lease and asks again on the next action.
    const r = rig();
    const phone = await r.connect();
    const ask = await phone.asking();
    await phone.request("session/resolve_permission", {
      requestId: ask.requestId,
      optionId: DESKTOP_LEASE_OPTION,
    });
    await until(() => r.answers.length === 1);
    expect(r.answers[0]).toEqual({ allowed: true, scope: "once", choice: "lease" });
    void phone.request("session/close");
  });

  test("`allow_once` reaches the tool WITHOUT a choice (the narrow answer)", async () => {
    // Mutation: default to the lease for any approval → a one-action answer
    // silently lends the window for 10 minutes.
    const r = rig();
    const phone = await r.connect();
    const ask = await phone.asking();
    await phone.request("session/resolve_permission", {
      requestId: ask.requestId,
      optionId: "allow_once",
    });
    await until(() => r.answers.length === 1);
    expect(r.answers[0]).toEqual({ allowed: true, scope: "once" });
    expect(r.answers[0]?.choice).toBeUndefined();
    void phone.request("session/close");
  });
});

describe("a hard ask cannot be answered with the lease", () => {
  test("`desktop_lease` is «option not offered», and the ask stays pending", async () => {
    // Three independent stops exist (client router, this daemon check, the tool's
    // `askable.grants`); this pins the DAEMON's: a forged frame changes nothing.
    const r = rig(false);
    const phone = await r.connect();
    const ask = await phone.asking();
    // A hard ask offers two options: nothing to choose the lease WITH.
    expect(ask.options.map((o) => o.optionId)).toEqual(["allow_once", "reject_once"]);
    await expect(
      phone.request("session/resolve_permission", {
        requestId: ask.requestId,
        optionId: DESKTOP_LEASE_OPTION,
      }),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.InvalidParams });
    // A malformed answer is never a decision: nothing reached the tool, and the
    // ask is still answerable.
    expect(r.answers).toEqual([]);
    await phone.request("session/resolve_permission", {
      requestId: ask.requestId,
      optionId: "allow_once",
    });
    await until(() => r.answers.length === 1);
    expect(r.answers[0]).toEqual({ allowed: true, scope: "once" });
    void phone.request("session/close");
  });
});

/**
 * docs/feat/desktop-control-d4c.md: the person's chosen duration rides the same
 * keyed answer, and only the lease's own option may carry one.
 */
describe("the lease duration on the answer (d4c)", () => {
  // Mutation: drop `leaseMinutes` from the settle → the tool always gets the
  // default ten minutes → red.
  test("`leaseMinutes: 60` reaches the tool as the lease's own duration", async () => {
    const r = rig();
    const phone = await r.connect();
    const ask = await phone.asking();
    await phone.request("session/resolve_permission", {
      requestId: ask.requestId,
      optionId: DESKTOP_LEASE_OPTION,
      leaseMinutes: 60,
    });
    await until(() => r.answers.length === 1);
    expect(r.answers[0]).toEqual({
      allowed: true,
      scope: "once",
      choice: "lease",
      leaseMinutes: 60,
    });
    void phone.request("session/close");
  });

  // Mutation: accept the field with any option → a «Allow once» with a forged
  // duration could still open a lease → red. OD6: InvalidParams, still pending.
  test("`leaseMinutes` with `allow_once` is InvalidParams, and the ask stays pending", async () => {
    const r = rig();
    const phone = await r.connect();
    const ask = await phone.asking();
    await expect(
      phone.request("session/resolve_permission", {
        requestId: ask.requestId,
        optionId: "allow_once",
        leaseMinutes: 60,
      }),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.InvalidParams });
    expect(r.answers).toEqual([]);
    // ... and the same ask still takes a real answer afterwards.
    await phone.request("session/resolve_permission", {
      requestId: ask.requestId,
      optionId: DESKTOP_LEASE_OPTION,
      leaseMinutes: 1,
    });
    await until(() => r.answers.length === 1);
    expect(r.answers[0]).toEqual({
      allowed: true,
      scope: "once",
      choice: "lease",
      leaseMinutes: 1,
    });
    void phone.request("session/close");
  });

  // The repeat key is WHICH answer settled the request, minutes included (OD6):
  // the same answer twice is the idempotent re-send a link drop produces, and
  // other minutes are a DIFFERENT answer — never a silent success (the person
  // thinks 120 was taken, the default 10 was granted).
  // Mutation: drop `settled.leaseMinutes === answer.leaseMinutes` from
  // `SettledAnswers.isRepeat` → the 120 min re-send resolves → red.
  test("a keyed re-send with OTHER minutes is PermissionNotPending, never a silent success", async () => {
    const r = rig();
    const phone = await r.connect();
    const ask = await phone.asking();
    await phone.request("session/resolve_permission", {
      requestId: ask.requestId,
      optionId: DESKTOP_LEASE_OPTION,
      leaseMinutes: 10,
    });
    await until(() => r.answers.length === 1);
    // The SAME answer again is the re-send a link drop produces: a success.
    await phone.request("session/resolve_permission", {
      requestId: ask.requestId,
      optionId: DESKTOP_LEASE_OPTION,
      leaseMinutes: 10,
    });
    // Other minutes are a DIFFERENT answer: refused, nothing reaches the tool.
    await expect(
      phone.request("session/resolve_permission", {
        requestId: ask.requestId,
        optionId: DESKTOP_LEASE_OPTION,
        leaseMinutes: 120,
      }),
    ).rejects.toMatchObject({ code: DomainErrorCode.PermissionNotPending });
    expect(r.answers).toEqual([
      { allowed: true, scope: "once", choice: "lease", leaseMinutes: 10 },
    ]);
    void phone.request("session/close");
  });

  // The schema is the first stop for a range the daemon would have to clamp.
  test("an out-of-range duration never reaches the tool", async () => {
    const r = rig();
    const phone = await r.connect();
    const ask = await phone.asking();
    for (const leaseMinutes of [0, 241, 1.5]) {
      await expect(
        phone.request("session/resolve_permission", {
          requestId: ask.requestId,
          optionId: DESKTOP_LEASE_OPTION,
          leaseMinutes,
        }),
      ).rejects.toMatchObject({ code: JsonRpcErrorCode.InvalidParams });
    }
    expect(r.answers).toEqual([]);
    void phone.request("session/close");
  });
});
