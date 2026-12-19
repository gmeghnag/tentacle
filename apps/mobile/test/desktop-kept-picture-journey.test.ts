/**
 * CORE JOURNEY (AGENTS §8, owner 2026-12-18/19, docs/fix/live-video-encoder.md): the
 * model acts and the phone watches → the person touches the Mac → the picture never
 * stops → nobody presses Resume, the model gives up, the picture is still on → Stop on
 * the phone → the stream, the Mac's hold and the phone all end.
 *
 * Real on both sides: the daemon's toolset and lease store, the phone's banner and
 * watch-view models as `session-screen-controller.ts` feeds them. Fake only at the real
 * boundaries: the helper (HONEST about `disarm`, `fake-desktop-helper.ts`) and the
 * WebView page. «The same stream» is the helper's own stream object, plus no start and
 * no stop sent by the phone.
 *
 * On TODAY's Mac helper, which cannot pause, the touch itself is the giving up: that is
 * the rig's default (`mac-helper.ts`). `pausingHelper` runs the same journey with the
 * pause, Resume and the 2 minutes.
 */
import { describe, expect, test } from "bun:test";
import type { SessionDesktopLeaseNotice } from "@tentacle/client";
import { DesktopLeaseStateSchema, DesktopLeaseUpdateSchema } from "@tentacle/protocol";
import { PERSON, keptPictureRig } from "../../../packages/tools/test/support/kept-picture-rig.ts";
import { macHelper, pausingHelper } from "../../../packages/tools/test/support/mac-helper.ts";
import { planBanner, siteEndedWords } from "../src/desktop-banner-plan.ts";
import {
  CONTROL_ENDED_NOTE,
  DESKTOP_ENDED_NOTE_MS,
  type DesktopBannerSession,
  type DesktopBannerView,
  PAUSE_TIMEOUT_NOTE,
  createDesktopBanner,
} from "../src/desktop-lease-view.ts";
import { desktopViewWords } from "../src/desktop-view-copy.ts";
import { type DesktopViewSession, createDesktopView } from "../src/desktop-view-model.ts";

const MINUTE = 60_000;
type Rig = ReturnType<typeof keptPictureRig>;

/** One phone on the session, as the session screen wires it. `device`: its pairing. */
function phone(r: Rig, device: string) {
  const requests: string[] = [];
  /** Its connection: the daemon makes a new id for each one. */
  let connection = 1;
  let owner = `${device}#1`;
  const timers = new Set<{ readonly run: () => void; readonly at: number }>();
  const schedule = (run: () => void, ms: number) => {
    const timer = { run, at: r.clock.t + ms };
    timers.add(timer);
    return { cancel: () => timers.delete(timer) };
  };
  const ask = async <T>(line: string, answer: () => T | Promise<T>): Promise<T> => {
    requests.push(line);
    if (!attached) throw new Error("the link is down");
    return answer();
  };
  const session = {
    desktopLeaseStop: (id: string) => ask(`stop ${id}`, () => ({ ok: r.set.stop("s1", id) })),
    desktopLeaseExtend: async () => ({ ok: false }),
    desktopThumbnail: (of: { id: string }) =>
      ask(`thumbnail ${of.id}`, () => ({ ok: true, unchanged: true })),
    desktopLiveStart: (id: string, offer: string) =>
      ask(`start ${id}`, () => r.set.liveStart("s1", id, offer, owner, undefined, device)),
    desktopLiveStop: (id: string) =>
      ask(`live-stop ${id}`, () => ({ ok: r.set.liveStop("s1", id, owner) })),
    desktopPauseAnswer: (id: string, answer: "resume" | "stop") =>
      ask(`${answer} ${id}`, () =>
        r.set.answerPause("s1", id, answer, { kind: "device", deviceId: device }),
      ),
    desktopWindows: () => r.set.windowsForPerson("s1"),
    desktopViewOpen: (id: string, app: string) =>
      r.set.viewOpen("s1", id, app, { id: device }, owner),
  } as unknown as DesktopBannerSession & DesktopViewSession;
  const deps = { now: () => r.clock.t, onChange: () => {}, schedule };
  const banner = createDesktopBanner(deps);
  const watch = createDesktopView({ ...deps, locale: () => "en" });
  let attached = true;
  const feed = (): void => {
    if (!attached) return;
    // As the wire delivers it: an unknown field would be stripped here.
    const { type: _type, ...state } = DesktopLeaseUpdateSchema.parse({
      type: "desktop_lease",
      ...r.set.leaseView("s1"),
    });
    const notice: SessionDesktopLeaseNotice = { sessionId: "s1", state, receivedAt: r.clock.t };
    banner.feed(session, notice);
    watch.feed(session, notice);
  };
  watch.attach(session);
  watch.setShown(true);
  r.listeners.add(feed);
  feed();
  /** The WebView: it offers when mounted, and its peer connects on the answer. */
  const page = async () => {
    const view = banner.view();
    const live = view !== null && "live" in view ? view.live : undefined;
    if (live === undefined || !live.mount) throw new Error("no page is mounted");
    banner.liveOffer(live.attempt, "v=0 offer");
    await r.settle();
    banner.liveEvent(live.attempt, { t: "ice", state: "connected" });
  };
  return {
    requests,
    banner,
    watch,
    page,
    feed,
    view: () => banner.view(),
    /** What only starts and stops a stream (never a thumbnail). */
    streamRequests: () => requests.filter((line) => !line.startsWith("thumbnail")),
    run(ms: number) {
      for (const timer of [...timers]) {
        if (timer.at <= r.clock.t + ms && timers.delete(timer)) timer.run();
      }
    },
    /** The app to the background and back. */
    active(on: boolean) {
      banner.setActive(on);
      watch.setActive(on);
    },
    /**
     * The socket went away: what `Connection.close` and the controller do. The ids are
     * every one this connection started a stream by. `late`: the daemon has not seen it.
     */
    drop(late = false) {
      attached = false;
      r.listeners.delete(feed);
      const old = owner;
      const started = requests.filter((l) => l.startsWith("start ")).map((l) => l.slice(6));
      const closes = () => {
        for (const id of started) r.set.liveStop("s1", id, old, "detached");
        r.set.viewClose(old, "detached");
      };
      banner.setLink("down");
      watch.setLink("down");
      if (!late) closes();
      return closes;
    },
    /** The screen re-reads the session (pull to refresh, a return): a new handle. */
    reattach() {
      r.listeners.delete(feed);
      banner.clear();
      r.listeners.add(feed);
      feed();
    },
    /** A new socket; the client's re-attach brings the session's state with it. */
    reconnect() {
      connection += 1;
      owner = `${device}#${connection}`;
      attached = true;
      r.listeners.add(feed);
      banner.setLink("up");
      watch.setLink("up");
      feed();
    },
  };
}

/** The model acts on Notes; phone A expanded the banner and sees the picture. */
async function watching(offer = macHelper) {
  const r = keptPictureRig(offer);
  const a = phone(r, "A");
  const lease = await r.open();
  a.banner.toggle();
  await a.page();
  r.helper.say("visible");
  await r.settle();
  const stream = r.helper.stream;
  if (stream === undefined) throw new Error("no stream");
  expect(a.streamRequests()).toEqual([`start ${lease.id}`]);
  return { r, a, lease, stream };
}

/** The person touched the Mac and the model gave up: at once, or after the 2 minutes. */
async function gaveUp(offer = macHelper) {
  const w = await watching(offer);
  await w.r.touch();
  if (offer.pause === true) await w.r.advance(2 * MINUTE);
  return w;
}
const HELPERS = Object.entries({ macHelper, pausingHelper });

/** The picture a view draws: on, and which attempt's page (a new one = a restart). */
function pictureOf(view: DesktopBannerView | null) {
  const live = view !== null && "live" in view ? view.live : undefined;
  return { mount: live?.mount, attempt: live?.attempt, status: live?.status?.text };
}

describe("journey: touch the Mac, the picture goes on, Stop ends everything", () => {
  // Round 2, HIGH 1: what the owner's Mac runs. Red on 67d22f90b: the picture went off at
  // the touch, on both sides.
  test("today's Mac: live → touched, the model is out, no Resume → Stop", async () => {
    const { r, a, lease, stream } = await watching();
    const shown = pictureOf(a.view());
    await r.touch();
    const kept = r.state().kept;
    if (kept === undefined) throw new Error("nothing kept");
    expect(a.view()).toMatchObject({
      kind: "kept",
      viewId: kept.viewId,
      app: "Notes",
      title: "Scratch",
      reason: CONTROL_ENDED_NOTE,
      left: "30:00",
      canStop: true,
    });
    expect(pictureOf(a.view())).toEqual(shown);
    expect(r.helper.stream).toBe(stream);
    expect(r.helper.ended).toEqual([]);
    expect(r.helper.latch.size).toBe(0);
    expect(r.leases.tokenOf("s1")).toBeNull();
    // Further input changes nothing, and the turn's end neither.
    await r.touch();
    r.set.turnFinished("s1", "t1");
    await r.advance(10 * MINUTE);
    expect(a.view()).toMatchObject({ kind: "kept", left: "20:00" });
    expect(a.streamRequests()).toEqual([`start ${lease.id}`]);
    expect(a.watch.view()).toBeNull();

    await a.banner.stop(kept.viewId);
    await r.settle();
    expect(r.helper.idle).toBe(true);
    expect(r.state().kept).toBeUndefined();
    expect(a.view()).toBeNull();
  });

  // The real ends stay ends: none of these is the person's input.
  test("today's Mac: the hotkey, the menu and lost controls end it all", async () => {
    for (const how of ["hotkey", "menu", "controls-lost"] as const) {
      const { r, a } = await watching();
      r.helper.stopAll(how);
      await r.settle();
      expect(r.helper.idle, how).toBe(true);
      expect(r.state().kept, how).toBeUndefined();
      expect(a.view()?.kind ?? "ended", how).toBe("ended");
    }
  });

  test("live → paused → given up → Stop", async () => {
    const { r, a, lease, stream } = await watching(pausingHelper);
    const shown = pictureOf(a.view());
    expect(shown).toMatchObject({ mount: true, status: "Live" });

    // The person touches the Mac: the model stops, the picture does not.
    await r.touch();
    expect(a.view()).toMatchObject({ kind: "paused", left: "2:00", canStop: true });
    expect(pictureOf(a.view())).toEqual(shown);
    expect(r.helper.stream).toBe(stream);
    expect(r.helper.latch.size).toBe(0);

    // Nobody answers: the model gives up at 2:00, the same picture is still on.
    await r.advance(2 * MINUTE);
    const kept = r.state().kept;
    if (kept === undefined) throw new Error("nothing kept");
    expect(a.view()).toMatchObject({
      kind: "kept",
      viewId: kept.viewId,
      app: "Notes",
      title: "Scratch",
      reason: PAUSE_TIMEOUT_NOTE,
      left: "28:00",
      canStop: true,
    });
    expect(pictureOf(a.view())).toEqual(shown);
    expect(r.helper.stream).toBe(stream);
    expect(r.helper.ended).toEqual([]);
    // No stop and no second start ever left the phone; nothing opened full screen.
    expect(a.streamRequests()).toEqual([`start ${lease.id}`]);
    expect(a.watch.view()).toBeNull();
    // The countdown is this phone's own clock.
    await r.advance(10 * MINUTE);
    expect(a.view()).toMatchObject({ left: "18:00" });

    // Stop: the request that really ends it, on both sides.
    await a.banner.stop(kept.viewId);
    await r.settle();
    expect(a.requests).toContain(`stop ${kept.viewId}`);
    expect(r.helper.idle).toBe(true);
    expect(r.state().kept).toBeUndefined();
    expect(a.view()).toBeNull();
  });

  // The usual case (owner 2026-12-19). Red on c0b03851c: the picture ended with the turn.
  test("live → paused → the model answers and its turn ends → Stop", async () => {
    // Between two actions, or with an action waiting on the pause until the cap.
    for (const waiting of [false, true]) {
      const { r, a, lease, stream } = await watching(pausingHelper);
      const shown = pictureOf(a.view());
      await r.touch();
      expect(a.view()?.kind).toBe("paused");
      if (waiting) {
        const type = r.set.tools({} as never).find((tool) => tool.name === "desktop_type");
        if (type === undefined) throw new Error("no desktop_type");
        const result = type.execute({ window: "w1", text: "x" }, {
          sessionId: "s1",
          turnId: "t1",
          signal: new AbortController().signal,
        } as never);
        await r.advance(2 * MINUTE);
        expect(await result).toMatchObject({ isError: true });
      }
      r.set.turnFinished("s1", "t1");
      await r.settle();

      // The model is out and says so; nothing to resume; the same picture is on.
      const kept = r.state().kept;
      if (kept === undefined) throw new Error("nothing kept");
      expect(a.view()).toMatchObject({
        kind: "kept",
        viewId: kept.viewId,
        reason: waiting ? PAUSE_TIMEOUT_NOTE : CONTROL_ENDED_NOTE,
        left: waiting ? "28:00" : "30:00",
        canStop: true,
      });
      expect(r.helper.latch.size).toBe(0);
      expect(pictureOf(a.view())).toEqual(shown);
      expect(r.helper.stream).toBe(stream);
      expect(r.helper.ended).toEqual([]);
      expect(a.streamRequests()).toEqual([`start ${lease.id}`]);
      expect(a.watch.view()).toBeNull();

      await a.banner.stop(kept.viewId);
      await r.settle();
      expect(r.helper.idle).toBe(true);
      expect(r.state().kept).toBeUndefined();
      expect(a.view()).toBeNull();
    }
  });

  for (const [name, offer] of HELPERS)
    test(`the turn ended after the touch → the next turn takes the window: no gap (${name})`, async () => {
      const { r, a, stream } = await watching(offer);
      const shown = pictureOf(a.view());
      await r.touch();
      r.set.turnFinished("s1", "t1");
      await r.settle();
      const next = await r.open();
      expect(a.view()).toMatchObject({ kind: "live", leaseId: next.id, expanded: true });
      expect(pictureOf(a.view())).toEqual(shown);
      expect(r.helper.stream).toBe(stream);
      expect(a.streamRequests().length).toBe(1);
    });

  test("paused → Stop ends the model and the picture", async () => {
    const { r, a } = await watching(pausingHelper);
    await r.touch();
    await a.banner.answerPause(r.pauseId(), "stop");
    await r.settle();
    expect(r.helper.idle).toBe(true);
    expect(a.view()).toBeNull();
  });

  test("paused → Resume: the lease's banner, still open on the same picture", async () => {
    const { r, a, lease, stream } = await watching(pausingHelper);
    const shown = pictureOf(a.view());
    await r.touch();
    await a.banner.answerPause(r.pauseId(), "resume");
    await r.settle();
    expect(a.view()).toMatchObject({ kind: "live", expanded: true });
    expect(pictureOf(a.view())).toEqual(shown);
    expect(r.helper.stream).toBe(stream);
    expect(a.streamRequests().filter((l) => l.includes("start"))).toEqual([`start ${lease.id}`]);
  });

  for (const [name, offer] of HELPERS)
    test(`given up → the model comes back on that window, and is stopped again (${name})`, async () => {
      const { r, a, stream } = await watching(offer);
      const shown = pictureOf(a.view());
      await r.touch();
      await r.advance(2 * MINUTE);
      const next = await r.open();
      expect(a.view()).toMatchObject({ kind: "live", leaseId: next.id, expanded: true });
      expect(pictureOf(a.view())).toEqual(shown);
      expect(r.helper.stream).toBe(stream);
      // And touched again, and given up again: still the same one.
      await r.touch();
      await r.advance(2 * MINUTE);
      expect(a.view()).toMatchObject({ kind: "kept", left: "28:00" });
      expect(pictureOf(a.view())).toEqual(shown);
      expect(r.helper.stream).toBe(stream);
      expect(a.streamRequests().length).toBe(1);
    });

  for (const [name, offer] of HELPERS)
    test(`30 minutes after the touch it ends by itself, on both sides (${name})`, async () => {
      const { r, a } = await watching(offer);
      await r.touch();
      await r.advance(29 * MINUTE + 59_000);
      expect(a.view()).toMatchObject({ kind: "kept", left: "0:01" });
      expect(pictureOf(a.view()).mount).toBe(true);
      await r.advance(1_000);
      expect(a.view()).toBeNull();
      expect(r.helper.idle).toBe(true);
    });

  for (const [name, offer] of HELPERS)
    test(`a locked Mac ends it at once, on both sides (${name})`, async () => {
      const { r, a } = await watching(offer);
      await r.touch();
      await r.advance(3 * MINUTE);
      r.helper.locked = true;
      await r.advance(1_000);
      expect(a.view()).toBeNull();
      expect(r.helper.idle).toBe(true);
    });

  for (const [name, offer] of HELPERS)
    test(`a collapsed banner stays collapsed: nothing opens or streams by itself (${name})`, async () => {
      const r = keptPictureRig(offer);
      const a = phone(r, "A");
      await r.open();
      await r.touch();
      expect(pictureOf(a.view()).mount).toBeUndefined();
      await r.advance(2 * MINUTE);
      expect(a.streamRequests()).toEqual([]);
      expect(a.watch.view()).toBeNull();
      expect(r.state().kept).toBeUndefined();
      expect(r.helper.idle).toBe(true);
    });
});

describe("two phones", () => {
  // Round 1, HIGH 3: A took B's manual view over, and A's Close ended it.
  test("A holds nothing, B watches a window: A's lease ending touches B's view never", async () => {
    const r = keptPictureRig();
    const a = phone(r, "A");
    const b = phone(r, "B");
    await r.open();
    b.watch.open();
    await r.settle();
    b.watch.pick("w2");
    await r.settle();
    const view = r.state().phoneView?.view?.viewId;
    expect(view).toBeDefined();
    r.set.turnFinished("s1", "t1");
    await r.settle();
    expect(a.watch.view()).toBeNull();
    expect(a.view()).toBeNull();
    expect(a.streamRequests()).toEqual([]);
    // A has nothing to close; leaving the screen closes nothing of B's.
    a.watch.close();
    a.watch.dispose();
    a.banner.dispose();
    await r.settle();
    expect(r.state().phoneView?.view?.viewId).toBe(view as string);
    expect(b.watch.view()?.kind).toBe("live");
  });

  for (const [name, offer] of HELPERS)
    test(`only the phone that was streaming goes on (${name})`, async () => {
      const { r, a, stream } = await watching(offer);
      const b = phone(r, "B");
      // B only looked at the banner; C opened it, and its page had asked for nothing yet.
      const c = phone(r, "C");
      c.banner.toggle();
      await r.touch();
      if (offer.pause === true) await r.advance(2 * MINUTE);
      expect(a.view()?.kind).toBe("kept");
      for (const other of [b, c]) {
        // No picture; as before, a five-second note after an unanswered pause only.
        expect(other.view()).toEqual(
          offer.pause === true ? { kind: "ended", note: PAUSE_TIMEOUT_NOTE } : null,
        );
        expect(other.watch.view()).toBeNull();
        expect(other.streamRequests().filter((l) => l.startsWith("start"))).toEqual([]);
        other.banner.dispose();
        other.watch.dispose();
      }
      await r.settle();
      expect(r.helper.stream).toBe(stream);
    });
});

/**
 * Round 2, MEDIUM 1: a glance away (Control Center) or a lost peer stops the stream. The
 * Mac holds the window 2 minutes for this phone, which starts it again; then all ends.
 */
describe("background and reconnect converge", () => {
  /** Paused (a helper that can), given up at the touch, given up at the cap. */
  const states = {
    paused: async () => {
      const w = await watching(pausingHelper);
      await w.r.touch();
      return w;
    },
    "given up at the touch": () => gaveUp(),
    "given up at the cap": () => gaveUp(pausingHelper),
  };

  for (const [state, make] of Object.entries(states)) {
    test(`${state}: the stream stops at once; nothing is left after 2 minutes`, async () => {
      const { r, a } = await make();
      a.active(false);
      await r.settle();
      expect(r.helper.streams.size).toBe(0);
      expect(r.helper.holds.size).toBe(1);
      await r.advance(2 * MINUTE);
      expect(r.helper.idle).toBe(true);
      a.active(true);
      await r.advance(10_000);
      expect(a.view()).toBeNull();
      expect(r.helper.idle).toBe(true);
    });

    // Red on 67d22f90b while paused: the hold was gone and the banner collapsed.
    test(`${state}: back within 2 minutes, the same phone has its picture again`, async () => {
      const { r, a } = await make();
      const kind = a.view()?.kind;
      a.active(false);
      await r.advance(30_000);
      a.active(true);
      await a.page();
      r.helper.say("visible");
      await r.settle();
      expect(a.view()?.kind).toBe(kind as "paused" | "kept");
      expect(pictureOf(a.view())).toMatchObject({ mount: true, status: "Live" });
      expect(r.helper.streams.size).toBe(1);
      expect(r.helper.latch.size).toBe(0);
      // The 30 minutes are still the first ones.
      await r.advance(29 * MINUTE + 30_000);
      expect(r.helper.idle).toBe(true);
      expect(a.view()).toBeNull();
    });

    test(`${state}: the peer is lost: one restart by itself, then it says so; Stop works`, async () => {
      const { r, a } = await make();
      const lose = () => {
        const view = a.view();
        const live = view !== null && "live" in view ? view.live : undefined;
        if (live === undefined) throw new Error("no picture");
        a.banner.liveEvent(live.attempt, { t: "ice", state: "failed" });
      };
      lose();
      await r.settle();
      await a.page();
      expect(pictureOf(a.view())).toMatchObject({ mount: true, status: "Live" });
      lose();
      await r.settle();
      expect(pictureOf(a.view())).toMatchObject({ mount: false, status: "Connection lost" });
      expect(r.helper.streams.size).toBe(0);
      if (state === "paused") await a.banner.answerPause(r.pauseId(), "stop");
      else await a.banner.stop(r.state().kept?.viewId ?? "");
      await r.settle();
      expect(r.helper.idle).toBe(true);
      expect(a.view()).toBeNull();
    });

    /**
     * Another app, the phone's lock: iOS says `inactive`, then `background`, and the app
     * closes its own socket. On return the screen is up BEFORE the link is.
     */
    const leave = async (w: Awaited<ReturnType<typeof make>>, ms: number) => {
      w.a.active(false);
      await w.r.settle();
      w.a.drop();
      await w.r.settle();
      expect(w.r.helper.streams.size).toBe(0);
      await w.r.advance(ms);
      const asked = w.a.requests.length;
      w.a.active(true);
      await w.r.settle();
      // Nothing goes out on a dead link, so its one automatic try is not spent.
      expect(w.a.requests.length).toBe(asked);
      w.a.reconnect();
      await w.r.settle();
    };

    // Round 3. Red on a7b35d930: the closed socket ended the picture for good.
    test(`${state}: another app for a moment: the same picture comes back by itself`, async () => {
      const w = await make();
      const { r, a } = w;
      const kind = a.view()?.kind;
      // Twice: each return is one start and one stream.
      for (let trip = 1; trip <= 2; trip++) {
        await leave(w, 20_000);
        await a.page();
        r.helper.say("visible");
        await r.settle();
        expect(a.view()?.kind).toBe(kind as "paused" | "kept");
        expect(pictureOf(a.view())).toMatchObject({ mount: true, status: "Live" });
        expect(a.streamRequests().filter((l) => l.startsWith("start")).length).toBe(1 + trip);
        expect(r.helper.streams.size).toBe(1);
      }
      expect(r.helper.latch.size).toBe(0);
      expect(r.leases.tokenOf("s1")).toBeNull();
      // In the banner, where it was: nothing opened full screen.
      expect(a.watch.view()).toBeNull();
      await r.advance(30 * MINUTE);
      expect(r.helper.idle).toBe(true);
      expect(a.view()).toBeNull();
    });

    test(`${state}: away for more than 2 minutes: over on both sides`, async () => {
      const w = await make();
      await leave(w, 2 * MINUTE);
      // The unanswered pause still has its five-second note, as before.
      expect(w.a.view()?.kind ?? "ended").toBe("ended");
      expect(w.r.helper.idle).toBe(true);
      await w.r.advance(10_000);
      expect(w.a.view()).toBeNull();
      expect(w.r.helper.idle).toBe(true);
    });

    test(`${state}: stopped on the Mac while away: the phone finds nothing`, async () => {
      for (const how of ["hotkey", "menu"] as const) {
        const w = await make();
        const back = leave(w, 30_000);
        w.r.helper.stopAll(how);
        await back;
        expect(w.r.helper.idle, how).toBe(true);
        expect(w.r.helper.streams.size, how).toBe(0);
        if (state !== "paused") expect(w.a.view(), how).toBeNull();
        // An emergency stop during a pause is S5's: the pause itself is still shown, the
        // phone asks once, is refused, and the banner closes.
        else await w.a.page();
        expect(pictureOf(w.a.view()).mount, how).not.toBe(true);
        expect(w.r.helper.idle, how).toBe(true);
      }
    });

    // The network, not the person: the app stays in front, the daemon notices late.
    test(`${state}: a network change: one stream, also when the old socket closes after`, async () => {
      const { r, a } = await make();
      const closes = a.drop(true);
      expect(pictureOf(a.view()).mount).not.toBe(true);
      await r.advance(5_000);
      a.reconnect();
      await a.page();
      closes();
      r.helper.say("visible");
      await r.settle();
      expect(pictureOf(a.view())).toMatchObject({ mount: true, status: "Live" });
      expect(r.helper.streams.size).toBe(1);
      expect(r.helper.holds.size).toBe(1);
    });

    test(`${state}: each return has its own automatic restart`, async () => {
      const { r, a } = await make();
      const lose = () => {
        const shown = a.view();
        const attempt = shown !== null && "live" in shown ? shown.live?.attempt : undefined;
        a.banner.liveEvent(attempt ?? 0, { t: "ice", state: "failed" });
      };
      for (let trip = 0; trip < 2; trip++) {
        lose();
        await r.settle();
        await a.page();
        expect(pictureOf(a.view())).toMatchObject({ mount: true, status: "Live" });
        a.drop();
        a.reconnect();
        await a.page();
      }
      expect(r.helper.streams.size).toBe(1);
    });

    test(`${state}: while it is away another phone sees no picture and asks for none`, async () => {
      const { r, a } = await make();
      const b = phone(r, "B");
      a.drop();
      await r.settle();
      expect(b.view()?.kind ?? "nothing").toBe(state === "paused" ? "paused" : "nothing");
      expect(pictureOf(b.view()).mount).not.toBe(true);
      expect(b.streamRequests()).toEqual([]);
      expect(b.watch.view()).toBeNull();
    });
  }

  for (const [state, make] of Object.entries(states))
    test(`${state}: pull to refresh: the picture is shown again, one stream`, async () => {
      const { r, a } = await make();
      const before = a.view();
      a.reattach();
      await a.page();
      r.helper.say("visible");
      await r.settle();
      expect(a.view()).toMatchObject({ kind: before?.kind, holder: "proj · s1", title: "Scratch" });
      expect(pictureOf(a.view())).toMatchObject({ mount: true, status: "Live" });
      expect(r.helper.streams.size).toBe(1);
    });

  test("paused, the banner closed by hand, then away: it does not open on return", async () => {
    const { r, a } = await watching(pausingHelper);
    await r.touch();
    a.banner.toggle();
    await r.settle();
    const asked = a.streamRequests().length;
    for (const how of ["refresh", "socket"] as const) {
      if (how === "refresh") a.reattach();
      else {
        a.drop();
        a.reconnect();
      }
      await r.settle();
      expect(a.view()?.kind).toBe("paused");
      expect(pictureOf(a.view()).mount).not.toBe(true);
    }
    expect(a.streamRequests().length).toBe(asked);
  });

  // The touch and the drop crossed: the phone learns of both when it is back.
  for (const [name, offer] of HELPERS)
    test(`touched while the socket was dying: the picture is there on return (${name})`, async () => {
      const { r, a } = await watching(offer);
      const closes = a.drop(true);
      await r.touch();
      closes();
      await r.settle();
      a.reconnect();
      await a.page();
      expect(a.view()?.kind).toBe(offer.pause === true ? "paused" : "kept");
      expect(pictureOf(a.view()).mount).toBe(true);
      expect(r.helper.streams.size).toBe(1);
      expect(r.helper.latch.size).toBe(0);
    });

  test("a collapsed banner does not open on return", async () => {
    const { r, a } = await watching();
    a.banner.toggle();
    await r.settle();
    a.drop();
    await r.touch();
    a.reconnect();
    await r.settle();
    expect(a.view()).toBeNull();
    expect(a.streamRequests().filter((l) => l.startsWith("start")).length).toBe(1);
  });

  test("paused, away, resumed by another phone: the lease's banner, its own stream", async () => {
    const { r, a } = await watching(pausingHelper);
    await r.touch();
    a.drop();
    await r.settle();
    await r.set.answerPause("s1", r.pauseId(), "resume", PERSON);
    await r.settle();
    expect(r.helper.holds.size).toBe(0);
    a.reconnect();
    await a.page();
    expect(a.view()).toMatchObject({ kind: "live" });
    expect(r.helper.streams.size).toBe(1);
    expect(r.helper.stream?.token).toBe(r.leases.tokenOf("s1") as string);
  });

  test("paused, the phone away at the cap: back in time it goes on as the kept picture", async () => {
    const { r, a } = await watching(pausingHelper);
    await r.touch();
    await r.advance(1 * MINUTE);
    a.active(false);
    await r.advance(1 * MINUTE + 30_000);
    expect(r.leases.pauseView("s1")).toBeNull();
    a.active(true);
    await a.page();
    expect(a.view()).toMatchObject({ kind: "kept", left: "27:30" });
    expect(r.helper.streams.size).toBe(1);
  });

  test("paused, a glance away, Resume: the lease streams again, on its own token", async () => {
    const { r, a } = await watching(pausingHelper);
    await r.touch();
    a.active(false);
    await r.settle();
    a.active(true);
    await a.page();
    await a.banner.answerPause(r.pauseId(), "resume");
    await r.settle();
    expect(a.view()).toMatchObject({ kind: "live", expanded: true });
    expect(r.helper.streams.size).toBe(1);
    r.set.turnFinished("s1", "t1");
    await r.settle();
    expect(r.helper.idle).toBe(true);
  });

  /** The WebView page says its peer failed. */
  const lose = (a: ReturnType<typeof phone>) => {
    const view = a.view();
    const live = view !== null && "live" in view ? view.live : undefined;
    if (live === undefined) throw new Error("no picture");
    a.banner.liveEvent(live.attempt, { t: "ice", state: "failed" });
  };

  test("each pause has its own automatic restart", async () => {
    const { r, a } = await watching(pausingHelper);
    for (let cycle = 0; cycle < 2; cycle++) {
      await r.touch();
      lose(a);
      await r.settle();
      await a.page();
      expect(pictureOf(a.view()), `pause ${cycle}`).toMatchObject({ mount: true, status: "Live" });
      await a.banner.answerPause(r.pauseId(), "resume");
      await r.settle();
      if (cycle === 0) {
        // Resumed on the picture that was started again.
        expect(a.view()).toMatchObject({ kind: "live", expanded: true });
        expect(r.helper.streams.size).toBe(1);
      }
    }
  });

  test("paused: refused once, the phone stops asking", async () => {
    const { r, a, stream } = await watching(pausingHelper);
    await r.touch();
    a.active(false);
    await r.settle();
    r.helper.holds.delete(stream.token);
    a.active(true);
    const view = a.view();
    const live = view !== null && "live" in view ? view.live : undefined;
    a.banner.liveOffer(live?.attempt ?? 0, "v=0 offer");
    await r.settle();
    const asked = a.streamRequests().length;
    expect(pictureOf(a.view()).mount).not.toBe(true);
    a.active(false);
    a.active(true);
    await r.settle();
    expect(pictureOf(a.view()).mount).not.toBe(true);
    expect(a.streamRequests().length).toBe(asked);
    // Opening the banner by hand asks for nothing either.
    a.banner.toggle();
    expect(pictureOf(a.view()).mount).not.toBe(true);
    // The pause itself is untouched.
    expect(a.view()).toMatchObject({ kind: "paused" });
    expect(r.helper.idle).toBe(true);
  });

  test("paused: a phone that was not streaming gets no picture", async () => {
    const { r, a } = await watching(pausingHelper);
    const b = phone(r, "B");
    b.banner.toggle();
    await r.touch();
    a.active(false);
    await r.settle();
    expect(pictureOf(b.view()).mount).not.toBe(true);
    b.active(false);
    b.active(true);
    expect(b.streamRequests().filter((l) => l.startsWith("start"))).toEqual([]);
  });
});

// The person's Resume is a person's: nothing on the kept path gives control back.
test("nothing the phone does with a kept picture arms an acting token", async () => {
  const { r, a } = await watching(pausingHelper);
  await r.touch();
  const pause = r.pauseId();
  await r.advance(2 * MINUTE);
  a.active(false);
  a.active(true);
  await a.page();
  expect((await r.set.answerPause("s1", pause, "resume", PERSON)).ok).toBe(false);
  expect(r.helper.latch.size).toBe(0);
  expect(r.leases.tokenOf("s1")).toBeNull();
});

describe("journey: the picture the model left on passes the site check", () => {
  /** The model acts on a Chrome window; phone A sees its picture; then the person touches the Mac. */
  async function browserKept(offer = macHelper) {
    const r = keptPictureRig(offer, true);
    const a = phone(r, "A");
    await r.open();
    a.banner.toggle();
    await a.page();
    r.helper.say("visible");
    await r.settle();
    for (let i = 0; i < 3; i++) await r.advance(1_000);
    await r.touch();
    if (offer.pause === true) await r.advance(2 * MINUTE);
    expect(a.view()?.kind).toBe("kept");
    return { r, a };
  }

  // Red before: the picture went away with no word at all, and on a helper that pauses it
  // kept running on the listed site.
  for (const [name, offer] of HELPERS) {
    for (const [site, url] of [
      ["never-page", "https://vault.bitwarden.com/#/vault"],
      ["page-unknown", undefined],
    ] as const) {
      test(`${name}: the window goes to ${site === "never-page" ? "a listed site" : "a page nobody can name"} → the Mac lets go, the phone says why`, async () => {
        const { r, a } = await browserKept(offer);
        r.page.url = url;
        for (let i = 0; i < 4; i++) await r.advance(1_000);
        expect(r.helper.idle).toBe(true);
        const view = a.view();
        expect(view).toMatchObject({ kind: "ended", site });
        // The words, in both languages, name no address and no title.
        for (const lang of ["en", "it"] as const) {
          const words = desktopViewWords(lang);
          const said = siteEndedWords(site, words);
          expect(said.length).toBeGreaterThan(10);
          expect(said).not.toContain("bitwarden");
        }
      });
    }
  }

  test("the note goes by itself, and a banner that was not showing the picture says nothing", async () => {
    const { r, a } = await browserKept();
    r.page.url = "https://vault.bitwarden.com/#/vault";
    for (let i = 0; i < 4; i++) await r.advance(1_000);
    expect(a.view()?.kind).toBe("ended");
    await r.advance(DESKTOP_ENDED_NOTE_MS + 1_000);
    a.run(DESKTOP_ENDED_NOTE_MS + 1_000);
    expect(a.view()).toBeNull();
    // Another phone, which never saw it, is told nothing of it.
    const b = phone(r, "B");
    expect(b.view()).toBeNull();
  });
});

/**
 * Where `feat/desktop-whole-pc` and the kept picture meet: the model worked under the
 * whole-computer consent, the person touched the Mac, the turn ended, and nobody came
 * back. One banner holds two facts with two ends: the picture (Close) and the consent
 * (its own Stop).
 *
 * Mutations: the kept view without its `wholePc` → red; the phone's picture dropped when
 * a consent stands → red; «The next action asks again» kept beside a consent → red.
 */
describe("the whole-computer consent and the kept picture together", () => {
  const CLEAR = { maxEdge: 1568, maxImageBytes: 5_000_000 };

  /** A person allowed the whole computer, and is at the Mac now. */
  async function consent(r: Rig): Promise<string> {
    r.helper.idleMs = 0;
    r.leases.grantWholePc("s1", 60);
    r.set.onHelperEvent({ event: "presence", token: "*" });
    await r.settle();
    const id = r.state().wholePc?.consentId;
    if (id === undefined) throw new Error("no consent");
    return id;
  }

  /** The model types in Notes under the consent alone: no ask, a lent lease. */
  async function typesUnasked(r: Rig, turnId: string) {
    const asks: unknown[] = [];
    const type = r.set
      .tools({
        ...CLEAR,
        ask: async (request) => {
          asks.push(request);
          return { allowed: false };
        },
        auto: () => true,
        autoEpoch: () => 0,
        local: () => true,
      })
      .find((tool) => tool.name === "desktop_type");
    if (type === undefined) throw new Error("no desktop_type");
    const result = await type.execute({ window: "w1", text: "x" }, {
      sessionId: "s1",
      turnId,
      signal: new AbortController().signal,
      toolCallId: "c1",
    } as never);
    await r.settle();
    return { asked: asks.length, error: result.isError === true };
  }

  /** The kept picture of this phone, and the consent, both standing. */
  async function both(offer = macHelper) {
    const r = keptPictureRig(offer);
    const a = phone(r, "A");
    let id = await consent(r);
    expect(await typesUnasked(r, "t1")).toEqual({ asked: 0, error: false });
    a.banner.toggle();
    await a.page();
    r.helper.say("visible");
    await r.settle();
    expect(a.view()).toMatchObject({ kind: "live", wholePc: "▣ Whole computer · 60 min" });
    const stream = r.helper.stream;
    if (stream === undefined) throw new Error("no stream");
    await r.touch();
    if (offer.pause === true) {
      // The pause waits for the person; the consent is not what paused.
      expect(a.view()).toMatchObject({ kind: "paused", wholePc: "▣ Whole computer · 60 min" });
    } else {
      // Today's Mac: the touch is the person's stop, so it ended the consent too (D5).
      expect(a.view()).toMatchObject({ kind: "kept", why: "stopped" });
      expect(r.state().wholePc).toBeUndefined();
      expect(Object.keys(a.view() ?? {})).not.toContain("wholePc");
    }
    r.set.turnFinished("s1", "t1");
    await r.settle();
    // At the next first contact the person gave it again (the picture's window is untouched).
    if (offer.pause !== true) id = await consent(r);
    expect(r.helper.stream).toBe(stream);
    return { r, a, id, stream };
  }

  const words = () => desktopViewWords("en");
  const said = (view: DesktopBannerView | null): string[] => {
    if (view?.kind !== "kept") throw new Error(`not kept: ${view?.kind}`);
    return planBanner(view, words()).head.map((line) => line.text);
  };

  for (const [name, offer] of HELPERS) {
    test(`both stand: the model is out, and the next action is not said to ask (${name})`, async () => {
      const { a, id } = await both(offer);
      expect(a.view()).toMatchObject({
        kind: "kept",
        left: "30:00",
        wholePc: { consentId: id, glyph: "▣", line: "Whole computer · 60 min", canStop: true },
      });
      expect(said(a.view())).toEqual([
        offer.pause === true ? words().keptFinished : words().keptStopped,
      ]);
      expect(pictureOf(a.view()).mount).toBe(true);
    });

    test(`nobody at the PC: the consent is paused and the picture is still on (${name})`, async () => {
      const { r, a, id, stream } = await both(offer);
      r.helper.idleMs = 15 * MINUTE + 1;
      await r.advance(16 * MINUTE);
      expect(r.state().wholePc).toMatchObject({ suspended: "idle" });
      expect(a.view()).toMatchObject({
        kind: "kept",
        left: "14:00",
        wholePc: {
          consentId: id,
          glyph: "⏸\uFE0E",
          // «Paused» alone, under a picture, would read as the picture's.
          line: "Whole computer paused · 44 min",
          detail: "Nobody at the PC: every app asks",
        },
      });
      expect(r.helper.stream).toBe(stream);
      expect(r.helper.latch.size).toBe(0);
      // The picture's time is over: the consent's own banner is left.
      await r.advance(14 * MINUTE);
      expect(r.helper.idle).toBe(true);
      expect(a.view()).toMatchObject({ kind: "wholePc", consentId: id, line: "Paused · 30 min" });
    });

    test(`the kill switch and the lock end both: no picture is left, nothing claims control (${name})`, async () => {
      for (const end of ["hotkey", "lock"] as const) {
        const { r, a } = await both(offer);
        if (end === "lock") r.helper.lock();
        else r.helper.stopAll("hotkey");
        await r.advance(1_000);
        expect(r.state(), end).not.toHaveProperty("wholePc");
        expect(r.state(), end).not.toHaveProperty("kept");
        expect(r.helper.idle, end).toBe(true);
        expect(a.view(), end).toBeNull();
      }
    });

    test(`each Stop ends its own: Close the picture, Stop the consent (${name})`, async () => {
      const closed = await both(offer);
      await closed.a.banner.stop(closed.r.state().kept?.viewId ?? "");
      await closed.r.settle();
      expect(closed.r.helper.idle).toBe(true);
      expect(closed.a.view()).toMatchObject({ kind: "wholePc", consentId: closed.id });

      const stopped = await both(offer);
      await stopped.a.banner.stop(stopped.id);
      await stopped.r.settle();
      expect(stopped.r.state().wholePc).toBeUndefined();
      expect(stopped.r.helper.stream).toBe(stopped.stream);
      expect(stopped.a.view()).toMatchObject({ kind: "kept" });
      expect(said(stopped.a.view()).at(-1)).toBe(words().keptNext);
    });
  }

  test("the kill switch while the model works under the consent: lease, picture and consent go", async () => {
    for (const end of ["hotkey", "lock"] as const) {
      const r = keptPictureRig();
      const a = phone(r, "A");
      await consent(r);
      await typesUnasked(r, "t1");
      a.banner.toggle();
      await a.page();
      if (end === "lock") r.helper.lock();
      else r.helper.stopAll("hotkey");
      await r.advance(1_000);
      expect(r.helper.idle, end).toBe(true);
      expect(r.leases.tokenOf("s1"), end).toBeNull();
      expect(a.view(), end).toBeNull();
    }
  });

  test("a site that ends the kept picture is still said, on the consent's banner", async () => {
    const { r, a, id } = await both();
    const { kept: _kept, ...rest } = r.state();
    // The frame alone: on this rig the daemon still has the picture and would say so.
    r.listeners.clear();
    a.banner.feed({} as DesktopBannerSession, {
      sessionId: "s1",
      state: DesktopLeaseStateSchema.parse({ ...rest, pictureEnded: "never-page" }),
      receivedAt: r.clock.t,
    });
    expect(a.view()).toMatchObject({ kind: "wholePc", consentId: id, site: "never-page" });
    r.clock.t += DESKTOP_ENDED_NOTE_MS;
    expect(Object.keys(a.view() ?? {})).not.toContain("site");
  });

  // The person's end of the lease ends the consent too, and each is told: the lease's
  // reason is recorded first, or the first state says the old one (and after a pause the
  // phone never said why). Mutation: revoke before `recordEnd` → red.
  for (const [name, offer] of HELPERS)
    test(`the consent ends with the lease: every state the phone gets says why (${name})`, async () => {
      const pauses = offer.pause === true;
      const r = keptPictureRig(offer);
      const a = phone(r, "A");
      await consent(r);
      await typesUnasked(r, "t1");
      const told: (string | undefined)[] = [];
      r.listeners.add(() => {
        const state = r.state();
        if (state.paused === undefined) told.push(state.ended);
      });
      await r.touch();
      if (pauses) await r.advance(2 * MINUTE);
      expect(r.state().wholePc).toBeUndefined();
      expect(new Set(told)).toEqual(new Set([pauses ? "pause-timeout" : "user-input"]));
      expect(a.view()).toEqual(pauses ? { kind: "ended", note: PAUSE_TIMEOUT_NOTE } : null);
    });
});
