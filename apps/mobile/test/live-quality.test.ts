/**
 * docs/feat/live-video-hd.md, the phone side: the stored «Qualità» choice
 * (fail-safe reads, never overwriting a newer record), the status label, and
 * the banner sending the stored choice, showing what the Mac APPLIED, and
 * restarting the stream when the person switches.
 */
import { describe, expect, test } from "bun:test";
import type { SessionDesktopLeaseNotice } from "@tentacle/client";
import type { SecureKV } from "../src/computer-store.ts";
import {
  type DesktopBannerSession,
  type DesktopBannerView,
  createDesktopBanner,
} from "../src/desktop-lease-view.ts";
import {
  DEFAULT_LIVE_QUALITY,
  LIVE_QUALITY_KEY,
  LiveQualityPreserved,
  createLiveQualityHolder,
  createLiveQualityStore,
} from "../src/live-quality-store.ts";
import { liveQualityControl, liveQualityStatus } from "../src/live-quality-view.ts";

function memoryKv(initial: Record<string, string> = {}, failWrites = false) {
  const data = new Map(Object.entries(initial));
  const kv: SecureKV = {
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => {
      if (failWrites) throw new Error("keychain");
      data.set(key, value);
    },
    delete: async (key) => {
      data.delete(key);
    },
  };
  return { kv, data };
}
const storeOf = (kv: SecureKV) => createLiveQualityStore({ kv, keychainAccessible: 1 });

describe("the stored choice", () => {
  test("absent, garbage, unknown version or unknown value all read `auto`", async () => {
    for (const raw of [
      null,
      "not json",
      "7",
      JSON.stringify({ v: 2, liveQuality: "hd" }),
      JSON.stringify({ v: 1, liveQuality: "ultra" }),
      JSON.stringify({ v: 1 }),
    ]) {
      const { kv } = memoryKv(raw === null ? {} : { [LIVE_QUALITY_KEY]: raw });
      expect((await storeOf(kv).read()).quality).toBe(DEFAULT_LIVE_QUALITY);
    }
  });

  test("a stored `hd` reads `hd`; a write round-trips", async () => {
    const { kv, data } = memoryKv();
    const store = storeOf(kv);
    await store.read();
    await store.write("hd");
    expect(JSON.parse(data.get(LIVE_QUALITY_KEY) ?? "null")).toEqual({ v: 1, liveQuality: "hd" });
    expect((await store.read()).quality).toBe("hd");
  });

  test("an unknown version is never overwritten", async () => {
    const newer = JSON.stringify({ v: 9, liveQuality: "hd", extra: true });
    const { kv, data } = memoryKv({ [LIVE_QUALITY_KEY]: newer });
    const store = storeOf(kv);
    expect((await store.read()).writable).toBe(false);
    await expect(store.write("hd")).rejects.toBeInstanceOf(LiveQualityPreserved);
    expect(data.get(LIVE_QUALITY_KEY)).toBe(newer);
  });

  test("a read error is `auto` and writes nothing over it", async () => {
    const kv: SecureKV = {
      get: async () => {
        throw new Error("locked");
      },
      set: async () => {},
      delete: async () => {},
    };
    const store = storeOf(kv);
    expect((await store.read()).quality).toBe("auto");
    await expect(store.write("hd")).rejects.toBeInstanceOf(LiveQualityPreserved);
  });

  test("a failed write rejects, but the holder keeps the pick for this run", async () => {
    const { kv } = memoryKv({}, true);
    const holder = createLiveQualityHolder(storeOf(kv));
    await holder.load();
    await expect(holder.set("hd")).rejects.toThrow("keychain");
    expect(holder.current()).toBe("hd");
  });
});

describe("the labels", () => {
  test("the control marks the selection with a glyph and words", () => {
    expect(liveQualityControl("auto", "it")).toEqual({
      prefix: "Qualità:",
      options: [
        { value: "auto", selected: true, label: "✓ Automatica" },
        { value: "hd", selected: false, label: "Alta definizione" },
      ],
    });
    expect(liveQualityControl("hd", "en").options.map((o) => o.label)).toEqual([
      "Automatic",
      "✓ High definition",
    ]);
  });

  test("the status line says what was applied, with the decoded size", () => {
    expect(liveQualityStatus("hd", { w: 2560, h: 1600 }, "it")).toBe("HD · 2560×1600");
    expect(liveQualityStatus("auto", { w: 1440, h: 900 }, "it")).toBe("Automatica · 1440×900");
    expect(liveQualityStatus("auto", { w: 1440, h: 900 }, "en")).toBe("Automatic · 1440×900");
    expect(liveQualityStatus("hd", null, "en")).toBe("HD");
    expect(liveQualityStatus(null, { w: 1, h: 1 }, "en")).toBeNull();
  });

  // An English phone read «Qualità: Automatica»: the language had a default, and
  // the banner never named one. Mutation: give `lang` a default → red.
  test("the language has no default, and the banner passes the phone's", async () => {
    const read = (path: string) => Bun.file(new URL(`../src/${path}`, import.meta.url)).text();
    expect(await read("live-quality-view.ts")).not.toMatch(/lang: LiveQualityLang\s*=/);
    const banner = await read("screens/DesktopLeaseBanner.tsx");
    const calls = banner.match(/liveQuality(Control|Status)\([^)]*\)/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toMatch(/, lang\)$/);
    expect(banner).toContain("chartLang(Intl.DateTimeFormat().resolvedOptions().locale)");
  });
});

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
type StartReply = Awaited<ReturnType<DesktopBannerSession["desktopLiveStart"]>>;

function harness(initial: Record<string, string> = {}, failWrites = false) {
  const calls: unknown[][] = [];
  const reply: { value: (quality?: string) => StartReply } = {
    value: (quality) => ({ ok: true, answer: "ANSWER", ...(quality === "hd" ? { quality } : {}) }),
  };
  const session: DesktopBannerSession = {
    desktopLeaseStop: async () => ({ ok: true }),
    desktopLeaseExtend: async () => ({ ok: true }),
    desktopThumbnail: async () => ({ ok: true, unchanged: true }),
    desktopLiveStart: async (...args) => {
      calls.push(["start", ...args]);
      return reply.value(args[2]);
    },
    desktopLiveStop: async (id) => {
      calls.push(["stop", id]);
      return { ok: true };
    },
  };
  const { kv } = memoryKv(initial, failWrites);
  const holder = createLiveQualityHolder(storeOf(kv));
  const banner = createDesktopBanner({
    now: () => 300_000,
    onChange: () => {},
    schedule: () => ({ cancel: () => {} }),
    liveQuality: holder,
  });
  const settle = () => new Promise<void>((r) => setTimeout(r, 0));
  const live = () => {
    const v: DesktopBannerView | null = banner.view();
    return v?.kind === "live" ? (v.live ?? null) : null;
  };
  const open = () => {
    const notice: SessionDesktopLeaseNotice = {
      sessionId: "s1",
      state: { lease: LIVE_LEASE },
      receivedAt: 300_000,
    };
    banner.feed(session, notice);
    const v = banner.view();
    if (v?.kind === "live" && !v.expanded) banner.toggle();
  };
  const of = (kind: string) => calls.filter((c) => c[0] === kind);
  return { banner, holder, live, open, of, settle, reply, session };
}

describe("the banner and the choice", () => {
  test("an auto start sends the two-argument call an older daemon knows", async () => {
    const h = harness();
    await h.holder.load();
    h.open();
    h.banner.liveOffer(h.live()?.attempt ?? -1, "OFFER");
    await h.settle();
    expect(h.of("start")).toEqual([["start", "L1", "OFFER"]]);
    expect(h.live()).toMatchObject({ quality: "auto", appliedQuality: "auto" });
  });

  test("a stored HD choice is sent, and the Mac's reply is what the label claims", async () => {
    const h = harness({ [LIVE_QUALITY_KEY]: JSON.stringify({ v: 1, liveQuality: "hd" }) });
    await h.holder.load();
    h.open();
    h.banner.liveOffer(h.live()?.attempt ?? -1, "OFFER");
    await h.settle();
    expect(h.of("start")).toEqual([["start", "L1", "OFFER", "hd"]]);
    expect(h.live()).toMatchObject({ quality: "hd", appliedQuality: "hd" });
  });

  test("an older daemon's reply (no quality) shows Automatica even after asking HD", async () => {
    const h = harness({ [LIVE_QUALITY_KEY]: JSON.stringify({ v: 1, liveQuality: "hd" }) });
    await h.holder.load();
    h.reply.value = () => ({ ok: true, answer: "ANSWER" });
    h.open();
    h.banner.liveOffer(h.live()?.attempt ?? -1, "OFFER");
    await h.settle();
    const live = h.live();
    expect(live).toMatchObject({ quality: "hd", appliedQuality: "auto" });
    expect(liveQualityStatus(live?.appliedQuality ?? null, { w: 1440, h: 900 }, "it")).toBe(
      "Automatica · 1440×900",
    );
  });

  // gap 3: the encoder's real profile, reported on the lease view, wins over the
  // start reply (an HD encoder that stepped down to auto after the answer).
  test("the encoder's reported auto overrides the start reply's hd", async () => {
    const h = harness({ [LIVE_QUALITY_KEY]: JSON.stringify({ v: 1, liveQuality: "hd" }) });
    await h.holder.load();
    h.open();
    h.banner.liveOffer(h.live()?.attempt ?? -1, "OFFER");
    await h.settle();
    expect(h.live()).toMatchObject({ appliedQuality: "hd" });
    h.banner.feed(h.session, {
      sessionId: "s1",
      state: { lease: { ...LIVE_LEASE, live: { available: true, quality: "auto" } } },
      receivedAt: 300_001,
    });
    expect(h.live()).toMatchObject({ quality: "hd", appliedQuality: "auto" });
  });

  test("switching mid-view stops the old stream and starts a new attempt with the new quality", async () => {
    const h = harness();
    await h.holder.load();
    h.open();
    const first = h.live()?.attempt ?? -1;
    h.banner.liveOffer(first, "OFFER");
    await h.settle();
    await h.banner.setLiveQuality("hd");
    await h.settle();
    expect(h.of("stop")).toEqual([["stop", "L1"]]);
    const second = h.live()?.attempt ?? -1;
    expect(second).toBeGreaterThan(first);
    h.banner.liveOffer(second, "OFFER2");
    await h.settle();
    expect(h.of("start")).toEqual([
      ["start", "L1", "OFFER"],
      ["start", "L1", "OFFER2", "hd"],
    ]);
    expect(h.live()).toMatchObject({ quality: "hd", appliedQuality: "hd" });
  });

  test("choosing the quality already in force restarts nothing", async () => {
    const h = harness();
    await h.holder.load();
    h.open();
    const first = h.live()?.attempt ?? -1;
    h.banner.liveOffer(first, "OFFER");
    await h.settle();
    await h.banner.setLiveQuality("auto");
    expect(h.live()?.attempt).toBe(first);
    expect(h.of("stop")).toEqual([]);
  });

  test("a store write error still switches this run", async () => {
    const h = harness({}, true);
    await h.holder.load();
    h.open();
    await h.banner.setLiveQuality("hd");
    h.banner.liveOffer(h.live()?.attempt ?? -1, "OFFER");
    await h.settle();
    expect(h.of("start")).toEqual([["start", "L1", "OFFER", "hd"]]);
  });
});
