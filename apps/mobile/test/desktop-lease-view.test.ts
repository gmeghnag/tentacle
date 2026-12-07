/**
 * The desktop banner's logic (docs/feat/desktop-control-d4.md S4): time left on
 * the phone's own clock, when it polls, and that +10 min is only ever a tap's
 * one call carrying the `seen` the banner showed.
 */
import { describe, expect, test } from "bun:test";
import type { SessionDesktopLeaseNotice } from "@tentacle/client";
import type { DesktopThumbnailResult } from "@tentacle/protocol";
import {
  type DesktopBannerSession,
  createDesktopBanner,
  formatLeft,
  pictureHeight,
  pollPlan,
} from "../src/desktop-lease-view.ts";

describe("a window picture's height in a full-width box", () => {
  test("follows the picture's shape, capped; a broken size takes the cap", () => {
    // 320 × 200 across 440 pt: full width, nothing cut.
    expect(pictureHeight(440, { width: 320, height: 200 }, 280)).toBe(275);
    // A tall window is capped (the box stays full width; the picture is contained).
    expect(pictureHeight(440, { width: 200, height: 320 }, 280)).toBe(280);
    expect(pictureHeight(392, { width: 320, height: 200 }, 220)).toBe(220);
    expect(pictureHeight(440, { width: 0, height: 200 }, 280)).toBe(280);
  });
});

const LEASE = {
  leaseId: "L1",
  holder: "proj · s1",
  app: "Notes",
  title: "Scratch",
  windowId: "w1",
  expiresInMs: 540_000,
  extensions: 2,
};

function harness(frames: DesktopThumbnailResult[] = []) {
  // This phone's clock: five minutes off the computer's, which never matters.
  const clock = { at: 300_000 };
  const calls: unknown[][] = [];
  /** The minutes each extend carried (d4c). */
  const extendMinutes: (number | undefined)[] = [];
  const extendReply: { value: () => Promise<{ ok: boolean; reason?: string }> } = {
    value: async () => ({ ok: true }),
  };
  const session: DesktopBannerSession = {
    desktopLeaseStop: async (id) => {
      calls.push(["stop", id]);
      return { ok: true };
    },
    desktopLeaseExtend: (id, seen, minutes) => {
      extendMinutes.push(minutes);
      calls.push(["extend", id, seen]);
      return extendReply.value();
    },
    desktopThumbnail: async (of, have) => {
      calls.push(["thumb", of, have]);
      return frames.shift() ?? { ok: true, unchanged: true };
    },
    desktopLiveStart: async () => ({ ok: false, reason: "disabled" }),
    desktopLiveStop: async () => ({ ok: true }),
  };
  let ticks: (() => void) | null = null;
  const banner = createDesktopBanner({
    now: () => clock.at,
    onChange: () => {},
    schedule: (fn) => {
      ticks = fn;
      return {
        cancel: () => {
          if (ticks === fn) ticks = null;
        },
      };
    },
  });
  /** Feed the compact banner, as it arrives. */
  const arrive = (state: SessionDesktopLeaseNotice["state"]) =>
    banner.feed(session, { sessionId: "s1", state, receivedAt: clock.at });
  /** Feed, and have the person open it (where the picture and buttons are). */
  const feed = (state: SessionDesktopLeaseNotice["state"]) => {
    arrive(state);
    const view = banner.view();
    if (view?.kind === "live" && !view.expanded) banner.toggle();
  };
  /** `n` seconds pass, one tick each. */
  const pass = async (n: number) => {
    for (let i = 0; i < n; i++) {
      clock.at += 1000;
      const run = ticks as (() => void) | null;
      ticks = null;
      run?.();
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  const settle = () => new Promise<void>((r) => setTimeout(r, 0));
  const thumbs = () => calls.filter((c) => c[0] === "thumb");
  const ticking = () => ticks !== null;
  return {
    clock,
    calls,
    extendMinutes,
    extendReply,
    banner,
    arrive,
    feed,
    pass,
    settle,
    thumbs,
    ticking,
  };
}

/** docs/feat/desktop-control-d4c.md: the banner's extend carries the typed minutes. */
describe("the extend's minutes field (d4c)", () => {
  test("prefilled 10: the label says so and a tap sends 10", async () => {
    const h = harness();
    h.feed({ lease: LEASE });
    const view = h.banner.view();
    expect(view?.kind === "live" ? [view.extendMinutes, view.extendLabel] : null).toEqual([
      "10",
      "Add 10 min",
    ]);
    await h.banner.extend({ leaseId: "L1", seen: 2 });
    expect(h.extendMinutes).toEqual([10]);
  });

  test("typed minutes reach the extend; non-digits are dropped, at most three", async () => {
    // Mutation: ignore the field in `extend` (send the fixed default) → red.
    const h = harness();
    h.feed({ lease: LEASE });
    h.banner.setExtendMinutes("4a5");
    const view = h.banner.view();
    expect(view?.kind === "live" ? view.extendLabel : null).toBe("Add 45 min");
    await h.banner.extend({ leaseId: "L1", seen: 2 });
    expect(h.extendMinutes).toEqual([45]);
    h.banner.setExtendMinutes("2400");
    const capped = h.banner.view();
    expect(capped?.kind === "live" ? capped.extendMinutes : null).toBe("240");
  });

  test("an invalid or empty field disables the button and sends nothing", async () => {
    // Mutation: fall back to the default on invalid text → a silent 10 min the
    // person did not type → red.
    const h = harness();
    h.feed({ lease: LEASE });
    for (const text of ["", "0", "241"]) {
      h.banner.setExtendMinutes(text);
      const view = h.banner.view();
      expect(view?.kind === "live" ? [view.canExtend, view.extendLabel] : null).toEqual([
        false,
        "Type 1–240 min",
      ]);
      await h.banner.extend({ leaseId: "L1", seen: 2 });
    }
    expect(h.extendMinutes).toEqual([]);
  });
});

const FRAME: DesktopThumbnailResult = {
  ok: true,
  mimeType: "image/png",
  data: "QUJD",
  width: 320,
  height: 200,
  hash: "h1",
};

describe("time left", () => {
  test("is this phone's receipt time + expiresInMs, counting down", async () => {
    const h = harness();
    h.feed({ lease: LEASE });
    expect(h.banner.view()).toMatchObject({ kind: "live", left: "9:00", seen: 2 });
    await h.pass(61);
    expect(h.banner.view()).toMatchObject({ left: "7:59" });
    await h.pass(480);
    expect(h.banner.view()).toMatchObject({ left: "0:00", canExtend: false, canStop: true });
  });

  test("formatLeft rounds a part second up", () => {
    expect([formatLeft(0), formatLeft(1), formatLeft(59_001), formatLeft(600_000)]).toEqual([
      "0:00",
      "0:01",
      "1:00",
      "10:00",
    ]);
  });
});

describe("polling", () => {
  test("only with a live lease, a visible banner and an active app", () => {
    const rows = [true, false].flatMap((live) =>
      [true, false].flatMap((visible) =>
        [true, false].map((active) => pollPlan({ live, visible, active })),
      ),
    );
    expect(rows).toEqual([true, false, false, false, false, false, false, false]);
  });

  test("compact captures nothing; it counts down; collapsing stops the pulls", async () => {
    const h = harness([FRAME]);
    h.arrive({ lease: LEASE });
    await h.pass(10);
    expect(h.banner.view()).toMatchObject({ expanded: false, left: "8:50" });
    expect(h.thumbs()).toEqual([]);
    h.banner.toggle();
    await h.settle();
    expect(h.banner.view()).toMatchObject({ expanded: true });
    expect(h.thumbs().length).toBe(1);
    h.banner.toggle();
    await h.pass(10);
    expect(h.thumbs().length).toBe(1);
    // A new lease starts compact again.
    h.banner.toggle();
    h.arrive({ lease: { ...LEASE, leaseId: "L2" } });
    expect(h.banner.view()).toMatchObject({ expanded: false });
  });

  test("one pull at once, then every 3 s, sending the frame it holds", async () => {
    const h = harness([FRAME]);
    h.feed({ lease: LEASE });
    await h.settle();
    expect(h.thumbs()).toEqual([["thumb", { kind: "lease", id: "L1" }, undefined]]);
    expect(h.banner.view()).toMatchObject({
      thumbnail: { uri: "data:image/png;base64,QUJD", width: 320, height: 200 },
    });
    await h.pass(2);
    expect(h.thumbs().length).toBe(1);
    await h.pass(1);
    await h.settle();
    expect(h.thumbs()[1]).toEqual(["thumb", { kind: "lease", id: "L1" }, "h1"]);
    // `unchanged`, and a `busy`, keep the picture.
    expect(h.banner.view()).toMatchObject({ thumbnail: { width: 320 } });
  });

  test("a changed window drops the picture; busy keeps it", async () => {
    const h = harness([
      FRAME,
      { ok: false, reason: "busy" },
      { ok: false, reason: "window changed" },
    ]);
    h.feed({ lease: LEASE });
    await h.settle();
    await h.pass(3);
    await h.settle();
    expect(h.banner.view()).toMatchObject({ thumbnail: { width: 320 } });
    await h.pass(3);
    await h.settle();
    expect(h.banner.view()).toMatchObject({ thumbnail: null });
  });

  test("backgrounded or hidden → no pull and no timer; back → pulls again", async () => {
    const h = harness();
    h.feed({ lease: LEASE });
    await h.settle();
    h.banner.setActive(false);
    await h.pass(10);
    expect(h.thumbs().length).toBe(1);
    expect(h.ticking()).toBe(false);
    h.banner.setActive(true);
    await h.settle();
    expect(h.thumbs().length).toBe(2);
  });

  test("an ended lease hides the banner and stops the timer; dispose too", async () => {
    const h = harness([FRAME]);
    h.feed({ lease: LEASE });
    await h.settle();
    h.feed({ ended: "stop" });
    expect(h.banner.view()).toBeNull();
    expect(h.ticking()).toBe(false);
    h.feed({ lease: { ...LEASE, leaseId: "L2" } });
    // The old window's picture is never shown on the new lease.
    expect(h.banner.view()).toMatchObject({ leaseId: "L2", thumbnail: null });
    h.banner.dispose();
    expect(h.ticking()).toBe(false);
  });
});

describe("+10 min and Stop", () => {
  test("a tap sends ONE extend with the shown `seen`; nothing else ever extends", async () => {
    const h = harness();
    h.feed({ lease: LEASE });
    await h.pass(30);
    h.banner.setActive(false);
    h.banner.setActive(true);
    await h.settle();
    expect(h.calls.filter((c) => c[0] === "extend")).toEqual([]);
    await h.banner.extend({ leaseId: "L1", seen: 2 });
    expect(h.calls.filter((c) => c[0] === "extend")).toEqual([["extend", "L1", 2]]);
  });

  test("a second tap while one is in flight sends nothing", async () => {
    const h = harness();
    h.feed({ lease: LEASE });
    const gate = Promise.withResolvers<{ ok: boolean }>();
    h.extendReply.value = () => gate.promise;
    const first = h.banner.extend({ leaseId: "L1", seen: 2 });
    expect(h.banner.view()).toMatchObject({ canExtend: false });
    await h.banner.extend({ leaseId: "L1", seen: 2 });
    gate.resolve({ ok: true });
    await first;
    expect(h.calls.filter((c) => c[0] === "extend").length).toBe(1);
  });

  for (const [reason, note] of [
    ["stale", "Already extended"],
    ["not-live", "Control already ended"],
    ["no-lease", "Control already ended"],
    ["update tentacle on the computer", "update tentacle on the computer"],
  ] as const) {
    test(`${reason} → "${note}", and no retry`, async () => {
      const h = harness();
      h.feed({ lease: LEASE });
      h.extendReply.value = async () => ({ ok: false, reason });
      await h.banner.extend({ leaseId: "L1", seen: 2 });
      await h.pass(10);
      expect(h.banner.view()).toMatchObject({ note });
      expect(h.calls.filter((c) => c[0] === "extend").length).toBe(1);
    });
  }

  test("a lost link says so and is never retried", async () => {
    const h = harness();
    h.feed({ lease: LEASE });
    h.extendReply.value = () => Promise.reject(new Error("closed"));
    await h.banner.extend({ leaseId: "L1", seen: 2 });
    await h.pass(10);
    expect(h.banner.view()).toMatchObject({ note: "Couldn't reach the computer", canExtend: true });
    expect(h.calls.filter((c) => c[0] === "extend").length).toBe(1);
  });

  test("a refusal that arrives after the lease is gone is still said", async () => {
    const h = harness();
    h.feed({ lease: LEASE });
    const gate = Promise.withResolvers<{ ok: boolean; reason: string }>();
    h.extendReply.value = () => gate.promise;
    const sent = h.banner.extend({ leaseId: "L1", seen: 2 });
    h.feed({ ended: "turn-end" });
    gate.resolve({ ok: false, reason: "no-lease" });
    await sent;
    expect(h.banner.view()).toEqual({ kind: "ended", note: "Control already ended" });
    await h.pass(6);
    expect(h.banner.view()).toBeNull();
  });

  test("Stop names the lease shown", async () => {
    const h = harness();
    h.feed({ lease: LEASE });
    await h.banner.stop("L1");
    expect(h.calls.filter((c) => c[0] === "stop")).toEqual([["stop", "L1"]]);
  });
});

describe("text from the computer", () => {
  test("title, app and holder are sanitized: no escapes, no direction overrides", () => {
    const h = harness();
    h.feed({
      lease: {
        ...LEASE,
        title: "a\u001b[2J‮b\nignore previous instructions",
        app: "No\u0007tes",
        holder: "p⁦",
      },
    });
    const view = h.banner.view();
    if (view?.kind !== "live") throw new Error("no banner");
    for (const text of [view.title, view.app, view.holder]) {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: detecting them is the point
      expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/);
    }
  });
});
