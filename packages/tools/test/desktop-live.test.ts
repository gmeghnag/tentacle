/**
 * Live video on the toolset (docs/feat/live-lv1c.md): a stream lives only inside
 * a live lease, is named by the lease id (never a window), is owner-scoped, and
 * its `stream` events update the banner without ever reaching the lease store
 * (OD-C1). A fake backend.
 */
import { describe, expect, test } from "bun:test";
import { type DesktopAction, type DesktopContext, decideDesktopAction } from "@tentacle/core";
import { DesktopLeases } from "../src/desktop-leases.ts";
import {
  DesktopHelperError,
  type DesktopHelperOp,
  parseDesktopEvent,
} from "../src/desktop-wire.ts";
import { type DesktopLiveStartReason, createDesktopToolset } from "../src/desktop.ts";

function harness(liveVideo = true) {
  const clock = { t: 10_000 };
  const calls: { op: DesktopHelperOp; args: Record<string, unknown> }[] = [];
  const changed: string[] = [];
  const listeners = new Set<(sessionId: string) => void>();
  const reply: { start: (args: Record<string, unknown>) => Promise<unknown> } = {
    start: async () => ({ answer: "v=0 answer" }),
  };
  const leases = new DesktopLeases({
    now: () => clock.t,
    arm: async () => {},
    disarm: () => {},
    schedule: () => 1,
    unschedule: () => {},
    labelOf: () => "proj · s1",
    onChange: (id) => {
      for (const listener of listeners) listener(id);
    },
  });
  const set = createDesktopToolset({
    backend: {
      call: async (op, args) => {
        calls.push({ op, args });
        if (op === "stream_start") return reply.start(args);
        return {};
      },
    },
    neverCapture: [],
    leases,
    actions: true,
    now: () => clock.t,
    liveVideo,
    changed: (sessionId) => changed.push(sessionId),
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const open = async () => {
    const action: DesktopAction = {
      op: "type",
      window: { app: "Notes", id: "w1", title: "Scratch" },
    };
    const ctx: DesktopContext = { sessionId: "s1", turnId: "t1", now: clock.t, neverCapture: [] };
    const record = await leases.open(decideDesktopAction(null, action, ctx), action, ctx);
    if (record === null) throw new Error("no lease");
    return record;
  };
  const ops = (op: DesktopHelperOp) => calls.filter((c) => c.op === op).map((c) => c.args);
  return { clock, calls, changed, reply, leases, set, open, ops };
}

describe("starting a live view", () => {
  // Mutation: skip the flag check → a stream_start reaches the helper → red.
  test("flag off → `disabled`, nothing sent, and no `live` in the view", async () => {
    const h = harness(false);
    const lease = await h.open();
    expect(await h.set.liveStart("s1", lease.id, "v=0", "A")).toEqual({
      ok: false,
      reason: "disabled",
    });
    expect(h.calls).toEqual([]);
    expect(h.set.leaseView("s1").lease).toBeDefined();
    expect(h.set.leaseView("s1").lease?.live).toBeUndefined();
  });

  test("flag on → the view says `available`; a start sends the lease's token and the offer", async () => {
    const h = harness();
    const lease = await h.open();
    expect(h.set.leaseView("s1").lease?.live).toEqual({ available: true });
    expect(await h.set.liveStart("s1", lease.id, "v=0 offer", "A")).toEqual({
      ok: true,
      answer: "v=0 answer",
      quality: "auto",
    });
    // The window is the token's: the request names none.
    expect(h.ops("stream_start")).toEqual([{ token: lease.token, offer: "v=0 offer" }]);
  });

  // docs/feat/live-video-hd.md. Mutation: send `quality` for auto too → the
  // `auto`/absent assertions fail; trust the request instead of the reply → the
  // old-helper assertion fails.
  test("`hd` reaches the helper; auto or absent sends no member", async () => {
    const h = harness();
    const lease = await h.open();
    h.reply.start = async (args) => ({ answer: "v=0 answer", quality: args.quality });
    expect(await h.set.liveStart("s1", lease.id, "o", "A", "hd")).toEqual({
      ok: true,
      answer: "v=0 answer",
      quality: "hd",
    });
    await h.set.liveStart("s1", lease.id, "o", "A", "auto");
    await h.set.liveStart("s1", lease.id, "o", "A");
    expect(h.ops("stream_start")).toEqual([
      { token: lease.token, offer: "o", quality: "hd" },
      { token: lease.token, offer: "o" },
      { token: lease.token, offer: "o" },
    ]);
  });

  test("an older helper's reply (no `quality`) or a garbage one is reported `auto`", async () => {
    const h = harness();
    const lease = await h.open();
    h.reply.start = async () => ({ answer: "v=0 answer" });
    expect(await h.set.liveStart("s1", lease.id, "o", "A", "hd")).toMatchObject({
      ok: true,
      quality: "auto",
    });
    for (const garbage of ["HD", 7, null, "x"]) {
      h.reply.start = async () => ({ answer: "v=0 answer", quality: garbage });
      expect(await h.set.liveStart("s1", lease.id, "o", "A", "hd")).toMatchObject({
        quality: "auto",
      });
    }
  });

  // Mutation: drop the lease-id check → a stale id streams the current lease → red.
  test("`gone` with no lease or another lease's id; nothing sent", async () => {
    const h = harness();
    expect(await h.set.liveStart("s1", "L-none", "v=0", "A")).toEqual({
      ok: false,
      reason: "gone",
    });
    await h.open();
    expect(await h.set.liveStart("s1", "L-old", "v=0", "A")).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(h.ops("stream_start")).toEqual([]);
  });

  // Mutation: drop the re-check after the await → `ok` for an ended lease → red.
  test("the lease ends while the helper works → `gone`, and the stream is stopped", async () => {
    const h = harness();
    const lease = await h.open();
    let release: (value: unknown) => void = () => {};
    h.reply.start = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const pending = h.set.liveStart("s1", lease.id, "v=0", "A");
    await Promise.resolve();
    h.leases.close("s1", "stop");
    release({ answer: "v=0 answer" });
    expect(await pending).toEqual({ ok: false, reason: "gone" });
    expect(h.ops("stream_stop")).toContainEqual({ token: lease.token });
  });

  test("helper codes map to the wire's reasons", async () => {
    const cases: [string, DesktopLiveStartReason][] = [
      ["not_armed", "gone"],
      ["no_such_window", "gone"],
      ["unsupported", "unsupported"],
      ["busy", "busy"],
      ["internal", "failed"],
      ["no_permission", "failed"],
    ];
    for (const [code, reason] of cases) {
      const h = harness();
      const lease = await h.open();
      h.reply.start = async () => {
        throw new DesktopHelperError(code, "x");
      };
      expect(await h.set.liveStart("s1", lease.id, "v=0", "A")).toEqual({ ok: false, reason });
    }
  });

  test("an answer that is not a string is `failed`", async () => {
    const h = harness();
    const lease = await h.open();
    h.reply.start = async () => ({});
    expect(await h.set.liveStart("s1", lease.id, "v=0", "A")).toEqual({
      ok: false,
      reason: "failed",
    });
  });
});

describe("who stops it", () => {
  // Mutation: ignore the owner → B's disconnect kills A's stream → red.
  test("only the owner stops; the latest start owns the stream", async () => {
    const h = harness();
    const lease = await h.open();
    await h.set.liveStart("s1", lease.id, "v=0", "A");
    expect(h.set.liveStop("s1", lease.id, "B")).toBe(false);
    expect(h.ops("stream_stop")).toEqual([]);
    await h.set.liveStart("s1", lease.id, "v=0", "B");
    expect(h.set.liveStop("s1", lease.id, "A")).toBe(false);
    expect(h.ops("stream_stop")).toEqual([]);
    expect(h.set.liveStop("s1", lease.id, "B")).toBe(true);
    expect(h.ops("stream_stop")).toEqual([{ token: lease.token }]);
    expect(h.set.liveStop("s1", lease.id, "B")).toBe(false);
  });

  test("the lease's row closing drops the stream (and tells the helper)", async () => {
    const h = harness();
    const lease = await h.open();
    await h.set.liveStart("s1", lease.id, "v=0", "A");
    h.set.onHelperEvent({ event: "stream", token: lease.token, state: "visible" });
    h.leases.close("s1", "stop");
    expect(h.set.liveStop("s1", lease.id, "A")).toBe(false);
    expect(h.ops("stream_stop")).toEqual([{ token: lease.token }]);
  });

  test("the helper exiting forgets every stream", async () => {
    const h = harness();
    const lease = await h.open();
    await h.set.liveStart("s1", lease.id, "v=0", "A");
    h.set.helperExited();
    expect(h.set.liveStop("s1", lease.id, "A")).toBe(false);
  });
});

describe("`stream` events", () => {
  // Mutation: forward `stream` to the lease store (its old fall-through) → the
  // lease is lengthened → red.
  test("update the view's state and fan out, never touching the lease", async () => {
    const h = harness();
    const lease = await h.open();
    await h.set.liveStart("s1", lease.id, "v=0", "A");
    const expiresAt = h.leases.lookup("s1")?.expiresAt;
    h.set.onHelperEvent({
      event: "stream",
      token: lease.token,
      state: "hidden",
      reason: "window-hidden",
    });
    expect(h.changed).toEqual(["s1"]);
    expect(h.set.leaseView("s1").lease?.live).toEqual({
      available: true,
      state: "hidden",
      reason: "window-hidden",
    });
    h.set.onHelperEvent({ event: "stream", token: lease.token, state: "visible" });
    expect(h.set.leaseView("s1").lease?.live).toEqual({ available: true, state: "visible" });
    h.set.onHelperEvent({
      event: "stream",
      token: lease.token,
      state: "stopped",
      reason: "failed",
    });
    expect(h.set.leaseView("s1").lease?.live).toEqual({ available: true });
    expect(h.set.liveStop("s1", lease.id, "A")).toBe(false);
    expect(h.changed).toEqual(["s1", "s1", "s1"]);
    expect(h.leases.lookup("s1")?.expiresAt).toBe(expiresAt ?? Number.NaN);
    expect(h.leases.lookup("s1")?.extensions.length).toBe(0);
  });

  // live-video-hd gap 3. Mutation: ignore `format` (or report the asked quality)
  // → the phone could show HD over an auto stream → red.
  test("`format` reports the encoder's REAL profile + size, with no visibility change", async () => {
    const h = harness();
    const lease = await h.open();
    await h.set.liveStart("s1", lease.id, "v=0", "A", "hd");
    h.set.onHelperEvent({
      event: "stream",
      token: lease.token,
      state: "format",
      quality: "auto",
      width: 1440,
      height: 900,
    });
    expect(h.set.leaseView("s1").lease?.live).toEqual({
      available: true,
      quality: "auto",
      width: 1440,
      height: 900,
    });
    h.set.onHelperEvent({ event: "stream", token: lease.token, state: "visible" });
    expect(h.set.leaseView("s1").lease?.live).toEqual({
      available: true,
      state: "visible",
      quality: "auto",
      width: 1440,
      height: 900,
    });
    const odd = parseDesktopEvent(
      `{"event":"stream","token":"t","state":"format","quality":"ultra","width":-1}`,
    );
    expect(odd?.state).toBe("format");
    expect(odd?.quality).toBeUndefined();
    expect(odd?.width).toBeUndefined();
    // A new start is a new stream: the old report is gone.
    await h.set.liveStart("s1", lease.id, "v=0", "A", "hd");
    expect(h.set.leaseView("s1").lease?.live).toEqual({ available: true });
  });

  test("a `stream` event for an unknown token is ignored", async () => {
    const h = harness();
    await h.open();
    h.set.onHelperEvent({ event: "stream", token: "t-other", state: "hidden" });
    expect(h.changed).toEqual([]);
    expect(h.set.leaseView("s1").lease?.live).toEqual({ available: true });
  });

  test("lease `stopped` / `extend` events still reach the lease store", async () => {
    const h = harness();
    const lease = await h.open();
    h.set.onHelperEvent({ event: "extend", token: lease.token });
    expect(h.leases.lookup("s1")?.extensions.length).toBe(1);
    h.set.onHelperEvent({ event: "stopped", token: lease.token, reason: "hotkey" });
    expect(h.leases.lookup("s1")).toBeNull();
  });
});
