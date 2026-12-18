/**
 * A picture that outlives its lease, over the REAL daemon `Connection` +
 * `SessionHost` (docs/fix/live-video-encoder.md): whom its ends belong to. The
 * helper is the honest fake, so «ended» means nothing is left on the computer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { type DesktopAction, type DesktopContext, decideDesktopAction } from "@tentacle/core";
import { type DesktopLeaseState, DesktopLeaseStateSchema, Method } from "@tentacle/protocol";
import { closeConnections, journey } from "./support/desktop-view-rig.ts";

afterEach(closeConnections);

const PHONE_A = { kind: "device", id: "phone-a", name: "iPhone" } as const;
const PHONE_B = { kind: "device", id: "phone-b" } as const;

/** Phone A streams the model's lease; the person touched the computer. */
async function paused() {
  const j = await journey();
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

async function gaveUp() {
  const p = await paused();
  p.j.tick(120_000);
  p.j.timers.find((t) => t.ms === 120_000)?.run();
  await p.j.settle();
  // As a client parses it.
  const state: DesktopLeaseState = DesktopLeaseStateSchema.parse(p.j.updates.at(-1));
  if (state.kept === undefined) throw new Error("nothing kept");
  return { ...p, kept: state.kept };
}

describe("the kept picture over the wire", () => {
  test("the state names it and the lease it continues, with no title and no token", async () => {
    const { j, lease, kept } = await gaveUp();
    expect(kept).toMatchObject({ leaseId: lease.id, app: "Mail", expiresInMs: 28 * 60_000 });
    expect(JSON.stringify(j.updates.at(-1))).not.toContain("Inbox");
    expect(JSON.stringify(j.updates.at(-1))).not.toContain(lease.token);
    expect(j.helper.streams.size).toBe(1);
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

  // Mutation: do not own the adopted view (bf9165434) → it lives on → red.
  test("the phone's socket closing ends it at once; another phone's does not", async () => {
    for (const make of [paused, gaveUp]) {
      const { j, a } = await make();
      const b = await j.connect(PHONE_B);
      b.connection.close();
      await j.settle();
      expect(j.helper.streams.size).toBe(1);
      a.connection.close();
      await j.settle();
      expect(j.helper.idle).toBe(true);
    }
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
});
