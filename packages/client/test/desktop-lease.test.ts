/**
 * Desktop control in the client (docs/feat/desktop-control-d4.md): the lease
 * state reaches its own listeners (never a turn's stream, never
 * `unsupported`), the snapshot seeds it, an untrusted daemon's is dropped, and
 * an older daemon's missing methods read as "update the computer".
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { Method, Notification, PROTOCOL_VERSION } from "@tentacle/protocol";
import { RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { updateToEvent } from "../src/mapping.ts";
import {
  DESKTOP_OLD_DAEMON,
  RemoteClient,
  type SessionDesktopLeaseNotice,
} from "../src/remote-client.ts";
import { until } from "./support/fakes.ts";

const LEASE = {
  leaseId: "L1",
  holder: "proj · s1",
  app: "Notes",
  title: "Scratch",
  windowId: "w1",
  expiresInMs: 540_000,
  extensions: 0,
};

function fakeDaemon(
  snapshot: Record<string, unknown> = {},
  handlers: Record<string, (params: unknown) => unknown> = {},
) {
  const [daemonCh, clientCh] = createChannelPair();
  const sent: { method: string; params: unknown }[] = [];
  let seq = 0;
  const peer = new RpcPeer(daemonCh, {
    onRequest: async (method: string, params: unknown) => {
      sent.push({ method, params });
      if (method === Method.Initialize) {
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { tools: true, permissions: true },
        };
      }
      // A `resync` open is what makes the client read the snapshot.
      const resync = Object.keys(snapshot).length > 0;
      const cut = resync ? { since: { epoch: "e", seq: 0 } } : {};
      if (method === Method.Open) {
        return { sessionId: "s1", epoch: "e", created: !resync, resync, ...cut };
      }
      if (method === Method.Snapshot) return { messages: [], ...cut, ...snapshot };
      const handler = handlers[method];
      if (handler) return handler(params);
      const { JsonRpcErrorCode } = await import("@tentacle/protocol");
      throw new RpcError(JsonRpcErrorCode.MethodNotFound, method);
    },
  });
  const notify = (update: unknown): void => {
    peer.notify(Notification.SessionUpdate, { sessionId: "s1", seq: ++seq, update });
  };
  return { sent, notify, clientCh };
}

async function attach(d: ReturnType<typeof fakeDaemon>, daemonWakes = true) {
  const client = new RemoteClient(d.clientCh, new PermissionBroker(), undefined, {
    channelFactory: async () => {
      throw new Error("unused");
    },
    random: () => 0,
    daemonWakes,
  });
  await client.initialize();
  const notices: SessionDesktopLeaseNotice[] = [];
  client.onSessionDesktopLease((n) => notices.push(n));
  const session = client.newSession(undefined, "s1", undefined, { attach: {} });
  await session.open();
  return { client, session, notices };
}

describe("the lease in the client", () => {
  test("`desktop_lease` is never a stream event", () => {
    expect(updateToEvent({ type: "desktop_lease" }, new Map())).toBeNull();
  });

  test("an update reaches both listeners, stamped with this client's clock", async () => {
    const d = fakeDaemon();
    const { client, session } = await attach(d);
    const seen: SessionDesktopLeaseNotice[] = [];
    const before = Date.now();
    session.onDesktopLease((n) => seen.push(n));
    d.notify({ type: "desktop_lease", lease: LEASE });
    await until(() => seen.length === 1);
    expect(seen[0]?.state).toEqual({ lease: LEASE });
    expect(seen[0]?.receivedAt).toBeGreaterThanOrEqual(before);
    d.notify({ type: "desktop_lease", ended: "stop" });
    await until(() => seen.length === 2);
    expect(seen[1]?.state).toEqual({ ended: "stop" });
    // A late subscriber gets the state with its ORIGINAL receipt time.
    const late: SessionDesktopLeaseNotice[] = [];
    session.onDesktopLease((n) => late.push(n));
    expect(late).toEqual([seen[1] as SessionDesktopLeaseNotice]);
    client.close();
  });

  test("the snapshot seeds it on open", async () => {
    const d = fakeDaemon({ desktopLease: { lease: LEASE } });
    const { client, session, notices } = await attach(d);
    await until(() => notices.length > 0);
    expect(session.desktopLease?.state).toEqual({ lease: LEASE });
    client.close();
  });

  test("an untrusted daemon's lease is dropped, and nothing is sent to it", async () => {
    const d = fakeDaemon({ desktopLease: { lease: LEASE } });
    const { client, session, notices } = await attach(d, false);
    d.notify({ type: "desktop_lease", lease: LEASE });
    d.notify({ type: "session_title", title: "x", source: "auto" });
    await Bun.sleep(0);
    expect(notices).toEqual([]);
    expect(session.desktopLease).toBeUndefined();
    expect(await session.desktopLeaseExtend("L1", 0)).toMatchObject({ ok: false });
    expect(d.sent.some((s) => s.method === Method.DesktopLeaseExtend)).toBe(false);
    client.close();
  });

  test("the three calls carry only ids; an extend is sent once", async () => {
    const d = fakeDaemon(
      {},
      {
        [Method.DesktopLeaseStop]: () => ({ ok: true }),
        [Method.DesktopLeaseExtend]: () => ({ ok: false, reason: "stale", lease: LEASE }),
        [Method.DesktopThumbnail]: () => ({ ok: true, unchanged: true }),
      },
    );
    const { client, session } = await attach(d);
    expect(await session.desktopLeaseStop("L1")).toEqual({ ok: true });
    expect(await session.desktopLeaseExtend("L1", 2)).toMatchObject({ reason: "stale" });
    expect(await session.desktopThumbnail({ kind: "ask", id: "r1" }, "h")).toEqual({
      ok: true,
      unchanged: true,
    });
    expect(d.sent.filter((s) => s.method.startsWith("session/desktop"))).toEqual([
      { method: Method.DesktopLeaseStop, params: { sessionId: "s1", leaseId: "L1" } },
      { method: Method.DesktopLeaseExtend, params: { sessionId: "s1", leaseId: "L1", seen: 2 } },
      {
        method: Method.DesktopThumbnail,
        params: { sessionId: "s1", of: { kind: "ask", id: "r1" }, have: "h" },
      },
    ]);
    client.close();
  });

  test("an older daemon (MethodNotFound) → a reason, never a throw", async () => {
    const d = fakeDaemon();
    const { client, session } = await attach(d);
    const refused = { ok: false as const, reason: DESKTOP_OLD_DAEMON };
    expect(await session.desktopLeaseStop("L1")).toEqual(refused);
    expect(await session.desktopLeaseExtend("L1", 0)).toEqual(refused);
    expect(await session.desktopThumbnail({ kind: "lease", id: "L1" })).toEqual(refused);
    expect(await session.desktopLiveStart("L1", "v=0")).toEqual(refused);
    expect(await session.desktopLiveStop("L1")).toEqual(refused);
    // feat/desktop-live-view-manual: the person's list and open, likewise.
    expect(await session.desktopWindows()).toEqual(refused);
    expect(await session.desktopViewOpen("w1", "Mail")).toEqual(refused);
    client.close();
  });

  // feat/desktop-live-view-manual. Mutation: send the window as `leaseId` (or
  // drop `app`) → the daemon's params differ → red.
  test("list and open name the window and its app, and read the daemon's answer", async () => {
    const seen: unknown[] = [];
    const d = fakeDaemon(
      {},
      {
        [Method.DesktopWindows]: (params: unknown) => {
          seen.push(params);
          return { ok: true, windows: [], hiddenCount: 0, notShownCount: 0 };
        },
        [Method.DesktopViewOpen]: (params: unknown) => {
          seen.push(params);
          return { ok: true, viewId: "view-1", expiresInMs: 1_800_000 };
        },
      },
    );
    const { client, session } = await attach(d);
    expect(await session.desktopWindows()).toMatchObject({ ok: true, windows: [] });
    expect(await session.desktopViewOpen("w1", "Mail")).toEqual({
      ok: true,
      viewId: "view-1",
      expiresInMs: 1_800_000,
    });
    expect(seen).toEqual([
      { sessionId: expect.any(String) },
      { sessionId: expect.any(String), windowId: "w1", app: "Mail" },
    ]);
    client.close();
  });

  // docs/fix/live-video-diagnostics.md: the stop's reason and the playback report.
  test("live stop carries its reason; a report carries the lease id and the numbers", async () => {
    const d = fakeDaemon(
      {},
      {
        [Method.DesktopLiveStop]: () => ({ ok: true }),
        [Method.DesktopLiveReport]: () => ({ ok: true }),
      },
    );
    const { client, session } = await attach(d);
    expect(await session.desktopLiveStop("L1", "lost")).toEqual({ ok: true });
    expect(await session.desktopLiveReport("L1", { decoded: 7 })).toEqual({ ok: true });
    expect(d.sent.filter((s) => s.method.startsWith("session/desktop_live"))).toEqual([
      {
        method: Method.DesktopLiveStop,
        params: { sessionId: "s1", leaseId: "L1", reason: "lost" },
      },
      {
        method: Method.DesktopLiveReport,
        params: { sessionId: "s1", leaseId: "L1", report: { decoded: 7 } },
      },
    ]);
    client.close();
  });

  test("an older daemon answers a report with a reason, never a throw", async () => {
    const { client, session } = await attach(fakeDaemon());
    expect(await session.desktopLiveReport("L1", {})).toEqual({
      ok: false,
      reason: DESKTOP_OLD_DAEMON,
    });
    client.close();
  });

  // docs/feat/live-lv1c.md: a lease id and the offer, never a window.
  test("live start/stop carry the lease id (and the offer); the answer comes back", async () => {
    const d = fakeDaemon(
      {},
      {
        [Method.DesktopLiveStart]: () => ({ ok: true, answer: "v=0 answer" }),
        [Method.DesktopLiveStop]: () => ({ ok: true }),
      },
    );
    const { client, session } = await attach(d);
    expect(await session.desktopLiveStart("L1", "v=0 offer")).toEqual({
      ok: true,
      answer: "v=0 answer",
    });
    expect(await session.desktopLiveStop("L1")).toEqual({ ok: true });
    expect(d.sent.filter((s) => s.method.startsWith("session/desktop_live"))).toEqual([
      {
        method: Method.DesktopLiveStart,
        params: { sessionId: "s1", leaseId: "L1", offer: "v=0 offer" },
      },
      { method: Method.DesktopLiveStop, params: { sessionId: "s1", leaseId: "L1" } },
    ]);
    client.close();
  });

  // docs/feat/live-video-hd.md: only HD is named on the wire; the applied quality
  // comes back, and an older daemon's reply (no member) stays without one.
  test("live start names `hd` only for HD, and returns the applied quality", async () => {
    const d = fakeDaemon(
      {},
      {
        [Method.DesktopLiveStart]: (params) => ({
          ok: true,
          answer: "a",
          ...((params as { quality?: string }).quality === "hd" ? { quality: "hd" } : {}),
        }),
      },
    );
    const { client, session } = await attach(d);
    expect(await session.desktopLiveStart("L1", "o", "hd")).toMatchObject({ quality: "hd" });
    const plain = await session.desktopLiveStart("L1", "o", "auto");
    expect(plain).toEqual({ ok: true, answer: "a" });
    expect(await session.desktopLiveStart("L1", "o")).toEqual({ ok: true, answer: "a" });
    expect(d.sent.filter((s) => s.method === Method.DesktopLiveStart).map((s) => s.params)).toEqual(
      [
        { sessionId: "s1", leaseId: "L1", offer: "o", quality: "hd" },
        { sessionId: "s1", leaseId: "L1", offer: "o" },
        { sessionId: "s1", leaseId: "L1", offer: "o" },
      ],
    );
    client.close();
  });

  test("an untrusted daemon gets no live request", async () => {
    const d = fakeDaemon();
    const { client, session } = await attach(d, false);
    expect(await session.desktopLiveStart("L1", "v=0")).toMatchObject({ ok: false });
    expect(d.sent.some((s) => s.method.startsWith("session/desktop_live"))).toBe(false);
    client.close();
  });
});
