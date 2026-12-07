/**
 * The clock-offset estimator (docs/feat/mobile-sensors-protocol.md §4, umbrella
 * §4 "Clock"): NTP-lite, min-of-a-ring. Reported, never applied to samples —
 * sequence numbers, not time, drive dedup (F7/F-skew).
 *
 * Mutations named per test (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import {
  CLOCK_RING_SIZE,
  type ClockState,
  SKEW_REPORT_MS,
  emptyClock,
  isSkewed,
  observe,
  offsetMs,
  skewMs,
  toPhoneTime,
} from "../../src/sensors/index.ts";

/** Feed `n` observations whose offset is exactly `offset` (daemonTime - phoneTime). */
function steady(state: ClockState, offset: number, n: number): ClockState {
  let next = state;
  for (let i = 0; i < n; i++) next = observe(next, { sentAt: 1_000, recvAt: 1_000 + offset });
  return next;
}

describe("empty estimator", () => {
  test("offset 0, skew unknown (NOT 0-as-truth), phone time = daemon time", () => {
    // Mutation: `skewMs` returning 0 → the `undefined` assertion fails.
    const empty = emptyClock();
    expect(offsetMs(empty)).toBe(0);
    expect(skewMs(empty)).toBeUndefined();
    expect(isSkewed(empty)).toBe(false);
    expect(toPhoneTime(empty, 5_000)).toBe(5_000);
  });
});

describe("the offset is the MIN of the ring", () => {
  test("jitter: a slower round trip never moves it", () => {
    // Mutation: average or last-wins → the offset becomes 20 / 30.
    let state = emptyClock();
    for (const offset of [30, 10, 20, 25]) {
      state = observe(state, { sentAt: 1_000, recvAt: 1_000 + offset });
    }
    expect(offsetMs(state)).toBe(10);
    expect(toPhoneTime(state, 1_000)).toBe(990);
  });
});

describe("a forward phone-clock jump shows at once", () => {
  test("min drops on the very next push", () => {
    // Mutation: keep the old min (e.g. a median) → red.
    let state = steady(emptyClock(), 10, 5);
    state = observe(state, { sentAt: 6_000, recvAt: 5_010 });
    expect(offsetMs(state)).toBe(-990);
    expect(toPhoneTime(state, 6_000)).toBe(6_990);
  });
});

describe("a backward jump ages out after exactly N pushes", () => {
  test("it never wins the min, and leaves the ring on the Nth push after it", () => {
    // Mutation: unbounded ring (or `slice(0, N)`) → it never leaves.
    let state = steady(emptyClock(), 10, CLOCK_RING_SIZE);
    state = observe(state, { sentAt: 1_000, recvAt: 7_000 }); // offset 6000
    expect(state.offsets).toContain(6_000);
    expect(offsetMs(state)).toBe(10);
    for (let i = 0; i < CLOCK_RING_SIZE - 1; i++) state = steady(state, 10, 1);
    expect(state.offsets).toContain(6_000);
    state = steady(state, 10, 1);
    expect(state.offsets).not.toContain(6_000);
    expect(state.offsets).toHaveLength(CLOCK_RING_SIZE);
    expect(offsetMs(state)).toBe(10);
  });
});

describe("skew reporting", () => {
  test("|offset| > 2 s is reported; exactly 2 s is not", () => {
    expect(skewMs(steady(emptyClock(), -SKEW_REPORT_MS, 1))).toBe(SKEW_REPORT_MS);
    expect(isSkewed(steady(emptyClock(), -SKEW_REPORT_MS, 1))).toBe(false);
    expect(isSkewed(steady(emptyClock(), -(SKEW_REPORT_MS + 1), 1))).toBe(true);
    expect(isSkewed(steady(emptyClock(), SKEW_REPORT_MS + 1, 1))).toBe(true);
  });
});
