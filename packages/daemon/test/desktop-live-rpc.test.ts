/**
 * Live video through a real `Connection` and `SessionHost`
 * (docs/feat/live-lv1c.md): who may start/stop, a session without a desktop
 * port (a pod / worker daemon) answers `gone`, and a connection that goes away
 * stops ONLY the streams it started. A spy port. Mutations: drop
 * `requireDesktopDevice` → the token test fails; stop every stream at close
 * (no owner) → the close test fails.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import { type ModelProvider, PermissionBroker, type StreamEvent } from "@tentacle/core";
import {
  type DesktopLiveStartResult,
  DomainErrorCode,
  KNOWN_UPDATE_TYPES,
  Method,
  PROTOCOL_VERSION,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { until } from "../../client/test/support/fakes.ts";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import type { DesktopPort } from "../src/desktop-port.ts";
import { SessionHost } from "../src/session-host.ts";
import { SessionPersister } from "../src/session-persister.ts";
import { SpyDaemonStore } from "./support/daemon-store-spy.ts";

class SpyPort implements DesktopPort {
  readonly starts: unknown[][] = [];
  readonly liveStops: unknown[][] = [];
  /** The current owner of the one stream (latest start wins). */
  owner: string | undefined;
  leaseView() {
    return {};
  }
  watch() {
    return () => {};
  }
  stop() {
    return false;
  }
  extend() {
    return { ok: false, reason: "no-lease" };
  }
  async thumbnail() {
    return { ok: false, reason: "gone" };
  }
  async liveStart(...args: Parameters<DesktopPort["liveStart"]>): Promise<DesktopLiveStartResult> {
    this.starts.push(args);
    this.owner = args[3];
    return { ok: true, answer: "v=0 answer" };
  }
  liveStop(...args: Parameters<DesktopPort["liveStop"]>) {
    this.liveStops.push(args);
    if (args[2] !== this.owner) return false;
    this.owner = undefined;
    return true;
  }
  readonly reports: unknown[][] = [];
  liveReport(...args: unknown[]) {
    this.reports.push(args);
    return true;
  }
  readonly ices: unknown[][] = [];
  async liveIce(sessionId: string, leaseId: string) {
    this.ices.push([sessionId, leaseId]);
    return {
      ok: true,
      servers: [{ urls: ["stun:h:3478"], username: "u", credential: "c" }],
      turn: "on" as const,
    };
  }
}

describe("desktop_live_ice (live-lv4)", () => {
  test("a token socket is refused; nothing reaches the port (no credential leaves)", async () => {
    const port = new SpyPort();
    const r = rig(port);
    const token = await r.connect({ kind: "token" });
    await expect(token.request(Method.DesktopLiveIce, { leaseId: "L1" })).rejects.toMatchObject({
      code: DomainErrorCode.Unauthorized,
    });
    expect(port.ices).toEqual([]);
  });

  test("a device gets the port's servers for its lease", async () => {
    const port = new SpyPort();
    const phone = await rig(port).connect();
    expect(await phone.request<unknown>(Method.DesktopLiveIce, { leaseId: "L1" })).toEqual({
      ok: true,
      servers: [{ urls: ["stun:h:3478"], username: "u", credential: "c" }],
      turn: "on",
    });
    expect(port.ices).toEqual([["S", "L1"]]);
  });

  test("no desktop port (a pod or worker) → gone", async () => {
    const phone = await rig(undefined).connect();
    expect(await phone.request<unknown>(Method.DesktopLiveIce, { leaseId: "L1" })).toEqual({
      ok: false,
      reason: "gone",
    });
  });
});

const connections: Connection[] = [];
afterEach(() => {
  for (const c of connections.splice(0)) c.close();
});

function rig(port: DesktopPort | undefined) {
  const store = new SpyDaemonStore();
  const persister = new SessionPersister({ store, cwd: "/tmp/p", model: "m", onError: () => {} });
  const model: ModelProvider = {
    id: "model",
    async *stream(): AsyncIterable<StreamEvent> {
      yield { type: "done" };
    },
  };
  const host = new SessionHost({
    defaultCwd: "/tmp/p",
    persister,
    ...(port ? { desktop: port } : {}),
    createAgent: (_cwd, context) => {
      const permissions = context.reuse?.permissions ?? new PermissionBroker();
      const agent = new Agent({
        model,
        tools: new ToolRegistry(),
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
    const client = new RpcPeer(c, {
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
    await request("session/open", { create: true });
    return { connection, request };
  };
  return { connect };
}

const OFFER = { leaseId: "L1", offer: "v=0 offer" };

describe("who may watch live", () => {
  test("a token socket is refused both methods; nothing reaches the port", async () => {
    const port = new SpyPort();
    const r = rig(port);
    const token = await r.connect({ kind: "token" });
    const unauthorized = { code: DomainErrorCode.Unauthorized };
    await expect(token.request(Method.DesktopLiveStart, OFFER)).rejects.toMatchObject(unauthorized);
    await expect(token.request(Method.DesktopLiveStop, { leaseId: "L1" })).rejects.toMatchObject(
      unauthorized,
    );
    expect(port.starts).toEqual([]);
    expect(port.liveStops).toEqual([]);
  });

  test("a device starts with the lease and offer; a window param is never passed", async () => {
    const port = new SpyPort();
    const r = rig(port);
    const phone = await r.connect();
    const result = await phone.request<unknown>(Method.DesktopLiveStart, {
      ...OFFER,
      windowId: "w9",
    });
    expect(result).toEqual({ ok: true, answer: "v=0 answer" });
    expect(port.starts.length).toBe(1);
    const [sessionId, leaseId, offer, owner] = port.starts[0] ?? [];
    expect([sessionId, leaseId, offer]).toEqual(["S", "L1", "v=0 offer"]);
    expect(typeof owner).toBe("string");
    expect(await phone.request<unknown>(Method.DesktopLiveStop, { leaseId: "L1" })).toEqual({
      ok: true,
    });
    expect(port.liveStops).toEqual([["S", "L1", owner, undefined]]);
  });

  // docs/fix/live-video-diagnostics.md
  test("the phone's stop reason reaches the port; an unknown one is absent", async () => {
    const port = new SpyPort();
    const phone = await rig(port).connect();
    await phone.request(Method.DesktopLiveStop, { leaseId: "L1", reason: "lost" });
    await phone.request(Method.DesktopLiveStop, { leaseId: "L1", reason: "because" });
    expect(port.liveStops.map((s) => s[3])).toEqual(["lost", undefined]);
  });

  // Owner 2026-12-17: the player's last numbers ride the stop, so ONE end
  // summary is complete with diagnostics off. Mutation: drop `report` in
  // connection.ts → the port sees undefined → red.
  test("the player's numbers reach the port on the stop, validated", async () => {
    const port = new SpyPort();
    const phone = await rig(port).connect();
    await phone.request(Method.DesktopLiveStart, OFFER);
    const report = { decoded: 40, bytes: 900, note: "free text", vw: -1 };
    await phone.request(Method.DesktopLiveStop, { leaseId: "L1", reason: "lost", report });
    expect(port.liveStops.map((s) => s[4])).toEqual([{ decoded: 40, bytes: 900 }]);
  });

  // Mutation: no `.catch(undefined)` on the stop's `report` → the whole stop is
  // refused → the stream would never be stopped → red.
  test("a malformed report never blocks the stop: it is dropped", async () => {
    const port = new SpyPort();
    const phone = await rig(port).connect();
    await phone.request(Method.DesktopLiveStop, { leaseId: "L1", reason: "lost", report: "x" });
    expect(port.liveStops.map((s) => s[4])).toEqual([undefined]);
  });

  test("a playback report: a device's reaches the port for its own owner id, validated", async () => {
    const port = new SpyPort();
    const phone = await rig(port).connect();
    await phone.request(Method.DesktopLiveStart, OFFER);
    const report = { decoded: 12, pc: "connected", ice: "made up", note: "free text", vw: -1 };
    expect(
      await phone.request<unknown>(Method.DesktopLiveReport, { leaseId: "L1", report }),
    ).toEqual({ ok: true });
    expect(port.reports).toEqual([["S", "L1", port.owner, { decoded: 12, pc: "connected" }]]);
  });

  test("a playback report from a token socket is refused like a start", async () => {
    const port = new SpyPort();
    const token = await rig(port).connect({ kind: "token" });
    await expect(
      token.request(Method.DesktopLiveReport, { leaseId: "L1", report: {} }),
    ).rejects.toMatchObject({ code: DomainErrorCode.Unauthorized });
    expect(port.reports).toEqual([]);
  });

  // docs/feat/live-video-hd.md: `quality` passes through; an old client (no
  // member) and any unknown value read as `auto` (undefined at the port).
  test("`quality` reaches the port; absent or unknown is auto", async () => {
    const port = new SpyPort();
    const r = rig(port);
    const phone = await r.connect();
    await phone.request(Method.DesktopLiveStart, { ...OFFER, quality: "hd" });
    await phone.request(Method.DesktopLiveStart, OFFER);
    await phone.request(Method.DesktopLiveStart, { ...OFFER, quality: "auto" });
    await phone.request(Method.DesktopLiveStart, { ...OFFER, quality: "ultra" });
    await phone.request(Method.DesktopLiveStart, { ...OFFER, quality: 7 });
    expect(port.starts.map((s) => s[4])).toEqual(["hd", undefined, "auto", undefined, undefined]);
  });

  test("an empty or oversize offer is refused before the port", async () => {
    const port = new SpyPort();
    const r = rig(port);
    const phone = await r.connect();
    await expect(
      phone.request(Method.DesktopLiveStart, { leaseId: "L1", offer: "" }),
    ).rejects.toBeDefined();
    await expect(
      phone.request(Method.DesktopLiveStart, { leaseId: "L1", offer: "x".repeat(16_385) }),
    ).rejects.toBeDefined();
    expect(port.starts).toEqual([]);
  });
});

describe("no desktop port (a pod or worker daemon)", () => {
  test("start answers `gone`, stop `{ok: false}`", async () => {
    const r = rig(undefined);
    const phone = await r.connect();
    expect(await phone.request<unknown>(Method.DesktopLiveStart, OFFER)).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(await phone.request<unknown>(Method.DesktopLiveStop, { leaseId: "L1" })).toEqual({
      ok: false,
    });
  });
});

describe("a connection that goes away", () => {
  test("stops only its own stream: a newer device's survives", async () => {
    const port = new SpyPort();
    const r = rig(port);
    const first = await r.connect({ kind: "device", id: "d1" });
    const second = await r.connect({ kind: "device", id: "d1" });
    await first.request(Method.DesktopLiveStart, OFFER);
    const firstOwner = port.owner;
    await second.request(Method.DesktopLiveStart, OFFER);
    const secondOwner = port.owner;
    expect(firstOwner).toBeDefined();
    // One device, two connections: the owner is the CONNECTION, never the device.
    expect(secondOwner).not.toBe(firstOwner);
    first.connection.close();
    await until(() => port.liveStops.length === 1);
    expect(port.liveStops).toEqual([["S", "L1", firstOwner, "detached"]]);
    expect(port.owner).toBe(secondOwner ?? "missing");
    second.connection.close();
    await until(() => port.liveStops.length === 2);
    expect(port.owner).toBeUndefined();
  });

  test("a connection that never started a stream stops nothing", async () => {
    const port = new SpyPort();
    const r = rig(port);
    const idle = await r.connect();
    idle.connection.close();
    expect(port.liveStops).toEqual([]);
  });
});
