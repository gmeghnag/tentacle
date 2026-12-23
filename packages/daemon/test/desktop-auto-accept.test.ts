/**
 * feat/desktop-auto-accept D2/D3 (T4–T6): WHO may lend the person's desktop.
 * The one seam is `AgentContext.desktopAuto(turnId)` — the tool asks it, the
 * daemon answers from its LIVE `autoAccept` AND a turn id it positively started
 * for a non-external connection. Everything else fails closed: an external
 * caller's turn, a turn nobody prompted, a turn that is over.
 *
 * Mutations (each turns a test below red): drop the `external` guard in
 * `Connection.ownTurn` → T5; answer from `autoAccept` alone → T5 and T6; read
 * the turn id the tool did not get (`ctx.turnId`) → T4.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { type Guard, type ModelProvider, PermissionBroker, type StreamEvent } from "@tentacle/core";
import {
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
import type { DesktopPort } from "../src/desktop-port.ts";
import { SessionHost } from "../src/session-host.ts";

/** A decision guard that is never asked here (S2 only checks it is HELD). */
const fakeGuard = {
  endpoint: "000000000000",
  check: async () => ({ verdict: "block", cause: "unavailable", latencyMs: 0 }),
} as unknown as Guard;

const GO = { turnId: "t1", content: [{ type: "text", text: "go" }] };

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

/**
 * A daemon whose ONE tool records what `desktopAuto` said about ITS OWN turn
 * (P6: the agent fills `ctx.turnId`), and raises the desktop ask when it is not
 * lent — exactly the shape every acting desktop tool has.
 */
function rig(
  over: {
    readonly gate?: Promise<void>;
    /** `serve` (answers its own asks), with or without a decision guard. */
    readonly serve?: { readonly guard: boolean };
  } = {},
) {
  const offs: string[] = [];
  const lent: boolean[] = [];
  const noTurn: boolean[] = [];
  const named: boolean[] = [];
  const seenTurns: string[] = [];
  let rounds = 0;
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      // ONE tool call per turn, then a plain answer: exactly one `lend` per prompt.
      if (rounds++ % 2 === 0) {
        // T11 holds the turn here, so a steer can arrive while it runs.
        if (over.gate !== undefined) await over.gate;
        yield { type: "tool_call", toolCall: { id: "c1", name: "lend", arguments: "{}" } };
      } else {
        yield { type: "text", delta: "ok" };
      }
      yield { type: "done" };
    },
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/desktop-auto-accept",
    sharedAutoAccept: true,
    desktop: {
      autoOff: (id: string) => offs.push(id),
      leaseView: () => ({}),
      watch: () => () => {},
      stop: () => false,
    } as unknown as DesktopPort,
    ...(over.serve !== undefined
      ? {
          answersAutoAccept: true,
          ...(over.serve.guard ? { guard: () => fakeGuard } : {}),
        }
      : {}),
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      tools.register({
        name: "lend",
        description: "asks like a desktop tool",
        inputSchema: z.object({}),
        permission: "none",
        execute: async (_input, ctx) => {
          const turnId = ctx.turnId ?? "";
          seenTurns.push(turnId);
          const auto = context.desktopAuto?.(turnId) === true;
          lent.push(auto);
          // Fail closed on a call with NO turn id, and on any other id: the
          // daemon answers for the turn in flight, never for a name.
          noTurn.push(context.desktopAuto?.("") === true);
          named.push(context.desktopAuto?.("t-someone-else") === true);
          if (auto) return { content: "lent" };
          await permissions.request(
            {
              kind: "desktop_action",
              tool: "desktop_action",
              level: "ask",
              title: "Click",
              input: {},
            },
            {
              toolCallId: ctx.toolCallId ?? "c1",
              origin: "call",
              ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
            },
          );
          return { content: "asked" };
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
  const connect = async (over: { readonly external?: true; readonly guard?: true } = {}) => {
    const [d, c] = createChannelPair();
    const connection = new Connection(
      d,
      host,
      undefined,
      over.external === true ? { external: true } : {},
    );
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
      clientCapabilities: {
        streaming: true,
        updates: [...KNOWN_UPDATE_TYPES],
        ...(over.guard === true ? { guard: true } : {}),
      },
    });
    const request = <T>(method: string, params: Record<string, unknown> = {}) =>
      client.request(method, { sessionId: "S", ...params }) as Promise<T>;
    const asks = () =>
      updates.flatMap((u) =>
        u.update.type === "permission_request" ? [u.update as PermissionRequestUpdate] : [],
      );
    const modes = () =>
      updates.flatMap((u) => (u.update.type === "auto_accept" ? [u.update.mode] : []));
    return {
      client,
      request,
      asks,
      modes,
      open: () => request("session/open", { create: true }),
    };
  };
  return { host, connect, lent, seenTurns, noTurn, named, offs };
}

/** Auto-accept ON, then one turn; resolve when it is over. */
async function turn(
  r: ReturnType<typeof rig>,
  client: Awaited<ReturnType<ReturnType<typeof rig>["connect"]>>,
) {
  await client.open();
  await client.request("session/set_auto_accept", { mode: "on" });
  await client.request("session/prompt", GO);
  await until(() => r.lent.length === 1);
}

describe("desktopAuto: the session's own turn, and only it", () => {
  // Mutation: read `autoAccept` alone (no `ownerTurns`) → this passes, T5/T6 fail;
  // read it as a cached field → the live-toggle half of T7 fails.
  test("T4 auto-accept ON + a prompt from a normal connection: lent, no ask", async () => {
    const r = rig();
    const client = await r.connect();
    await turn(r, client);
    // P6: the tool's own `ctx.turnId` is the daemon's turn — the one it vouched for.
    expect(r.seenTurns).toHaveLength(1);
    expect(r.seenTurns[0] ?? "").not.toBe("");
    expect(r.lent).toEqual([true]);
    // A tool with no turn id at all is never lent (D2, fail closed).
    expect(r.noTurn).toEqual([false]);
    expect(client.asks()).toEqual([]);
  });

  test("T4 auto-accept OFF: the same turn is asked, exactly as today", async () => {
    const r = rig();
    const client = await r.connect();
    await client.open();
    await client.request("session/prompt", GO);
    await until(() => r.lent.length === 1);
    expect(r.lent).toEqual([false]);
    await until(() => client.asks().length === 1);
    expect(client.asks()[0]?.tool).toBe("desktop_action");
  });

  // The STRUCTURAL exclusion (AGENTS §7): an A2A/MCP caller's connection is
  // built with `external: true`, so its turns are never the person's.
  // Mutation: drop `external: true` in external/session-driver.ts (or the guard
  // in `Connection.ownTurn`) → lent becomes [true] → red.
  test("T5 an external caller's turn is never lent, even with auto-accept ON", async () => {
    const r = rig();
    const external = await r.connect({ external: true });
    await turn(r, external);
    expect(r.lent).toEqual([false]);
    await until(() => external.asks().length === 1);
    // The ask is raised, and it stays the person's: `desktop_action` is
    // owner-only by construction (`EXTERNAL_ANSWER`, core), whatever a pod says.
    expect(external.asks()[0]?.tool).toBe("desktop_action");
  });

  // D2 fail-closed: a turn nobody positively started (a wake turn, a turn
  // resumed after a restart) is not lent.
  test("T6 no turn id, and a turn that is over, are never lent", async () => {
    const r = rig();
    const client = await r.connect();
    await turn(r, client);
    const hosted = r.host.get("S");
    const turnId = r.seenTurns[0] ?? "";
    expect(r.noTurn).toEqual([false]);
    // It answers for the turn IN FLIGHT (the agent's id is minted after the
    // daemon starts it), and that turn is now over: nothing is lent any more.
    await until(() => hosted?.desktopAuto(turnId) === false);
    expect(hosted?.desktopAuto("")).toBe(false);
    // The turn id is the agent's, not the daemon's: what the tool compares is
    // never a name the daemon could have vouched for (D3 O1).
    expect(turnId).not.toBe("t1");
  });

  // Review round 1, finding 1: the origin verdict belongs to the turn it was
  // given for. A re-sent prompt is answered from `knownTurn` — nothing starts,
  // so nothing may be marked, or the NEXT (external) turn inherits the loan.
  // Mutation: mark before/independently of acceptance (the old `ownTurnActive`
  // flag) → lent is [true, true] and the external turn runs unasked.
  test("T10 a re-sent, finished turn lends nothing to the next one", async () => {
    const r = rig();
    const owner = await r.connect();
    await turn(r, owner);
    expect(r.lent).toEqual([true]);
    // The owner re-sends the very same, already-finished turn id.
    await owner.request("session/prompt", GO);
    // An external caller's turn runs next: it is nobody's own loan.
    const external = await r.connect({ external: true });
    await external.open();
    await external.request("session/prompt", { ...GO, turnId: "t2" });
    await until(() => r.lent.length === 2);
    expect(r.lent).toEqual([true, false]);
    await until(() => external.asks().length === 1);
  });

  // Review round 1, finding 1 (second half): a STEER never starts a turn, so it
  // must not lend the turn it steers — even the owner's own steer, on an external
  // caller's turn. Mutation: mark on `enqueue` (the old code) → lent is [true].
  test("T11 an owner's steer does not lend an external caller's turn", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    const r = rig({ gate });
    const owner = await r.connect();
    await owner.open();
    await owner.request("session/set_auto_accept", { mode: "on" });
    const external = await r.connect({ external: true });
    await external.open();
    // `prompt` acks at once and the model is holding t2: the turn is running.
    await external.request("session/prompt", { ...GO, turnId: "t2" });
    await owner.request("session/enqueue", { id: "e1", turnId: "t2", text: "steer" });
    release();
    await until(() => r.lent.length === 1);
    expect(r.lent).toEqual([false]);
    await until(() => external.asks().length === 1);
  });

  // Review round 1, finding 2 (daemon half): the toolset's grant store voids a
  // session's grants when the switch's GENERATION moves. Mutation: drop
  // `autoAcceptEpoch += 1` (or bump it unconditionally) → this is red.
  test("T12 the switch's generation moves on every CHANGE, and only then", async () => {
    const r = rig();
    const client = await r.connect();
    await client.open();
    const hosted = r.host.get("S");
    expect(hosted?.desktopAutoEpoch()).toBe(0);
    await client.request("session/set_auto_accept", { mode: "on" });
    expect(hosted?.desktopAutoEpoch()).toBe(1);
    await client.request("session/set_auto_accept", { mode: "off" });
    await client.request("session/set_auto_accept", { mode: "on" });
    expect(hosted?.desktopAutoEpoch()).toBe(3);
    // The same value again is not a move: nothing already granted is voided.
    await client.request("session/set_auto_accept", { mode: "on" });
    expect(hosted?.desktopAutoEpoch()).toBe(3);
  });
});

describe("decision-guard D7/D11: the three-state switch", () => {
  test("D11 every mode change moves the generation; only a move that lends less ends the lease", async () => {
    // Mutation: `lendsLess` returning `after === "off"` only → on → guarded
    // keeps a lease lent under plain auto-accept running (red on `offs`).
    const r = rig();
    const client = await r.connect({ guard: true });
    await client.open();
    const hosted = r.host.get("S");
    const steps: Array<["off" | "on" | "guarded", number, number]> = [
      ["on", 1, 0],
      ["guarded", 2, 1], // on → guarded: lends less
      ["on", 3, 1], // guarded → on: lends more, never an autoOff
      ["guarded", 4, 2],
      ["off", 5, 3], // any → off
      ["guarded", 6, 3], // off → guarded: lends more
      ["guarded", 6, 3], // the same value: not a move
      ["off", 7, 4],
    ];
    for (const [mode, epoch, offs] of steps) {
      expect(await client.request<unknown>("session/set_auto_accept", { mode })).toEqual({ mode });
      expect(hosted?.desktopAutoEpoch()).toBe(epoch);
      expect(r.offs).toHaveLength(offs);
    }
  });

  test("`guarded` lends nothing until the desktop lend goes through the guard (review S1+S2 F4)", async () => {
    // Mutation: `desktopAuto` reading `autoAccept !== "off"` → a guarded turn
    // is lent with no guard asked (red: lent [true], no ask).
    const r = rig();
    const client = await r.connect({ guard: true });
    await client.open();
    await client.request("session/set_auto_accept", { mode: "guarded" });
    await client.request("session/prompt", GO);
    await until(() => r.lent.length === 1);
    expect(r.lent).toEqual([false]);
    await until(() => client.asks().length === 1);
    expect(client.asks()[0]?.tool).toBe("desktop_action");
  });

  test("D7 a worker accepts `guarded` only from a client that declared a guard: else InvalidParams, nothing moves", async () => {
    // Mutation: `acceptsGuarded` returning true → the set succeeds (red), a
    // `guarded` the laptop could not honour.
    const r = rig();
    const plain = await r.connect();
    await plain.open();
    await plain.request("session/set_auto_accept", { mode: "on" });
    const hosted = r.host.get("S");
    if (hosted === undefined) throw new Error("no session");
    const epoch = hosted.desktopAutoEpoch();
    await expect(plain.request("session/set_auto_accept", { mode: "guarded" })).rejects.toThrow(
      /cannot guard/,
    );
    // Never downgraded to `on`, never moved: the same mode, the same generation, no update.
    expect(hosted.autoAccept).toBe("on");
    expect(hosted.desktopAutoEpoch()).toBe(epoch);
    expect(plain.modes()).toEqual(["on"]);
    // The open seed is held to the same rule.
    await expect(
      plain.request("session/open", { sessionId: "S2", create: true, autoAccept: "guarded" }),
    ).rejects.toThrow(/cannot guard/);
    expect(r.host.get("S2")).toBeUndefined();
  });

  test("D7 a `serve` accepts `guarded` only while it holds a guard — whatever the client declares", async () => {
    const without = rig({ serve: { guard: false } });
    const a = await without.connect({ guard: true });
    await a.open();
    await expect(a.request("session/set_auto_accept", { mode: "guarded" })).rejects.toThrow(
      /cannot guard/,
    );
    expect(without.host.get("S")?.autoAccept).toBe("off");

    const withGuard = rig({ serve: { guard: true } });
    const b = await withGuard.connect();
    const opened = await b.open();
    expect(opened).toMatchObject({ guard: true });
    expect(await b.request<unknown>("session/set_auto_accept", { mode: "guarded" })).toEqual({
      mode: "guarded",
    });
    expect(withGuard.host.get("S")?.autoAccept).toBe("guarded");
  });
});
