/**
 * The pure `SensorStore` (docs/feat/mobile-sensors-daemon-store.md, T3–T6).
 * Deterministic: `recvAt` is injected and limits are small.
 */
import { describe, expect, test } from "bun:test";
import type { SensorReader } from "@tentacle/core";
import { SENSOR_PUSH_MAX_BYTES, type SensorBatch, type SensorPushParams } from "@tentacle/protocol";
import { createSensorTools } from "@tentacle/tools";
import { SensorStore } from "../src/sensor-store.ts";

const S = "polar:H10";
const batch = (over: Partial<SensorBatch> = {}): SensorBatch => ({
  sensor: S,
  channel: "hr",
  seq: 0,
  t0: 1_000,
  hz: 1,
  v: [60, 61, 62],
  ...over,
});
const push = (batches: SensorBatch[], sentAt = 1_000): SensorPushParams => ({
  sentAt,
  sources: [],
  batches,
});

describe("dedup and acks (T3)", () => {
  test("a resend of the same seqs is idempotent", () => {
    const store = new SensorStore();
    const p = push([batch({ seq: 0 }), batch({ seq: 1, t0: 4_000 })]);
    const first = store.push("d1", p, 2_000);
    const again = store.push("d1", p, 2_100);
    expect(again).toEqual(first);
    expect(first.acks).toEqual([{ sensor: S, channel: "hr", seq: 1 }]);
    expect(store.batches("d1", S, "hr")).toHaveLength(2);
  });

  test("seq ≤ hw is not stored; a gap then a late lower seq is deduped", () => {
    const store = new SensorStore();
    store.push("d1", push([batch({ seq: 5 })]), 2_000);
    store.push("d1", push([batch({ seq: 8, gapBefore: true })]), 2_000);
    const late = store.push("d1", push([batch({ seq: 6 })]), 2_000);
    expect(late.acks).toEqual([{ sensor: S, channel: "hr", seq: 8 }]);
    expect(store.batches("d1", S, "hr").map((b) => b.batch.seq)).toEqual([5, 8]);
    expect(store.batches("d1", S, "hr")[1]?.gapBefore).toBe(true);
  });

  test("state lists held keys; [] fresh and for an unknown device", () => {
    const store = new SensorStore();
    expect(store.state("d1")).toEqual({ acks: [] });
    store.push("d1", push([batch({ seq: 3 }), batch({ channel: "rr", seq: 7, v: [800] })]), 2_000);
    expect(store.state("d1").acks).toEqual([
      { sensor: S, channel: "hr", seq: 3 },
      { sensor: S, channel: "rr", seq: 7 },
    ]);
    expect(store.state("nobody")).toEqual({ acks: [] });
  });

  test("acks are per device", () => {
    const store = new SensorStore();
    store.push("A", push([batch({ seq: 9 })]), 2_000);
    const b = store.push("B", push([batch({ seq: 0 })]), 2_000);
    expect(b.acks).toEqual([{ sensor: S, channel: "hr", seq: 0 }]);
    expect(store.state("A").acks[0]?.seq).toBe(9);
  });

  test("an empty push acks nothing and still feeds the clock", () => {
    const store = new SensorStore();
    const info = { sensor: S, driver: "polar", name: "H10", channels: ["hr"] };
    const r = store.push("d1", { sentAt: 1_000, sources: [info], batches: [] }, 10_000);
    expect(r).toEqual({ acks: [], rejected: [] });
    expect(store.sources()[0]?.skewMs).toBe(9_000);
  });
});

describe("O5 / D2 (T4)", () => {
  test("an invalid batch is acked, rejected with the core reason, and advances hw", () => {
    const store = new SensorStore();
    const r = store.push("d1", push([batch({ seq: 4, dt: [0, 1, 2] })]), 2_000);
    expect(r.acks).toEqual([{ sensor: S, channel: "hr", seq: 4 }]);
    expect(r.rejected).toEqual([
      { sensor: S, channel: "hr", seq: 4, reason: "exactly one of hz or dt is required" },
    ]);
    expect(store.state("d1").acks[0]?.seq).toBe(4);
    expect(store.batches("d1", S, "hr")).toHaveLength(0);
    expect(store.sources()[0]?.channels[0]?.rejectedCount).toBe(1);
  });

  test("out-of-range values are stored unchanged and counted", () => {
    const store = new SensorStore();
    store.push("d1", push([batch({ v: [60, 400, 10] })]), 2_000);
    expect(store.batches("d1", S, "hr")[0]?.batch.v).toEqual([60, 400, 10]);
    expect(store.sources()[0]?.channels[0]?.droppedValues).toBe(2);
  });

  test("an unknown channel is stored", () => {
    const store = new SensorStore();
    const r = store.push("d1", push([batch({ channel: "spo2", v: [97] })]), 2_000);
    expect(r.rejected).toEqual([]);
    expect(store.batches("d1", S, "spo2")).toHaveLength(1);
  });
});

describe("byte budget (T5)", () => {
  const measure = (p: SensorPushParams) =>
    p.batches.reduce((a, b) => a + JSON.stringify(b).length, 0);
  // One unknown-channel batch, padded with `n` values; then grown by single values
  // until the summed wire size is exactly `target`.
  const sized = (target: number): SensorPushParams => {
    const batches: SensorBatch[] = [];
    let total = 0;
    for (let seq = 0; total < target; seq++) {
      const base = JSON.stringify(batch({ channel: "unk", seq, v: [] })).length;
      const n = Math.min(10_000, Math.max(1, Math.floor((target - total - base + 1) / 2)));
      const b = batch({ channel: "unk", seq, v: Array(n).fill(1) });
      batches.push(b);
      total += JSON.stringify(b).length;
    }
    return push(batches);
  };

  test("over the budget throws InvalidParams and mutates nothing", () => {
    const store = new SensorStore();
    store.push("d1", push([batch({ seq: 1 })]), 2_000);
    const before = JSON.stringify([store.state("d1"), store.sources()]);
    const p = sized(SENSOR_PUSH_MAX_BYTES + 1);
    expect(measure(p)).toBeGreaterThan(SENSOR_PUSH_MAX_BYTES);
    let code: number | undefined;
    try {
      store.push("d1", p, 9_999);
    } catch (error) {
      code = (error as { code?: number }).code;
    }
    expect(code).toBe(-32602);
    expect(JSON.stringify([store.state("d1"), store.sources()])).toBe(before);
  });

  test("exactly at the budget is accepted", () => {
    const store = new SensorStore();
    const p = sized(SENSOR_PUSH_MAX_BYTES);
    expect(measure(p)).toBeLessThanOrEqual(SENSOR_PUSH_MAX_BYTES);
    expect(() => store.push("d1", p, 2_000)).not.toThrow();
  });
});

describe("limits (T6)", () => {
  const small = (over = {}) => ({
    channels: { hr: { maxValues: 6, maxAgeMs: undefined } },
    other: { maxValues: 1_000, maxAgeMs: undefined },
    maxSensorsPerDevice: 2,
    maxKeysPerDevice: 3,
    maxValuesPerDevice: 1_000_000,
    ...over,
  });

  test("the per-key value cap evicts whole oldest batches and counts them", () => {
    const store = new SensorStore(small());
    store.push("d1", push([batch({ seq: 0 }), batch({ seq: 1 }), batch({ seq: 2 })]), 2_000);
    expect(store.batches("d1", S, "hr").map((b) => b.batch.seq)).toEqual([1, 2]);
    expect(store.sources()[0]?.channels[0]?.evictedByCap).toBe(3);
  });

  test("the age trim runs on phone time from the key's newest sample", () => {
    const store = new SensorStore(
      small({ channels: { hr: { maxValues: 1_000, maxAgeMs: 10_000 } } }),
    );
    const batches = [
      batch({ seq: 0, t0: 0 }),
      batch({ seq: 1, t0: 5_000 }),
      batch({ seq: 2, t0: 100_000 }),
    ];
    store.push("d1", push(batches), 2_000);
    expect(store.batches("d1", S, "hr").map((b) => b.batch.seq)).toEqual([2]);
    expect(store.sources()[0]?.channels[0]?.evictedByCap).toBe(0);
  });

  test("the device budget evicts the device-wide oldest batch across keys", () => {
    const store = new SensorStore(small({ maxValuesPerDevice: 6, channels: {} }));
    const rr = batch({ channel: "rr", seq: 0, v: [800, 801, 802] });
    store.push("d1", push([batch({ seq: 0 }), rr]), 2_000);
    store.push("d1", push([batch({ seq: 1, t0: 9_000 })]), 2_000);
    expect(store.batches("d1", S, "hr").map((b) => b.batch.seq)).toEqual([1]);
    expect(store.batches("d1", S, "rr")).toHaveLength(1);
    expect(store.totalValues("d1")).toBe(6);
  });

  test("sensor-cap and key-cap rejects are visible and keep no hw", () => {
    const store = new SensorStore(small());
    const r = store.push(
      "d1",
      push([
        batch({ seq: 0 }),
        batch({ sensor: "polar:B", seq: 0 }),
        batch({ sensor: "polar:C", seq: 5 }),
      ]),
      2_000,
    );
    expect(r.rejected.map((x) => x.sensor)).toEqual(["polar:C"]);
    expect(r.acks.map((a) => a.sensor)).toEqual([S, "polar:B", "polar:C"]);
    expect(store.state("d1").acks.map((a) => a.sensor)).toEqual([S, "polar:B"]);
    const more = [
      batch({ channel: "rr", seq: 0, v: [800] }),
      batch({ channel: "contact", seq: 0, v: [1] }),
    ];
    const k = store.push("d1", push(more), 2_000);
    expect(k.rejected.map((x) => x.channel)).toEqual(["contact"]);
  });

  test("property: random pushes never exceed the device budget", () => {
    const cap = 40;
    const store = new SensorStore(
      small({
        maxValuesPerDevice: cap,
        channels: {},
        maxKeysPerDevice: 32,
        maxSensorsPerDevice: 8,
      }),
    );
    let seed = 12345;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const seqs = new Map<string, number>();
    for (let i = 0; i < 200; i++) {
      const ch = ["a", "b", "c"][rnd(3)] ?? "a";
      const seq = (seqs.get(ch) ?? 0) + 1;
      seqs.set(ch, seq);
      store.push("d1", push([batch({ channel: ch, seq, v: Array(1 + rnd(15)).fill(1) })]), 2_000);
      expect(store.totalValues("d1")).toBeLessThanOrEqual(cap);
    }
  });

  test("forgetDevice drops keys, clock and sources", () => {
    const store = new SensorStore();
    store.push("d1", push([batch()]), 2_000);
    store.forgetDevice("d1");
    expect(store.state("d1")).toEqual({ acks: [] });
    expect(store.sources()).toEqual([]);
  });
});

describe("the read side the sensor tools take (S3 D3)", () => {
  test("hasSources follows a source entry, and a revoke empties it (F7)", () => {
    const store = new SensorStore();
    expect(store.hasSources()).toBe(false);
    const info = { sensor: S, driver: "polar", name: "H10", channels: ["hr"] };
    store.push("d1", { sentAt: 1_000, sources: [info], batches: [] }, 2_000);
    expect(store.hasSources()).toBe(true);
    store.forgetDevice("d1");
    expect(store.hasSources()).toBe(false);
  });

  test("offsetMs is undefined before any push, then daemon − phone (F14)", () => {
    const store = new SensorStore();
    expect(store.sources()[0]).toBeUndefined();
    store.push("d1", push([batch()], 1_000), 5_000);
    expect(store.sources()[0]?.offsetMs).toBe(4_000);
    expect(store.sources()[0]?.skewMs).toBe(4_000);
  });

  test("the store satisfies SensorReader: sources and batches are the same facts", () => {
    const store = new SensorStore();
    const reader: SensorReader = store;
    store.push("d1", push([batch()]), 2_000);
    expect(reader.hasSources()).toBe(true);
    expect(reader.sources()[0]?.channels[0]?.channel).toBe("hr");
    expect(reader.batches("d1", S, "hr")).toHaveLength(1);
  });

  // T2 on the REAL store: the tools window on PHONE time (`now − offset`, umbrella §4).
  test("sensor_read over a pushed store evaluates the window in phone time (F14)", async () => {
    const store = new SensorStore();
    const info = { sensor: S, driver: "polar", name: "H10", channels: ["hr"] };
    const hr = batch({ t0: 50_000, v: [60, 61, 62, 63, 64, 65, 66, 67, 68, 69] });
    // The phone's clock is 60 s behind the daemon's.
    store.push("device-1", { sentAt: 100_000, sources: [info], batches: [hr] }, 160_000);
    const tools = createSensorTools(store, () => 160_000);
    const read = tools.find((t) => t.name === "sensor_read");
    if (read === undefined) throw new Error("no sensor_read");
    expect(read.offered?.()).toBe(true);
    const result = await read.execute({ channel: "hr", minutes: 1 }, {} as never);
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("H10 (phone vice-1) · hr · last 1 min");
    expect(result.content).toContain("coverage 10 of 60 s");
    expect(result.content).toContain("avg 65 bpm · min 60 · max 69");
    const status = tools.find((t) => t.name === "sensor_status");
    if (status === undefined) throw new Error("no sensor_status");
    const text = (await status.execute({}, {} as never)).content;
    expect(text).toContain("phone clock off by 60 s");
    expect(text).toContain("hr · 41 s ago · 9 s held");
    store.forgetDevice("device-1");
    expect(read.offered?.()).toBe(false);
  });
});
