/**
 * «Watch a window», the model (docs/feat/desktop-live-view-phone.md): the hub
 * entry, the picker, the live screen's words, the races and the one automatic
 * restart. A fake clock and a fake session; no renderer.
 */
import { describe, expect, test } from "bun:test";
import { DESKTOP_OLD_DAEMON } from "@tentacle/client";
import type { DesktopPersonView, DesktopPhoneViewState } from "@tentacle/protocol";
import { desktopViewWords } from "../src/desktop-view-copy.ts";
import {
  type DesktopViewSession,
  type DesktopWatchView,
  VIEW_RESTART_AFTER_MS,
  createDesktopView,
  endedOver,
  leftText,
  refusalMessage,
  watchEntry,
  watchFooter,
} from "../src/desktop-view-model.ts";
import type { LiveQuality, LiveQualityHolder } from "../src/live-quality-store.ts";

const W = desktopViewWords("en-GB");
const MIN = 60_000;

const MAIL = { id: "w1", app: "Mail", title: "Inbox", width: 800, height: 600, focused: false };
const NOTES = { id: "w2", app: "Notes", title: "List", width: 800, height: 600, focused: true };
const MAIL2 = { ...MAIL, id: "w3", title: "Draft" };

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
/** Let every settled promise run its handlers. */
const flush = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

function rig(options: { quality?: LiveQualityHolder } = {}) {
  let now = 1_000_000;
  const timers = new Set<{ at: number; fn: () => void }>();
  const calls: unknown[][] = [];
  // biome-ignore lint/suspicious/noExplicitAny: one-shot answers of any method
  const next: Record<string, any> = {};
  const answer = (name: string, args: unknown[], fallback: unknown) => {
    calls.push([name, ...args]);
    const given = next[name];
    delete next[name];
    return given === undefined ? Promise.resolve(fallback) : given;
  };
  let views = 0;
  const session: DesktopViewSession = {
    desktopWindows: () =>
      answer("windows", [], {
        ok: true,
        windows: [MAIL, NOTES, MAIL2],
        hiddenCount: 3,
        notShownCount: 1,
      }),
    desktopViewOpen: (id, app) => {
      views += 1;
      return answer("open", [id, app], {
        ok: true,
        viewId: `view-${views}`,
        expiresInMs: 30 * MIN,
      });
    },
    desktopLeaseStop: (id) => answer("leaseStop", [id], { ok: true }),
    desktopLeaseExtend: (id, seen) => answer("extend", [id, seen], { ok: true }),
    desktopLiveIce: (id) => answer("ice", [id], { ok: true, servers: [] }),
    desktopLiveStart: (id, sdp, quality) =>
      answer("start", [id, sdp, quality], { ok: true, answer: "v=0 answer" }),
    desktopLiveStop: (id, reason) => answer("liveStop", [id, reason], { ok: true }),
  };
  let changes = 0;
  const view = createDesktopView({
    now: () => now,
    onChange: () => {
      changes += 1;
    },
    locale: () => "en-GB",
    schedule(fn, ms) {
      const timer = { at: now + ms, fn };
      timers.add(timer);
      return { cancel: () => void timers.delete(timer) };
    },
    ...(options.quality === undefined ? {} : { quality: options.quality }),
  });
  const feed = (phoneView: DesktopPhoneViewState | undefined, rest: object = {}) =>
    view.feed(session, {
      sessionId: "S",
      receivedAt: now,
      state: { ...rest, ...(phoneView === undefined ? {} : { phoneView }) },
    });
  const person = (viewId: string, more: Partial<DesktopPersonView> = {}): DesktopPersonView => ({
    viewId,
    device: "phone",
    app: "Mail",
    expiresInMs: 30 * MIN,
    extensions: 0,
    ...more,
  });
  return {
    view,
    session,
    calls,
    next,
    timers,
    person,
    feed,
    changes: () => changes,
    names: () => calls.map((c) => c[0]),
    count: (name: string) => calls.filter((c) => c[0] === name).length,
    of: (name: string) => calls.filter((c) => c[0] === name).map((c) => c.slice(1)),
    at: () => now,
    async pass(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (due === undefined) break;
        timers.delete(due);
        now = due.at;
        due.fn();
        await flush();
      }
      now = end;
    },
    live(): Extract<DesktopWatchView, { kind: "live" }> {
      const v = view.view();
      if (v?.kind !== "live") throw new Error(`not live: ${v?.kind}`);
      return v;
    },
    picker(): Extract<DesktopWatchView, { kind: "picker" }> {
      const v = view.view();
      if (v?.kind !== "picker") throw new Error(`not the picker: ${v?.kind}`);
      return v;
    },
    /** The entry was offered, the list read, the first Mail window picked. */
    async opened(shown = true) {
      feed({ available: true });
      view.setShown(shown);
      view.open();
      await flush();
      view.pick("w1");
      await flush();
      feed({ available: true, view: person("view-1") });
      await flush();
    },
    /** The page's side of one attempt, up to a painted picture. */
    async connect() {
      const { attempt } = this.live().video;
      view.liveOffer(attempt, "v=0 offer");
      await flush();
      view.liveEvent(attempt, { t: "ice", state: "connected" });
    },
    ice(state: string) {
      view.liveEvent(this.live().video.attempt, { t: "ice", state });
    },
  };
}

describe("the hub entry (1A)", () => {
  const up = { link: "up", mine: false } as const;
  test.each([
    [{ ...up, link: "down", phoneView: { available: true } } as const, W.noLink],
    [{ ...up, phoneView: undefined }, W.noHelper],
    [{ ...up, phoneView: { available: false, why: "off" } }, W.off],
    [{ ...up, phoneView: { available: false, why: "no-stream" } }, W.updateHelper],
    [{ ...up, phoneView: { available: false, why: "old-helper" } }, W.updateHelper],
    [{ ...up, phoneView: { available: false, why: "no-helper" } }, W.noHelper],
    [{ ...up, phoneView: { available: false, why: "a-newer-token" } }, W.notHere],
    [{ ...up, phoneView: { available: false } }, W.notHere],
  ])("%o is dimmed with its reason", (facts, why) => {
    expect(watchEntry(facts, W)).toMatchObject({ emptyLabel: why, detail: null, live: false });
  });
  test("available: enabled, with what it is", () => {
    expect(watchEntry({ ...up, phoneView: { available: true } }, W)).toEqual({
      label: "Watch a window",
      detail: "View only · no model",
      emptyLabel: null,
      live: false,
      liveLabel: "open now",
    });
  });
  test("this phone's view open: live, and never dimmed", () => {
    expect(watchEntry({ link: "down", phoneView: undefined, mine: true }, W)).toMatchObject({
      live: true,
      emptyLabel: null,
    });
  });
  test("before a session is attached it says so", () => {
    expect(rig().view.entry().emptyLabel).toBe(W.noLink);
  });
  test("a tap on a dimmed or closed entry sends nothing by itself", () => {
    const r = rig();
    r.feed({ available: false, why: "off" });
    expect(r.view.view()).toBeNull();
    expect(r.calls).toEqual([]);
  });
});

describe("the picker (2A)", () => {
  test("one read; grouped by app, the front window's group first, its row says so in words", async () => {
    const r = rig();
    r.feed({ available: true });
    r.view.open();
    expect(r.picker().body).toEqual({ kind: "loading", text: W.reading });
    await flush();
    expect(r.names()).toEqual(["windows"]);
    const { body } = r.picker();
    if (body.kind !== "list") throw new Error("no list");
    expect(
      body.groups.map((g) => [g.app, g.initial, g.rows.map((x) => [x.title, x.inFront])]),
    ).toEqual([
      ["Notes", "N", [["List", "in front"]]],
      [
        "Mail",
        "M",
        [
          ["Inbox", null],
          ["Draft", null],
        ],
      ],
    ]);
    expect(body.footer).toBe("3 minimised or on another Space · 1 not shown");
  });
  test("the footer leaves a zero part out, and itself when both are", () => {
    expect(watchFooter(0, 2, W)).toBe("2 not shown");
    expect(watchFooter(4, 0, W)).toBe("4 minimised or on another Space");
    expect(watchFooter(0, 0, W)).toBeNull();
  });
  test("no window: the empty state, and Refresh reads again", async () => {
    const r = rig();
    r.feed({ available: true });
    r.next.windows = Promise.resolve({ ok: true, windows: [] });
    r.view.open();
    await flush();
    expect(r.picker().body).toMatchObject({ kind: "empty", message: { title: W.emptyTitle } });
    r.view.refresh();
    await flush();
    expect(r.picker().body.kind).toBe("list");
  });
  test("hostile names are inert one-liners; the open echoes the daemon's own app name", async () => {
    const r = rig();
    const app = "Ma\u202eil\n\u0007x";
    r.feed({ available: true });
    r.next.windows = Promise.resolve({
      ok: true,
      windows: [{ ...MAIL, app, title: `a\nb\u2066${"z".repeat(900)}` }],
    });
    r.view.open();
    await flush();
    const { body } = r.picker();
    if (body.kind !== "list") throw new Error("no list");
    const row = body.groups[0]?.rows[0];
    expect(row?.app).toBe("Mail x");
    expect(row?.title.startsWith("a bzzz")).toBe(true);
    expect(row?.title.length).toBeLessThanOrEqual(300);
    r.view.pick("w1");
    expect(r.of("open")).toEqual([["w1", app]]);
  });
  test.each([
    ["disabled", W.off, W.disabledDetail],
    ["locked", W.locked, W.lockedDetail],
    ["unsupported", W.updateHelper, null],
    [DESKTOP_OLD_DAEMON, W.oldDaemon, null],
    ["failed", W.listFailed, null],
    ["a-newer-token", W.listFailed, null],
  ])("refused %s: its own words, then Retry", async (reason, title, detail) => {
    const r = rig();
    r.feed({ available: true });
    r.next.windows = Promise.resolve({ ok: false, reason });
    r.view.open();
    await flush();
    expect(r.picker().body).toEqual({
      kind: "refused",
      message: { title, detail },
      retryLabel: "Retry",
    });
    r.view.refresh();
    await flush();
    expect(r.picker().body.kind).toBe("list");
    expect(refusalMessage(reason, "open", W).title).toBe(
      title === W.listFailed ? W.openFailed : title,
    );
  });
  test("a lost link while reading: the words, never a wait for ever", async () => {
    const r = rig();
    r.feed({ available: true });
    r.next.windows = Promise.reject(new Error("socket closed"));
    r.view.open();
    await flush();
    expect(r.picker().body).toMatchObject({ kind: "refused", message: { title: W.listFailed } });
  });
  test.each(["gone", "not-shown"])(
    "open refused %s: the list again, with a line",
    async (reason) => {
      const r = rig();
      r.feed({ available: true });
      r.view.open();
      await flush();
      r.next.open = Promise.resolve({ ok: false, reason });
      r.view.pick("w1");
      await flush();
      expect(r.names()).toEqual(["windows", "open", "windows"]);
      expect(r.picker().line).toBe(W.windowGone);
      expect(r.picker().body.kind).toBe("list");
    },
  );
  test("two taps, or two rows: one open", async () => {
    const r = rig();
    r.feed({ available: true });
    r.view.open();
    await flush();
    const reply = deferred<unknown>();
    r.next.open = reply.promise;
    r.view.pick("w1");
    r.view.pick("w1");
    r.view.pick("w2");
    r.view.refresh();
    expect(r.count("open")).toBe(1);
    expect(r.count("windows")).toBe(1);
    const { body } = r.picker();
    if (body.kind !== "list") throw new Error("no list");
    const rows = body.groups.flatMap((g) => g.rows);
    expect(rows.filter((x) => x.opening !== null).map((x) => x.id)).toEqual(["w1"]);
  });
  test("closed while the list is read: the late list changes nothing", async () => {
    const r = rig();
    const reply = deferred<unknown>();
    r.feed({ available: true });
    r.next.windows = reply.promise;
    r.view.open();
    r.view.close();
    reply.resolve({ ok: true, windows: [MAIL] });
    await flush();
    expect(r.view.view()).toBeNull();
  });
});

describe("the live screen (3B, 3C)", () => {
  test("title, time, quality, +30 min; the stream names the view", async () => {
    const r = rig();
    await r.opened();
    expect(r.live()).toMatchObject({
      title: "Mail — Inbox",
      sub: "View only · 30:00 left",
      extend: { label: "+30 min", enabled: true },
      quality: { prefix: "Quality:", options: [{ label: "✓ Automatic" }, { value: "hd" }] },
      agent: null,
      over: { title: W.connecting, actions: [] },
    });
    await r.connect();
    expect(r.live().over).toBeNull();
    expect(r.of("ice")).toEqual([["view-1"]]);
    expect(r.of("start")).toEqual([["view-1", "v=0 offer", undefined]]);
    expect(r.view.entry()).toMatchObject({ live: true });
  });
  test("the time left is this phone's receipt time plus the remaining time", async () => {
    const r = rig();
    await r.opened();
    await r.pass(5 * MIN + 50_000);
    expect(r.live().sub).toBe("View only · 24:10 left");
  });
  test("the countdown ticks only while the screen is shown", async () => {
    const r = rig();
    await r.opened();
    await r.connect();
    const before = r.changes();
    await r.pass(3_000);
    expect(r.changes()).toBe(before + 3);
    r.view.setShown(false);
    const down = r.changes();
    await r.pass(60_000);
    expect(r.changes()).toBe(down);
  });
  test("+30 min echoes the count shown; stale is silent, a lost link is said", async () => {
    const r = rig();
    await r.opened();
    await r.view.extend();
    r.feed({ available: true, view: r.person("view-1", { extensions: 1, expiresInMs: 60 * MIN }) });
    expect(r.live().sub).toBe("View only · 1:00:00 left");
    r.next.extend = Promise.resolve({ ok: false, reason: "stale" });
    await r.view.extend();
    expect(r.live().note).toBeNull();
    r.next.extend = Promise.reject(new Error("lost"));
    await r.view.extend();
    expect(r.live().note).toBe(W.extendFailed);
    expect(r.of("extend")).toEqual([
      ["view-1", 0],
      ["view-1", 1],
      ["view-1", 1],
    ]);
  });
  test("within a minute of the 4 h ceiling +30 min is dimmed and says why", async () => {
    const r = rig();
    await r.opened();
    const at = (expiresInMs: number) => {
      r.feed({ available: true, view: r.person("view-1", { expiresInMs }) });
      return r.live().extend;
    };
    expect(at(239 * MIN)).toEqual({ label: "4 h maximum", enabled: false });
    expect(at(239 * MIN - 1)).toEqual({ label: "+30 min", enabled: true });
  });
  test("the agent on the SAME window: its own line and Stop; Close is the other id", async () => {
    const r = rig();
    await r.opened();
    const lease = (windowId: string) => ({
      lease: {
        leaseId: "L1",
        holder: "h",
        app: "Mail",
        title: "Inbox",
        windowId,
        expiresInMs: 1000,
        extensions: 0,
      },
    });
    const state = { available: true, view: r.person("view-1") };
    r.feed(state, lease("w2"));
    expect(r.live().agent).toBeNull();
    r.feed(state, lease("w1"));
    expect(r.live().agent).toEqual({
      text: W.agentHere,
      stopLabel: "Stop tentacle",
      leaseId: "L1",
    });
    // Paused: the lease leaves the state, its id stays in the pause.
    const paused = { pauseId: "P", holder: "h", app: "Mail", title: "", input: "", endsInMs: 1 };
    r.feed(state, { paused: { ...paused, leaseId: "L1" } });
    expect(r.live().agent?.leaseId).toBe("L1");
    r.feed(state, { paused: { ...paused, leaseId: "L0" } });
    expect(r.live().agent).toBeNull();
    r.feed(state, lease("w1"));
    await r.view.stopAgent("L1");
    expect(r.of("leaseStop")).toEqual([["L1"]]);
    expect(r.view.view()?.kind).toBe("live");
    r.view.close();
    expect(r.of("leaseStop")).toEqual([["L1"], ["view-1"]]);
    expect(r.view.view()).toBeNull();
  });
  test("Close stops the stream and the view, and leaves no timer", async () => {
    const r = rig();
    await r.opened();
    await r.connect();
    r.view.close();
    expect(r.names().slice(-2)).toEqual(["liveStop", "leaseStop"]);
    expect(r.timers.size).toBe(0);
    expect(r.view.entry().live).toBe(false);
  });
  test("the quality choice restarts the stream with it", async () => {
    let current: LiveQuality = "auto";
    const quality: LiveQualityHolder = {
      current: () => current,
      load: async () => {},
      set: async (q) => {
        current = q;
        throw new Error("the store is full");
      },
    };
    const r = rig({ quality });
    await r.opened();
    await r.connect();
    await r.view.setQuality("hd");
    expect(r.live().quality?.options.map((o) => o.selected)).toEqual([false, true]);
    await flush();
    await r.connect();
    expect(r.of("start")[1]).toEqual(["view-1", "v=0 offer", "hd"]);
    await r.view.setQuality("hd");
    expect(r.count("ice")).toBe(2);
  });
  test("hidden and locked: the last frame stays, dimmed, under what is known", async () => {
    const r = rig();
    await r.opened();
    await r.connect();
    const hidden = (reason: string) => {
      r.feed({
        available: true,
        view: r.person("view-1", { live: { state: "hidden", reason } }),
      });
      return r.live();
    };
    expect(hidden("screen-locked")).toMatchObject({
      dim: true,
      over: { title: W.lockedLive, actions: [] },
      video: { mount: true },
    });
    expect(hidden("window-hidden")).toMatchObject({
      dim: true,
      over: { title: W.hidden, actions: [{ id: "windows" }] },
      video: { mount: true },
    });
    r.feed({ available: true, view: r.person("view-1", { live: { state: "visible" } }) });
    expect(r.live()).toMatchObject({ dim: false, over: null });
    expect(r.count("start")).toBe(1);
  });
  test("Windows from a hidden window ends the view before the list", async () => {
    const r = rig();
    await r.opened();
    r.view.act("windows");
    await flush();
    expect(r.of("leaseStop")).toEqual([["view-1"]]);
    expect(r.picker().body.kind).toBe("list");
  });
});

describe("how a view ends", () => {
  test.each([
    ["window-closed", W.windowClosed, "windows"],
    ["hotkey", W.stopped, "windows"],
    ["menu", W.stopped, "windows"],
    ["controls-lost", W.stopped, "windows"],
    ["expired", W.expired, "reopen"],
    ["detached", W.lostConnection, "reopen"],
    ["failed", W.lostConnection, "reopen"],
    ["helper-exited", W.lostConnection, "reopen"],
    ["idle", W.idle, "reopen"],
    ["superseded", "Now open on another phone", "reopen"],
    ["closed", W.ended, "windows"],
    ["a-newer-token", W.ended, "windows"],
  ])("%s", async (code, title, action) => {
    const r = rig();
    await r.opened();
    await r.connect();
    r.feed({ available: true, ended: code });
    const v = r.live();
    expect(v.over).toMatchObject({ title, actions: [{ id: action }] });
    expect(v).toMatchObject({
      extend: null,
      dim: false,
      sub: "View only",
      video: { mount: false },
    });
    // Nothing reopens by itself, ever.
    await r.pass(10 * MIN);
    expect([r.count("open"), r.count("start")]).toEqual([1, 1]);
    expect(r.view.entry().live).toBe(false);
    expect(endedOver({ code }, W).title).toBe(title);
  });
  test("another phone took it: its name; Reopen takes it back", async () => {
    const r = rig();
    await r.opened();
    r.feed({ available: true, view: r.person("view-9", { device: "iPad\u202e\n" }) });
    expect(r.live().over?.title).toBe("Now open on iPad");
    r.view.act("reopen");
    r.view.act("reopen");
    expect(r.live().over?.title).toBe(W.connecting);
    await flush();
    expect(r.of("open")).toEqual([
      ["w1", "Mail"],
      ["w1", "Mail"],
    ]);
    r.feed({ available: true, view: r.person("view-2") });
    expect(r.live()).toMatchObject({ sub: "View only · 30:00 left" });
    expect(r.of("ice").at(-1)).toEqual(["view-2"]);
  });
  test("a state with no phoneView at all ends it honestly", async () => {
    const r = rig();
    await r.opened();
    r.feed(undefined);
    expect(r.live().over?.title).toBe(W.ended);
  });
  test("stopped with the shortcut while connecting: the end wins, no restart", async () => {
    const r = rig();
    await r.opened();
    const { attempt } = r.live().video;
    const reply = deferred<unknown>();
    r.next.start = reply.promise;
    r.view.liveOffer(attempt, "v=0 offer");
    r.feed({ available: true, ended: "hotkey" });
    reply.resolve({ ok: true, answer: "v=0 answer" });
    await flush();
    r.view.liveEvent(attempt, { t: "ice", state: "failed" });
    await r.pass(MIN);
    expect(r.live().over?.title).toBe(W.stopped);
    expect(r.count("start")).toBe(1);
    expect(r.of("liveStop")).toEqual([["view-1", "cancelled"]]);
  });
  test("the link drops: the screen stays, says so, and Reopen works when it is back", async () => {
    const r = rig();
    await r.opened();
    r.view.setLink("down");
    expect(r.live().over).toMatchObject({ title: W.lostConnection, actions: [{ id: "reopen" }] });
    r.view.act("reopen");
    await flush();
    expect(r.picker().body).toMatchObject({ kind: "refused", message: { title: W.openFailed } });
    r.view.close();
    const again = rig();
    await again.opened();
    again.view.detach();
    expect(again.live().over?.title).toBe(W.lostConnection);
    expect(again.of("leaseStop")).toEqual([["view-1"]]);
    again.view.attach(again.session);
    again.view.act("reopen");
    await flush();
    again.feed({ available: true, view: again.person("view-2") });
    expect(again.live().sub).toBe("View only · 30:00 left");
  });
  test("leaving the session stops the stream and the view", async () => {
    const r = rig();
    await r.opened();
    await r.connect();
    r.view.dispose();
    expect(r.names().slice(-2)).toEqual(["liveStop", "leaseStop"]);
    expect(r.timers.size).toBe(0);
  });
});

describe("which end is mine", () => {
  async function opening() {
    const r = rig();
    r.feed({ available: true, ended: "hotkey" });
    r.view.setShown(true);
    r.view.open();
    await flush();
    const reply = deferred<unknown>();
    r.next.open = reply.promise;
    r.view.pick("w1");
    const ok = async () => {
      reply.resolve({ ok: true, viewId: "view-1", expiresInMs: MIN });
      await flush();
    };
    return { r, ok };
  }
  test("an older end, or a notice without me before the reply, is not my end", async () => {
    const { r, ok } = await opening();
    r.feed({ available: true, ended: "expired" });
    await ok();
    expect(r.live().over?.title).toBe(W.connecting);
    expect(r.live().extend).not.toBeNull();
  });
  test("the state first, then the reply", async () => {
    const { r, ok } = await opening();
    r.feed({ available: true, view: r.person("view-1", { expiresInMs: 2 * MIN }) });
    await ok();
    expect(r.live().sub).toBe("View only · 2:00 left");
  });
  test("named and gone before the reply landed: my end", async () => {
    const { r, ok } = await opening();
    r.feed({ available: true, view: r.person("view-1") });
    r.feed({ available: true, ended: "hotkey" });
    await ok();
    expect(r.live().over?.title).toBe(W.stopped);
    expect(r.count("ice")).toBe(0);
  });
  test("never named, but a notice after the reply without me: my end", async () => {
    const { r, ok } = await opening();
    await ok();
    r.feed({ available: true, ended: "menu" });
    expect(r.live().over?.title).toBe(W.stopped);
  });
  test("Close while the open is in flight: the late ok is answered with a stop", async () => {
    const { r, ok } = await opening();
    r.view.close();
    await ok();
    expect(r.of("leaseStop")).toEqual([["view-1"]]);
    expect(r.view.view()).toBeNull();
    expect(r.count("ice")).toBe(0);
  });
});

describe("the automatic restart", () => {
  test.each(["no-path", "lost", "webview"] as const)("%s: once, then Retry", async (how) => {
    const r = rig();
    await r.opened();
    const breakIt = async () => {
      const { attempt } = r.live().video;
      r.view.liveOffer(attempt, "v=0 offer");
      await flush();
      if (how === "lost") r.ice("connected");
      if (how === "webview") r.view.liveEvent(attempt, { t: "error", code: "webview" });
      else r.ice("failed");
      await flush();
    };
    await breakIt();
    expect(r.count("ice")).toBe(2);
    expect(r.live().over?.title).toBe(W.connecting);
    await breakIt();
    expect(r.count("ice")).toBe(2);
    expect(r.live().over).toMatchObject({ title: W.cantSee, actions: [{ id: "retry" }] });
    expect(r.live().video.mount).toBe(false);
    r.view.act("retry");
    await flush();
    expect(r.count("ice")).toBe(3);
    expect(r.live().over?.title).toBe(W.connecting);
  });
  test("a minute of picture earns it back, a shorter one does not", async () => {
    const r = rig();
    await r.opened();
    for (const [held, starts] of [
      [VIEW_RESTART_AFTER_MS, 2],
      [VIEW_RESTART_AFTER_MS, 3],
      [VIEW_RESTART_AFTER_MS - 1_000, 3],
    ] as const) {
      await r.connect();
      await r.pass(held);
      r.ice("failed");
      await flush();
      expect(r.count("ice")).toBe(starts);
    }
    expect(r.live().over?.title).toBe(W.cantSee);
  });
  test("refused (busy) is not a lost path: Retry at once; the relay's limit is said", async () => {
    const r = rig();
    await r.opened();
    r.next.start = Promise.resolve({ ok: false, reason: "busy" });
    r.view.liveOffer(r.live().video.attempt, "v=0 offer");
    await flush();
    expect(r.live().over).toMatchObject({ title: W.cantSee, detail: null });
    expect(r.count("ice")).toBe(1);
    const budget = { ok: true, servers: [], turn: "budget" };
    for (let i = 0; i < 2; i += 1) {
      r.next.ice = Promise.resolve(budget);
      if (i === 0) r.view.act("retry");
      await flush();
      r.next.ice = Promise.resolve(budget);
      r.ice("failed");
      await flush();
    }
    expect(r.live().over).toMatchObject({ title: W.cantSee, detail: W.relayLimit });
  });
});

describe("the screen goes down, the view stays", () => {
  test.each(["shown", "active"] as const)(
    "%s: the stream stops, then a new attempt",
    async (by) => {
      const r = rig();
      await r.opened();
      await r.connect();
      const set = (up: boolean) => (by === "shown" ? r.view.setShown(up) : r.view.setActive(up));
      set(false);
      expect(r.count("liveStop")).toBe(1);
      expect(r.count("leaseStop")).toBe(0);
      expect(r.view.entry().live).toBe(true);
      set(true);
      await flush();
      await r.connect();
      expect(r.count("start")).toBe(2);
      expect(r.live().over).toBeNull();
      // Coming back spent no automatic restart.
      r.ice("failed");
      await flush();
      expect(r.count("ice")).toBe(3);
    },
  );
});

test("the time left, in words people read", () => {
  expect(leftText(24 * MIN + 10_000)).toBe("24:10");
  expect(leftText(4 * 60 * MIN)).toBe("4:00:00");
  expect(leftText(-5)).toBe("0:00");
});
