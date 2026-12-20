/**
 * feat/desktop-live-view-manual: a PERSON's view-only live view on the toolset.
 * A fake backend; an injected clock and view timer (no real waits).
 */
import { describe, expect, test } from "bun:test";
import { type DesktopAction, type DesktopContext, decideDesktopAction } from "@tentacle/core";
import { until } from "../../client/test/support/fakes.ts";
import { DesktopLeases } from "../src/desktop-leases.ts";
import {
  DESKTOP_VIEW_IDLE_MS,
  DESKTOP_VIEW_MAX_AHEAD_MS,
  DESKTOP_VIEW_MS,
  cleanDeviceName,
} from "../src/desktop-views.ts";
import type { DesktopHelperOp } from "../src/desktop-wire.ts";
import { createDesktopToolset } from "../src/desktop.ts";

const W = (id: string, app: string, extra: Record<string, unknown> = {}) => ({
  id,
  app,
  title: `${app} secret title`,
  bounds: { x: 0, y: 0, w: 800, h: 600 },
  ...extra,
});

type Page = (window: string) => unknown;

function harness(
  gate: { available: boolean; why?: string } | null = { available: true },
  page?: Page,
  over: { readonly pageStartMs?: number } = {},
) {
  const clock = { t: 10_000 };
  const calls: { op: DesktopHelperOp; args: Record<string, unknown> }[] = [];
  const lines: string[] = [];
  const changed: string[] = [];
  const ticks: (() => void)[] = [];
  const listeners = new Set<(sessionId: string) => void>();
  /** Every time the toolset asked for a fresh helper: its «still nothing armed?». */
  const replaced: (() => boolean)[] = [];
  const helper = {
    windows: [
      W("w1", "Notes", { focused: true }),
      W("w2", "Mail"),
      W("w3", "1Password"),
      // A never-capture app under an alias: its host is the password manager.
      W("w4", "Safari Web Content (1Password)"),
      W("w5", "Notes", { minimized: true }),
      // On another Space: not pickable, as before there was a name for it.
      W("w6", "Mail", { minimized: true, offScreen: "space" }),
    ] as unknown[],
    arm: async (_args: Record<string, unknown>): Promise<unknown> => ({}),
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
    // Every wait is over at once; the gate counts it as passed.
    sleep: async () => {},
    backend: {
      call: async (op, args) => {
        calls.push({ op, args });
        if (op === "windows") return { windows: helper.windows };
        if (op === "arm") return helper.arm(args);
        if (op === "page") return page?.(String(args.window));
        if (op === "stream_start") return { answer: "v=0 answer" };
        return {};
      },
      replaceWhenIdle: (idle) => replaced.push(idle),
    },
    neverCapture: ["1Password"],
    leases,
    ...over,
    actions: true,
    now: () => clock.t,
    liveVideo: true,
    ...(gate === null ? {} : { phoneView: gate }),
    viewEvery: (fn) => {
      ticks.push(fn);
      return () => ticks.splice(ticks.indexOf(fn), 1);
    },
    log: (line) => lines.push(line),
    changed: (sessionId) => changed.push(sessionId),
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const tick = (ms: number) => {
    clock.t += ms;
    for (const fn of [...ticks]) fn();
  };
  const ops = (op: DesktopHelperOp) => calls.filter((c) => c.op === op).map((c) => c.args);
  const iPhone = { id: "dev-1", name: "iPhone" };
  const openLease = async () => {
    const action: DesktopAction = {
      op: "type",
      window: { app: "Notes", id: "w1", title: "Scratch" },
    };
    const ctx: DesktopContext = { sessionId: "s1", turnId: "t1", now: clock.t, neverCapture: [] };
    const record = await leases.open(decideDesktopAction(null, action, ctx), action, ctx);
    if (record === null) throw new Error("no lease");
    return record;
  };
  return {
    clock,
    calls,
    lines,
    changed,
    helper,
    set,
    tick,
    ticks,
    ops,
    iPhone,
    openLease,
    leases,
    replaced,
  };
}

describe("the person's window list", () => {
  // Mutation: list without the neverCapture filter → 1Password rows appear → red.
  test("neverCapture windows are counted, never listed — also under an alias", async () => {
    const h = harness();
    const list = await h.set.windowsForPerson("s1");
    if (!list.ok) throw new Error("refused");
    expect(list.windows.map((w) => `${w.id}:${w.app}`)).toEqual(["w1:Notes", "w2:Mail"]);
    expect(list.notShownCount).toBe(2);
    expect(list.hiddenCount).toBe(2);
  });

  test("off → `disabled`; available false for another reason → `unsupported`; nothing asked", async () => {
    expect(await harness({ available: false, why: "off" }).set.windowsForPerson("s1")).toEqual({
      ok: false,
      reason: "disabled",
    });
    const old = harness({ available: false, why: "old-helper" });
    expect(await old.set.windowsForPerson("s1")).toEqual({ ok: false, reason: "unsupported" });
    expect(old.calls).toEqual([]);
    expect(await harness(null).set.viewOpen("s1", "w2", "Mail", { id: "d" }, "A")).toEqual({
      ok: false,
      reason: "disabled",
    });
  });
});

describe("opening a view", () => {
  // LOAD-BEARING (daemon side). Mutation: arm `kind: "lease"` → the helper's
  // acting latch would hold it → red.
  test("arms a VIEW token on the fresh window, never the title in the state", async () => {
    const h = harness();
    const opened = await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "A");
    if (!opened.ok) throw new Error(opened.reason);
    expect(opened.expiresInMs).toBe(DESKTOP_VIEW_MS);
    expect(h.ops("arm")).toEqual([
      {
        token: expect.any(String),
        kind: "view",
        window: "w2",
        app: "Mail",
        title: "Mail secret title",
        session: "iPhone · Mail",
        expiresInMs: DESKTOP_VIEW_MS,
      },
    ]);
    const state = h.set.leaseView("s1");
    expect(state.phoneView?.view).toMatchObject({
      viewId: opened.viewId,
      device: "iPhone",
      app: "Mail",
    });
    expect(JSON.stringify(state)).not.toContain("secret title");
    expect(h.lines.join("\n")).not.toContain("secret title");
  });

  // Mutation: drop the neverCapture re-check at open → a crafted id arms → red.
  test("a neverCapture id (stale list or crafted) is `not-shown`, never armed", async () => {
    const h = harness();
    expect(
      await h.set.viewOpen("s1", "w4", "Safari Web Content (1Password)", h.iPhone, "A"),
    ).toEqual({
      ok: false,
      reason: "not-shown",
    });
    expect(h.ops("arm")).toEqual([]);
  });

  test("a closed window, an app mismatch (id reused) or a minimised one is `gone`", async () => {
    const h = harness();
    expect((await h.set.viewOpen("s1", "w9", "Mail", h.iPhone, "A")).ok).toBe(false);
    expect(await h.set.viewOpen("s1", "w2", "Notes", h.iPhone, "A")).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(await h.set.viewOpen("s1", "w5", "Notes", h.iPhone, "A")).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(h.ops("arm")).toEqual([]);
  });

  test("the Mac locked at open → `locked`; the helper refusing the kind → `unsupported`", async () => {
    const h = harness();
    const { DesktopHelperError } = await import("../src/desktop-wire.ts");
    h.helper.arm = async () => {
      throw new DesktopHelperError("locked", "the screen is locked");
    };
    expect(await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "A")).toEqual({
      ok: false,
      reason: "locked",
    });
    h.helper.arm = async () => {
      throw new DesktopHelperError("bad_request", "arm needs token, kind (lease|once)");
    };
    expect(await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "A")).toEqual({
      ok: false,
      reason: "unsupported",
    });
    expect(h.set.leaseView("s1").phoneView?.view).toBeUndefined();
  });

  test("a second phone's view supersedes the first", async () => {
    const h = harness();
    const first = await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "A");
    const second = await h.set.viewOpen("s1", "w1", "Notes", { id: "dev-2", name: "iPad" }, "B");
    if (!first.ok || !second.ok) throw new Error("refused");
    expect(h.set.leaseView("s1").phoneView?.view?.viewId).toBe(second.viewId);
    expect(h.lines.some((l) => l.includes("reason=superseded"))).toBe(true);
    expect(h.ops("disarm").length).toBe(1);
  });

  test("the device name is capped and stripped of control characters", () => {
    expect(cleanDeviceName("iPhone\u0007\n di\u202eGabe")).toBe("iPhone diGabe");
    expect(cleanDeviceName("x".repeat(100))?.length).toBe(40);
    expect(cleanDeviceName("\u0000")).toBeUndefined();
  });
});

describe("a view's stream", () => {
  // Mutation: key `streams` by session again (`slotOf` → sessionId) → the view's
  // start supersedes the lease's stream → red.
  test("a lease stream and a view stream in ONE session never replace each other", async () => {
    const h = harness();
    const lease = await h.openLease();
    expect((await h.set.liveStart("s1", lease.id, "v=0 a", "A")).ok).toBe(true);
    const opened = await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "B");
    if (!opened.ok) throw new Error("refused");
    expect((await h.set.liveStart("s1", opened.viewId, "v=0 b", "B")).ok).toBe(true);
    expect(h.ops("stream_stop")).toEqual([]);
    expect(h.lines.some((l) => l.includes("superseded"))).toBe(false);
    // Both still stoppable by their own owner.
    expect(h.set.liveStop("s1", lease.id, "A")).toBe(true);
    expect(h.set.liveStop("s1", opened.viewId, "B")).toBe(true);
  });

  test("the helper's stop of the view token (⌃⌥⎋) ends the view, its stream, no disarm back", async () => {
    const h = harness();
    const opened = await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "A");
    if (!opened.ok) throw new Error("refused");
    await h.set.liveStart("s1", opened.viewId, "v=0", "A");
    const token = h.ops("arm")[0]?.token as string;
    h.set.onHelperEvent({ event: "stopped", token, reason: "hotkey" });
    expect(h.set.leaseView("s1").phoneView).toEqual({ available: true, ended: "hotkey" });
    expect(h.ops("stream_stop")).toEqual([{ token }]);
    expect(h.ops("disarm")).toEqual([]);
  });
});

describe("a view's time", () => {
  // Mutation: no expiry in the sweep → the view outlives 30 min → red.
  test("expires at 30 min (disarm sent); +30 extends; capped at 4 h ahead", async () => {
    const h = harness();
    const opened = await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "A");
    if (!opened.ok) throw new Error("refused");
    await h.set.liveStart("s1", opened.viewId, "v=0", "A");
    const by = { kind: "device" as const, deviceId: "dev-1" };
    expect(h.set.extend("s1", opened.viewId, by, 0)).toEqual({ ok: true });
    expect(h.set.leaseView("s1").phoneView?.view?.expiresInMs).toBe(2 * DESKTOP_VIEW_MS);
    // Another device cannot extend it; a replayed tap is stale.
    expect(h.set.extend("s1", opened.viewId, { kind: "device", deviceId: "dev-2" }, 1).ok).toBe(
      false,
    );
    expect(h.set.extend("s1", opened.viewId, by, 0)).toEqual({ ok: false, reason: "stale" });
    for (let seen = 1; seen < 12; seen++) h.set.extend("s1", opened.viewId, by, seen);
    expect(h.set.leaseView("s1").phoneView?.view?.expiresInMs).toBe(DESKTOP_VIEW_MAX_AHEAD_MS);
    h.tick(DESKTOP_VIEW_MAX_AHEAD_MS);
    expect(h.set.leaseView("s1").phoneView?.ended).toBe("expired");
    expect(h.ops("disarm").length).toBe(1);
  });

  // Mutation: drop the idle rule → a never-streamed view stays open → red.
  test("no stream for 2 min → `idle`; a running stream keeps it open", async () => {
    const h = harness();
    const opened = await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "A");
    if (!opened.ok) throw new Error("refused");
    await h.set.liveStart("s1", opened.viewId, "v=0", "A");
    h.tick(DESKTOP_VIEW_IDLE_MS + 1);
    expect(h.set.leaseView("s1").phoneView?.view).toBeDefined();
    h.set.liveStop("s1", opened.viewId, "A");
    h.tick(DESKTOP_VIEW_IDLE_MS - 1);
    expect(h.set.leaseView("s1").phoneView?.view).toBeDefined();
    h.tick(2);
    expect(h.set.leaseView("s1").phoneView?.ended).toBe("idle");
  });

  test("its connection closing ends it `detached`; another owner's close does nothing", async () => {
    const h = harness();
    const opened = await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "A");
    if (!opened.ok) throw new Error("refused");
    h.set.viewClose("B", "detached");
    expect(h.set.leaseView("s1").phoneView?.view).toBeDefined();
    h.set.viewClose("A", "detached");
    expect(h.set.leaseView("s1").phoneView?.ended).toBe("detached");
    expect(h.ops("disarm").length).toBe(1);
  });

  test("Close (lease stop with the view id) ends it `closed`", async () => {
    const h = harness();
    const opened = await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "A");
    if (!opened.ok) throw new Error("refused");
    expect(h.set.stop("s2", opened.viewId)).toBe(false);
    expect(h.set.stop("s1", opened.viewId)).toBe(true);
    expect(h.set.leaseView("s1").phoneView?.ended).toBe("closed");
  });
});

/**
 * docs/fix/live-video-encoder.md, 19/12: a helper whose connection to the capture
 * service stays broken is replaced by a fresh one, but a fresh helper holds no token:
 * so only when nothing is armed. A running right is never lost, nor armed again.
 */
describe("a helper that lost its capture is replaced", () => {
  const streamed = async (h: ReturnType<typeof harness>, detail: string) => {
    const opened = await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "A");
    if (!opened.ok) throw new Error(opened.reason);
    const started = await h.set.liveStart("s1", opened.viewId, "v=0 offer", "A");
    expect(started.ok).toBe(true);
    const token = h.ops("arm").at(-1)?.token as string;
    h.set.onHelperEvent({ event: "stream", token, state: "stopped", reason: "failed", detail });
    return opened.viewId;
  };

  // Mutation: ask without `nothingArmed()` → asked while the view is open → red.
  test("not while the person's view is open; as soon as it closes", async () => {
    const h = harness();
    const viewId = await streamed(h, "capture-connection-4097");
    expect(h.replaced.length).toBe(0);
    expect(h.set.leaseView("s1").phoneView?.view?.viewId).toBe(viewId);
    h.set.viewClose("A", "closed");
    expect(h.replaced.length).toBe(1);
    expect(h.replaced[0]?.()).toBe(true);
    expect(h.lines).toContain("desktop helper to be replaced reason=capture-connection-4097");
    // The new one starts clean: nothing asks again.
    h.set.helperExited();
    const again = await h.set.viewOpen("s1", "w2", "Mail", h.iPhone, "A");
    expect(again.ok).toBe(true);
    h.set.viewClose("A", "closed");
    expect(h.replaced.length).toBe(1);
  });

  // Mutation: leave the leases out of `nothingArmed` → red.
  test("never under a running lease, its answer is asked again at the last moment", async () => {
    const h = harness();
    const lease = await h.openLease();
    await streamed(h, "capture-timeout");
    h.set.viewClose("A", "closed");
    expect(h.replaced.length).toBe(0);
    expect(h.leases.record("s1")?.id).toBe(lease.id);
    h.set.turnFinished("s1", "t1");
    expect(h.replaced.length).toBe(1);
    expect(h.replaced[0]?.()).toBe(true);
    // A lease that came between the ask and the act: the link is told no.
    await h.openLease();
    expect(h.replaced[0]?.()).toBe(false);
  });

  // feat/desktop-whole-pc: a helper's exit ends every consent (`helperExited`), so a planned
  // one would make the person be asked again. Mutation: the consent out of `idle` → red.
  test("never while a whole-computer consent stands; as soon as a person ends it", async () => {
    const h = harness();
    h.leases.grantWholePc("s2", 30);
    const consent = h.leases.wholePcView("s2")?.consentId ?? "";
    await streamed(h, "capture-timeout");
    h.set.viewClose("A", "closed");
    h.set.turnFinished("s1", "t1");
    expect(h.replaced.length).toBe(0);
    expect(h.leases.hasWholePc("s2")).toBe(true);
    expect(h.set.stop("s2", consent)).toBe(true);
    expect(h.replaced.length).toBe(1);
    expect(h.replaced[0]?.()).toBe(true);
  });

  test("another failure asks for nothing", async () => {
    for (const detail of ["ice", "capture-3801", "capture-no-window"]) {
      const h = harness();
      await streamed(h, detail);
      h.set.viewClose("A", "closed");
      expect(h.replaced.length).toBe(0);
    }
  });
});
