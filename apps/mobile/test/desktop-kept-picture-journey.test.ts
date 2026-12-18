/**
 * CORE JOURNEY (AGENTS §8, owner 2026-12-19): the model acts and the phone watches the
 * picture → the person touches the Mac → nobody presses Riprendi → the model gives up
 * but the picture stays on (a person's view) → the phone Stops it.
 *
 * The states are the REAL daemon toolset's (`leaseView` after each helper event), fed
 * to the phone's REAL banner and watch-view modules. At every step: the stream running
 * is something on screen, with its Stop wired to the request that really ends it.
 */
import { describe, expect, test } from "bun:test";
import type { SessionDesktopLeaseNotice } from "@tentacle/client";
import { decideDesktopAction } from "@tentacle/core";
import { DesktopLeases } from "../../../packages/tools/src/desktop-leases.ts";
import { parseDesktopEvent } from "../../../packages/tools/src/desktop-wire.ts";
import { createDesktopToolset } from "../../../packages/tools/src/desktop.ts";
import { type DesktopBannerSession, createDesktopBanner } from "../src/desktop-lease-view.ts";
import { type DesktopViewSession, createDesktopView } from "../src/desktop-view-model.ts";

function rig() {
  const clock = { t: 10_000 };
  const timers: { run: () => void; ms: number }[] = [];
  const calls: { op: string; args: Record<string, unknown> }[] = [];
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
    pause: { show: () => {}, clear: () => {} },
  });
  const listeners = new Set<(id: string) => void>();
  const set = createDesktopToolset({
    backend: {
      call: async (op, args) => {
        calls.push({ op, args });
        return op === "stream_start" ? { answer: "v=0 answer" } : {};
      },
    },
    neverCapture: [],
    leases,
    actions: true,
    now: () => clock.t,
    liveVideo: true,
    phoneView: { available: true },
    viewEvery: () => () => {},
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  // The leases' own change fan-out reaches the toolset's watch.
  (leases as unknown as { options: { onChange?: (id: string) => void } }).options.onChange = (
    id,
  ) => {
    for (const listener of listeners) listener(id);
  };
  return { clock, timers, calls, leases, set };
}

describe("the kept picture, on the phone", () => {
  test("lease live → paused → cap → a person's view → Stop; and a reconnect, and the background", async () => {
    const r = rig();
    const action = {
      op: "type" as const,
      window: { app: "Notes", id: "w1", title: "Scratch" },
    };
    const ctx = { sessionId: "s1", turnId: "t1", now: r.clock.t, neverCapture: [] };
    const record = await r.leases.open(decideDesktopAction(null, action, ctx), action, ctx);
    if (record === null) throw new Error("no lease");
    expect((await r.set.liveStart("s1", record.id, "v=0", "A")).ok).toBe(true);
    r.set.onHelperEvent(
      parseDesktopEvent(
        JSON.stringify({ event: "stream", token: record.token, state: "visible" }),
      ) as never,
    );

    const requests: string[] = [];
    const session = {
      desktopLeaseStop: async (id: string) => {
        requests.push(`stop ${id}`);
        return { ok: r.set.stop("s1", id) };
      },
      desktopLeaseExtend: async () => ({ ok: true }),
      desktopThumbnail: async () => ({ ok: true, unchanged: true }),
      desktopLiveStart: async (id: string, offer: string) => {
        requests.push(`start ${id}`);
        return r.set.liveStart("s1", id, offer, "A");
      },
      desktopLiveStop: async (id: string) => {
        requests.push(`live-stop ${id}`);
        return { ok: r.set.liveStop("s1", id, "A") };
      },
      desktopPauseAnswer: async () => ({ ok: true }),
    } as unknown as DesktopBannerSession & DesktopViewSession;
    const notice = (): SessionDesktopLeaseNotice => ({
      sessionId: "s1",
      state: r.set.leaseView("s1"),
      receivedAt: r.clock.t,
    });
    const banner = createDesktopBanner({
      now: () => r.clock.t,
      onChange: () => {},
      schedule: () => ({ cancel: () => {} }),
    });
    const view = createDesktopView({
      now: () => r.clock.t,
      onChange: () => {},
      locale: () => "en",
      schedule: () => ({ cancel: () => {} }),
    });
    view.attach(session);
    view.setShown(true);
    const feed = () => {
      banner.feed(session, notice());
      view.feed(session, notice());
    };

    // 1. The lease runs with its picture: the banner shows it.
    feed();
    expect(banner.view()).not.toBeNull();
    expect(notice().state.lease?.live?.state).toBe("visible");

    // 2. The person touches the Mac: paused, the picture still announced.
    r.set.onHelperEvent({
      event: "stopped",
      token: record.token,
      reason: "user-input",
      input: "pointer",
    });
    feed();
    expect(notice().state.paused).toBeDefined();
    expect(banner.view()?.kind).toBe("paused");

    // 3. Nobody answers: the cap. The lease is gone, the stream is the person's view.
    r.clock.t += 120_000;
    r.timers.find((t) => t.ms === 120_000)?.run();
    const after = notice();
    expect(after.state.lease).toBeUndefined();
    const keptId = after.state.phoneView?.view?.viewId;
    expect(keptId).toBeDefined();
    feed();
    const shown = view.view();
    // Something is on screen for the running stream, and its Close is the real stop.
    expect(shown?.kind).toBe("live");
    expect(shown?.kind === "live" ? shown.sub.length > 0 : false).toBe(true);
    expect(r.calls.filter((c) => c.op === "stream_stop")).toEqual([]);

    // 4. A reconnect after the cap: a fresh phone model reads the same state.
    const fresh = createDesktopView({
      now: () => r.clock.t,
      onChange: () => {},
      locale: () => "en",
      schedule: () => ({ cancel: () => {} }),
    });
    fresh.attach(session);
    fresh.feed(session, notice());
    const reconnected = fresh.entry();
    expect(reconnected).toBeDefined();

    // 5. The app goes to the background and back: the attempt follows the view's id.
    view.setActive(false);
    view.setActive(true);

    // 6. Stop: one request, the one that really ends it, on both sides.
    view.close();
    await Promise.resolve();
    await Promise.resolve();
    expect(requests).toContain(`stop ${keptId}`);
    expect(r.calls.filter((c) => c.op === "stream_stop").length).toBeGreaterThan(0);
    expect(notice().state.phoneView?.view).toBeUndefined();
  });
});
