/**
 * The live view's ICE servers on the toolset (docs/feat/live-lv4.md tests §5):
 * `liveIce` returns our relay's grant, remembers it for ONE lease, and
 * `liveStart` hands the sidecar only its UDP URLs. A fake backend and relay hook.
 */
import { describe, expect, test } from "bun:test";
import { type DesktopAction, type DesktopContext, decideDesktopAction } from "@tentacle/core";
import { DesktopLeases } from "../src/desktop-leases.ts";
import type { DesktopHelperOp } from "../src/desktop-wire.ts";
import { type DesktopTurnOutcome, createDesktopToolset, sidecarIceUrls } from "../src/desktop.ts";

const URLS = [
  "stun:t.example.test:3478",
  "turn:t.example.test:3478?transport=udp",
  "turns:t.example.test:443?transport=tcp",
];
const GRANT: DesktopTurnOutcome = {
  ok: true,
  grant: { username: "1700000600:id", credential: "cred", ttl: 600, urls: URLS },
};

function harness(options: { liveVideo?: boolean; turn?: "none" | DesktopTurnOutcome } = {}) {
  const clock = { t: 10_000 };
  const calls: { op: DesktopHelperOp; args: Record<string, unknown> }[] = [];
  const listeners = new Set<(sessionId: string) => void>();
  let mints = 0;
  const outcome = options.turn ?? GRANT;
  const leases = new DesktopLeases({
    now: () => clock.t,
    arm: async () => {},
    disarm: () => {},
    schedule: () => 1,
    unschedule: () => {},
    labelOf: () => "proj · s1",
    onChange: (id) => {
      for (const listener of listeners) listener(id);
    },
  });
  const set = createDesktopToolset({
    backend: {
      call: async (op, args) => {
        calls.push({ op, args });
        if (op === "stream_start") return { answer: "v=0 answer" };
        return {};
      },
    },
    neverCapture: [],
    leases,
    actions: true,
    now: () => clock.t,
    liveVideo: options.liveVideo ?? true,
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ...(outcome === "none"
      ? {}
      : {
          turn: () => {
            mints += 1;
            return Promise.resolve(outcome);
          },
        }),
  });
  const open = async () => {
    const action: DesktopAction = { op: "type", window: { app: "Notes", id: "w1", title: "S" } };
    const ctx: DesktopContext = { sessionId: "s1", turnId: "t1", now: clock.t, neverCapture: [] };
    const record = await leases.open(decideDesktopAction(null, action, ctx), action, ctx);
    if (record === null) throw new Error("no lease");
    return record;
  };
  const starts = () => calls.filter((c) => c.op === "stream_start").map((c) => c.args);
  return { clock, set, leases, open, starts, mints: () => mints };
}

describe("liveIce", () => {
  test("returns the grant's servers (all three URLs for the phone) with turn: on", async () => {
    const h = harness();
    const lease = await h.open();
    expect(await h.set.liveIce("s1", lease.id)).toEqual({
      ok: true,
      servers: [{ urls: URLS, username: "1700000600:id", credential: "cred" }],
      turn: "on",
    });
  });

  test("flag off → disabled, no mint; another lease's id → gone", async () => {
    const off = harness({ liveVideo: false });
    const lease = await off.open();
    expect(await off.set.liveIce("s1", lease.id)).toEqual({ ok: false, reason: "disabled" });
    expect(off.mints()).toBe(0);
    const on = harness();
    await on.open();
    expect(await on.set.liveIce("s1", "L-other")).toEqual({ ok: false, reason: "gone" });
    expect(on.mints()).toBe(0);
  });

  test("no hook → servers [] (LV1); a refusal → servers [] with its reason", async () => {
    const none = harness({ turn: "none" });
    const lease = await none.open();
    expect(await none.set.liveIce("s1", lease.id)).toEqual({ ok: true, servers: [], turn: "off" });
    const budget = harness({ turn: { ok: false, reason: "budget" } });
    const second = await budget.open();
    expect(await budget.set.liveIce("s1", second.id)).toEqual({
      ok: true,
      servers: [],
      turn: "budget",
    });
    const off = harness({ turn: { ok: false, reason: "relay-no-turn" } });
    const third = await off.open();
    expect((await off.set.liveIce("s1", third.id)).ok).toBe(true);
  });

  test("one mint per lease while the grant has ≥ 60 s left; a new mint after", async () => {
    const h = harness();
    const lease = await h.open();
    await h.set.liveIce("s1", lease.id);
    h.clock.t += 539_000; // 600 s TTL - 539 s = 61 s left: reused
    await h.set.liveIce("s1", lease.id);
    expect(h.mints()).toBe(1);
    h.clock.t += 2_000; // 59 s left: too short for the sidecar, so a new mint
    await h.set.liveIce("s1", lease.id);
    expect(h.mints()).toBe(2);
  });

  test("a collapse (liveStop) keeps the grant: expand/collapse on one lease mints once", async () => {
    const h = harness();
    const lease = await h.open();
    for (let i = 0; i < 5; i += 1) {
      await h.set.liveIce("s1", lease.id);
      expect((await h.set.liveStart("s1", lease.id, "v=0", "A")).ok).toBe(true);
      expect(h.set.liveStop("s1", lease.id, "A")).toBe(true);
      h.clock.t += 30_000;
    }
    expect(h.mints()).toBe(1);
    // Every expand's sidecar request carried the one grant.
    expect(h.starts().every((s) => Array.isArray(s.ice))).toBe(true);
  });
});

describe("liveStart's ice for the sidecar", () => {
  test("stream_start carries UDP URLs only (no turns:, no tcp)", async () => {
    const h = harness();
    const lease = await h.open();
    await h.set.liveIce("s1", lease.id);
    await h.set.liveStart("s1", lease.id, "v=0", "A");
    expect(h.starts()).toEqual([
      {
        token: lease.token,
        offer: "v=0",
        ice: [
          {
            urls: ["stun:t.example.test:3478", "turn:t.example.test:3478?transport=udp"],
            username: "1700000600:id",
            credential: "cred",
          },
        ],
      },
    ]);
  });

  test("no grant → no `ice` member (LV1's request, byte for byte)", async () => {
    const h = harness();
    const lease = await h.open();
    await h.set.liveStart("s1", lease.id, "v=0", "A");
    expect(h.starts()).toEqual([{ token: lease.token, offer: "v=0" }]);
  });

  test("a grant with < 60 s left is not handed to the sidecar", async () => {
    const h = harness();
    const lease = await h.open();
    await h.set.liveIce("s1", lease.id);
    h.clock.t += 541_000; // 600 s TTL - 541 s = 59 s left
    await h.set.liveStart("s1", lease.id, "v=0", "A");
    expect(h.starts()).toEqual([{ token: lease.token, offer: "v=0" }]);
  });

  test("a grant held for an ended lease is never reused for the next lease", async () => {
    const h = harness();
    const first = await h.open();
    await h.set.liveIce("s1", first.id);
    h.leases.stop("s1", first.id);
    const second = await h.open();
    await h.set.liveStart("s1", second.id, "v=0", "A");
    expect(h.starts()).toEqual([{ token: second.token, offer: "v=0" }]);
  });

  test("sidecarIceUrls keeps stun/turn UDP, drops turns, tcp and other schemes, ≤ 4", () => {
    expect(
      sidecarIceUrls([
        "turns:h:443?transport=tcp",
        "turn:h:3478?transport=tcp",
        "https://h",
        "stun:a",
        "stun:b",
        "turn:c",
        "stun:d",
        "stun:e",
      ]),
    ).toEqual(["stun:a", "stun:b", "turn:c", "stun:d"]);
  });
});
