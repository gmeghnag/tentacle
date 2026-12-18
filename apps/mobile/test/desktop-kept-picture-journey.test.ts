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
import { DesktopLeaseStateSchema } from "@tentacle/protocol";
import { PERSON, keptPictureRig } from "../../../packages/tools/test/support/kept-picture-rig.ts";
import { macHelper, pausingHelper } from "../../../packages/tools/test/support/mac-helper.ts";
import {
  CONTROL_ENDED_NOTE,
  type DesktopBannerSession,
  type DesktopBannerView,
  PAUSE_TIMEOUT_NOTE,
  createDesktopBanner,
} from "../src/desktop-lease-view.ts";
import { type DesktopViewSession, createDesktopView } from "../src/desktop-view-model.ts";

const MINUTE = 60_000;
type Rig = ReturnType<typeof keptPictureRig>;

/** One phone on the session, as the session screen wires it. `owner`: its connection. */
function phone(r: Rig, owner: string) {
  const requests: string[] = [];
  const timers = new Set<{ readonly run: () => void; readonly at: number }>();
  const schedule = (run: () => void, ms: number) => {
    const timer = { run, at: r.clock.t + ms };
    timers.add(timer);
    return { cancel: () => timers.delete(timer) };
  };
  const ask = async <T>(line: string, answer: () => T | Promise<T>): Promise<T> => {
    requests.push(line);
    return answer();
  };
  const session = {
    desktopLeaseStop: (id: string) => ask(`stop ${id}`, () => ({ ok: r.set.stop("s1", id) })),
    desktopLeaseExtend: async () => ({ ok: false }),
    desktopThumbnail: (of: { id: string }) =>
      ask(`thumbnail ${of.id}`, () => ({ ok: true, unchanged: true })),
    desktopLiveStart: (id: string, offer: string) =>
      ask(`start ${id}`, () => r.set.liveStart("s1", id, offer, owner)),
    desktopLiveStop: (id: string) =>
      ask(`live-stop ${id}`, () => ({ ok: r.set.liveStop("s1", id, owner) })),
    desktopPauseAnswer: (id: string, answer: "resume" | "stop") =>
      ask(`${answer} ${id}`, () =>
        r.set.answerPause("s1", id, answer, { kind: "device", deviceId: owner }),
      ),
    desktopWindows: () => r.set.windowsForPerson("s1"),
    desktopViewOpen: (id: string, app: string) =>
      r.set.viewOpen("s1", id, app, { id: owner }, owner),
  } as unknown as DesktopBannerSession & DesktopViewSession;
  const deps = { now: () => r.clock.t, onChange: () => {}, schedule };
  const banner = createDesktopBanner(deps);
  const watch = createDesktopView({ ...deps, locale: () => "en" });
  let attached = true;
  const feed = (): void => {
    if (!attached) return;
    // As the wire delivers it: an unknown field would be stripped here.
    const state = DesktopLeaseStateSchema.parse(r.set.leaseView("s1"));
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
    /** The socket went away: what `Connection.close` and the controller do. */
    drop(leaseId: string) {
      attached = false;
      r.listeners.delete(feed);
      r.set.liveStop("s1", leaseId, owner, "detached");
      r.set.viewClose(owner, "detached");
      banner.clear();
      watch.detach();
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

    test(`${state}: a lost connection ends it on the Mac; the phone that comes back sees nothing kept`, async () => {
      const { r, a, lease } = await make();
      const wasPaused = state === "paused";
      a.drop(lease.id);
      await r.settle();
      expect(a.view()).toBeNull();
      expect(r.helper.idle).toBe(true);
      const again = phone(r, "A2");
      expect(again.view()?.kind ?? "nothing").toBe(wasPaused ? "paused" : "nothing");
      expect(again.streamRequests()).toEqual([]);
      expect(again.watch.view()).toBeNull();
      if (!wasPaused) return;
      // The pause is still there to answer: Resume gives the model back, no picture.
      await again.banner.answerPause(r.pauseId(), "resume");
      await r.settle();
      expect(again.view()).toMatchObject({ kind: "live", expanded: false });
      expect(r.helper.streams.size).toBe(0);
    });
  }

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
