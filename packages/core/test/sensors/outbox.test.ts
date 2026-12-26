/**
 * The phone outbox reducer (docs/feat/mobile-sensors-protocol.md §4, and the
 * failure modes F3/F4/F13/F-reinstall): pure, JSON-serialisable, no I/O, no
 * `Date.now()` — `now` is always a parameter (S5 persists the state verbatim).
 *
 * Every test names the mutation that breaks it (AGENTS §9).
 */
import { describe, expect, test } from "bun:test";
import type { SensorAck, SensorBatch } from "@tentacle/protocol";
import { SENSOR_BATCH_MAX_VALUES, SENSOR_PUSH_MAX_BYTES } from "@tentacle/protocol";
import {
  type AppendInput,
  type OutboxEntry,
  type OutboxState,
  ack,
  append,
  emptyOutbox,
  expire,
  nextPush,
  outboxKey,
  resync,
  sampleTimes,
  validateBatch,
} from "../../src/sensors/index.ts";

const HOUR = 3_600_000;

const input = (over: Partial<AppendInput> = {}): AppendInput => ({
  sensor: "polar:H10",
  channel: "hr",
  t0: 1_000,
  hz: 1,
  v: [72],
  ...over,
});

const ackOf = (over: Partial<SensorAck> = {}): SensorAck => ({
  sensor: "polar:H10",
  channel: "hr",
  seq: 0,
  ...over,
});

const size = (batch: SensorBatch) => JSON.stringify(batch).length;

describe("append assigns seqs", () => {
  test("monotonic per key, independent across keys", () => {
    // Mutation: one shared counter → the ecg seq becomes 2 instead of 0.
    let state = emptyOutbox();
    const first = append(state, input(), 0);
    state = first.state;
    const second = append(state, input(), 0);
    state = second.state;
    const ecg = append(state, input({ channel: "ecg" }), 0);
    expect([first.seqs[0], second.seqs[0]]).toEqual([0, 1]);
    expect(ecg.seqs).toEqual([0]);
    expect(append(ecg.state, input(), 0).seqs).toEqual([2]);
  });
});

describe("restart", () => {
  test("JSON round-trip keeps the numbering", () => {
    // Mutation: store `nextSeq` in a non-enumerable / class field → red.
    let state = emptyOutbox();
    for (let i = 0; i < 3; i++) state = append(state, input(), 0).state;
    const revived = JSON.parse(JSON.stringify(state)) as OutboxState;
    expect(append(revived, input(), 0).seqs).toEqual([3]);
    expect(revived.entries).toHaveLength(3);
  });
});

describe("ack", () => {
  test("trims seq ≤ hw for its OWN key only (F4)", () => {
    // Mutation: trim every key → the ecg entries vanish.
    let state = emptyOutbox();
    state = append(state, input(), 0).state;
    state = append(state, input(), 0).state;
    state = append(state, input({ channel: "ecg" }), 0).state;
    const next = ack(state, [ackOf({ seq: 0 })]);
    expect(next.entries.map((e) => [e.batch.channel, e.batch.seq])).toEqual([
      ["hr", 1],
      ["ecg", 0],
    ]);
  });

  test("is idempotent", () => {
    let state = emptyOutbox();
    state = append(state, input(), 0).state;
    state = append(state, input(), 0).state;
    const once = ack(state, [ackOf({ seq: 1 })]);
    const twice = ack(once, [ackOf({ seq: 1 })]);
    expect(twice.entries).toEqual([]);
    expect(twice).toEqual(once);
  });
});

describe("resync (state after a daemon restart, F13)", () => {
  test("resync([]) trims nothing and resends everything", () => {
    let state = emptyOutbox();
    state = append(state, input(), 0).state;
    state = append(state, input(), 0).state;
    const next = resync(state, []);
    expect(next.entries).toHaveLength(2);
    expect(nextPush(next).batches.map((b) => b.seq)).toEqual([0, 1]);
  });

  test("a daemon ahead of a reinstalled phone raises nextSeq (F-reinstall)", () => {
    // Mutation: drop the `max(nextSeq, hw + 1)` raise → the next append reuses
    // seq 0 and the daemon (hw 500) would dedup it away.
    const state = resync(emptyOutbox(), [ackOf({ seq: 500 })]);
    expect(append(state, input(), 0).seqs).toEqual([501]);
  });
});

describe("expire (F3 offline)", () => {
  test("by age: drops the oldest, sets gapBefore on the next batch, returns the span", () => {
    // Mutation: forget `pendingGap` → the following batch has no gapBefore.
    let state = emptyOutbox();
    state = append(state, input({ t0: 1_000 }), 0).state;
    state = append(state, input({ t0: 2_000 }), HOUR).state;
    const { state: aged, dropped } = expire(state, 25 * HOUR);
    expect(aged.entries.map((e) => e.batch.t0)).toEqual([2_000]);
    expect(dropped).toEqual([{ key: outboxKey("polar:H10", "hr"), fromT: 1_000, toT: 1_000 }]);
    const next = append(aged, input({ t0: 3_000 }), 25 * HOUR);
    expect(next.state.entries.at(-1)?.batch.gapBefore).toBe(true);
  });

  test("by bytes: drops oldest-first under the cap and reports the span", () => {
    let state = emptyOutbox();
    state = append(state, input({ t0: 1_000 }), 0).state;
    state = append(state, input({ t0: 2_000 }), 0).state;
    const cap = size((state.entries[1] as OutboxEntry).batch);
    const { state: capped, dropped } = expire(state, HOUR, { maxBytes: cap });
    expect(capped.entries.map((e) => e.batch.t0)).toEqual([2_000]);
    expect(dropped).toEqual([{ key: outboxKey("polar:H10", "hr"), fromT: 1_000, toT: 1_000 }]);
  });

  test("an empty append does not clear the pending gap marker", () => {
    // Mutation: clear `pendingGap` even when `split` added nothing → the gap
    // vanishes and the next real batch carries no `gapBefore` (F3).
    let state = append(emptyOutbox(), input({ t0: 1_000 }), 0).state;
    state = expire(state, 25 * HOUR).state;
    expect(state.pendingGap[outboxKey("polar:H10", "hr")]).toBe(true);
    const empty = append(state, input({ v: [] }), 25 * HOUR);
    expect(empty.seqs).toEqual([]);
    const next = append(empty.state, input({ t0: 2_000 }), 25 * HOUR);
    expect(next.state.entries.at(-1)?.batch.gapBefore).toBe(true);
  });

  test("an empty append that REPORTS a gap keeps it for the next batch (F-S4-15)", () => {
    // Mutation: store the marker only when it was already pending (the S1
    // code) → the reported gap is lost and the next batch has no gapBefore.
    const empty = append(emptyOutbox(), input({ v: [], gapBefore: true }), 0);
    expect(empty.seqs).toEqual([]);
    expect(empty.state.pendingGap[outboxKey("polar:H10", "hr")]).toBe(true);
    const next = append(empty.state, input({ t0: 2_000 }), 0);
    expect(next.state.entries.at(-1)?.batch.gapBefore).toBe(true);
    expect(next.state.pendingGap).toEqual({});
  });

  test("nothing to drop → same entries, no span", () => {
    let state = emptyOutbox();
    state = append(state, input(), 0).state;
    const { state: kept, dropped } = expire(state, HOUR);
    expect(kept.entries).toHaveLength(1);
    expect(dropped).toEqual([]);
  });
});

describe("nextPush", () => {
  test("oldest-first, respects the budget, never splits", () => {
    let state = emptyOutbox();
    state = append(state, input({ t0: 1_000 }), 0).state;
    state = append(state, input({ t0: 2_000 }), 0).state;
    state = append(state, input({ t0: 3_000 }), 0).state;
    const first = (state.entries[0] as OutboxEntry).batch;
    const push = nextPush(state, size(first) + 10);
    expect(push.batches.map((b) => b.t0)).toEqual([1_000]);
    expect(push.batches[0]).not.toHaveProperty("addedAt");
    expect(push.bytes).toBeLessThanOrEqual(size(first) + 10);
  });

  test("an oversized append is split so nextPush always progresses", () => {
    // Mutation: never split → one entry over the value cap and nextPush returns
    // a single batch carrying all 30 000 values.
    const values = Array.from({ length: 30_000 }, (_, i) => i);
    const { state, seqs } = append(emptyOutbox(), input({ v: values }), 0);
    expect(seqs.length).toBeGreaterThan(1);
    for (const entry of state.entries) {
      expect(entry.batch.v.length).toBeLessThanOrEqual(SENSOR_BATCH_MAX_VALUES);
      expect(size(entry.batch)).toBeLessThanOrEqual(SENSOR_PUSH_MAX_BYTES);
    }
    // Every sample is present exactly once, in order.
    expect(state.entries.flatMap((e) => e.batch.v)).toEqual(values);
    // Each chunk starts where its own samples start (hz = 1 → 1000 ms per sample).
    expect(state.entries.map((e) => e.batch.t0)).toEqual([
      1_000,
      1_000 + SENSOR_BATCH_MAX_VALUES * 1000,
      1_000 + 2 * SENSOR_BATCH_MAX_VALUES * 1000,
    ]);
    expect(nextPush(state).batches.length).toBeGreaterThan(0);
  });

  test("a split dt batch keeps every sample's absolute time", () => {
    // Mutation: rebase `t0` but keep the original offsets → a later chunk's
    // first sample is `dt[start]` too late (the offset is counted twice).
    const samples = SENSOR_BATCH_MAX_VALUES + 2;
    const dt = Array.from({ length: samples }, (_, i) => 10 * i);
    const v = Array.from({ length: samples }, () => 72);
    const t0 = 1_000_000;
    const { state, seqs } = append(
      emptyOutbox(),
      { sensor: "polar:H10", channel: "hr", t0, dt, v },
      0,
    );
    expect(seqs.length).toBeGreaterThan(1);
    for (const entry of state.entries) expect(validateBatch(entry.batch).ok).toBe(true);
    const times = state.entries.flatMap((entry) => sampleTimes(entry.batch));
    expect(times).toEqual(dt.map((d) => t0 + d));
  });
});
