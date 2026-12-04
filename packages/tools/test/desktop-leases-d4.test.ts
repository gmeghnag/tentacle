/**
 * D4 on the lease store (docs/feat/desktop-control-d4.md): a lease has an id, a
 * paired device may stop or extend it, and every change is announced.
 */
import { describe, expect, test } from "bun:test";
import { type DesktopAction, type DesktopContext, decideDesktopAction } from "@tentacle/core";
import { type DesktopArm, DesktopLeases } from "../src/desktop-leases.ts";

const MIN = 60_000;
const action: DesktopAction = {
  op: "type",
  window: { app: "Notes", id: "w1", title: "Scratch" },
};
const PHONE = { kind: "device", deviceId: "dev-1" } as const;

function harness() {
  const clock = { t: 1_000 };
  const arms: DesktopArm[] = [];
  const disarms: string[] = [];
  const changes: string[] = [];
  const timers: number[] = [];
  const store = new DesktopLeases({
    now: () => clock.t,
    arm: async (arm) => {
      arms.push(arm);
    },
    disarm: (token) => {
      disarms.push(token);
    },
    schedule: (_run, ms) => timers.push(ms),
    unschedule: () => {},
    onChange: (sessionId) => changes.push(sessionId),
  });
  const open = async (sessionId = "s1") => {
    const ctx: DesktopContext = { sessionId, turnId: "t1", now: clock.t, neverCapture: [] };
    const record = await store.open(decideDesktopAction(null, action, ctx), action, ctx);
    if (record === null) throw new Error("no lease opened");
    return record;
  };
  return { clock, arms, disarms, changes, timers, store, open };
}

describe("D4 lease store", () => {
  test("every lease has its own id, distinct from the helper token", async () => {
    const h = harness();
    const a = await h.open("s1");
    const b = await h.open("s2");
    expect(a.id).not.toBe(a.token);
    expect(a.id).not.toBe(b.id);
    expect(h.store.record("s1")?.id).toBe(a.id);
  });

  test("a device extend adds ten minutes, records the device, re-arms once", async () => {
    const h = harness();
    const opened = await h.open();
    h.clock.t += MIN;
    const result = h.store.extend("s1", opened.id, PHONE, 0);
    expect(result.ok).toBe(true);
    const lease = h.store.lookup("s1");
    expect(lease?.expiresAt).toBe(opened.lease.expiresAt + 10 * MIN);
    expect(lease?.extensions).toEqual([{ by: PHONE, at: h.clock.t }]);
    expect(h.arms.length).toBe(2);
    expect(h.arms[1]?.expiresInMs).toBe(opened.lease.expiresAt + 10 * MIN - h.clock.t);
    expect(h.timers.at(-1)).toBe(h.arms[1]?.expiresInMs ?? -1);
  });

  test("one tap is one +10: a replay with the same `seen` is stale", async () => {
    const h = harness();
    const opened = await h.open();
    expect(h.store.extend("s1", opened.id, PHONE, 0).ok).toBe(true);
    const replay = h.store.extend("s1", opened.id, PHONE, 0);
    expect(replay).toMatchObject({ ok: false, reason: "stale" });
    expect(h.store.lookup("s1")?.extensions.length).toBe(1);
    expect(h.arms.length).toBe(2);
  });

  test("only a person: the model and an unnamed device are refused", async () => {
    const h = harness();
    const opened = await h.open();
    for (const by of [{ kind: "model" }, { kind: "device", deviceId: "" }]) {
      expect(h.store.extend("s1", opened.id, by as never, 0)).toEqual({
        ok: false,
        reason: "not-a-person",
      });
    }
    // Refused, never ended: the lease is untouched.
    expect(h.store.lookup("s1")?.expiresAt).toBe(opened.lease.expiresAt);
    expect(h.arms.length).toBe(1);
    expect(h.disarms).toEqual([]);
  });

  test("an expired lease is not extended; a wrong id changes nothing", async () => {
    const h = harness();
    const opened = await h.open();
    expect(h.store.extend("s1", "other", PHONE, 0)).toEqual({ ok: false, reason: "no-lease" });
    h.clock.t = opened.lease.expiresAt;
    expect(h.store.extend("s1", opened.id, PHONE, 0)).toEqual({ ok: false, reason: "not-live" });
    expect(h.store.extend("s1", opened.id, PHONE, 0)).toEqual({ ok: false, reason: "no-lease" });
    expect(h.arms.length).toBe(1);
    expect(h.store.lastEnd("s1")?.reason).toBe("expiry");
  });

  test("stop disarms and says why; an old id stops nothing", async () => {
    const h = harness();
    const opened = await h.open();
    expect(h.store.stop("s1", "other")).toBe(false);
    expect(h.store.lookup("s1")).not.toBeNull();
    expect(h.store.stop("s1", opened.id)).toBe(true);
    expect(h.store.lookup("s1")).toBeNull();
    expect(h.disarms).toEqual([opened.token]);
    expect(h.store.lastEnd("s1")?.reason).toBe("stop");
  });

  test("onChange fires once each on open, extend (device or indicator) and close", async () => {
    const h = harness();
    const opened = await h.open();
    expect(h.changes).toEqual(["s1"]);
    h.store.extend("s1", opened.id, PHONE, 0);
    expect(h.changes.length).toBe(2);
    h.store.onHelperEvent({ event: "extend", token: opened.token });
    expect(h.changes.length).toBe(3);
    expect(h.store.lookup("s1")?.extensions.length).toBe(2);
    h.store.close("s1", "turn-end");
    h.store.close("s1", "turn-end");
    expect(h.changes.length).toBe(4);
  });

  // OD-C1 (docs/feat/live-lv1c.md): only a person's `extend` lengthens a lease.
  // Mutation: restore the fall-through (any non-`stopped` event extends) → red.
  test("a `stream` event for a held token never extends or closes the lease", async () => {
    const h = harness();
    const opened = await h.open();
    const before = h.store.lookup("s1");
    for (const state of ["visible", "hidden", "stopped"] as const) {
      h.store.onHelperEvent({ event: "stream", token: opened.token, state, reason: "x" });
    }
    const after = h.store.lookup("s1");
    expect(after?.expiresAt).toBe(before?.expiresAt ?? Number.NaN);
    expect(after?.extensions.length).toBe(0);
    expect(h.changes).toEqual(["s1"]);
    expect(h.disarms).toEqual([]);
  });

  test("a listener that throws never breaks the store", async () => {
    const store = new DesktopLeases({
      now: () => 0,
      arm: async () => {},
      disarm: () => {},
      schedule: () => 1,
      unschedule: () => {},
      onChange: () => {
        throw new Error("boom");
      },
    });
    const ctx: DesktopContext = { sessionId: "s", turnId: "t", now: 0, neverCapture: [] };
    const record = await store.open(decideDesktopAction(null, action, ctx), action, ctx);
    expect(record).not.toBeNull();
    store.close("s", "stop");
    expect(store.lookup("s")).toBeNull();
  });
});
