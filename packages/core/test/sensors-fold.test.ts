/**
 * The pure sensor folds (docs/feat/mobile-sensors-tools.md T1/T3): injected
 * windows, phone time, no clock and no store. Mutation targets are named in
 * `docs/feat/mobile-sensors-tools.md`.
 */
import { describe, expect, test } from "bun:test";
import type { SensorBatch } from "@tentacle/protocol";
import {
  HRV_MIN_BEATS,
  contactAt,
  coverageOf,
  genericSummary,
  hrSummary,
  hrvSummary,
  movementSummary,
  windowSamples,
} from "../src/sensors/index.ts";

const stored = (
  values: readonly number[],
  over: Partial<SensorBatch> = {},
): { batch: SensorBatch; endAt: number; gapBefore: boolean } => {
  const batch: SensorBatch = {
    sensor: "polar:H10",
    channel: "hr",
    seq: 0,
    t0: 1_000,
    hz: 1,
    v: [...values],
    ...over,
  };
  const dim = batch.dim ?? 1;
  const samples = Math.floor(batch.v.length / dim);
  const hz = batch.hz ?? 1;
  return { batch, endAt: batch.t0 + ((samples - 1) * 1000) / hz, gapBefore: false };
};

describe("windowSamples (T1/F12)", () => {
  test("keeps the window in phone time and counts out-of-range values it dropped", () => {
    const b = stored([60, 61, 300, 62], { t0: 1_000 });
    const w = windowSamples([b], "hr", 1_000, 4_000);
    expect(w.samples).toEqual([
      { t: 1_000, v: 60 },
      { t: 2_000, v: 61 },
      { t: 4_000, v: 62 },
    ]);
    expect(w.dropped).toBe(1);
    expect(windowSamples([b], "hr", 2_000, 3_000).samples).toEqual([{ t: 2_000, v: 61 }]);
  });

  test("a multi-axis batch contributes the vector magnitude", () => {
    const b = stored([0, 0, 1_000], { channel: "acc", dim: 3, t0: 0 });
    expect(windowSamples([b], "acc", 0, 10).samples).toEqual([{ t: 0, v: 1_000 }]);
  });

  test("an unknown channel is never bounded (F17)", () => {
    const b = stored([0, 500], { channel: "spo2", t0: 0 });
    expect(windowSamples([b], "spo2", 0, 2_000).dropped).toBe(0);
    expect(windowSamples([b], "spo2", 0, 2_000).samples).toHaveLength(2);
  });
});

test("contactAt is the last value at or before t, undefined before the first", () => {
  const c = [
    { t: 1_000, v: 1 },
    { t: 2_000, v: 0 },
    { t: 3_000, v: 1 },
  ];
  expect(contactAt(c, 999)).toBeUndefined();
  expect(contactAt(c, 1_500)).toBe(1);
  expect(contactAt(c, 2_500)).toBe(0);
  expect(contactAt(c, 9_000)).toBe(1);
});

describe("hrSummary (T1/F13/F14)", () => {
  const hr = [
    { t: 1_000, v: 120 },
    { t: 2_000, v: 130 },
    { t: 3_000, v: 140 },
    { t: 4_000, v: 150 },
  ];
  const contact = [
    { t: 1_000, v: 1 },
    { t: 2_000, v: 1 },
    { t: 3_000, v: 0 },
    { t: 4_000, v: 1 },
  ];

  test("the aggregates exclude HR that arrived with contact = 0, and count it", () => {
    const s = hrSummary(hr, contact, 0, 5_000);
    expect(s.samples).toBe(4);
    expect(s.noContactSamples).toBe(1);
    expect(s.minBpm).toBe(120);
    expect(s.maxBpm).toBe(150);
    expect(s.avgBpm).toBeCloseTo((120 + 130 + 150) / 3);
    expect(s.coverage.coveredS).toBe(3);
    expect(s.coverage.noContactS).toBe(1);
    expect(s.coverage.windowS).toBe(5);
  });

  test("zones come from the 5-zone split of maxHr, and are absent without it", () => {
    const s = hrSummary(hr, contact, 0, 5_000, 200);
    // 120 = 60 % → z2, 130 = 65 % → z2, 150 = 75 % → z3.
    expect(s.zones).toEqual([0, 2, 1, 0, 0]);
    expect(hrSummary(hr, contact, 0, 5_000).zones).toBeUndefined();
  });

  test("a hole over 5 s is a gap, a shorter one is not; a phone-flagged gap is one anywhere", () => {
    const spaced = [
      { t: 1_000, v: 60 },
      { t: 5_000, v: 60 },
    ];
    expect(coverageOf(spaced, 0, 6_000).gaps).toEqual([]);
    const holed = [
      { t: 1_000, v: 60 },
      { t: 8_000, v: 60 },
    ];
    expect(coverageOf(holed, 0, 9_000).gaps).toEqual([{ fromMs: 2_000, toMs: 8_000 }]);
    // A leading hole over 5 s starts AT the window's start, not a second before the sample.
    expect(coverageOf([{ t: 7_000, v: 60 }], 0, 8_000).gaps).toEqual([{ fromMs: 0, toMs: 7_000 }]);
    // gapBefore on the first sample: a gap from the window start even under 5 s.
    expect(coverageOf([{ t: 4_000, v: 60 }], 0, 5_000, [4_000]).gaps).toEqual([
      { fromMs: 0, toMs: 4_000 },
    ]);
    // gapBefore mid-window (a 3 s hole, under the 5 s rule): still listed.
    expect(coverageOf(spaced, 0, 6_000, [5_000]).gaps).toEqual([{ fromMs: 2_000, toMs: 5_000 }]);
    // A flag between adjacent seconds has no hole to show.
    const adjacent = [
      { t: 1_000, v: 60 },
      { t: 2_000, v: 60 },
    ];
    expect(coverageOf(adjacent, 1_000, 3_000, [2_000]).gaps).toEqual([]);
  });

  test("windowSamples flags a gapBefore batch only when its FIRST sample is in the window", () => {
    const flagged = { ...stored([60, 61, 62], { t0: 10_000 }), gapBefore: true };
    expect(windowSamples([flagged], "hr", 0, 20_000).gapAt).toEqual([10_000]);
    expect(windowSamples([flagged], "hr", 11_000, 20_000).gapAt).toEqual([]);
  });

  test("an empty window is explicit, never NaN (F16)", () => {
    const s = hrSummary([], [], 0, 60_000);
    expect(s.avgBpm).toBeUndefined();
    expect(s.coverage).toEqual({ coveredS: 0, windowS: 60, noContactS: 0, gaps: [] });
  });
});

describe("hrvSummary (T1/F16)", () => {
  test("RMSSD and SDNN over the successive differences of accepted beats", () => {
    const rr = Array.from({ length: HRV_MIN_BEATS }, () => ({ t: 0, v: 800 }));
    const s = hrvSummary(rr, 0, 1_000);
    expect(s?.beats).toBe(10);
    expect(s?.rmssdMs).toBe(0);
    expect(s?.sdnnMs).toBe(0);
    const two = [
      { t: 0, v: 800 },
      { t: 800, v: 900 },
    ];
    expect(hrvSummary(two, 0, 10_000)).toBeUndefined();
  });

  test("a beat over 20 % from the previous accepted one is an artefact", () => {
    const rr = [
      ...Array.from({ length: HRV_MIN_BEATS }, () => ({ t: 0, v: 800 })),
      { t: 0, v: 1_000 },
    ];
    const s = hrvSummary(rr, 0, 1_000);
    expect(s?.beats).toBe(HRV_MIN_BEATS);
    expect(s?.artefactPct).toBeCloseTo(100 / 11);
  });

  test("a premature FIRST beat does not poison the whole window (fix round 1)", () => {
    const rr = [{ t: 0, v: 600 }, ...Array.from({ length: 60 }, () => ({ t: 0, v: 1_000 }))];
    const s = hrvSummary(rr, 0, 60_000);
    // The lone first beat is the artefact: the rest agrees on a new level.
    expect(s?.beats).toBe(60);
    expect(s?.rmssdMs).toBe(0);
  });

  test("a real step change over 20 % re-anchors instead of locking out the rest", () => {
    const rr = [
      ...Array.from({ length: 20 }, () => ({ t: 0, v: 800 })),
      ...Array.from({ length: 20 }, () => ({ t: 0, v: 1_000 })),
    ];
    const s = hrvSummary(rr, 0, 40_000);
    expect(s?.beats).toBe(40);
  });

  test("one ectopic beat in the middle is one artefact, not a lockout", () => {
    const rr = [
      ...Array.from({ length: 10 }, () => ({ t: 0, v: 800 })),
      { t: 0, v: 1_000 },
      ...Array.from({ length: 10 }, () => ({ t: 0, v: 800 })),
    ];
    const s = hrvSummary(rr, 0, 21_000);
    expect(s?.beats).toBe(20);
    expect(s?.artefactPct).toBeCloseTo((1 / 21) * 100);
  });

  test("fewer than 10 accepted beats says so instead of inventing a metric", () => {
    const rr = Array.from({ length: HRV_MIN_BEATS - 1 }, () => ({ t: 0, v: 800 }));
    expect(hrvSummary(rr, 0, 1_000)).toBeUndefined();
  });
});

describe("movementSummary and genericSummary (T1/F17)", () => {
  test("movement is mean |a − 1 g| in mG, with coverage", () => {
    const acc = [
      { t: 0, v: 1_000 },
      { t: 1_000, v: 1_200 },
      { t: 2_000, v: 900 },
    ];
    const s = movementSummary(acc, 0, 3_000);
    expect(s.meanDeviationMg).toBeCloseTo((0 + 200 + 100) / 3);
    expect(s.coverage.coveredS).toBe(3);
  });

  test("an unknown channel folds to n/min/max/avg/last; empty is undefined", () => {
    expect(genericSummary([])).toBeUndefined();
    expect(
      genericSummary([
        { t: 0, v: 97 },
        { t: 1, v: 99 },
        { t: 2, v: 98 },
      ]),
    ).toEqual({ n: 3, min: 97, max: 99, avg: 98, last: 98 });
  });
});
