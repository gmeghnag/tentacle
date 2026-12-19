/**
 * The banner's live sub-machine (docs/feat/live-lv1d.md): when the phone starts,
 * answers, stops and falls back. Fake session, fake clock and scheduler.
 */
import { describe, expect, test } from "bun:test";
import type { SessionDesktopLeaseNotice } from "@tentacle/client";
import { DESKTOP_LIVE_SDP_MAX } from "@tentacle/protocol";
import {
  type DesktopBannerSession,
  type DesktopBannerView,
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
const LIVE_LEASE = { ...LEASE, live: { available: true as const } };
type State = SessionDesktopLeaseNotice["state"];
type StartReply = Awaited<ReturnType<DesktopBannerSession["desktopLiveStart"]>>;

function harness() {
  const clock = { at: 300_000 };
  const calls: unknown[][] = [];
  const reasons: (string | undefined)[] = [];
  const reports: unknown[][] = [];
  const reportsAtStop: (unknown | undefined)[] = [];
  const reportReply: { value: () => Promise<{ ok: boolean; reason?: string }> } = {
    value: async () => ({ ok: true }),
  };
  const startReply: { value: () => Promise<StartReply> } = {
    value: async () => ({ ok: true, answer: "ANSWER" }),
  };
  // The Mac's diagnostics switch, announced in its start reply (owner 2026-12-17).
  const reporting = () => {
    startReply.value = async () => ({ ok: true, answer: "ANSWER", diagnostics: true });
  };
  const session: DesktopBannerSession = {
    desktopLeaseStop: async () => ({ ok: true }),
    desktopLeaseExtend: async () => ({ ok: true }),
    desktopThumbnail: async (of) => {
      calls.push(["thumb", of]);
      return { ok: true, unchanged: true };
    },
    desktopLiveStart: (id, offer) => {
      calls.push(["start", id, offer]);
      return startReply.value();
    },
    desktopLiveStop: async (id, reason, report) => {
      calls.push(["stop", id]);
      reasons.push(reason);
      reportsAtStop.push(report);
      return { ok: true };
    },
    desktopLiveReport: (id, report) => {
      reports.push([id, report]);
      return reportReply.value();
    },
  };
  // Every scheduled callback, by delay: the 1 s tick and the live timers.
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const banner = createDesktopBanner({
    now: () => clock.at,
    onChange: () => {},
    schedule: (fn, ms) => {
      const entry = { fn, ms, live: true };
      timers.push(entry);
      return {
        cancel: () => {
          entry.live = false;
        },
      };
    },
  });
  const feed = (lease: State["lease"], expand = true) => {
    banner.feed(session, { sessionId: "s1", state: { lease }, receivedAt: clock.at });
    const v = banner.view();
    if (expand && v?.kind === "live" && !v.expanded) banner.toggle();
  };
  const live = () => {
    const v: DesktopBannerView | null = banner.view();
    return v?.kind === "live" ? (v.live ?? null) : null;
  };
  const attempt = () => live()?.attempt ?? -1;
  /** Fire the pending timer with this delay. */
  const fire = (ms: number) => {
    const t = timers.find((x) => x.live && x.ms === ms);
    if (t === undefined) throw new Error(`no timer ${ms}`);
    t.live = false;
    t.fn();
  };
  const hasTimer = (ms: number) => timers.some((x) => x.live && x.ms === ms);
  const settle = () => new Promise<void>((r) => setTimeout(r, 0));
  const of = (kind: string) => calls.filter((c) => c[0] === kind);
  const connect = async () => {
    feed(LIVE_LEASE);
    banner.liveOffer(attempt(), "OFFER");
    await settle();
    banner.liveEvent(attempt(), { t: "ice", state: "connected" });
  };
  return {
    startReply,
    reasons,
    reports,
    reportsAtStop,
    reportReply,
    banner,
    feed,
    live,
    attempt,
    fire,
    hasTimer,
    settle,
    reporting,
    of,
    connect,
  };
}

// docs/fix/live-video-diagnostics.md (owner 2026-12-17): the every-2-s report
// is opt-in. Mutation: send it regardless of the reply → the first test sends
// two reports → red. Mutation: drop the stop's report → `reportsAtStop` is
// empty → red.
describe("why the phone stops, and what its player reports", () => {
  const diag = { t: "diag" as const, report: { decoded: 1 } };

  test("diagnostics off (the default): no report is sent, and the stop carries the last numbers", async () => {
    const h = harness();
    h.feed(LIVE_LEASE);
    const a = h.attempt();
    h.banner.liveOffer(a, "OFFER");
    await h.settle();
    h.banner.liveEvent(a, diag);
    h.banner.liveEvent(a, diag);
    await h.settle();
    expect(h.reports).toEqual([]);
    h.banner.toggle();
    expect(h.reasons).toEqual(["cancelled"]);
    expect(h.reportsAtStop).toEqual([{ decoded: 1 }]);
  });

  test("the grace running out → lost", async () => {
    const h = harness();
    await h.connect();
    h.banner.liveEvent(h.attempt(), { t: "ice", state: "disconnected" });
    h.fire(5_000);
    expect(h.reasons).toEqual(["lost"]);
  });

  test("no ICE path after the answer → ice-failed", async () => {
    const h = harness();
    h.feed(LIVE_LEASE);
    h.banner.liveOffer(h.attempt(), "OFFER");
    await h.settle();
    h.fire(5_000);
    expect(h.reasons).toEqual(["ice-failed"]);
  });

  test("a page error → page-error", async () => {
    const h = harness();
    await h.connect();
    h.banner.liveEvent(h.attempt(), { t: "error" });
    expect(h.reasons).toEqual(["page-error"]);
  });

  test("the person collapsing → cancelled", async () => {
    const h = harness();
    await h.connect();
    h.banner.toggle();
    expect(h.reasons).toEqual(["cancelled"]);
  });

  test("a report is forwarded only once the start is answered, and only for the current attempt", async () => {
    const h = harness();
    h.reporting();
    h.feed(LIVE_LEASE);
    const a = h.attempt();
    h.banner.liveEvent(a, diag);
    h.banner.liveOffer(a, "OFFER");
    h.banner.liveEvent(a, diag);
    expect(h.reports).toEqual([]);
    await h.settle();
    h.banner.liveEvent(a, diag);
    h.banner.liveEvent(a - 1, diag);
    expect(h.reports).toEqual([["L1", { decoded: 1 }]]);
    h.banner.toggle();
    h.banner.liveEvent(a, diag);
    expect(h.reports.length).toBe(1);
  });

  test("an older daemon's answer turns reporting off for the attempt, and shows nothing", async () => {
    const h = harness();
    h.reporting();
    await h.connect();
    h.reportReply.value = async () => ({ ok: false, reason: "old daemon" });
    h.banner.liveEvent(h.attempt(), diag);
    await h.settle();
    h.banner.liveEvent(h.attempt(), diag);
    expect(h.reports.length).toBe(1);
    expect(h.live()?.status).toMatchObject({ glyph: "●", text: "Live" });
    h.reportReply.value = async () => ({ ok: true });
    h.banner.toggle();
    h.banner.toggle();
    h.banner.liveOffer(h.attempt(), "OFFER");
    await h.settle();
    h.banner.liveEvent(h.attempt(), diag);
    expect(h.reports.length).toBe(2);
  });

  test("a throttled report (ok: false, no reason) keeps reporting on; a rejection turns it off", async () => {
    const h = harness();
    h.reporting();
    await h.connect();
    h.reportReply.value = async () => ({ ok: false });
    h.banner.liveEvent(h.attempt(), diag);
    await h.settle();
    h.reportReply.value = () => Promise.reject(new Error("link"));
    h.banner.liveEvent(h.attempt(), diag);
    await h.settle();
    h.banner.liveEvent(h.attempt(), diag);
    expect(h.reports.length).toBe(2);
  });
});

describe("flag off: today's banner", () => {
  test("no `live` on the lease ⇒ no live key, no start, thumbnails polled", async () => {
    const h = harness();
    h.feed(LEASE);
    await h.settle();
    const v = h.banner.view();
    expect(v?.kind === "live" && "live" in v).toBe(false);
    expect(h.of("start")).toEqual([]);
    expect(h.of("thumb").length).toBe(1);
  });
});

describe("starting", () => {
  test("available + expanded + active ⇒ starting, mounted, no thumbnail poll", async () => {
    const h = harness();
    h.feed(LIVE_LEASE);
    await h.settle();
    expect(h.live()).toMatchObject({
      mode: "live",
      mount: true,
      status: { code: "connecting", glyph: "◌", text: "Connecting…" },
      answer: null,
    });
    expect(h.of("thumb")).toEqual([]);
  });

  test("collapsed or inactive ⇒ no live, thumbnail rules unchanged", async () => {
    const h = harness();
    h.feed(LIVE_LEASE, false);
    expect(h.live()).toMatchObject({ mode: "thumbnail", mount: false, status: null });
    h.banner.toggle();
    expect(h.live()?.mount).toBe(true);
    h.banner.setActive(false);
    expect(h.live()).toMatchObject({ mode: "thumbnail", mount: false });
  });

  test("offer → exactly one start; answer for that attempt; connected → live", async () => {
    const h = harness();
    h.feed(LIVE_LEASE);
    const a = h.attempt();
    h.banner.liveOffer(a, "OFFER");
    h.banner.liveOffer(a, "OFFER2");
    await h.settle();
    expect(h.of("start")).toEqual([["start", "L1", "OFFER"]]);
    expect(h.live()?.answer).toEqual({ attempt: a, sdp: "ANSWER" });
    expect(h.hasTimer(5_000)).toBe(true);
    h.banner.liveEvent(a, { t: "ice", state: "connected" });
    expect(h.live()?.status).toMatchObject({ glyph: "●", text: "Live" });
    expect(h.hasTimer(5_000)).toBe(false);
    expect(h.of("stop")).toEqual([]);
  });

  test("no `connected` in 5 s ⇒ «No direct path», one stop, thumbnails resume", async () => {
    // Mutation: drop the 5 s timer → red.
    const h = harness();
    h.feed(LIVE_LEASE);
    h.banner.liveOffer(h.attempt(), "OFFER");
    await h.settle();
    h.fire(5_000);
    await h.settle();
    expect(h.live()).toMatchObject({
      mode: "thumbnail",
      mount: false,
      status: { code: "no-path", glyph: "⚠", text: "No direct path" },
    });
    expect(h.of("stop")).toEqual([["stop", "L1"]]);
    h.fire(1_000);
    await h.settle();
    expect(h.of("thumb").length).toBeGreaterThan(0);
  });
});

describe("hidden", () => {
  test("live.state hidden ⇒ «⏸ Window hidden», no poll; visible ⇒ live, no new start", async () => {
    const h = harness();
    await h.connect();
    h.feed({ ...LIVE_LEASE, live: { available: true, state: "hidden" } }, false);
    expect(h.live()?.status).toMatchObject({ glyph: "⏸\uFE0E", text: "Window hidden" });
    expect(h.live()?.mount).toBe(true);
    expect(h.of("thumb")).toEqual([]);
    h.feed({ ...LIVE_LEASE, live: { available: true, state: "visible" } }, false);
    expect(h.live()?.status).toMatchObject({ glyph: "●", text: "Live" });
    expect(h.of("start").length).toBe(1);
    expect(h.of("stop")).toEqual([]);
  });
});

describe("every exit stops once", () => {
  const exits: [string, (h: ReturnType<typeof harness>) => void][] = [
    [
      "collapse",
      (h) => {
        const v = h.banner.view();
        if (v?.kind === "live" && v.expanded) h.banner.toggle();
      },
    ],
    ["inactive", (h) => h.banner.setActive(false)],
    ["lease id change", (h) => h.feed({ ...LIVE_LEASE, leaseId: "L2" }, false)],
    ["lease gone", (h) => h.feed(undefined, false)],
    ["clear", (h) => h.banner.clear()],
    ["dispose", (h) => h.banner.dispose()],
  ];
  for (const [name, exit] of exits) {
    test(name, async () => {
      const h = harness();
      await h.connect();
      exit(h);
      exit(h);
      await h.settle();
      expect(h.of("stop")).toEqual([["stop", "L1"]]);
      expect(h.live()?.mount ?? false).toBe(false);
    });
  }
});

describe("races and failures", () => {
  test("collapse before the start resolves ⇒ stop on arrival, answer discarded", async () => {
    const h = harness();
    const pending: { resolve: ((r: StartReply) => void) | null } = { resolve: null };
    h.startReply.value = () =>
      new Promise((r) => {
        pending.resolve = r;
      });
    h.feed(LIVE_LEASE);
    h.banner.liveOffer(h.attempt(), "OFFER");
    h.banner.toggle();
    expect(h.of("stop")).toEqual([]);
    pending.resolve?.({ ok: true, answer: "A" });
    await h.settle();
    expect(h.of("stop")).toEqual([["stop", "L1"]]);
    expect(h.live()?.answer ?? null).toBeNull();
  });

  test("a stale attempt's offer and events are ignored (attempt id)", async () => {
    // Mutation: drop the attempt check → red.
    const h = harness();
    h.feed(LIVE_LEASE);
    const old = h.attempt();
    h.banner.toggle();
    h.banner.toggle();
    expect(h.attempt()).not.toBe(old);
    h.banner.liveOffer(old, "OFFER");
    h.banner.liveEvent(old, { t: "ice", state: "failed" });
    await h.settle();
    expect(h.of("start")).toEqual([]);
    expect(h.live()?.status?.text).toBe("Connecting…");
  });

  test("a late reply of a cancelled start does not stop the newer attempt's stream", async () => {
    // Mutation: stop unconditionally in the late-reply branch → red.
    const h = harness();
    const pending: { resolve?: (r: { ok: boolean; answer?: string }) => void } = {};
    h.startReply.value = () =>
      new Promise((resolve) => {
        pending.resolve = resolve;
      });
    h.feed(LIVE_LEASE);
    h.banner.liveOffer(h.attempt(), "OFFER1");
    const first = pending.resolve;
    h.banner.toggle();
    h.banner.toggle();
    h.startReply.value = async () => ({ ok: true, answer: "A2" });
    h.banner.liveOffer(h.attempt(), "OFFER2");
    await h.settle();
    first?.({ ok: true, answer: "A1" });
    await h.settle();
    expect(h.of("start").length).toBe(2);
    expect(h.of("stop")).toEqual([]);
    expect(h.live()?.answer?.sdp).toBe("A2");
  });

  const reasons: [
    "busy" | "failed" | "disabled" | "gone" | "unsupported",
    string | null,
    "busy" | "failed",
  ][] = [
    ["busy", "Live view busy", "busy"],
    ["failed", "Live view failed", "failed"],
    ["disabled", null, "failed"],
    ["gone", null, "failed"],
    ["unsupported", null, "failed"],
  ];
  for (const [reason, text, code] of reasons) {
    test(`start refused: ${reason}`, async () => {
      const h = harness();
      h.startReply.value = async () => ({ ok: false, reason });
      h.feed(LIVE_LEASE);
      h.banner.liveOffer(h.attempt(), "OFFER");
      await h.settle();
      expect(h.live()?.status).toEqual(text === null ? null : { code, glyph: "⚠", text });
      expect(h.live()?.mode).toBe("thumbnail");
      expect(h.of("start").length).toBe(1);
    });
  }

  test("a thrown start ⇒ «Live view failed»; failed latches until collapse+expand", async () => {
    const h = harness();
    h.startReply.value = async () => {
      throw new Error("link");
    };
    h.feed(LIVE_LEASE);
    h.banner.liveOffer(h.attempt(), "OFFER");
    await h.settle();
    expect(h.live()?.status).toMatchObject({ glyph: "⚠", text: "Live view failed" });
    h.banner.setActive(true);
    await h.settle();
    expect(h.of("start").length).toBe(1);
    expect(h.live()?.mount).toBe(false);
    h.banner.toggle();
    h.banner.toggle();
    expect(h.live()).toMatchObject({ mount: true, status: { text: "Connecting…" } });
  });

  test("disconnected waits 5 s then fails «Connection lost»; a reconnect cancels it", async () => {
    const h = harness();
    await h.connect();
    h.banner.liveEvent(h.attempt(), { t: "ice", state: "disconnected" });
    expect(h.live()?.status?.text).toBe("Live");
    h.banner.liveEvent(h.attempt(), { t: "ice", state: "connected" });
    expect(h.hasTimer(5_000)).toBe(false);
    h.banner.liveEvent(h.attempt(), { t: "ice", state: "disconnected" });
    h.fire(5_000);
    await h.settle();
    expect(h.live()?.status).toMatchObject({ glyph: "⚠", text: "Connection lost" });
    expect(h.of("stop")).toEqual([["stop", "L1"]]);
  });

  test("ICE failed after live ⇒ «Connection lost» at once", async () => {
    const h = harness();
    await h.connect();
    h.banner.liveEvent(h.attempt(), { t: "ice", state: "failed" });
    expect(h.live()?.status?.text).toBe("Connection lost");
  });

  test("page error / oversize offer ⇒ «Live view failed», nothing sent", async () => {
    const h = harness();
    h.feed(LIVE_LEASE);
    h.banner.liveOffer(h.attempt(), "x".repeat(DESKTOP_LIVE_SDP_MAX + 1));
    await h.settle();
    expect(h.of("start")).toEqual([]);
    expect(h.live()?.status?.text).toBe("Live view failed");
    const g = harness();
    g.feed(LIVE_LEASE);
    g.banner.liveEvent(g.attempt(), { t: "error" });
    expect(g.live()?.status?.text).toBe("Live view failed");
  });

  test("size from the page is exposed", async () => {
    const h = harness();
    await h.connect();
    h.banner.liveEvent(h.attempt(), { t: "size", w: 1280, h: 800 });
    expect(h.live()?.size).toEqual({ w: 1280, h: 800 });
  });

  test("colour-blind: every status has a glyph and words, no colour in the view", async () => {
    const h = harness();
    h.feed(LIVE_LEASE);
    const s = h.live()?.status;
    expect(s?.glyph.length).toBeGreaterThan(0);
    expect(s?.text.length).toBeGreaterThan(0);
    expect(JSON.stringify(h.live())).not.toMatch(/colou?r|#[0-9a-f]{3}/i);
  });
});
