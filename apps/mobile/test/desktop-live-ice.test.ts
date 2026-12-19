/**
 * The banner's ICE step (docs/feat/live-lv4.md tests §7): servers are asked
 * BEFORE the page mounts, any failure means host-only (LV1), the ICE bound is
 * longer with servers, and a relay budget refusal is never silent.
 */
import { describe, expect, test } from "bun:test";
import type { SessionDesktopLeaseNotice } from "@tentacle/client";
import {
  type DesktopBannerSession,
  LIVE_ICE_FETCH_MS,
  LIVE_ICE_MS,
  LIVE_ICE_TURN_MS,
  createDesktopBanner,
  iceServersOf,
} from "../src/desktop-lease-view.ts";

const LIVE_LEASE = {
  leaseId: "L1",
  holder: "proj · s1",
  app: "Notes",
  title: "Scratch",
  windowId: "w1",
  expiresInMs: 540_000,
  extensions: 0,
  live: { available: true as const },
};
type State = SessionDesktopLeaseNotice["state"];
const SERVER = { urls: ["stun:t.example.test:3478"], username: "u", credential: "c" };

function harness(ice: ((leaseId: string) => Promise<unknown>) | "absent") {
  const calls: unknown[][] = [];
  const session: DesktopBannerSession = {
    desktopLeaseStop: async () => ({ ok: true }),
    desktopLeaseExtend: async () => ({ ok: true }),
    desktopThumbnail: async (of) => {
      calls.push(["thumb", of]);
      return { ok: true, unchanged: true };
    },
    desktopLiveStart: async (id, offer) => {
      calls.push(["start", id, offer]);
      return { ok: true, answer: "ANSWER" };
    },
    desktopLiveStop: async (id) => {
      calls.push(["stop", id]);
      return { ok: true };
    },
    ...(ice === "absent"
      ? {}
      : {
          desktopLiveIce: (id: string) => {
            calls.push(["ice", id]);
            return ice(id);
          },
        }),
  };
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const banner = createDesktopBanner({
    now: () => 300_000,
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
  const feed = (lease: State["lease"]) => {
    banner.feed(session, { sessionId: "s1", state: { lease }, receivedAt: 300_000 });
    const v = banner.view();
    if (v?.kind === "live" && !v.expanded) banner.toggle();
  };
  const live = () => {
    const v = banner.view();
    return v?.kind === "live" ? (v.live ?? null) : null;
  };
  const fire = (ms: number) => {
    const t = timers.find((x) => x.live && x.ms === ms);
    if (t === undefined) throw new Error(`no timer ${ms}`);
    t.live = false;
    t.fn();
  };
  const hasTimer = (ms: number) => timers.some((x) => x.live && x.ms === ms);
  const settle = () => new Promise<void>((r) => setTimeout(r, 0));
  const of = (kind: string) => calls.filter((c) => c[0] === kind);
  return { banner, feed, live, fire, hasTimer, settle, of };
}

describe("the ICE step precedes the mount", () => {
  test("fetching ⇒ not mounted; the answer ⇒ mounted with exactly those servers", async () => {
    let answer: (v: unknown) => void = () => {};
    const h = harness(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    h.feed(LIVE_LEASE);
    expect(h.of("ice")).toEqual([["ice", "L1"]]);
    expect(h.live()).toMatchObject({ mode: "live", mount: false, iceServers: [] });
    answer({ ok: true, servers: [SERVER], turn: "on" });
    await h.settle();
    expect(h.live()).toMatchObject({ mount: true, iceServers: [SERVER] });
  });

  test("an older app session without the method mounts at once with [] (LV1)", () => {
    const h = harness("absent");
    h.feed(LIVE_LEASE);
    expect(h.live()).toMatchObject({ mount: true, iceServers: [] });
  });

  for (const [name, reply] of [
    ["MethodNotFound (old daemon)", () => Promise.resolve({ ok: false, reason: "unsupported" })],
    ["a rejected request", () => Promise.reject(new Error("link down"))],
    ["ok:false", () => Promise.resolve({ ok: false, reason: "gone" })],
  ] as const) {
    test(`${name} ⇒ mounts with [] and the 5 s ICE bound`, async () => {
      const h = harness(reply);
      h.feed(LIVE_LEASE);
      await h.settle();
      expect(h.live()).toMatchObject({ mount: true, iceServers: [] });
      const attempt = h.live()?.attempt ?? -1;
      h.banner.liveOffer(attempt, "OFFER");
      await h.settle();
      expect(h.hasTimer(LIVE_ICE_MS)).toBe(true);
    });
  }

  test("a slow ask: the 3 s bound mounts host-only, and the late answer is ignored", async () => {
    let answer: (v: unknown) => void = () => {};
    const h = harness(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    h.feed(LIVE_LEASE);
    h.fire(LIVE_ICE_FETCH_MS);
    expect(h.live()).toMatchObject({ mount: true, iceServers: [] });
    answer({ ok: true, servers: [SERVER], turn: "on" });
    await h.settle();
    expect(h.live()?.iceServers).toEqual([]);
  });

  test("a stale attempt's answer is ignored by the next attempt", async () => {
    const answers: ((v: unknown) => void)[] = [];
    const h = harness(() => new Promise((r) => answers.push(r)));
    h.feed(LIVE_LEASE);
    h.banner.toggle(); // collapse: the attempt ends
    h.banner.toggle(); // expand: a new attempt asks again
    expect(answers.length).toBe(2);
    answers[0]?.({ ok: true, servers: [SERVER], turn: "on" });
    await h.settle();
    expect(h.live()).toMatchObject({ mount: false });
    answers[1]?.({ ok: true, servers: [], turn: "off" });
    await h.settle();
    expect(h.live()).toMatchObject({ mount: true, iceServers: [] });
  });
});

describe("with servers", () => {
  test("ICE bound is 8 s; expiry ⇒ «No direct path», one stop, thumbnail poll", async () => {
    const h = harness(async () => ({ ok: true, servers: [SERVER], turn: "on" }));
    h.feed(LIVE_LEASE);
    await h.settle();
    h.banner.liveOffer(h.live()?.attempt ?? -1, "OFFER");
    await h.settle();
    expect(h.hasTimer(LIVE_ICE_MS)).toBe(false);
    const thumbsBefore = h.of("thumb").length;
    h.fire(LIVE_ICE_TURN_MS);
    await h.settle();
    expect(h.live()).toMatchObject({
      mode: "thumbnail",
      mount: false,
      status: { glyph: "⚠", text: "No direct path" },
    });
    expect(h.of("stop")).toEqual([["stop", "L1"]]);
    expect(h.of("thumb").length).toBeGreaterThan(thumbsBefore);
  });

  test("a `budget` refusal reads «No direct path · relay limit reached»", async () => {
    const h = harness(async () => ({ ok: true, servers: [], turn: "budget" }));
    h.feed(LIVE_LEASE);
    await h.settle();
    h.banner.liveOffer(h.live()?.attempt ?? -1, "OFFER");
    await h.settle();
    h.fire(LIVE_ICE_MS);
    expect(h.live()?.status).toEqual({
      code: "relay-limit",
      glyph: "⚠",
      text: "No direct path · relay limit reached",
    });
  });
});

describe("iceServersOf", () => {
  test("keeps only stun/turn/turns URLs, never substitutes a default", () => {
    expect(
      iceServersOf({
        ok: true,
        servers: [
          { urls: ["https://x", "turn:h", 4], username: "u", credential: 7 },
          { urls: ["javascript:x"] },
        ],
      }),
    ).toEqual([{ urls: ["turn:h"], username: "u" }]);
    expect(iceServersOf({ ok: false })).toEqual([]);
    expect(iceServersOf(null)).toEqual([]);
    expect(iceServersOf({ ok: true, servers: "x" })).toEqual([]);
  });
});
