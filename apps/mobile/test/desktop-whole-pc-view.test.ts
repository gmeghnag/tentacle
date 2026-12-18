/**
 * feat/desktop-whole-pc D7: the phone says the whole-computer consent stands, its
 * minutes (from the frame's RECEIPT, O5), when it is paused, and can stop it.
 *
 * Mutations: no `wholePc` branch in `view()`, or no tick for it → red.
 */
import { describe, expect, test } from "bun:test";
import type { SessionDesktopLeaseNotice } from "@tentacle/client";
import { type DesktopBannerSession, createDesktopBanner } from "../src/desktop-lease-view.ts";

const MIN = 60_000;
const CONSENT = { consentId: "C1", expiresInMs: 23 * MIN };
const LEASE = {
  leaseId: "L1",
  holder: "proj · s1",
  app: "Mail",
  title: "Inbox",
  windowId: "w1",
  expiresInMs: 540_000,
  extensions: 0,
};

function harness() {
  const clock = { at: 300_000 };
  const stops: string[] = [];
  const ticks: (() => void)[] = [];
  const session: DesktopBannerSession = {
    desktopLeaseStop: async (id) => {
      stops.push(id);
      return { ok: false, reason: "gone" };
    },
    desktopLeaseExtend: async () => ({ ok: true }),
    desktopThumbnail: async () => ({ ok: true, unchanged: true }),
    desktopLiveStart: async () => ({ ok: false, reason: "disabled" }),
    desktopLiveStop: async () => ({ ok: true }),
  };
  const banner = createDesktopBanner({
    now: () => clock.at,
    onChange: () => {},
    schedule: (fn) => {
      ticks.push(fn);
      return { cancel: () => {} };
    },
  });
  const feed = (state: SessionDesktopLeaseNotice["state"]) =>
    banner.feed(session, { sessionId: "s1", state, receivedAt: clock.at });
  return { clock, stops, ticks, banner, feed };
}

describe("the whole-computer consent on the phone (D7)", () => {
  test("with no lease it is its own banner, counting down, gone when it is over", () => {
    const h = harness();
    h.feed({ wholePc: CONSENT });
    expect(h.banner.view()).toEqual({
      kind: "wholePc",
      consentId: "C1",
      glyph: "▣",
      line: "Whole computer · 23 min",
      detail: "Browsers and terminals ask",
      canStop: true,
      note: null,
    });
    // The clock runs for it: nothing else would repaint the minutes.
    expect(h.ticks.length).toBe(1);
    h.clock.at += 2 * MIN;
    expect(h.banner.view()).toMatchObject({ line: "Whole computer · 21 min" });
    h.clock.at += 21 * MIN;
    expect(h.banner.view()).toBeNull();
  });

  test("paused says so in words, and why", () => {
    const h = harness();
    h.feed({ wholePc: { ...CONSENT, suspended: "remote" } });
    expect(h.banner.view()).toMatchObject({
      glyph: "⏸\uFE0E",
      line: "Paused · 23 min",
      detail: "Started elsewhere: every app asks",
    });
    h.feed({ wholePc: { ...CONSENT, suspended: "idle" } });
    expect(h.banner.view()).toMatchObject({
      detail: "Nobody at the PC: every app asks",
    });
  });

  test("beside a lease it is one more line; a lease alone has none", () => {
    const h = harness();
    h.feed({ lease: LEASE, wholePc: CONSENT });
    expect(h.banner.view()).toMatchObject({
      kind: "live",
      leaseId: "L1",
      wholePc: "▣ Whole computer · 23 min",
    });
    // Here «Paused» alone would read as the lease's.
    h.feed({ lease: LEASE, wholePc: { ...CONSENT, suspended: "idle" } });
    expect(h.banner.view()).toMatchObject({ wholePc: "⏸\uFE0E Whole computer paused · 23 min" });
    h.feed({ lease: LEASE });
    expect(Object.keys(h.banner.view() ?? {})).not.toContain("wholePc");
  });

  test("Stop names the consent; a refusal is said on the same banner", async () => {
    const h = harness();
    h.feed({ wholePc: CONSENT });
    await h.banner.stop("C1");
    expect(h.stops).toEqual(["C1"]);
    expect(h.banner.view()).toMatchObject({ kind: "wholePc", note: "gone" });
  });
});
