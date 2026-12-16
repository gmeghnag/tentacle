/**
 * Desktop control through a real `Connection` and `SessionHost`
 * (docs/feat/desktop-control-d4.md O3/O6): the `desktop_lease` update and
 * snapshot, who may call the three methods, whose id an extend carries, and the
 * ask's frozen preview. A fake port. Mutations: build the origin from params →
 * the forged-id test fails; drop the device check → the token tests fail.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { type ModelProvider, PermissionBroker, type StreamEvent } from "@tentacle/core";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  KNOWN_UPDATE_TYPES,
  type KnownSessionUpdateParams,
  Method,
  PROTOCOL_VERSION,
  type PermissionRequestUpdate,
  type SnapshotResult,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { z } from "zod";
import { until } from "../../client/test/support/fakes.ts";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import type { DesktopPort } from "../src/desktop-port.ts";
import { SessionHost } from "../src/session-host.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

const LEASE = {
  leaseId: "L1",
  holder: "proj · s",
  app: "Notes",
  title: "Scratch",
  windowId: "w1",
  expiresInMs: 540_000,
  extensions: 0,
};
/** feat/desktop-person-pause: the banner's paused state. */
const PAUSED = {
  pauseId: "P1",
  holder: "proj · s",
  app: "Notes",
  title: "Scratch",
  input: "pointer",
  endsInMs: 120_000,
  leaseId: "L1",
};
const SECRET = Buffer.from("PIXELS-OF-THE-WINDOW");
const GO = { turnId: "t1", content: [{ type: "text", text: "go" }] };

class FakePort implements DesktopPort {
  live = false;
  readonly listeners = new Set<(sessionId: string) => void>();
  readonly extends: unknown[][] = [];
  readonly stops: string[][] = [];
  readonly thumbs: unknown[][] = [];
  paused: typeof PAUSED | undefined;
  readonly answers: unknown[][] = [];
  leaseView() {
    return {
      ...(this.live ? { lease: LEASE } : {}),
      ...(this.paused !== undefined ? { paused: this.paused } : {}),
    };
  }
  async answerPause(...args: Parameters<NonNullable<DesktopPort["answerPause"]>>) {
    this.answers.push(args);
    return { ok: true };
  }
  watch(listener: (sessionId: string) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  change(sessionId: string, live: boolean) {
    this.live = live;
    for (const listener of this.listeners) listener(sessionId);
  }
  stop(sessionId: string, leaseId: string) {
    this.stops.push([sessionId, leaseId]);
    return leaseId === "L1";
  }
  extend(...args: Parameters<DesktopPort["extend"]>) {
    this.extends.push(args);
    return { ok: true, lease: LEASE };
  }
  async thumbnail(...args: Parameters<DesktopPort["thumbnail"]>) {
    this.thumbs.push(args);
    return { ok: true, unchanged: true };
  }
  async liveStart() {
    return { ok: false, reason: "disabled" as const };
  }
  liveStop() {
    return false;
  }
}

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

function rig() {
  const port = new FakePort();
  const store = new SpyDaemonStore();
  const persister = new SessionPersister({ store, cwd: "/tmp/p", model: "m", onError: () => {} });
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
    desktop: port,
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const tools = new ToolRegistry();
      tools.register({
        name: "peek",
        description: "asks like a desktop tool",
        inputSchema: z.object({}),
        permission: "none",
        execute: async (_input, ctx) => {
          await permissions.request(
            {
              kind: "desktop_action",
              tool: "desktop_action",
              level: "ask",
              title: "Click",
              input: {},
              preview: {
                mimeType: "image/png",
                data: new Uint8Array(SECRET),
                width: 3,
                height: 2,
                capturedAt: 7,
              },
            },
            { toolCallId: ctx.toolCallId ?? "c1", origin: "call", signal: ctx.signal },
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

  const connect = async (principal: ConnectionPrincipal = { kind: "device", id: "d1" }) => {
    const [d, c] = createChannelPair();
    const connection = new Connection(d, host, undefined, { principal });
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
    return {
      updates,
      request,
      open: () => request("session/open", { create: true }),
      snapshot: () => request<SnapshotResult>("session/snapshot"),
      leaseUpdates: () =>
        updates.flatMap((u) => (u.update.type === "desktop_lease" ? [u.update] : [])),
      ask: () =>
        updates.flatMap((u) =>
          u.update.type === "permission_request" ? [u.update as PermissionRequestUpdate] : [],
        )[0],
    };
  };
  return { port, store, persister, connect };
}

describe("the lease on the wire", () => {
  test("a change is sent whole, and the snapshot carries it", async () => {
    const r = rig();
    const phone = await r.connect();
    await phone.open();
    expect((await phone.snapshot()).desktopLease).toEqual({});
    r.port.change("other-session", true);
    r.port.change("S", true);
    await until(() => phone.leaseUpdates().length === 1);
    expect(phone.leaseUpdates()[0]).toEqual({ type: "desktop_lease", lease: LEASE });
    expect((await phone.snapshot()).desktopLease).toEqual({ lease: LEASE });
    r.port.change("S", false);
    await until(() => phone.leaseUpdates().length === 2);
    expect(phone.leaseUpdates()[1]).toEqual({ type: "desktop_lease" });
  });

  // A lease lives only inside a turn, so the replay is the running turn's.
  // Mutation: drop the re-emit at attach → one stale frame only → red.
  test("an attacher gets a fresh lease frame last", async () => {
    const r = rig();
    const first = await r.connect();
    await first.open();
    await first.request("session/prompt", GO);
    await until(() => first.ask() !== undefined);
    r.port.change("S", true);
    await until(() => first.leaseUpdates().length === 1);
    const second = await r.connect({ kind: "device", id: "d2" });
    await second.request("session/open", {});
    await until(() => second.leaseUpdates().length === 2);
    expect(second.leaseUpdates().at(-1)).toEqual({ type: "desktop_lease", lease: LEASE });
  });
});

describe("who may call", () => {
  const unauthorized = { code: DomainErrorCode.Unauthorized };

  test("extend and thumbnails are a device's alone; a token may stop", async () => {
    const r = rig();
    const token = await r.connect({ kind: "token" });
    await token.open();
    await expect(
      token.request(Method.DesktopLeaseExtend, { leaseId: "L1", seen: 0 }),
    ).rejects.toMatchObject(unauthorized);
    await expect(
      token.request(Method.DesktopThumbnail, { of: { kind: "lease", id: "L1" } }),
    ).rejects.toMatchObject(unauthorized);
    expect(r.port.extends).toEqual([]);
    expect(r.port.thumbs).toEqual([]);
    expect(await token.request<unknown>(Method.DesktopLeaseStop, { leaseId: "L1" })).toEqual({
      ok: true,
    });
    expect(await token.request<unknown>(Method.DesktopLeaseStop, { leaseId: "old" })).toEqual({
      ok: false,
      reason: "no-lease",
    });
    expect(r.port.stops).toEqual([
      ["S", "L1"],
      ["S", "old"],
    ]);
  });

  test("the extending device is the socket's, whatever the params claim", async () => {
    const r = rig();
    const phone = await r.connect({ kind: "device", id: "real-device" });
    await phone.open();
    await phone.request(Method.DesktopLeaseExtend, {
      leaseId: "L1",
      seen: 2,
      deviceId: "forged",
      by: { kind: "indicator" },
    });
    expect(r.port.extends).toEqual([["S", "L1", { kind: "device", deviceId: "real-device" }, 2]]);
    await phone.request(Method.DesktopThumbnail, {
      of: { kind: "lease", id: "L1" },
      have: "h",
      window: "w9",
    });
    expect(r.port.thumbs).toEqual([["S", "L1", "h"]]);
  });

  test("a session not open on this connection is refused", async () => {
    const r = rig();
    const owner = await r.connect();
    await owner.open();
    const other = await r.connect({ kind: "device", id: "d2" });
    await expect(other.request(Method.DesktopLeaseStop, { leaseId: "L1" })).rejects.toThrow();
    expect(r.port.stops).toEqual([]);
  });
});

describe("the ask's preview", () => {
  test("served while pending, gone after; never on the wire or on disk", async () => {
    const r = rig();
    const phone = await r.connect();
    await phone.open();
    await phone.request("session/prompt", GO);
    await until(() => phone.ask() !== undefined);
    const ask = phone.ask() as PermissionRequestUpdate;
    expect(ask.preview).toEqual({ width: 3, height: 2 });

    const of = { kind: "ask", id: ask.requestId };
    const frame = await phone.request<{ hash: string; data: string }>(Method.DesktopThumbnail, {
      of,
    });
    expect(frame).toMatchObject({
      ok: true,
      mimeType: "image/png",
      data: SECRET.toString("base64"),
      width: 3,
      height: 2,
      capturedAt: 7,
    });
    expect(await phone.request<unknown>(Method.DesktopThumbnail, { of, have: frame.hash })).toEqual(
      {
        ok: true,
        unchanged: true,
      },
    );

    // Pending on disk, with no picture anywhere in the stream or the files.
    await r.persister.flush("S");
    const leaked = [
      SECRET.toString("base64"),
      SECRET.toString("utf8"),
      JSON.stringify(Array.from(SECRET)),
    ];
    const everything = JSON.stringify([phone.updates, [...r.store.files]]);
    expect(everything).toContain("requestedAt");
    for (const needle of leaked) expect(everything).not.toContain(needle);

    await phone.request("session/resolve_permission", {
      requestId: ask.requestId,
      optionId: "allow_once",
    });
    expect(await phone.request<unknown>(Method.DesktopThumbnail, { of })).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(r.port.thumbs).toEqual([]);
  });
});

/**
 * docs/feat/desktop-control-d4c.md: the phone's banner adds the minutes the
 * person typed, and the daemon hands them to the ONE lease store.
 */
describe("the extend's minutes (d4c)", () => {
  // Mutation: drop the 4th argument at the call site → the store always adds ten
  // minutes → red.
  test("the minutes the person typed reach the lease store", async () => {
    const r = rig();
    const phone = await r.connect({ kind: "device", id: "phone-1" });
    await phone.open();
    await phone.request(Method.DesktopLeaseExtend, { leaseId: "L1", seen: 0, minutes: 30 });
    expect(r.port.extends).toEqual([["S", "L1", { kind: "device", deviceId: "phone-1" }, 0, 30]]);
    // Absent: the store's own default, and the frame stays what it always was.
    await phone.request(Method.DesktopLeaseExtend, { leaseId: "L1", seen: 1 });
    expect(r.port.extends[1]).toEqual([
      "S",
      "L1",
      { kind: "device", deviceId: "phone-1" },
      1,
      undefined,
    ]);
  });

  // The schema is the first stop: a forged duration never reaches the store.
  test("an out-of-range duration is refused before the store sees it", async () => {
    const r = rig();
    const phone = await r.connect({ kind: "device", id: "phone-1" });
    await phone.open();
    for (const minutes of [0, 241, 1.5, "30"]) {
      await expect(
        phone.request(Method.DesktopLeaseExtend, { leaseId: "L1", seen: 0, minutes }),
      ).rejects.toMatchObject({ code: JsonRpcErrorCode.InvalidParams });
    }
    expect(r.port.extends).toEqual([]);
  });
});

describe("the person's pause (feat/desktop-person-pause T6)", () => {
  const unauthorized = { code: DomainErrorCode.Unauthorized };

  test("the desktop_lease update and the snapshot carry `paused` with endsInMs", async () => {
    const r = rig();
    const phone = await r.connect();
    await phone.open();
    r.port.paused = PAUSED;
    r.port.change("S", true);
    await until(() => phone.leaseUpdates().length === 1);
    expect(phone.leaseUpdates()[0]).toEqual({
      type: "desktop_lease",
      lease: LEASE,
      paused: PAUSED,
    });
    expect((await phone.snapshot()).desktopLease?.paused?.endsInMs).toBe(120_000);
  });

  // Mutation: let a token principal resume (drop `requireDesktopDevice`) → red.
  test("resume is a device's alone, named by the socket; a token may only stop", async () => {
    const r = rig();
    const token = await r.connect({ kind: "token" });
    await token.open();
    await expect(
      token.request(Method.DesktopPauseAnswer, { pauseId: "P1", answer: "resume" }),
    ).rejects.toMatchObject(unauthorized);
    expect(r.port.answers).toEqual([]);
    expect(
      await token.request<unknown>(Method.DesktopPauseAnswer, { pauseId: "P1", answer: "stop" }),
    ).toEqual({ ok: true });
    const phone = await r.connect({ kind: "device", id: "real-device" });
    await phone.request("session/open", {});
    expect(
      await phone.request<unknown>(Method.DesktopPauseAnswer, {
        pauseId: "P1",
        answer: "resume",
        by: { kind: "indicator" },
        deviceId: "forged",
      }),
    ).toEqual({ ok: true });
    expect(r.port.answers).toEqual([
      ["S", "P1", "stop", null],
      ["S", "P1", "resume", { kind: "device", deviceId: "real-device" }],
    ]);
  });

  test("an unknown answer is refused by the schema, reaching no port", async () => {
    const r = rig();
    const phone = await r.connect();
    await phone.open();
    await expect(
      phone.request(Method.DesktopPauseAnswer, { pauseId: "P1", answer: "extend" }),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.InvalidParams });
    expect(r.port.answers).toEqual([]);
  });
});
