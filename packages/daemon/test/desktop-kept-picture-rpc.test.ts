/**
 * A picture that outlives its lease, over the REAL daemon `Connection` +
 * `SessionHost` (docs/fix/live-video-encoder.md): whom its ends belong to. The
 * helper is the honest fake, so «ended» means nothing is left on the computer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { ModelProvider } from "@tentacle/core";
import { type DesktopAction, type DesktopContext, decideDesktopAction } from "@tentacle/core";
import {
  type DesktopLeaseState,
  DesktopLeaseStateSchema,
  Method,
  Notification,
} from "@tentacle/protocol";
import { pausingHelper, stoppingHelper } from "../../tools/test/support/mac-helper.ts";
import { closeConnections, journey } from "./support/desktop-view-rig.ts";

afterEach(closeConnections);

async function until(holds: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!holds()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

const PHONE_A = { kind: "device", id: "phone-a", name: "iPhone" } as const;
const PHONE_B = { kind: "device", id: "phone-b" } as const;

/**
 * Phone A streams the model's lease; the person touched the computer. With a helper that cannot pause
 * helper (the default) that is the model giving up; `paused` has one that can pause.
 */
async function touched(offer = stoppingHelper, stream?: ModelProvider["stream"]) {
  const j = await journey(true, stream, offer);
  const a = await j.connect(PHONE_A);
  const action: DesktopAction = {
    op: "type",
    window: { app: "Mail", id: "w1", title: "Inbox — private" },
  };
  const ctx: DesktopContext = { sessionId: "S", turnId: "t1", now: j.now(), neverCapture: [] };
  const lease = await j.leases.open(decideDesktopAction(null, action, ctx), action, ctx);
  if (lease === null) throw new Error("no lease");
  expect(
    await a.peer.request(Method.DesktopLiveStart, {
      sessionId: "S",
      leaseId: lease.id,
      offer: "v=0",
    }),
  ).toMatchObject({ ok: true });
  j.helper.input();
  await j.settle();
  expect(j.helper.streams.size).toBe(1);
  return { j, a, lease };
}

const paused = () => touched(pausingHelper);

async function gaveUp(offer = stoppingHelper) {
  const p = await touched(offer);
  if (offer.pause === true) {
    p.j.tick(120_000);
    p.j.timers.find((t) => t.ms === 120_000)?.run();
    await p.j.settle();
  }
  // As a client parses it.
  const state: DesktopLeaseState = DesktopLeaseStateSchema.parse(p.j.updates.at(-1));
  if (state.kept === undefined) throw new Error("nothing kept");
  return { ...p, kept: state.kept };
}

describe("the kept picture over the wire", () => {
  test("the state names it and the lease it continues, with no title and no token", async () => {
    for (const offer of [stoppingHelper, pausingHelper]) {
      const { j, lease, kept } = await gaveUp(offer);
      const left = (offer.pause === true ? 28 : 30) * 60_000;
      expect(kept).toMatchObject({ leaseId: lease.id, app: "Mail", expiresInMs: left });
      expect(JSON.stringify(j.updates.at(-1))).not.toContain("Inbox");
      expect(JSON.stringify(j.updates.at(-1))).not.toContain(lease.token);
      expect(j.helper.streams.size).toBe(1);
    }
  });

  // Mutation: `HostedSession.close` says nothing to the desktop → red.
  test("closing the session ends it at once, paused or given up", async () => {
    for (const make of [paused, gaveUp]) {
      const { j, a } = await make();
      await a.peer.request(Method.Close, { sessionId: "S" });
      await j.settle();
      expect(j.helper.idle).toBe(true);
    }
  });

  // feat/desktop-whole-pc: the close ends the consent (`sessionEnded`), then the lease, the
  // pause and the picture (`sessionClosed`). Mutations: leave out either, let the picture's
  // end come before the lease's, or end them after `closed` (nobody is told) → red.
  test("closing the session leaves no consent and no picture, whatever was standing", async () => {
    for (const standing of ["working", "paused", "kept", "parked"] as const) {
      const pauses = standing === "paused" || standing === "parked";
      const j = await journey(true, undefined, pauses ? pausingHelper : stoppingHelper);
      const a = await j.connect(PHONE_A);
      j.leases.grantWholePc("S", 60);
      j.leases.grantWholePc("another", 60);
      const action: DesktopAction = { op: "type", window: { app: "Mail", id: "w1", title: "T" } };
      const ctx: DesktopContext = { sessionId: "S", turnId: "t1", now: j.now(), neverCapture: [] };
      // The lease the consent lends: it dies with it.
      const lease = await j.leases.openImplicit(action, ctx);
      if (lease === null) throw new Error("no lease");
      const start = { sessionId: "S", leaseId: lease.id, offer: "v=0" };
      expect(await a.peer.request(Method.DesktopLiveStart, start)).toMatchObject({ ok: true });
      if (standing !== "working") j.helper.input();
      await j.settle();
      if (standing === "parked") {
        // The phone looked away during the pause: the hold waits with no stream.
        await a.peer.request(Method.DesktopLiveStop, { sessionId: "S", leaseId: lease.id });
        await j.settle();
      }
      if (standing === "kept") j.leases.grantWholePc("S", 60);
      expect(j.helper.idle, standing).toBe(false);
      expect(j.leases.hasWholePc("S"), standing).toBe(true);

      await a.peer.request(Method.Close, { sessionId: "S" });
      await j.settle();
      expect(j.helper.idle, standing).toBe(true);
      // The daemon's own state, and the last one the phone was told.
      for (const state of [j.toolset.leaseView("S"), j.updates.at(-1) ?? {}]) {
        for (const key of ["wholePc", "lease", "paused", "kept"]) {
          expect(Object.keys(state), standing).not.toContain(key);
        }
      }
      // Nothing that runs out later brings either back; another session keeps its own.
      j.tick(1_000);
      expect(j.helper.idle, standing).toBe(true);
      expect(j.leases.wholePcSessions(), standing).toEqual(["another"]);
    }
  });

  // Round 3. Red on a7b35d930: the closed socket ended the hold, and the return got `gone`.
  // Mutations: pass the connection's id as the device → red; end kept views in `close()` → red.
  test("the phone's socket closes: no frames, and only that paired device starts it again", async () => {
    for (const make of [paused, gaveUp]) {
      const { j, a, lease } = await make();
      const id = () => DesktopLeaseStateSchema.parse(j.updates.at(-1)).kept?.viewId ?? lease.id;
      const start = (leaseId: string) => ({ sessionId: "S", leaseId, offer: "v=0" });
      const b = await j.connect(PHONE_B);
      const token = await j.connect({ kind: "token" });
      // Browsers of phone A's own grant, full and Read-only, under its very id.
      const grant = { kind: "web", grantId: PHONE_A.id, sessionId: "S" } as const;
      const chat = await j.connect({ ...grant, scope: "chat" });
      const read = await j.connect({ ...grant, scope: "read" });
      const other = await j.connect(PHONE_B);
      other.connection.close();
      await j.settle();
      expect(j.helper.streams.size).toBe(1);
      a.connection.close();
      await j.settle();
      expect(j.helper.streams.size).toBe(0);
      expect(j.helper.holds.size).toBe(1);

      expect(await b.peer.request(Method.DesktopLiveStart, start(id()))).toMatchObject({
        ok: false,
        reason: "gone",
      });
      for (const { peer } of [token, chat, read]) {
        await expect(peer.request(Method.DesktopLiveStart, start(id()))).rejects.toThrow();
      }
      expect(j.helper.streams.size).toBe(0);

      const again = await j.connect(PHONE_A);
      const twice = await j.connect(PHONE_A);
      for (const { peer } of [again, twice]) {
        expect(await peer.request(Method.DesktopLiveStart, start(id()))).toMatchObject({
          ok: true,
        });
      }
      again.connection.close();
      await j.settle();
      expect(j.helper.streams.size).toBe(1);
      expect(j.helper.latch.size).toBe(0);
      expect(j.leases.tokenOf("S")).toBeNull();
    }
  });

  // What iOS does: `inactive` stops the stream, then `background` closes the socket. The
  // 2 minutes count from the first one.
  test("the phone is away (no stream), then its socket closes: held 2 minutes, no more", async () => {
    for (const make of [paused, gaveUp]) {
      const { j, a, lease } = await make();
      const state = DesktopLeaseStateSchema.parse(j.updates.at(-1));
      await a.peer.request(Method.DesktopLiveStop, {
        sessionId: "S",
        leaseId: state.kept?.viewId ?? lease.id,
      });
      await j.settle();
      expect(j.helper.streams.size).toBe(0);
      expect(j.helper.holds.size).toBe(1);
      j.tick(60_000);
      a.connection.close();
      await j.settle();
      expect(j.helper.holds.size).toBe(1);
      j.tick(60_000);
      await j.settle();
      expect(j.helper.idle).toBe(true);
    }
  });

  // A start waits for the token's earlier `stream_stop` before it exists, so `close()`
  // has nothing to stop yet. Red on 713e60fe6: the Mac streamed to nobody.
  test("a socket that closes while its start still waits leaves no stream", async () => {
    const j = await journey();
    const a = await j.connect(PHONE_A);
    const action: DesktopAction = { op: "type", window: { app: "Mail", id: "w1", title: "x" } };
    const ctx: DesktopContext = { sessionId: "S", turnId: "t1", now: j.now(), neverCapture: [] };
    const lease = await j.leases.open(decideDesktopAction(null, action, ctx), action, ctx);
    if (lease === null) throw new Error("no lease");
    const of = { sessionId: "S", leaseId: lease.id };
    await a.peer.request(Method.DesktopLiveStart, { ...of, offer: "v=0" });
    const stopping = j.holdNext("stream_stop");
    await a.peer.request(Method.DesktopLiveStop, of);
    const release = await stopping;
    void a.peer.request(Method.DesktopLiveStart, { ...of, offer: "v=1" }).catch(() => {});
    await j.settle();
    a.connection.close();
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(j.helper.streams.size).toBe(0);
    expect(j.leases.tokenOf("S")).toBe(lease.token);
  });

  test("another phone cannot start it; its Stop, as any owner's, ends it", async () => {
    const { j, kept } = await gaveUp();
    const b = await j.connect(PHONE_B);
    expect(
      await b.peer.request(Method.DesktopLiveStart, {
        sessionId: "S",
        leaseId: kept.viewId,
        offer: "v=0",
      }),
    ).toMatchObject({ ok: false, reason: "gone" });
    expect(j.helper.streams.size).toBe(1);
    expect(
      await b.peer.request(Method.DesktopLeaseStop, { sessionId: "S", leaseId: kept.viewId }),
    ).toMatchObject({ ok: true });
    await j.settle();
    expect(j.helper.idle).toBe(true);
  });

  // The real `Agent` and session: however the turn ends while the model is paused, the
  // model is out and the picture stays (owner 2026-12-19: a turn's end is not on the list).
  // Red on c0b03851c: the picture ended with the turn.
  test("a turn that finishes, fails or is cancelled while paused leaves the picture on; a close does not", async () => {
    for (const how of ["finished", "failed", "cancelled", "closed"] as const) {
      let finish = () => {};
      const answering = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const { j, a, lease } = await touched(pausingHelper, async function* (request) {
        yield { type: "text", delta: "You moved the mouse, so I stopped." };
        const aborted = new Promise<void>((resolve) => {
          if (request.signal?.aborted === true) resolve();
          request.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        await Promise.race([answering, aborted]);
        if (how === "failed") throw new Error("the model broke");
        yield { type: "done" };
      });
      const picture = j.helper.stream;
      if (picture === undefined) throw new Error("no stream");
      const turn = a.peer
        .request(Method.Prompt, {
          sessionId: "S",
          turnId: "t1",
          content: [{ type: "text", text: "go" }],
        })
        .catch(() => {});
      await until(() => j.modelCalls() > 0);
      expect(j.leases.pauseView("S"), how).not.toBeNull();
      if (how === "cancelled") a.peer.notify(Notification.Cancel, { sessionId: "S", turnId: "t1" });
      else if (how === "closed") await a.peer.request(Method.Close, { sessionId: "S" });
      else finish();
      await turn;
      await until(() => j.leases.pauseView("S") === null);
      await j.settle();
      expect(j.leases.tokenOf("S"), how).toBeNull();
      expect(j.helper.latch.size, how).toBe(0);
      if (how === "closed") {
        expect(j.helper.idle, how).toBe(true);
        continue;
      }
      expect(j.helper.stream, how).toBe(picture);
      const state = DesktopLeaseStateSchema.parse(j.updates.at(-1));
      expect(state.paused, how).toBeUndefined();
      expect(state.kept, how).toMatchObject({ leaseId: lease.id, expiresInMs: 30 * 60_000 });
      expect(
        await a.peer.request(Method.DesktopLeaseStop, {
          sessionId: "S",
          leaseId: state.kept?.viewId ?? "",
        }),
      ).toMatchObject({ ok: true });
      await j.settle();
      expect(j.helper.idle, how).toBe(true);
    }
  });
});
