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
  const helper = {
    windows: [
      W("w1", "Notes", { focused: true }),
      W("w2", "Mail"),
      W("w3", "1Password"),
      // A never-capture app under an alias: its host is the password manager.
      W("w4", "Safari Web Content (1Password)"),
      W("w5", "Notes", { minimized: true }),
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
    backend: {
      call: async (op, args) => {
        calls.push({ op, args });
        if (op === "windows") return { windows: helper.windows };
        if (op === "arm") return helper.arm(args);
        if (op === "page") return page?.(String(args.window));
        if (op === "stream_start") return { answer: "v=0 answer" };
        return {};
      },
    },
    neverCapture: ["1Password"],
    ...(page === undefined ? {} : { page: true }),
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
  return { clock, calls, lines, changed, helper, set, tick, ticks, ops, iPhone, openLease };
}

describe("the person's window list", () => {
  // Mutation: list without the neverCapture filter → 1Password rows appear → red.
  test("neverCapture windows are counted, never listed — also under an alias", async () => {
    const h = harness();
    const list = await h.set.windowsForPerson("s1");
    if (!list.ok) throw new Error("refused");
    expect(list.windows.map((w) => `${w.id}:${w.app}`)).toEqual(["w1:Notes", "w2:Mail"]);
    expect(list.notShownCount).toBe(2);
    expect(list.hiddenCount).toBe(1);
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

// feat/never-capture-origins: the same rule for the person's own look from the phone.
describe("a person's view of a browser window", () => {
  const VAULT = "https://vault.bitwarden.com/#/vault";
  const ORDINARY = "https://example.test/";

  /** Windows: a browser, its own panel under another process name, and Notes. */
  function browser(start: string | null = ORDINARY) {
    const at: { url: string | null; fail?: true } = { url: start };
    const h = harness({ available: true }, (window) => {
      if (at.fail === true) throw new Error("boom");
      const app = window === "b2" ? "Web Content" : "Google Chrome";
      return { window, app, title: "t", pages: at.url === null ? [] : [at.url] };
    });
    h.helper.windows = [
      W("b1", "Google Chrome", { focused: true }),
      W("b2", "Web Content", { host: { app: "Safari", pid: 7 } }),
      W("w1", "Notes"),
    ];
    /** One turn of the watch, and every check it started answered. */
    const turn = async () => {
      const before = h.ops("page").length;
      h.tick(1_000);
      if (h.ticks.length > 0) await until(() => h.ops("page").length > before);
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    const watching = async (window = "b1", app = "Google Chrome") => {
      const opened = await h.set.viewOpen("s1", window, app, h.iPhone, "A");
      if (!opened.ok) throw new Error(opened.reason);
      expect((await h.set.liveStart("s1", opened.viewId, "v=0", "A")).ok).toBe(true);
      return opened.viewId;
    };
    const state = () => h.set.leaseView("s1").phoneView;
    return { ...h, at, turn, watching, state };
  }

  // Mutation: list without the page check → the vault's title reaches the phone → red.
  test("a never site is counted, never listed; one with no address is listed without its title", async () => {
    const h = browser(VAULT);
    const vault = await h.set.windowsForPerson("s1");
    if (!vault.ok) throw new Error("refused");
    expect(vault.windows.map((w) => w.id)).toEqual(["w1"]);
    expect(vault.notShownCount).toBe(2);
    h.at.url = null;
    const unnamed = await h.set.windowsForPerson("s1");
    if (!unnamed.ok) throw new Error("refused");
    expect(unnamed.windows.map((w) => `${w.id}:${w.app}:${w.title}`)).toEqual([
      "b1:Google Chrome:",
      "b2:Safari:",
      "w1:Notes:Notes secret title",
    ]);
    expect(unnamed.notShownCount).toBe(0);
  });

  // Mutation: no page check at open → the arm goes out → red.
  test("open: a never site is `not-shown`, an unknown page is `page-unknown`; nothing armed", async () => {
    const h = browser(VAULT);
    const open = () => h.set.viewOpen("s1", "b1", "Google Chrome", h.iPhone, "A");
    expect(await open()).toEqual({ ok: false, reason: "not-shown" });
    // Mutation: answer a browser's own page as one nobody can name → red.
    h.at.url = "chrome://settings/";
    expect(await open()).toEqual({ ok: false, reason: "not-shown" });
    h.at.url = null;
    expect(await open()).toEqual({ ok: false, reason: "page-unknown" });
    h.at.fail = true;
    expect(await open()).toEqual({ ok: false, reason: "page-unknown" });
    expect(h.ops("arm")).toEqual([]);
    expect(h.state()?.view).toBeUndefined();
  });

  test("the start re-checks: the window went to a vault between open and start", async () => {
    const h = browser();
    const opened = await h.set.viewOpen("s1", "b1", "Google Chrome", h.iPhone, "A");
    if (!opened.ok) throw new Error(opened.reason);
    h.at.url = VAULT;
    expect(await h.set.liveStart("s1", opened.viewId, "v=0", "A")).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(h.ops("stream_start")).toEqual([]);
  });

  // LOAD-BEARING. Mutation: never check a running view again → the vault is
  // streamed to the phone until the person closes it → red.
  test("while watching, a never site ends the view at the next check", async () => {
    const h = browser();
    await h.watching();
    await h.turn();
    expect(h.state()?.view).toBeDefined();
    h.at.url = VAULT;
    await h.turn();
    expect(h.state()?.view).toBeUndefined();
    expect(h.state()?.ended).toBe("never-page");
    const token = h.ops("arm")[0]?.token;
    expect(h.ops("stream_stop")).toEqual([{ token }]);
    expect(h.ops("disarm")).toEqual([{ token }]);
    expect(h.lines.some((l) => l.includes("desktop view end") && l.includes("never-page"))).toBe(
      true,
    );
    expect(h.lines.join("\n")).not.toContain("bitwarden");
    // Nothing left to watch: the timers stop.
    h.tick(1_000);
    expect(h.ticks).toEqual([]);
  });

  // Mutation: end at the first miss → every navigation can close the view → red;
  // never end on a miss → a covered browser is streamed unnamed → red.
  test("while watching, no address: one check is a page loading, two in a row end it", async () => {
    const h = browser();
    await h.watching();
    h.at.url = null;
    await h.turn();
    expect(h.state()?.view).toBeDefined();
    h.at.url = ORDINARY;
    await h.turn();
    h.at.url = null;
    await h.turn();
    expect(h.state()?.view).toBeDefined();
    await h.turn();
    expect(h.state()?.ended).toBe("page-unknown");
  });

  test("a browser's panel is checked under its own process name", async () => {
    const h = browser();
    await h.watching("b2", "Safari");
    await h.turn();
    await h.turn();
    expect(h.state()?.view).toBeDefined();
  });

  // Mutation: ask `page` for every window → an ordinary view pays an
  // accessibility walk a second → red.
  test("a view of an ordinary app never asks for a page", async () => {
    const h = browser(VAULT);
    const opened = await h.set.viewOpen("s1", "w1", "Notes", h.iPhone, "A");
    expect(opened.ok).toBe(true);
    h.tick(1_000);
    h.tick(1_000);
    expect(h.ops("page")).toEqual([]);
  });

  // Mutation: start a check while one is out → a slow helper piles them up → red.
  test("a slow helper: one check at a time, and a late answer ends no newer view", async () => {
    const replies: (() => void)[] = [];
    let slow = false;
    const h = harness({ available: true }, (window) => {
      const page = (url: string) => ({ window, app: "Google Chrome", pages: [url] });
      if (!slow) return page(ORDINARY);
      return new Promise((resolve) => replies.push(() => resolve(page(VAULT))));
    });
    h.helper.windows = [W("b1", "Google Chrome"), W("w1", "Notes")];
    expect((await h.set.viewOpen("s1", "b1", "Google Chrome", h.iPhone, "A")).ok).toBe(true);
    slow = true;
    h.tick(1_000);
    h.tick(1_000);
    expect(replies.length).toBe(1);
    const next = await h.set.viewOpen("s1", "w1", "Notes", h.iPhone, "A");
    if (!next.ok) throw new Error(next.reason);
    replies[0]?.();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(h.set.leaseView("s1").phoneView?.view?.viewId).toBe(next.viewId);
  });

  // Review round 5, finding 5: a stalled helper kept a vault on the phone for 11 s.
  // Mutation: wait for the link's own deadline → red.
  test("a helper that stops answering ends the view two checks later", async () => {
    let stalled = false;
    const h = harness({ available: true }, (window) =>
      stalled ? new Promise(() => {}) : { window, app: "Google Chrome", pages: [ORDINARY] },
    );
    h.helper.windows = [W("b1", "Google Chrome")];
    const opened = await h.set.viewOpen("s1", "b1", "Google Chrome", h.iPhone, "A");
    if (!opened.ok) throw new Error(opened.reason);
    await h.set.liveStart("s1", opened.viewId, "v=0", "A");
    stalled = true;
    h.tick(1_000);
    h.tick(1_000);
    expect(h.set.leaseView("s1").phoneView?.view).toBeDefined();
    h.tick(1_000);
    expect(h.set.leaseView("s1").phoneView?.ended).toBe("page-unknown");
    expect(h.ops("stream_stop").length).toBe(1);
  });

  // Review round 6, low 6: the link waits 5 s, so a check of 2 to 5 s let a picture
  // start that its own watch then ended. Mutation: no deadline at the open, or at the
  // start → that call never answers → red.
  test("a helper slower than the watch allows: no picture starts", async () => {
    let stalled = true;
    const h = harness(
      { available: true },
      (window) =>
        stalled ? new Promise(() => {}) : { window, app: "Google Chrome", pages: [ORDINARY] },
      { pageStartMs: 10 },
    );
    h.helper.windows = [W("b1", "Google Chrome")];
    const open = () => h.set.viewOpen("s1", "b1", "Google Chrome", h.iPhone, "A");
    expect(await open()).toEqual({ ok: false, reason: "page-unknown" });
    stalled = false;
    const opened = await open();
    if (!opened.ok) throw new Error(opened.reason);
    stalled = true;
    expect(await h.set.liveStart("s1", opened.viewId, "v=0", "A")).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(h.ops("stream_start")).toEqual([]);
  });

  test("a helper that cannot report pages: no browser window is opened", async () => {
    const h = harness();
    h.helper.windows = [W("b1", "Google Chrome")];
    expect(await h.set.viewOpen("s1", "b1", "Google Chrome", h.iPhone, "A")).toEqual({
      ok: false,
      reason: "unsupported",
    });
    expect(h.ops("arm")).toEqual([]);
  });
});
