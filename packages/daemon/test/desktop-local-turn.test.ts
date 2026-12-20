/**
 * feat/desktop-whole-pc T3 (D4 clause 1): WHERE the running turn came from. Only
 * a turn accepted from a token client on this computer is local; the phone, a
 * browser, an external caller, a remote token, a wake and a finished turn are not.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { type ModelProvider, PermissionBroker, type StreamEvent } from "@tentacle/core";
import { KNOWN_UPDATE_TYPES, PROTOCOL_VERSION } from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { until } from "../../client/test/support/fakes.ts";
import { Connection, type ConnectionOptions } from "../src/connection.ts";
import { SessionHost } from "../src/session-host.ts";
import { startWsServer } from "../src/ws-server.ts";

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

/** A daemon whose one tool records what `desktopLocal` says while its turn runs. */
function rig(gate?: Promise<void>) {
  const local: boolean[] = [];
  const own: boolean[] = [];
  const noTurn: boolean[] = [];
  const model: ModelProvider = {
    id: "model",
    async *stream(request): AsyncIterable<StreamEvent> {
      // One tool call per turn, then a plain answer (a steer may follow the result).
      if (!request.messages.slice(-2).some((m) => m.role === "tool")) {
        if (gate !== undefined) await gate;
        yield { type: "tool_call", toolCall: { id: "c1", name: "where", arguments: "{}" } };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/desktop-local-turn",
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      tools.register({
        name: "where",
        description: "records the turn's origin",
        inputSchema: z.object({}),
        permission: "none",
        execute: async (_input, ctx) => {
          local.push(context.desktopLocal?.(ctx.turnId ?? "") === true);
          own.push(context.desktopOwn?.(ctx.turnId ?? "") === true);
          noTurn.push(context.desktopLocal?.("") === true);
          return { content: "ok" };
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
  const connect = async (options: ConnectionOptions) => {
    const [d, c] = createChannelPair();
    connections.push(new Connection(d, host, undefined, options));
    const client = new RpcPeer(c, {
      onNotification: () => {},
      onRequest: async (method) => {
        throw new Error(`unexpected request ${method}`);
      },
    });
    await client.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
    });
    return (method: string, params: Record<string, unknown> = {}) =>
      client.request(method, { sessionId: "S", ...params });
  };
  return { host, connect, local, own, noTurn };
}

const go = (turnId: string) => ({ turnId, content: [{ type: "text", text: "go" }] });

/** One turn from one connection: what the tool saw. */
async function originOf(options: ConnectionOptions): Promise<readonly boolean[]> {
  const r = rig();
  const request = await r.connect(options);
  await request("session/open", { create: true });
  await request("session/prompt", go("t1"));
  await until(() => r.local.length === 1);
  return r.local;
}

describe("desktopLocal: was the running turn started at this computer?", () => {
  test("a token client on this computer: yes", async () => {
    expect(await originOf({ local: true })).toEqual([true]);
  });

  // Each also CLAIMS `local: true` (or omits it): the principal decides first.
  const remote: readonly (readonly [string, ConnectionOptions])[] = [
    ["a token client elsewhere", {}],
    ["a paired device", { principal: { kind: "device", id: "d1" } }],
    [
      "a paired device whose socket is loopback",
      {
        local: true,
        principal: { kind: "device", id: "d1" },
      },
    ],
    ["an external caller", { local: true, external: true }],
  ];
  for (const [name, options] of remote) {
    test(`${name}: no`, async () => {
      expect(await originOf(options)).toEqual([false]);
    });
  }

  test("a call with no turn id, and a turn that is over, are never local", async () => {
    const r = rig();
    const request = await r.connect({ local: true });
    await request("session/open", { create: true });
    await request("session/prompt", go("t1"));
    await until(() => r.local.length === 1);
    expect(r.noTurn).toEqual([false]);
    await until(() => r.host.get("S")?.desktopLocal("any") === false);
  });

  test("the next turn earns it again: a phone's turn after a local one is not local", async () => {
    const r = rig();
    const tui = await r.connect({ local: true });
    const phone = await r.connect({ principal: { kind: "device", id: "d1" } });
    await tui("session/open", { create: true });
    await phone("session/open", { create: true });
    await tui("session/prompt", go("t1"));
    await until(() => r.local.length === 1);
    await until(() => r.host.get("S")?.desktopLocal("any") === false);
    await phone("session/prompt", go("t2"));
    await until(() => r.local.length === 2);
    expect(r.local).toEqual([true, false]);
  });

  test("a local send-now over the phone's turn is local: the mark is the new turn's", async () => {
    let release = (): void => {};
    const r = rig(
      new Promise<void>((resolve) => {
        release = () => resolve();
      }),
    );
    const tui = await r.connect({ local: true });
    const phone = await r.connect({ principal: { kind: "device", id: "d1" } });
    await phone("session/open", { create: true });
    await tui("session/open", { create: true });
    await phone("session/prompt", go("t1"));
    expect(r.host.get("S")?.desktopLocal("any")).toBe(false);
    await tui("session/send_now", {
      turnId: "t2",
      interrupt: { kind: "turn", turnId: "t1" },
      messages: [{ id: "m1", text: "now" }],
    });
    release();
    await until(() => r.local.length === 1);
    expect(r.local).toEqual([true]);
  });

  test("the plain route tells the session its loopback peer is on this computer", async () => {
    const r = rig();
    const server = startWsServer({ host: "127.0.0.1", port: 0, sessionHost: r.host });
    const ws = new WebSocket(server.url);
    try {
      await until(() => ws.readyState === WebSocket.OPEN);
      const send = (id: number, method: string, params: Record<string, unknown>) =>
        ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      send(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
      });
      send(2, "session/open", { sessionId: "S", create: true });
      await until(() => r.host.get("S") !== undefined);
      send(3, "session/prompt", { sessionId: "S", ...go("t1") });
      await until(() => r.local.length === 1);
      expect(r.local).toEqual([true]);
    } finally {
      ws.close();
      server.stop();
    }
  });

  // Review round 1 finding 4. Mutation: `local: true` on the plain route → red.
  test("the plain route: a token client at a LAN address is not on this computer", async () => {
    const r = rig();
    const server = startWsServer({
      host: "127.0.0.1",
      port: 0,
      sessionHost: r.host,
      token: "tok",
      peerAddress: () => "192.0.2.7",
    });
    const ws = new WebSocket(server.url, {
      headers: { authorization: "Bearer tok" },
    } as never);
    try {
      await until(() => ws.readyState === WebSocket.OPEN);
      const send = (id: number, method: string, params: Record<string, unknown>) =>
        ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      send(1, "initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { streaming: true, updates: [...KNOWN_UPDATE_TYPES] },
      });
      send(2, "session/open", { sessionId: "S", create: true });
      await until(() => r.host.get("S") !== undefined);
      send(3, "session/prompt", { sessionId: "S", ...go("t1") });
      await until(() => r.local.length === 1);
      expect(r.local).toEqual([false]);
    } finally {
      ws.close();
      server.stop();
    }
  });

  // Review round 1 finding 3 (D5: phone-driven suspends). Mutation: drop the
  // `remote` delete in `HostedSession.enqueue` → red.
  test("a phone steer takes the local mark off the turn it enters", async () => {
    let release = (): void => {};
    const r = rig(
      new Promise<void>((resolve) => {
        release = () => resolve();
      }),
    );
    const tui = await r.connect({ local: true });
    const phone = await r.connect({ principal: { kind: "device", id: "d1" } });
    await tui("session/open", { create: true });
    await phone("session/open", { create: true });
    await tui("session/prompt", go("t1"));
    expect(r.host.get("S")?.desktopLocal("any")).toBe(true);
    await phone("session/enqueue", { id: "e1", turnId: "t1", text: "steer" });
    expect(r.host.get("S")?.desktopLocal("any")).toBe(false);
    release();
    await until(() => r.local.length === 1);
    expect(r.local).toEqual([false]);
  });

  // Review round 2 (F3's second half). Mutation: drop the `remote` delete in
  // `enqueue`'s reserved-successor branch → red.
  test("a phone steer into a reserved local send-now takes its mark off", async () => {
    let release = (): void => {};
    const r = rig(
      new Promise<void>((resolve) => {
        release = () => resolve();
      }),
    );
    const tui = await r.connect({ local: true });
    const phone = await r.connect({ principal: { kind: "device", id: "d1" } });
    await phone("session/open", { create: true });
    await tui("session/open", { create: true });
    await phone("session/prompt", go("t1"));
    await tui("session/send_now", {
      turnId: "t2",
      interrupt: { kind: "turn", turnId: "t1" },
      messages: [{ id: "m1", text: "now" }],
    });
    await phone("session/enqueue", { id: "e1", turnId: "t2", text: "steer" });
    release();
    await until(() => r.local.length === 1);
    expect(r.local).toEqual([false]);
  });

  test("a local steer never gives the mark back", async () => {
    const r = rig(new Promise<void>(() => {}));
    const tui = await r.connect({ local: true });
    const phone = await r.connect({ principal: { kind: "device", id: "d1" } });
    await tui("session/open", { create: true });
    await phone("session/open", { create: true });
    await tui("session/prompt", go("t1"));
    await phone("session/enqueue", { id: "e1", turnId: "t1", text: "steer" });
    await tui("session/enqueue", { id: "e2", turnId: "t1", text: "again" });
    expect(r.host.get("S")?.desktopLocal("any")).toBe(false);
  });

  test("a local steer keeps a local turn local", async () => {
    let release = (): void => {};
    const r = rig(
      new Promise<void>((resolve) => {
        release = () => resolve();
      }),
    );
    const tui = await r.connect({ local: true });
    await tui("session/open", { create: true });
    await tui("session/prompt", go("t1"));
    await tui("session/enqueue", { id: "e1", turnId: "t1", text: "steer" });
    release();
    await until(() => r.local.length === 1);
    expect(r.local).toEqual([true]);
  });

  test("a local steer does not make the phone's turn local", async () => {
    let release = (): void => {};
    const r = rig(
      new Promise<void>((resolve) => {
        release = () => resolve();
      }),
    );
    const tui = await r.connect({ local: true });
    const phone = await r.connect({ principal: { kind: "device", id: "d1" } });
    await phone("session/open", { create: true });
    await tui("session/open", { create: true });
    await phone("session/prompt", go("t1"));
    await tui("session/enqueue", { id: "e1", turnId: "t1", text: "steer" });
    release();
    await until(() => r.local.length === 1);
    expect(r.local).toEqual([false]);
  });
});

/**
 * feat/desktop-whole-pc P4: whose turn it is, auto-accept on or off. The phone is the
 * person too; an external caller, a browser guest and a turn one of them wrote into are not.
 */
describe("desktopOwn: is the running turn the person's own?", () => {
  const held = () => {
    let release = (): void => {};
    const r = rig(
      new Promise<void>((resolve) => {
        release = () => resolve();
      }),
    );
    return { r, release: () => release() };
  };

  const cases: readonly (readonly [string, ConnectionOptions, boolean])[] = [
    ["a token client on this computer", { local: true }, true],
    ["the paired phone", { principal: { kind: "device", id: "d1" } }, true],
    ["an external caller", { local: true, external: true }, false],
  ];
  for (const [name, options, want] of cases) {
    test(`${name}: ${want ? "yes" : "no"}, with auto-accept off`, async () => {
      const r = rig();
      const request = await r.connect(options);
      await request("session/open", { create: true });
      await request("session/prompt", go("t1"));
      await until(() => r.own.length === 1);
      expect(r.own).toEqual([want]);
      // A turn that is over, and a call with no turn (a sub-agent's), are nobody's.
      await until(() => r.host.get("S")?.desktopOwn("any") === false);
    });
  }

  test("no turn id: nobody's", async () => {
    const { r } = held();
    const tui = await r.connect({ local: true });
    await tui("session/open", { create: true });
    await tui("session/prompt", go("t1"));
    expect(r.host.get("S")?.desktopOwn("any")).toBe(true);
    expect(r.host.get("S")?.desktopOwn("")).toBe(false);
  });

  // Mutation: the steer's origin not passed → the external one stays the person's → red.
  test("an external caller's steer takes it off the person's turn, the phone's does not", async () => {
    const { r, release } = held();
    const tui = await r.connect({ local: true });
    const phone = await r.connect({ principal: { kind: "device", id: "d1" } });
    const other = await r.connect({ local: true, external: true });
    for (const c of [tui, phone, other]) await c("session/open", { create: true });
    await tui("session/prompt", go("t1"));
    await phone("session/enqueue", { id: "e1", turnId: "t1", text: "steer" });
    expect(r.host.get("S")?.desktopOwn("any")).toBe(true);
    await other("session/enqueue", { id: "e2", turnId: "t1", text: "steer" });
    expect(r.host.get("S")?.desktopOwn("any")).toBe(false);
    // The person's own steer does not give it back: the text is still in the turn.
    await tui("session/enqueue", { id: "e3", turnId: "t1", text: "go on" });
    release();
    // The steers may cost one more round: every act of the turn gets the same answer.
    await until(() => r.own.length > 0 && r.host.get("S")?.desktopLocal("any") === false);
    expect(r.own).not.toContain(true);
  });

  test("nor is a send-now an external caller wrote into before it started", async () => {
    const { r, release } = held();
    const tui = await r.connect({ local: true });
    const other = await r.connect({ local: true, external: true });
    for (const c of [tui, other]) await c("session/open", { create: true });
    await tui("session/prompt", go("t1"));
    await tui("session/send_now", {
      turnId: "t2",
      interrupt: { kind: "turn", turnId: "t1" },
      messages: [{ id: "m1", text: "now" }],
    });
    await other("session/enqueue", { id: "e1", turnId: "t2", text: "steer" });
    release();
    // The steers may cost one more round: every act of the turn gets the same answer.
    await until(() => r.own.length > 0 && r.host.get("S")?.desktopLocal("any") === false);
    expect(r.own).not.toContain(true);
  });
});
