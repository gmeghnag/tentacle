/**
 * `validateBatch` / `sampleTimes` (docs/feat/mobile-sensors-protocol.md §4,
 * decision O4): the cross-field and physiological rules the WIRE deliberately
 * does not carry, so both ends call this one function.
 *
 * Mutations named per test (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import type { SensorBatch } from "@tentacle/protocol";
import { inBounds, sampleTimes, validateBatch } from "../../src/sensors/index.ts";

const batch = (over: Partial<SensorBatch> = {}): SensorBatch => ({
  sensor: "polar:H10",
  channel: "hr",
  seq: 0,
  t0: 1_000,
  hz: 1,
  v: [72],
  ...over,
});

describe("time mode", () => {
  test("exactly one of hz / dt is required", () => {
    // Mutation: accept both → the first case passes.
    expect(validateBatch(batch({ hz: 1, dt: [0] }))).toEqual({
      ok: false,
      reason: "exactly one of hz or dt is required",
    });
    const { hz: _hz, ...noTime } = batch();
    expect(validateBatch(noTime as SensorBatch)).toEqual({
      ok: false,
      reason: "exactly one of hz or dt is required",
    });
    expect(validateBatch(batch({ dt: [0], hz: undefined })).ok).toBe(true);
  });

  test("hz must be a positive finite number", () => {
    expect(validateBatch(batch({ hz: 0 })).ok).toBe(false);
    expect(validateBatch(batch({ hz: Number.POSITIVE_INFINITY })).ok).toBe(false);
  });
});

describe("shape", () => {
  test("an empty batch is refused (F-empty)", () => {
    // Mutation: accept `v: []` → red.
    expect(validateBatch(batch({ v: [] }))).toEqual({ ok: false, reason: "empty" });
  });

  test("v length must be a multiple of dim, and dt must cover every sample", () => {
    // Mutation: compare `dt.length` to `v.length` instead of `v.length / dim`.
    expect(validateBatch(batch({ dim: 3, v: [1, 2] }))).toEqual({
      ok: false,
      reason: "v length is not a multiple of dim",
    });
    expect(validateBatch(batch({ dim: 3, v: [1, 2, 3], hz: undefined, dt: [0, 4] }))).toEqual({
      ok: false,
      reason: "dt length does not match the sample count",
    });
    expect(validateBatch(batch({ dim: 3, v: [1, 2, 3], hz: undefined, dt: [0] })).ok).toBe(true);
  });

  test("a negative dt entry is refused", () => {
    expect(validateBatch(batch({ hz: undefined, dt: [-1] })).ok).toBe(false);
  });
});

describe("physiological bounds", () => {
  test("hr: 20 and 250 accepted at the edges, 19 and 251 dropped and counted", () => {
    // Mutation: `min`/`max` off by one → red.
    expect(validateBatch(batch({ v: [20, 250] }))).toEqual({ ok: true, dropped: 0 });
    expect(validateBatch(batch({ v: [19, 251] }))).toEqual({ ok: true, dropped: 2 });
    expect(validateBatch(batch({ v: [19, 72, 251] }))).toEqual({ ok: true, dropped: 2 });
  });

  test("every known channel has a bound", () => {
    expect(inBounds("rr", 199)).toBe(false);
    expect(inBounds("rr", 200)).toBe(true);
    expect(inBounds("rr", 3000)).toBe(true);
    expect(inBounds("rr", 3001)).toBe(false);
    expect(inBounds("ecg", -20_000)).toBe(true);
    expect(inBounds("ecg", 20_001)).toBe(false);
    expect(inBounds("acc", -16_000)).toBe(true);
    expect(inBounds("acc", -16_001)).toBe(false);
    expect(inBounds("contact", 1)).toBe(true);
    expect(inBounds("contact", 2)).toBe(false);
    expect(inBounds("battery", 0)).toBe(true);
    expect(inBounds("battery", 101)).toBe(false);
    expect(inBounds("battery", 50.5)).toBe(false);
  });

  test("an unknown channel is never bounded (F-unknown-channel)", () => {
    // Mutation: bounds-check with a default range → red.
    expect(validateBatch(batch({ channel: "spo2", v: [-999, 123_456] }))).toEqual({
      ok: true,
      dropped: 0,
    });
    expect(inBounds("spo2", -1e9)).toBe(true);
  });
});

describe("sampleTimes", () => {
  test("hz mode: t0 + i * 1000 / hz, one per sample", () => {
    expect(sampleTimes(batch({ t0: 1_000, hz: 2, v: [1, 2, 3] }))).toEqual([1_000, 1_500, 2_000]);
  });

  test("dt mode: t0 + dt[i], one per sample, dim-safe", () => {
    const acc = batch({ t0: 1_000, hz: undefined, dt: [0, 5], dim: 3, v: [1, 2, 3, 4, 5, 6] });
    expect(sampleTimes(acc)).toEqual([1_000, 1_005]);
  });
});
