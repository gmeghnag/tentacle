/**
 * feat/desktop-person-pause T7: the phone's pause banner. A pure projection of
 * `paused`, its countdown from the frame's RECEIPT (O5), Resume / Stop as one
 * call each; an absent `paused` leaves today's views exactly as they were.
 */
import { describe, expect, test } from "bun:test";
import type { SessionDesktopLeaseNotice } from "@tentacle/client";
import {
  DESKTOP_ENDED_NOTE_MS,
  type DesktopBannerSession,
  PAUSE_TIMEOUT_NOTE,
  createDesktopBanner,
} from "../src/desktop-lease-view.ts";

const LEASE = {
  leaseId: "L1",
  holder: "proj · s1",
  app: "Notes",
  title: "Scratch",
  windowId: "w1",
  expiresInMs: 540_000,
  extensions: 0,
};
const PAUSED = {
  pauseId: "P1",
  holder: "proj · s1",
  app: "Notes",
  title: "Scratch",
  input: "pointer",
  endsInMs: 120_000,
  leaseId: "L1",
};

function harness(withPause = true) {
  const clock = { at: 300_000 };
  const calls: unknown[][] = [];
  const session: DesktopBannerSession = {
    desktopLeaseStop: async (id) => {
      calls.push(["stop", id]);
      return { ok: true };
    },
    desktopLeaseExtend: async () => ({ ok: true }),
    desktopThumbnail: async () => ({ ok: true, unchanged: true }),
    desktopLiveStart: async () => ({ ok: false, reason: "disabled" }),
    desktopLiveStop: async () => ({ ok: true }),
    ...(withPause
      ? {
          desktopPauseAnswer: async (pauseId: string, answer: "resume" | "stop") => {
            calls.push(["pause", pauseId, answer]);
            return { ok: true };
          },
        }
      : {}),
  };
  const banner = createDesktopBanner({
    now: () => clock.at,
    onChange: () => {},
    schedule: () => ({ cancel: () => {} }),
  });
  const feed = (state: SessionDesktopLeaseNotice["state"]) =>
    banner.feed(session, { sessionId: "s1", state, receivedAt: clock.at });
  return { clock, calls, banner, feed };
}

describe("the pause banner (T7)", () => {
  test("`paused` → kind paused, counting down from the receipt, both buttons on", () => {
    const h = harness();
    h.feed({ lease: LEASE, paused: PAUSED });
    h.clock.at += 8_000;
    expect(h.banner.view()).toEqual({
      kind: "paused",
      pauseId: "P1",
      holder: "proj · s1",
      app: "Notes",
      title: "Scratch",
      input: "you moved the mouse",
      inputCode: "pointer",
      left: "1:52",
      canResume: true,
      canStop: true,
      note: null,
    });
  });

  test("Resume and Stop are one call each, naming the pause shown", async () => {
    const h = harness();
    h.feed({ paused: PAUSED });
    await h.banner.answerPause("P1", "resume");
    await h.banner.answerPause("P1", "stop");
    expect(h.calls).toEqual([
      ["pause", "P1", "resume"],
      ["pause", "P1", "stop"],
    ]);
  });

  test("a session without the method: no Resume; Stop falls back to the lease's Stop", async () => {
    const h = harness(false);
    h.feed({ lease: LEASE, paused: PAUSED });
    const view = h.banner.view();
    expect(view?.kind === "paused" && view.canResume).toBe(false);
    await h.banner.answerPause("P1", "stop");
    expect(h.calls).toEqual([["stop", "L1"]]);
  });

  test("the pause ends by the cap → «ended: no answer» for a few seconds", () => {
    const h = harness();
    h.feed({ paused: PAUSED });
    h.feed({ ended: "pause-timeout" });
    expect(h.banner.view()).toEqual({ kind: "ended", note: PAUSE_TIMEOUT_NOTE });
    h.clock.at += DESKTOP_ENDED_NOTE_MS + 1;
    expect(h.banner.view()).toBeNull();
  });

  test("an absent `paused` leaves today's views unchanged", () => {
    const h = harness();
    h.feed({ lease: LEASE });
    expect(h.banner.view()?.kind).toBe("live");
    h.feed({ ended: "user-input" });
    expect(h.banner.view()).toBeNull();
  });
});
