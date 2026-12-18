/**
 * CORE JOURNEY (docs/feat/desktop-live-view-phone.md, AGENTS §8): the person on
 * the phone picks a Mac window from the hub and watches it; the terminal on the
 * same session shows who watches; ⌃⌥⎋ on the Mac ends it and the phone says so.
 *
 * The real daemon rig (real `Connection`, `SessionHost`, desktop toolset; the
 * helper faked at its boundary), the phone's REAL client (the app's handshake and
 * trust bits, a device principal) under the real `createDesktopView`, and a
 * second real client with a token principal whose state feeds the TUI's real row.
 *
 * Rules it crosses: permission routing / single broker (zero asks), auto-accept
 * (no turn, zero model calls), forward compat (a state without `phoneView` dims
 * the entry), persistence (nothing about the view is written).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { RemoteClient, type RemoteSession } from "@tentacle/client";
import { PermissionBroker } from "@tentacle/core";
import { until } from "../../../packages/client/test/support/fakes.ts";
import {
  closeConnections,
  journey,
} from "../../../packages/daemon/test/support/desktop-view-rig.ts";
import {
  type DesktopWatchNotice,
  desktopWatch,
  desktopWatchText,
} from "../../../packages/tui/src/desktop-view-row.ts";
import { desktopViewWords } from "../src/desktop-view-copy.ts";
import { type DesktopWatchView, createDesktopView } from "../src/desktop-view-model.ts";
import { hubActions } from "../src/hub-actions.ts";
import { hubContextOf } from "../src/hub-session.ts";

const W = desktopViewWords("en");
const MIN = 60_000;
const clients: RemoteClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  closeConnections();
});

async function setup(phoneView = true) {
  const j = await journey(phoneView);
  const asks: unknown[] = [];
  const clock = {
    now: j.now,
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  let socket: { close(): void } | null = null;
  const client = async (
    principal: Parameters<typeof j.dial>[0],
    name: string,
  ): Promise<RemoteClient> => {
    const channel = async () => {
      const { channel: mine, connection } = j.dial(principal);
      if (principal.kind === "device") socket = connection;
      return mine;
    };
    const broker = new PermissionBroker(async (request) => {
      asks.push(request);
      return { allowed: false };
    });
    const made = new RemoteClient(await channel(), broker, undefined, {
      // `APP_CLIENT_OPTIONS`' bits (its module pulls native deps).
      sharedAutoAccept: true,
      daemonWakes: true,
      hostDesktop: true,
      clientInfo: { name, version: "0" },
      channelFactory: channel,
      random: () => 0,
      clock,
    });
    clients.push(made);
    await made.initialize();
    return made;
  };
  const attach = async (made: RemoteClient): Promise<RemoteSession> => {
    const session = made.newSession(undefined, "S", undefined, { attach: {} });
    await session.open();
    return session;
  };

  const phone = await client({ kind: "device", id: "phone-1", name: "iPhone" }, "tentacle-app");
  await phone.openSession("/tmp/p", undefined, "S");
  const session = await attach(phone);
  const view = createDesktopView({ now: j.now, onChange: () => {}, locale: () => "en" });
  view.setShown(true);
  view.attach(session);
  phone.onLinkStatus((status) => view.setLink(status.state === "up" ? "up" : "down"));
  // The client stamps `receivedAt` with `Date.now()`; this rig's time is `j.now`.
  session.onDesktopLease((next) => view.feed(session, { ...next, receivedAt: j.now() }));

  const terminal = await attach(await client({ kind: "token" }, "tentacle-tui"));
  let notice: DesktopWatchNotice | undefined;
  terminal.onDesktopLease((next) => {
    notice = { ...next, receivedAt: j.now() };
  });

  const live = (): Extract<DesktopWatchView, { kind: "live" }> => {
    const v = view.view();
    if (v?.kind !== "live") throw new Error(`not live: ${v?.kind}`);
    return v;
  };
  return {
    j,
    asks,
    view,
    live,
    over: () => live().over?.title ?? null,
    /** The terminal's row, as `DesktopViewRow` paints it. */
    row: () => {
      const watch = desktopWatch(notice);
      return watch === null ? null : desktopWatchText(watch, j.now());
    },
    /** The hub's item, from the same facts the screen passes. */
    item: () =>
      hubActions(
        hubContextOf({
          link: "up",
          turn: null,
          ended: null,
          dictation: false,
          watch: view.entry(),
        }),
        { watch: () => view.open() },
      ).all.find((i) => i.id === "watch"),
    dropSocket: () => socket?.close(),
    /** Hub → list → the Mail window → open. */
    async pick() {
      view.open();
      await until(() => {
        const v = view.view();
        return v?.kind === "picker" && v.body.kind === "list";
      });
      view.pick("w1");
      await until(() => view.view()?.kind === "live");
    },
    /** The WebView page's side of the attempt on screen. */
    async paint() {
      await until(() => live().video.mount);
      const { attempt } = live().video;
      view.liveOffer(attempt, "v=0 offer");
      await until(() => live().video.answer !== null);
      view.liveEvent(attempt, { t: "ice", state: "connected" });
    },
  };
}

describe("journey: a Mac window watched from the phone", () => {
  test("hub → list → pick → picture; the terminal names the phone; +30 min; ⌃⌥⎋", async () => {
    const s = await setup();
    await until(() => s.item()?.dimmed === false);
    await s.pick();
    await s.paint();
    expect(s.live()).toMatchObject({ title: "Mail — Inbox — private", over: null });
    expect(s.live().video.answer?.sdp).toBe("v=0 answer");
    const arm = s.j.ops("arm")[0];
    expect(arm).toMatchObject({ kind: "view", window: "w1", app: "Mail" });
    expect(s.j.ops("stream_start")).toEqual([{ token: arm?.token, offer: "v=0 offer" }]);
    expect(s.item()?.badge).toEqual({ kind: "live", spoken: "open now" });

    // The terminal: who and what, never the title.
    await until(() => s.row() !== null);
    expect(s.row()).toContain("iPhone is watching Mail · 30:00 left");
    expect(s.row()).not.toContain("Inbox");

    s.j.tick(5 * MIN);
    expect(s.live().sub).toBe("View only · 25:00 left");
    await s.view.extend();
    await until(() => s.live().sub === "View only · 55:00 left");
    await until(() => s.row()?.includes("55:00 left") === true);

    s.j.toolset.onHelperEvent({ event: "stopped", token: String(arm?.token), reason: "hotkey" });
    await until(() => s.over() === W.stopped);
    await until(() => s.row() === null);
    await s.j.settle();
    // Nothing starts again. The second arm is the +30 min, on the same token.
    expect(s.j.ops("stream_start").length).toBe(1);
    expect(s.j.ops("arm").map((a) => a.token)).toEqual([arm?.token, arm?.token]);
    expect(s.live().video.mount).toBe(false);

    // No ask, no turn, no model; nothing about the view on disk.
    expect(s.asks).toEqual([]);
    expect(s.j.asked()).toEqual([]);
    expect(s.j.modelCalls()).toBe(0);
    const { files, units, stateWrites } = s.j.store;
    expect(files.size + units.length).toBeGreaterThan(0);
    expect(JSON.stringify([[...files], units, stateWrites])).not.toMatch(/view-|Inbox|iPhone/);
  });

  test("switched off on the Mac: the entry is dimmed with its reason, nothing is sent", async () => {
    const s = await setup(false);
    await until(() => s.item()?.emptyLabel === W.off);
    expect(s.item()?.dimmed).toBe(true);
    expect(s.j.ops("windows")).toEqual([]);
    expect(s.row()).toBeNull();
    // Opened all the same (it changed under the open menu): 5A, in words.
    s.view.open();
    await until(() => {
      const v = s.view.view();
      return v?.kind === "picker" && v.body.kind === "refused";
    });
    expect(s.view.view()).toMatchObject({
      body: { message: { title: W.off, detail: W.disabledDetail } },
    });
    expect(s.j.ops("windows")).toEqual([]);
  });

  test("the socket closes: «connection was lost»; Reopen on the new one works", async () => {
    const s = await setup();
    await until(() => s.item()?.dimmed === false);
    await s.pick();
    await s.paint();
    s.dropSocket();
    await until(() => s.over() === W.lostConnection);
    await until(() => s.j.ops("disarm").length === 1);
    await until(() => s.row() === null);
    // Back up by itself; the view is not: it waits for the person.
    await until(() => s.item()?.dimmed === false);
    expect(s.j.ops("arm").length).toBe(1);
    s.view.act("reopen");
    await until(() => s.live().extend !== null && s.over() === W.connecting);
    await s.paint();
    expect(s.over()).toBeNull();
    expect(s.j.ops("arm").length).toBe(2);
    await until(() => s.row()?.includes("iPhone is watching Mail") === true);
  });

  test("Close on the phone disarms the Mac and clears the terminal", async () => {
    const s = await setup();
    await until(() => s.item()?.dimmed === false);
    await s.pick();
    await s.paint();
    await until(() => s.row() !== null);
    s.view.close();
    await until(() => s.j.ops("disarm").length === 1);
    await until(() => s.row() === null);
    expect(s.view.view()).toBeNull();
    expect(s.item()?.badge).toBeNull();
  });
});
