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

function harness(liveVideo = true, liveDiagnostics = false, pausable = false) {
  const clock = { t: 10_000 };
  const timers: { run: () => void; ms: number }[] = [];
  const sweeps: (() => void)[] = [];
  const calls: { op: DesktopHelperOp; args: Record<string, unknown> }[] = [];
  const changed: string[] = [];
  const lines: string[] = [];
  const listeners = new Set<(sessionId: string) => void>();
  const reply: { start: (args: Record<string, unknown>) => Promise<unknown> } = {
    start: async () => ({ answer: "v=0 answer" }),
  };
  const leases = new DesktopLeases({
    now: () => clock.t,
    arm: async () => {},
    disarm: () => {},
    schedule: (run, ms) => {
      timers.push({ run, ms });
      return timers.length;
    },
    unschedule: () => {},
    labelOf: () => "proj · s1",
    ...(pausable ? { pause: { show: () => {}, clear: () => {} } } : {}),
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
    liveDiagnostics,
    ...(pausable ? { phoneView: { available: true } } : {}),
    viewEvery: (fn: () => void) => {
      sweeps.push(fn);
      return () => {};
    },
    log: (line) => lines.push(line),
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
  return { clock, calls, changed, lines, reply, leases, set, open, ops, timers, sweeps };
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

  // Owner 2026-12-18: the person touching the Mac stops the model, never the picture.
  test("a person's input pauses the lease and the picture goes on; Stop then ends both", async () => {
    const h = harness(true, false, true);
    const lease = await h.open();
    expect((await h.set.liveStart("s1", lease.id, "v=0", "A")).ok).toBe(true);
    h.set.onHelperEvent({
      event: "stopped",
      token: lease.token,
      reason: "user-input",
      input: "pointer",
    });
    expect(h.leases.pauseView("s1")).not.toBeNull();
    expect(h.ops("stream_stop")).toEqual([]);
    expect(h.lines.some((l) => l.startsWith("live stop"))).toBe(false);
    // The same stream is still the lease's: a stop from the phone finds it.
    const view = h.leases.pauseView("s1");
    if (view === null) throw new Error("not paused");
    await h.set.answerPause("s1", view.pauseId, "stop", "A" as never);
    expect(h.ops("stream_stop")).toContainEqual({ token: lease.token });
    expect(h.lines.some((l) => l.startsWith("live stop"))).toBe(true);
  });

  test("two pause/resume cycles: the same stream goes on, never replaced", async () => {
    const h = harness(true, false, true);
    const lease = await h.open();
    expect((await h.set.liveStart("s1", lease.id, "v=0", "A")).ok).toBe(true);
    for (let cycle = 0; cycle < 2; cycle++) {
      const token = h.leases.tokenOf("s1");
      if (token === null) throw new Error("no token");
      h.set.onHelperEvent({ event: "stopped", token, reason: "user-input", input: "pointer" });
      const view = h.leases.pauseView("s1");
      if (view === null) throw new Error("not paused");
      expect(
        (
          await h.set.answerPause("s1", view.pauseId, "resume", {
            kind: "device",
            deviceId: "d",
          } as never)
        ).ok,
      ).toBe(true);
      expect(h.leases.tokenOf("s1")).not.toBe(token);
    }
    expect(h.ops("stream_stop")).toEqual([]);
    expect(h.ops("stream_start").length).toBe(1);
    expect(h.lines.some((l) => l.startsWith("live stop"))).toBe(false);
    expect(h.set.liveStop("s1", lease.id, "A")).toBe(true);
    expect(h.ops("stream_stop")).toContainEqual({ token: lease.token });
  });

  // Owner 2026-12-19: nobody presses Riprendi, the model gives up, the picture stays on
  // for the manual view's 30 minutes from the pause.
  test("past the pause's cap the picture is on; at 30 minutes it ends; a new lease adopts it", async () => {
    const h = harness(true, false, true);
    const lease = await h.open();
    expect((await h.set.liveStart("s1", lease.id, "v=0", "A")).ok).toBe(true);
    h.set.onHelperEvent({
      event: "stopped",
      token: lease.token,
      reason: "user-input",
      input: "pointer",
    });
    const cap = h.timers.find((t) => t.ms === 120_000);
    if (cap === undefined) throw new Error("no pause cap timer");
    h.clock.t += 120_000;
    cap.run();
    expect(h.leases.lookup("s1")).toBeNull();
    expect(h.ops("stream_stop")).toEqual([]);
    expect(h.lines.some((l) => l.startsWith("live stop"))).toBe(false);
    // A new lease on the same window: the same picture goes on, no second stream.
    const next = await h.open();
    expect(next.id).not.toBe(lease.id);
    expect(h.ops("stream_stop")).toEqual([]);
    expect(h.ops("stream_start").length).toBe(1);
    expect(h.set.liveStop("s1", next.id, "A")).toBe(true);
  });

  // JOURNEY (AGENTS §8): the model acts → the person touches the Mac → nobody resumes →
  // the phone still sees the picture (the manual view's own state, live status and Stop)
  // → the phone stops it → the stream and the helper's hold end.
  test("journey: input, no resume, the phone sees and stops the kept picture", async () => {
    const h = harness(true, false, true);
    const lease = await h.open();
    expect((await h.set.liveStart("s1", lease.id, "v=0", "A")).ok).toBe(true);
    h.set.onHelperEvent({ event: "stream", token: lease.token, state: "visible" });
    h.set.onHelperEvent({
      event: "stopped",
      token: lease.token,
      reason: "user-input",
      input: "pointer",
    });
    h.clock.t += 120_000;
    h.timers.find((t) => t.ms === 120_000)?.run();
    const state = h.set.leaseView("s1");
    expect(state.lease).toBeUndefined();
    const view = state.phoneView?.view;
    expect(view?.viewId).toBeDefined();
    expect(view?.live?.state).toBe("visible");
    // Time passes while the stream runs: the sweep keeps the view (the stream is running).
    h.clock.t += 5 * 60_000;
    for (const sweep of h.sweeps) sweep();
    expect(h.set.leaseView("s1").phoneView?.view?.viewId).toBe(view?.viewId as string);
    // A phone that reconnects reads the same state: the picture is on offer, never nothing.
    expect(h.set.leaseView("s1").phoneView?.view?.live?.state).toBe("visible");
    // The phone's Stop (the manual view's own path) ends the stream and the helper's hold.
    expect(h.set.stop("s1", String(view?.viewId))).toBe(true);
    expect(h.ops("stream_stop")).toContainEqual({ token: lease.token });
    expect(h.set.leaseView("s1").phoneView?.view).toBeUndefined();
  });

  // Session end: closing the connection (or the daemon going down) ends the kept picture.
  test("the session closing, or the helper going away, ends the kept picture at once", async () => {
    for (const how of ["close", "helper"] as const) {
      const h = harness(true, false, true);
      const lease = await h.open();
      await h.set.liveStart("s1", lease.id, "v=0", "A");
      h.set.onHelperEvent({
        event: "stopped",
        token: lease.token,
        reason: "user-input",
        input: "pointer",
      });
      h.clock.t += 120_000;
      h.timers.find((t) => t.ms === 120_000)?.run();
      expect(h.set.leaseView("s1").phoneView?.view).toBeDefined();
      if (how === "close") h.set.viewClose("A", "detached");
      else h.set.helperExited();
      expect(h.set.leaseView("s1").phoneView?.view, how).toBeUndefined();
      // The helper is gone in one case (nothing to stop), alive in the other.
      if (how === "close") expect(h.ops("stream_stop")).toContainEqual({ token: lease.token });
      expect(
        h.lines.some((l) => l.startsWith("live stop")),
        how,
      ).toBe(true);
    }
  });

  test("the kept picture ends 30 minutes after the pause, and with the session", async () => {
    const h = harness(true, false, true);
    const lease = await h.open();
    await h.set.liveStart("s1", lease.id, "v=0", "A");
    h.set.onHelperEvent({
      event: "stopped",
      token: lease.token,
      reason: "user-input",
      input: "pointer",
    });
    h.clock.t += 120_000;
    h.timers.find((t) => t.ms === 120_000)?.run();
    h.clock.t += 29 * 60_000;
    await h.open(); // a new lease at 29 minutes adopts it
    expect(h.ops("stream_stop")).toEqual([]);
    h.clock.t += 5_000;
    // The helper's own expiry of the kept view (30 minutes) ends it with its text.
    const expired = parseDesktopEvent(
      JSON.stringify({ event: "stream", token: lease.token, state: "stopped", reason: "expired" }),
    );
    if (expired === null) throw new Error("not an event");
    h.set.onHelperEvent(expired);
    expect(h.lines.some((l) => l.includes("live stop") && l.includes("reason=expired"))).toBe(true);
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

// docs/fix/live-video-diagnostics.md: one line per start, connect and stop, with the reason.
describe("the daemon's log of a stream", () => {
  const event = (token: string, members: Record<string, unknown>) => {
    const parsed = parseDesktopEvent(JSON.stringify({ event: "stream", token, ...members }));
    if (parsed === null) throw new Error("not an event");
    return parsed;
  };
  const START = "live start session=s1 quality=auto result=answered";
  const stopLine = (reason: string) =>
    `live stop session=s1 reason=${reason} after=0.0s connected=no`;
  const summaryLine = (reason: string, numbers = "") =>
    `live summary session=s1 reason=${reason} after=0.0s connected=no${numbers}`;
  const started = async (made: ReturnType<typeof harness> = harness()) => {
    const h = made;
    const lease = await h.open();
    await h.set.liveStart("s1", lease.id, "o", "A");
    return { h, lease };
  };

  test("start, visible, a failed end with its detail → three lines, once each", async () => {
    const { h, lease } = await started();
    h.set.onHelperEvent(event(lease.token, { state: "visible" }));
    h.set.onHelperEvent(event(lease.token, { state: "format", quality: "hd" }));
    h.set.onHelperEvent(event(lease.token, { state: "visible" }));
    h.clock.t += 12_500;
    const end = event(lease.token, { state: "stopped", reason: "failed", detail: "ice" });
    h.set.onHelperEvent(end);
    h.set.onHelperEvent(end);
    expect(h.lines).toEqual([
      START,
      "live connected session=s1 quality=auto",
      "live stop session=s1 reason=failed detail=ice after=12.5s connected=yes",
    ]);
  });

  test("a `format` first connects too, with the size", async () => {
    const { h, lease } = await started();
    h.set.onHelperEvent(
      event(lease.token, { state: "format", quality: "hd", width: 1172, height: 976 }),
    );
    expect(h.lines).toEqual([START, "live connected session=s1 quality=hd size=1172x976"]);
  });

  test("a detail that is not a token is dropped, and the event still parses", async () => {
    const { h, lease } = await started();
    h.set.onHelperEvent(event(lease.token, { state: "stopped", reason: "failed", detail: "a b" }));
    expect(h.lines).toEqual([START, stopLine("failed")]);
  });

  test("the race: the phone's stop, then the helper's `stopped` → one line, the phone's reason", async () => {
    const { h, lease } = await started();
    expect(h.set.liveStop("s1", lease.id, "A", "lost")).toBe(true);
    h.set.onHelperEvent(event(lease.token, { state: "stopped", reason: "stopped" }));
    expect(h.set.liveStop("s1", lease.id, "A", "lost")).toBe(false);
    expect(h.lines).toEqual([START, stopLine("lost"), summaryLine("lost")]);
  });

  test("a phone stop with no reason is `cancelled`; a closed connection is `detached`", async () => {
    const { h, lease } = await started();
    h.set.liveStop("s1", lease.id, "A");
    await h.set.liveStart("s1", lease.id, "o", "A");
    h.set.liveStop("s1", lease.id, "A", "detached");
    expect(h.lines).toEqual([
      START,
      stopLine("cancelled"),
      START,
      // The `cancelled` stream's summary waited for its player; the next end flushes it.
      summaryLine("cancelled"),
      // Nobody is left to report a `detached` stream: its summary comes now.
      stopLine("detached"),
      summaryLine("detached"),
    ]);
  });

  test("the lease ending → `lease-ended`", async () => {
    const { h } = await started();
    h.leases.close("s1", "stop");
    expect(h.lines).toEqual([START, stopLine("lease-ended")]);
  });

  test("the helper exiting → `helper-exited`, and a summary without numbers", async () => {
    const { h } = await started();
    h.set.helperExited();
    expect(h.lines).toEqual([START, stopLine("helper-exited"), summaryLine("helper-exited")]);
  });

  test("a newer start → the old one ends `superseded`, with its one summary", async () => {
    const { h, lease } = await started();
    await h.set.liveStart("s1", lease.id, "o", "B");
    expect(h.lines).toEqual([START, stopLine("superseded"), summaryLine("superseded"), START]);
  });

  // Owner 2026-12-17: ONE summary per stream at its end — duration, the player's
  // numbers and why it ended. Mutation: drop the stop's report → the numbers
  // vanish from both lines → red. Mutation: log a summary at the end too → a
  // second summary line → red.
  test("a phone stop carrying the player's numbers → both lines carry them, one summary", async () => {
    const { h, lease } = await started();
    expect(
      h.set.liveStop("s1", lease.id, "A", "cancelled", { decoded: 40, dropped: 2, bytes: 900 }),
    ).toBe(true);
    expect(h.lines).toEqual([
      START,
      "live stop session=s1 reason=cancelled after=0.0s connected=no decoded=40 dropped=2 bytes=900",
      "live summary session=s1 reason=cancelled after=0.0s connected=no decoded=40 dropped=2 bytes=900",
    ]);
  });

  // Mutation: end the stream and drop its pending summary → no summary at all → red.
  test("a lease ending first: the late stop's numbers complete the ONE summary", async () => {
    const { h, lease } = await started();
    h.clock.t += 3_000;
    h.leases.close("s1", "stop");
    expect(h.lines).toEqual([
      START,
      "live stop session=s1 reason=lease-ended after=3.0s connected=no",
    ]);
    expect(h.set.liveStop("s1", lease.id, "A", "cancelled", { decoded: 7, bytes: 500 })).toBe(
      false,
    );
    expect(h.lines).toEqual([
      START,
      "live stop session=s1 reason=lease-ended after=3.0s connected=no",
      "live summary session=s1 reason=lease-ended after=3.0s connected=no decoded=7 bytes=500",
    ]);
    expect(h.set.liveStop("s1", lease.id, "A", "cancelled", { decoded: 7 })).toBe(false);
    expect(h.lines.length).toBe(3);
  });

  // Fix round 2 (review round 2, MEDIUM): the summary is unconditional. Mutation:
  // drop a pending summary past the wait instead of writing it → no summary → red.
  test("a stop later than the 10 s wait still writes the ONE summary, without numbers", async () => {
    const { h, lease } = await started();
    h.clock.t += 3_000;
    h.leases.close("s1", "stop");
    h.clock.t += 11_000;
    expect(h.set.liveStop("s1", lease.id, "A", "cancelled", { decoded: 7 })).toBe(false);
    expect(h.lines).toEqual([
      START,
      "live stop session=s1 reason=lease-ended after=3.0s connected=no",
      "live summary session=s1 reason=lease-ended after=3.0s connected=no",
    ]);
  });

  // Owner 2026-12-17: the every-2-s report is OPT-IN. Mutation: log reports
  // unconditionally → red. Mutation: announce diagnostics when off → red.
  test("diagnostics off by default: the start says nothing, and no report is logged", async () => {
    const h = harness();
    const lease = await h.open();
    expect(await h.set.liveStart("s1", lease.id, "o", "A")).toEqual({
      ok: true,
      answer: "v=0 answer",
      quality: "auto",
    });
    expect(h.set.liveReport("s1", lease.id, "A", { decoded: 1 })).toBe(false);
    expect(h.lines).toEqual([START]);
  });

  test("diagnostics on: the start reply says so, and the report is logged", async () => {
    const h = harness(true, true);
    const lease = await h.open();
    expect(await h.set.liveStart("s1", lease.id, "o", "A")).toEqual({
      ok: true,
      answer: "v=0 answer",
      quality: "auto",
      diagnostics: true,
    });
    expect(h.set.liveReport("s1", lease.id, "A", { decoded: 1 })).toBe(true);
    expect(h.lines).toEqual([START, "live report session=s1 decoded=1"]);
  });

  test("a refused start is one line and no stop line", async () => {
    const off = harness(false);
    await off.set.liveStart("s1", "x", "o", "A");
    expect(off.lines).toEqual([
      "live start session=s1 quality=auto result=refused reason=disabled",
    ]);
    const h = harness();
    const lease = await h.open();
    await h.set.liveStart("s1", "stale", "o", "A", "hd");
    h.reply.start = async () => {
      throw new DesktopHelperError("busy", "busy");
    };
    await h.set.liveStart("s1", lease.id, "o", "A");
    h.reply.start = async () => ({ answer: 7 });
    await h.set.liveStart("s1", lease.id, "o", "A");
    expect(h.lines).toEqual([
      "live start session=s1 quality=hd result=refused reason=gone detail=no-lease",
      "live start session=s1 quality=auto result=refused reason=busy",
      "live start session=s1 quality=auto result=refused reason=failed",
    ]);
  });

  test("a lease that ends while the helper works → refused `gone`, no stop line", async () => {
    const h = harness();
    const lease = await h.open();
    h.reply.start = async () => {
      h.leases.close("s1", "stop");
      return { answer: "v=0" };
    };
    expect(await h.set.liveStart("s1", lease.id, "o", "A")).toEqual({ ok: false, reason: "gone" });
    expect(h.lines).toEqual([
      "live start session=s1 quality=auto result=refused reason=gone detail=lease-ended",
    ]);
  });

  // docs/fix/live-video-not-rendered.md D3: the log names the case, the phone's
  // reply never does. Mutation: return the detail with the result → red.
  test("the helper's two `gone` codes are told apart in the log only", async () => {
    const cases: [string, string][] = [
      ["not_armed", "reason=gone detail=not-armed"],
      ["no_such_window", "reason=gone detail=no-such-window"],
      // An unknown code stays `failed`, with no detail.
      ["internal", "reason=failed"],
    ];
    for (const [code, logged] of cases) {
      const h = harness();
      const lease = await h.open();
      h.reply.start = async () => {
        throw new DesktopHelperError(code, "x");
      };
      const reply = await h.set.liveStart("s1", lease.id, "o", "A");
      expect(Object.keys(reply).sort()).toEqual(["ok", "reason"]);
      expect(h.lines).toEqual([`live start session=s1 quality=auto result=refused ${logged}`]);
    }
  });

  test("a stop that lands before the answer: the answer line, then its stop line", async () => {
    const h = harness();
    const lease = await h.open();
    h.reply.start = async () => {
      h.set.liveStop("s1", lease.id, "A", "lost");
      return { answer: "v=0" };
    };
    await h.set.liveStart("s1", lease.id, "o", "A");
    expect(h.lines).toEqual([START, stopLine("lost")]);
  });

  test("a playback report is logged for the owner's own stream, at most one a second", async () => {
    const { h, lease } = await started(harness(true, true));
    const report = { decoded: 3, pc: "connected" };
    expect(h.set.liveReport("s1", lease.id, "B", report)).toBe(false);
    expect(h.set.liveReport("s1", "other", "A", report)).toBe(false);
    expect(h.set.liveReport("s2", lease.id, "A", report)).toBe(false);
    expect(h.lines).toEqual([START]);
    expect(h.set.liveReport("s1", lease.id, "A", report)).toBe(true);
    h.clock.t += 999;
    expect(h.set.liveReport("s1", lease.id, "A", report)).toBe(false);
    h.clock.t += 1;
    expect(h.set.liveReport("s1", lease.id, "A", { decoded: 9 })).toBe(true);
    expect(h.lines).toEqual([
      START,
      "live report session=s1 decoded=3 pc=connected",
      "live report session=s1 decoded=9",
    ]);
  });
});
