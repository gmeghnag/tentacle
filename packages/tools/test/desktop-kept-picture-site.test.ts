/**
 * The picture that stays on after the model's pause (docs/fix/live-video-encoder.md,
 * owner 2026-12-19) passes the same SITE check as any live picture, for its whole life
 * (docs/feat/never-capture-origins.md). One test per way it can be on screen, each on
 * a helper that cannot pause (it cannot pause: the touch is the giving up) and on one that can.
 *
 * The ways: RUNNING (after the giving up) · PAUSED (the model may still be resumed) ·
 * RESUMED (a new lease took the same stream over) · AWAY (the phone is gone, the hold
 * waits) · RETURN (the same phone asks for it again) · ANOTHER WINDOW (the model goes
 * elsewhere) · LOADING (the page is not drawn yet, the round 13 LOW).
 *
 * Over the honest helper: «ended» is what the Mac holds afterwards, never a log line.
 */
import { describe, expect, test } from "bun:test";
import { keptPictureRig } from "./support/kept-picture-rig.ts";
import { type MacOffer, macHelper, pausingHelper, stoppingHelper } from "./support/mac-helper.ts";

const SECOND = 1_000;
const MINUTE = 60_000;
const VAULT = "https://vault.bitwarden.com/#/vault";
const OTHER_VAULT = "https://www.bitwarden.com/";

const HELPERS: readonly (readonly [string, MacOffer])[] = [
  ["today's Mac helper", macHelper],
  ["a helper that cannot pause", stoppingHelper],
  ["a helper that pauses", pausingHelper],
];

type Rig = ReturnType<typeof keptPictureRig>;

/** One second at a time, as the daemon's timers run: a page question lands inside its turn. */
async function later(r: Rig, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= SECOND) await r.advance(Math.min(SECOND, left));
}

/** A lease on a Chrome window, whose picture phone A streams. */
async function watched(offer: MacOffer) {
  const r = keptPictureRig(offer, true);
  const lease = await r.open();
  expect((await r.start(lease.id, "A")).ok).toBe(true);
  r.helper.say("visible");
  await r.settle();
  await later(r, 3 * SECOND);
  const stream = r.helper.stream;
  if (stream === undefined) throw new Error("no stream");
  return { r, lease, stream };
}

/** The model gave up and the picture is kept (the touch itself, or the 2-minute cap). */
async function gaveUp(offer: MacOffer) {
  const w = await watched(offer);
  await w.r.touch();
  if (offer.pause === true) await later(w.r, 2 * MINUTE);
  const kept = w.r.state().kept;
  if (kept === undefined) throw new Error("nothing kept");
  return { ...w, kept };
}

/** Nothing of the picture is left: no stream, no hold, no acting token. */
const nothingOn = (r: Rig): void => {
  expect(r.helper.streams.size).toBe(0);
  expect(r.helper.holds.size).toBe(0);
  expect(r.helper.idle).toBe(true);
};

/** The site goes bad: a listed one, or no address at all. */
const BAD = [
  ["a listed site", () => ({ url: VAULT, loading: false }), "never-page"],
  ["a page nobody can name", () => ({ url: undefined, loading: false }), "page-unknown"],
] as const;

for (const [helperName, offer] of HELPERS) {
  describe(`the kept picture and the site check, ${helperName}`, () => {
    // Way 1, RUNNING. Red before: the watch looked at a lease's stream only while its
    // lease was live, and a kept picture is nobody's lease.
    for (const [badName, bad, ended] of BAD) {
      test(`running: ${badName} ends it, and the phone is told`, async () => {
        const { r } = await gaveUp(offer);
        Object.assign(r.page, bad());
        await later(r, 4 * SECOND);
        expect(r.state().kept).toBeUndefined();
        nothingOn(r);
        expect(r.state().pictureEnded).toBe(ended);
      });
    }

    // Round 5 review, the word of the end. Each clear below is killed by ITS way alone:
    // a new lease makes the last picture's end old news; so does a person's own view.
    test("the word of a site's end goes when the model takes a new window", async () => {
      const { r } = await gaveUp(offer);
      Object.assign(r.page, { url: VAULT });
      await later(r, 4 * SECOND);
      expect(r.state().pictureEnded).toBe("never-page");
      await r.open("w2");
      expect(r.state().pictureEnded).toBeUndefined();
    });

    test("the word of a site's end goes when the person starts a picture of their own", async () => {
      const { r } = await gaveUp(offer);
      Object.assign(r.page, { url: VAULT });
      await later(r, 4 * SECOND);
      expect(r.state().pictureEnded).toBe("never-page");
      if (offer.view !== true) return;
      const opened = await r.set.viewOpen("s1", "w2", "Mail", { id: "dev-B" }, "B");
      if (!opened.ok) throw new Error(opened.reason);
      expect((await r.start(opened.viewId, "B", undefined, "s1")).ok).toBe(true);
      expect(r.state().pictureEnded).toBeUndefined();
    });

    test("running: a page that stays fine keeps it, and nothing is asked of the phone", async () => {
      const { r, stream } = await gaveUp(offer);
      await later(r, 20 * SECOND);
      expect(r.helper.stream).toBe(stream);
      expect(r.state().pictureEnded).toBeUndefined();
    });

    // Way 4, AWAY. The phone's socket closed: the hold waits with no stream.
    for (const [badName, bad, ended] of BAD) {
      test(`away: ${badName} ends the hold that waits for the phone`, async () => {
        const { r, kept } = await gaveUp(offer);
        r.socketCloses(kept.viewId);
        await r.settle();
        expect(r.state().kept).toBeDefined();
        expect(r.helper.streams.size).toBe(0);
        Object.assign(r.page, bad());
        await later(r, 4 * SECOND);
        expect(r.state().kept).toBeUndefined();
        nothingOn(r);
        expect(r.state().pictureEnded).toBe(ended);
      });
    }

    // Way 5, RETURN. The same device asks again within the 2 minutes, before the watch
    // has had a turn: the start itself checks, and a listed site ends the hold.
    test("return: the same phone does not get a listed site back, and the hold goes", async () => {
      const { r, kept } = await gaveUp(offer);
      r.socketCloses(kept.viewId);
      await r.settle();
      Object.assign(r.page, { url: VAULT });
      const back = await r.start(kept.viewId, "B", "dev-A");
      expect(back).toEqual({ ok: false, reason: "gone" });
      expect(r.helper.ops("stream_start").length).toBe(1);
      await r.settle();
      expect(r.state().kept).toBeUndefined();
      nothingOn(r);
    });

    test("return: a page that is fine comes back with the same hold", async () => {
      const { r, kept } = await gaveUp(offer);
      r.socketCloses(kept.viewId);
      await r.settle();
      expect((await r.start(kept.viewId, "B", "dev-A")).ok).toBe(true);
      expect(r.helper.stream).toBeDefined();
    });

    // Way 6, ANOTHER WINDOW. The model's next lease on another window ends the kept
    // picture; the new window shows its own picture, on its own token and its own check.
    test("another window: the old picture ends and its token is not the new window's", async () => {
      const { r, lease } = await gaveUp(offer);
      const next = await r.open("w2");
      await r.settle();
      expect(r.state().kept).toBeUndefined();
      expect(r.helper.streams.size).toBe(0);
      expect(r.helper.holds.size).toBe(0);
      expect(next.token).not.toBe(lease.token);
      expect((await r.start(next.id, "A")).ok).toBe(true);
      expect(r.helper.stream?.token).toBe(next.token);
    });

    // Way 7, LOADING (never-capture round 13, LOW 1): a running picture does not look at
    // «loading», so a listed page seen for under a second and then a slow draw stays on.
    test("loading: a picture that stays on a page still drawing ends, as one that cannot be named", async () => {
      const { r } = await gaveUp(offer);
      r.page.loading = true;
      await later(r, 4 * SECOND);
      expect(r.state().kept).toBeUndefined();
      nothingOn(r);
    });

    test("loading: one answer that says it is loading is not enough", async () => {
      const { r, stream } = await gaveUp(offer);
      r.page.loading = true;
      await later(r, 1 * SECOND);
      r.page.loading = false;
      await later(r, 5 * SECOND);
      expect(r.helper.stream).toBe(stream);
      expect(r.state().kept).toBeDefined();
    });
  });
}

// Review LOW 1 (round 5): a LIVE lease's stream was started while its page was still
// loading. The start's own check passed, the page began to load, the look waited, the
// watch ended the entry on two «loading», and then the look sent `stream_start` all the
// same for a stream nobody watches. Red before: `runs` asked only whether the lease lived.
describe("a start whose page loads while it waits", () => {
  test("the stream that the watch ended is not started", async () => {
    const r = keptPictureRig(stoppingHelper, true);
    const lease = await r.open();
    let release: () => void = () => {};
    r.wait.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The start's own check is the 1st answer about the page; the look's is the held one.
    r.wait.at = 3;
    const starting = r.start(lease.id, "A");
    await r.settle();
    r.page.loading = true;
    await later(r, 4 * SECOND);
    r.page.loading = false;
    release();
    const result = await starting;
    await r.settle();
    expect(result.ok).toBe(false);
    expect(r.helper.streams.size).toBe(0);
    expect(r.helper.holds.size).toBe(0);
  });
});

describe("the picture while the model is paused (a helper that pauses)", () => {
  const paused = async () => {
    const w = await watched(pausingHelper);
    await w.r.touch();
    expect(w.r.state().paused).toBeDefined();
    return w;
  };

  // Way 2, PAUSED. Red before: no lease is live while paused, so nothing watched the
  // held stream, and the watch's own timer stopped for want of one.
  for (const [badName, bad] of BAD) {
    test(`paused: ${badName} ends the held picture and nothing is kept at the cap`, async () => {
      const { r } = await paused();
      await later(r, 10 * SECOND);
      Object.assign(r.page, bad());
      await later(r, 4 * SECOND);
      nothingOn(r);
      await later(r, 2 * MINUTE);
      expect(r.state().kept).toBeUndefined();
      nothingOn(r);
    });
  }

  // The held picture's end carries its word too (the reader of the paused banner).
  for (const [badName, bad, ended] of BAD) {
    test(`paused: ${badName} says why, in the lease's state`, async () => {
      const { r } = await paused();
      await later(r, 10 * SECOND);
      Object.assign(r.page, bad());
      await later(r, 4 * SECOND);
      expect(r.state().pictureEnded).toBe(ended);
    });
  }

  test("paused, the phone away: the hold that waits ends with the site too", async () => {
    const { r, lease } = await paused();
    r.socketCloses(lease.id);
    await r.settle();
    expect(r.helper.streams.size).toBe(0);
    Object.assign(r.page, { url: VAULT });
    await later(r, 4 * SECOND);
    nothingOn(r);
  });

  test("paused, back at a listed site: the held picture is not given back", async () => {
    const { r, lease } = await paused();
    r.socketCloses(lease.id);
    await r.settle();
    Object.assign(r.page, { url: VAULT });
    expect(await r.start(lease.id, "B", "dev-A")).toEqual({ ok: false, reason: "gone" });
    await r.settle();
    nothingOn(r);
  });

  // Way 3, RESUMED. The person answered Resume: the lease is live again and its picture
  // is the same stream, on the hold's token, not the lease's.
  for (const [badName, bad] of BAD) {
    test(`resumed: ${badName} ends the picture, the lease goes on`, async () => {
      const { r, lease } = await paused();
      const resumed = await r.set.answerPause("s1", r.pauseId(), "resume", {
        kind: "device",
        deviceId: "phone-1",
      });
      expect(resumed.ok).toBe(true);
      expect(r.helper.stream).toBeDefined();
      Object.assign(r.page, bad());
      await later(r, 4 * SECOND);
      expect(r.helper.streams.size).toBe(0);
      expect(r.helper.holds.size).toBe(0);
      // Rule 1 refuses the lease's looks; the lease itself is not what ended.
      expect(r.state().lease).toBeDefined();
    });
  }
});
