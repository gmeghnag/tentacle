/**
 * The pure sensor uploader (docs/feat/mobile-sensors.md, Implementation — S5,
 * Design 4): injected `now`, no timers — every answer is an event the test
 * feeds back.
 *
 * Mutations, each applied once and seen red (Execution — S5):
 * - push before the resync answer → "no push before stateOk";
 * - skip persist-before-push → "persist before push";
 * - retry `MethodNotFound` on a timer → "MethodNotFound ⇒ unsupported";
 * - drop a locally invalid batch without a gap → "a locally invalid batch".
 */
import { describe, expect, test } from "bun:test";
import { type AppendInput, type OutboxState, append, emptyOutbox } from "@tentacle/core";
import type { SensorBatch, SensorInfo } from "@tentacle/protocol";
import {
  BUDGET_FLOOR_BYTES,
  type UploaderCommand,
  type UploaderEvent,
  type UploaderState,
  emptyUploader,
  stepUploader,
  viewOf,
} from "../src/sensor-uploader.ts";

const SENSOR = "hrs:00000000-0000-4000-8000-000000000001";
const SOURCE: SensorInfo = { sensor: SENSOR, driver: "hrs", name: "Strap", channels: ["hr"] };

const hr = (t0: number, over: Partial<AppendInput> = {}): AppendInput => ({
  sensor: SENSOR,
  channel: "hr",
  t0,
  dt: [0],
  v: [140],
  ...over,
});

/** A driver: feeds events at `now`, collects commands. */
class U {
  s: UploaderState;
  now = 1_000_000;
  log: UploaderCommand[] = [];
  /** Pushes issued since the last `land()`. */
  unread: Extract<UploaderCommand, { type: "push" }>[] = [];
  constructor(target: string | null = "computer-a") {
    this.s = emptyUploader(target);
  }
  step(event: UploaderEvent): UploaderCommand[] {
    const r = stepUploader(this.s, event, this.now);
    this.s = r.state;
    this.log.push(...r.commands);
    this.unread.push(...this.pushes(r.commands));
    return [...r.commands];
  }
  pushes(cmds: readonly UploaderCommand[]) {
    return cmds.filter((c): c is Extract<UploaderCommand, { type: "push" }> => c.type === "push");
  }
  has(cmds: readonly UploaderCommand[], type: UploaderCommand["type"]): boolean {
    return cmds.some((c) => c.type === type);
  }
  /** Loaded empty + durable, link up, resync answered with `acks`, first write landed. */
  ready(acks: { sensor: string; channel: string; seq: number }[] = []): void {
    this.step({ type: "loaded", outbox: emptyOutbox(), persistence: "durable" });
    this.step({ type: "linkUp" });
    this.step({ type: "stateOk", gen: this.s.gen, acks });
    this.step({ type: "persisted", ok: true });
  }
  /**
   * A tick, then the pending write answered (if any): the push the decision
   * made on either, if any.
   */
  land(): Extract<UploaderCommand, { type: "push" }> | undefined {
    this.step({ type: "tick" });
    if (this.s.persisting !== null) this.step({ type: "persisted", ok: true });
    const first = this.unread[0];
    this.unread = [];
    return first;
  }
  ok(push: Extract<UploaderCommand, { type: "push" }>, rejected = 0) {
    const last = new Map<string, number>();
    for (const b of push.params.batches) last.set(`${b.sensor}|${b.channel}`, b.seq);
    return this.step({
      type: "pushOk",
      gen: push.gen,
      result: {
        acks: [...last].map(([k, seq]) => {
          const [sensor = "", channel = ""] = k.split("|");
          return { sensor, channel, seq };
        }),
        rejected: Array.from({ length: rejected }, (_, i) => ({
          sensor: SENSOR,
          channel: "hr",
          seq: i,
          reason: "bounds",
        })),
      },
    });
  }
}

describe("order and persistence", () => {
  test("no push before stateOk: linkUp ⇒ resync, and the push waits for its answer", () => {
    const u = new U();
    u.step({ type: "loaded", outbox: emptyOutbox(), persistence: "durable" });
    u.step({ type: "appended", inputs: [hr(1_000)] });
    const up = u.step({ type: "linkUp" });
    expect(up.some((c) => c.type === "resync")).toBe(true);
    expect(u.pushes(up)).toEqual([]);
    // Even the write landing before the answer sends nothing.
    expect(u.pushes(u.step({ type: "persisted", ok: true }))).toEqual([]);
    expect(u.pushes(u.step({ type: "tick" }))).toEqual([]);
    const synced = u.step({ type: "stateOk", gen: u.s.gen, acks: [] });
    // The resync changed the state (target): written before anything is sent.
    expect(u.has(synced, "persist")).toBe(true);
    expect(u.pushes(synced)).toEqual([]);
    const push = u.land();
    expect(push?.params.batches.map((b) => b.seq)).toEqual([0]);
  });

  test("a failed resync sends no push: the resync is retried first", () => {
    const u = new U();
    u.step({ type: "loaded", outbox: emptyOutbox(), persistence: "durable" });
    u.step({ type: "appended", inputs: [hr(1_000)] });
    u.step({ type: "persisted", ok: true });
    u.step({ type: "linkUp" });
    u.step({ type: "stateErr", gen: u.s.gen, kind: "timeout" });
    u.now += 120_000;
    const later = [...u.step({ type: "tick" }), ...u.step({ type: "persisted", ok: true })];
    expect(u.pushes(later)).toEqual([]);
    expect(later.some((c) => c.type === "resync")).toBe(true);
  });

  test("persist before push: a failed write sends nothing and says not-saved", () => {
    const u = new U();
    u.ready();
    const due = [...u.step({ type: "appended", inputs: [hr(1_000)] }), ...u.step({ type: "tick" })];
    expect(u.has(due, "persist")).toBe(true);
    expect(u.pushes(due)).toEqual([]);
    const failed = u.step({ type: "persisted", ok: false });
    expect(u.pushes(failed)).toEqual([]);
    expect(failed.some((c) => c.type === "note" && c.note.kind === "not-saved")).toBe(true);
    expect(viewOf(u.s).notSaved).toBe(1);
    // The retry waits for its backoff, then writes again; only then the push.
    u.now += 1_999;
    expect(u.has(u.step({ type: "tick" }), "persist")).toBe(false);
    u.now += 1;
    expect(u.has(u.step({ type: "tick" }), "persist")).toBe(true);
    expect(u.pushes(u.step({ type: "persisted", ok: true }))[0]?.params.batches).toHaveLength(1);
  });

  test("one push in flight at a time", () => {
    const u = new U();
    u.ready();
    u.step({ type: "appended", inputs: [hr(1_000)] });
    const first = u.land();
    expect(first).toBeDefined();
    u.step({ type: "appended", inputs: [hr(2_000)] });
    u.now += 120_000;
    const cmds = [...u.step({ type: "tick" }), ...u.step({ type: "persisted", ok: true })];
    expect(u.pushes(cmds)).toEqual([]);
  });
});

describe("cadence", () => {
  const afterFirst = (foreground: boolean) => {
    const u = new U();
    u.ready();
    u.step({ type: "foreground", on: foreground });
    u.step({ type: "persisted", ok: true });
    u.step({ type: "appended", inputs: [hr(1_000)] });
    const first = u.land();
    if (first === undefined) throw new Error("no first push");
    u.ok(first);
    u.step({ type: "persisted", ok: true });
    u.step({ type: "appended", inputs: [hr(2_000)] });
    return u;
  };

  test("60 s in the background", () => {
    const u = afterFirst(false);
    u.now += 59_000;
    expect(u.land()).toBeUndefined();
    u.now += 1_000;
    expect(u.land()).toBeDefined();
  });

  test("10 s while active, or while fast", () => {
    const u = afterFirst(true);
    u.now += 9_000;
    expect(u.land()).toBeUndefined();
    u.now += 1_000;
    expect(u.land()).toBeDefined();

    const f = afterFirst(false);
    f.step({ type: "fast", on: true });
    f.now += 10_000;
    expect(f.land()).toBeDefined();
  });

  test("at once when 64 KiB are queued", () => {
    const u = afterFirst(false);
    const big = Array.from({ length: 7_800 }, (_, i) => i % 1000);
    u.step({
      type: "appended",
      inputs: [hr(3_000, { channel: "ecg", dt: undefined, hz: 130, v: big })],
    });
    u.step({
      type: "appended",
      inputs: [hr(70_000, { channel: "ecg", dt: undefined, hz: 130, v: big })],
    });
    expect(u.s.outbox.bytes).toBeLessThan(64 * 1024);
    expect(u.land()).toBeUndefined(); // under 64 KiB: still waits for the 60 s cadence
    u.step({
      type: "appended",
      inputs: [hr(140_000, { channel: "ecg", dt: undefined, hz: 130, v: big })],
    });
    expect(u.land()).toBeDefined();
  });

  test("a full push chains the next one at once (backlog drain)", () => {
    const u = new U();
    u.ready();
    u.step({
      type: "appended",
      inputs: Array.from({ length: 300 }, (_, i) => hr(1_000 + i * 1_000)),
    });
    const first = u.land();
    expect(first?.params.batches).toHaveLength(256);
    if (first === undefined) return;
    const after = u.ok(first);
    const next = u.pushes([...after, ...u.step({ type: "persisted", ok: true })])[0];
    expect(next?.params.batches).toHaveLength(44);
  });
});

describe("errors", () => {
  const withPush = () => {
    const u = new U();
    u.ready();
    u.step({ type: "appended", inputs: [hr(1_000)] });
    const push = u.land();
    if (push === undefined) throw new Error("no push");
    return { u, push };
  };

  test("link/timeout ⇒ backoff 2 s, 4 s, … and reset on success", () => {
    const { u, push } = withPush();
    u.step({ type: "pushErr", gen: push.gen, kind: "timeout" });
    u.now += 1_999;
    expect(u.pushes(u.step({ type: "tick" }))).toEqual([]);
    u.now += 1;
    const second = u.pushes(u.step({ type: "tick" }))[0];
    expect(second).toBeDefined();
    if (second === undefined) return;
    u.step({ type: "pushErr", gen: second.gen, kind: "timeout" });
    u.now += 3_999;
    expect(u.pushes(u.step({ type: "tick" }))).toEqual([]);
    u.now += 1;
    const third = u.pushes(u.step({ type: "tick" }))[0];
    expect(third).toBeDefined();
    if (third === undefined) return;
    u.ok(third);
    expect(u.s.backoffMs).toBe(2_000);
  });

  test("MethodNotFound ⇒ unsupported, no retry on a timer, one retry per linkUp", () => {
    const u = new U();
    u.step({ type: "loaded", outbox: emptyOutbox(), persistence: "durable" });
    u.step({ type: "appended", inputs: [hr(1_000)] });
    u.step({ type: "linkUp" });
    u.step({ type: "stateErr", gen: u.s.gen, kind: "method-not-found" });
    expect(viewOf(u.s).phase).toBe("unsupported");
    expect(viewOf(u.s).queued).toBe(1); // the outbox is kept
    u.now += 3_600_000;
    const later = u.step({ type: "tick" });
    expect(later.some((c) => c.type === "resync" || c.type === "push")).toBe(false);
    expect(u.has(u.step({ type: "linkUp" }), "resync")).toBe(true);
  });

  test("the link's stopped + revoked ⇒ revoked: no resync or push after, even on linkUp", () => {
    const u = new U();
    u.ready();
    u.step({ type: "appended", inputs: [hr(1_000)] });
    u.step({ type: "stopped", revoked: true });
    expect(viewOf(u.s).phase).toBe("revoked");
    u.now += 3_600_000;
    const cmds = [...u.step({ type: "tick" }), ...u.step({ type: "linkUp" })];
    expect(cmds.some((c) => c.type === "resync" || c.type === "push")).toBe(false);
    const other = new U();
    other.ready();
    other.step({ type: "stopped", revoked: false });
    expect(viewOf(other.s).phase).toBe("error");
  });

  test("a locally invalid batch is dropped, counted, and the key's next batch carries the gap", () => {
    const u = new U();
    let outbox: OutboxState = append(emptyOutbox(), hr(1_000), 0).state;
    outbox = append(outbox, hr(2_000), 0).state;
    outbox = append(outbox, hr(3_000), 0).state;
    // Corrupt the middle entry: both hz and dt (fails `validateBatch`).
    const entries = outbox.entries.map((e, i) =>
      i === 1 ? { ...e, batch: { ...e.batch, hz: 1 } as SensorBatch } : e,
    );
    outbox = { ...outbox, entries };
    u.step({ type: "loaded", outbox, persistence: "durable" });
    u.step({ type: "linkUp" });
    u.step({ type: "stateOk", gen: u.s.gen, acks: [] });
    const push = u.land();
    expect(push?.params.batches.map((b) => [b.seq, b.gapBefore ?? false])).toEqual([
      [0, false],
      [2, true],
    ]);
    expect(viewOf(u.s).refused).toBe(1);
  });

  test("a bad sources entry is left out; the batches still go", () => {
    const u = new U();
    u.ready();
    u.step({ type: "sources", sources: [SOURCE, { ...SOURCE, sensor: "NOT VALID" }] });
    u.step({ type: "appended", inputs: [hr(1_000)] });
    const push = u.land();
    expect(push?.params.sources).toEqual([SOURCE]);
    expect(push?.params.batches).toHaveLength(1);
  });

  test("a remote InvalidParams on ONE locally valid batch ⇒ error, entry kept, retried only after linkUp", () => {
    const { u, push } = withPush();
    u.step({ type: "pushErr", gen: push.gen, kind: "invalid-params" });
    expect(viewOf(u.s).phase).toBe("error");
    expect(viewOf(u.s).queued).toBe(1);
    u.now += 3_600_000;
    expect(u.pushes(u.step({ type: "tick" }))).toEqual([]);
    u.step({ type: "linkUp" });
    u.step({ type: "stateOk", gen: u.s.gen, acks: [] });
    expect(u.land()?.params.batches).toHaveLength(1);
  });

  test("an envelope refusal on EVERY push ⇒ halving, then error; the queue length is unchanged", () => {
    const u = new U();
    u.ready();
    u.step({ type: "appended", inputs: Array.from({ length: 10 }, (_, i) => hr(1_000 + i)) });
    let push = u.land();
    const sizes: number[] = [];
    while (push !== undefined) {
      sizes.push(push.params.batches.length);
      push = u.pushes(u.step({ type: "pushErr", gen: push.gen, kind: "invalid-params" }))[0];
    }
    expect(sizes).toEqual([10, 5, 2, 1]);
    expect(viewOf(u.s).phase).toBe("error");
    expect(viewOf(u.s).queued).toBe(10);
    expect(viewOf(u.s).refused).toBe(0);
  });

  const ecgBacklog = (u: U, n: number) => {
    const ecg = Array.from({ length: 7_800 }, (_, i) => (i % 2000) - 1000);
    u.step({
      type: "appended",
      inputs: Array.from({ length: n }, (_, i) =>
        hr(1_000 + i * 60_000, { channel: "ecg", dt: undefined, hz: 130, v: ecg }),
      ),
    });
  };

  test("a timeout on a push over 64 KiB halves the byte budget (and success grows it back)", () => {
    const u = new U();
    u.ready();
    ecgBacklog(u, 30);
    let push = u.land();
    const budgets: number[] = [];
    for (let i = 0; i < 5 && push !== undefined; i++) {
      u.step({ type: "pushErr", gen: push.gen, kind: "timeout" });
      budgets.push(u.s.budget);
      u.now += 120_000;
      push = u.land();
    }
    // 37 KB per ECG batch: at 64 KiB a push carries one batch (< 64 KiB), so it stops there.
    expect(budgets).toEqual([256 * 1024, 128 * 1024, 64 * 1024, 64 * 1024, 64 * 1024]);
    expect(push?.params.batches).toHaveLength(1);
    if (push !== undefined) u.ok(push);
    expect(u.s.budget).toBe(128 * 1024);
  });

  test("an ECG backlog at the 16 KiB floor: every push carries exactly one batch, and the queue drains", () => {
    const u = new U();
    u.ready();
    ecgBacklog(u, 12);
    u.s = { ...u.s, budget: BUDGET_FLOOR_BYTES, maxBatches: 256 };
    let push = u.land();
    let rounds = 0;
    while (push !== undefined && rounds++ < 50) {
      expect(push.params.batches).toHaveLength(1);
      u.ok(push);
      u.s = { ...u.s, budget: BUDGET_FLOOR_BYTES }; // pinned at the floor
      u.now += 60_000;
      push = u.land();
    }
    expect(viewOf(u.s).queued).toBe(0);
  });

  test("rejected batches are counted (and acked away)", () => {
    const { u, push } = withPush();
    u.ok(push, 1);
    expect(viewOf(u.s).rejected).toBe(1);
    expect(viewOf(u.s).queued).toBe(0);
  });

  test("a late answer after the target changed is ignored", () => {
    const { u, push } = withPush();
    u.step({ type: "target", id: "computer-b" });
    u.ok(push);
    expect(viewOf(u.s).queued).toBe(1);
    expect(viewOf(u.s).lastOkAt).toBeNull();
  });

  // Review — S5, finding 1: only the generation tells these apart, because the
  // new target's call of the SAME kind is in flight when the old answer lands.
  test("a late pushOk for the old target, while the new target's push is in flight, acks nothing", () => {
    const { u, push: toA } = withPush();
    u.step({ type: "target", id: "computer-b" });
    u.step({ type: "linkUp" });
    u.step({ type: "stateOk", gen: u.s.gen, acks: [] });
    u.now += 60_000;
    const toB = u.land();
    if (toB === undefined) throw new Error("no push to computer-b");
    expect(toB.gen).not.toBe(toA.gen);
    expect(u.s.inFlight?.kind).toBe("push");
    u.ok(toA);
    expect(viewOf(u.s).queued).toBe(1);
    expect(viewOf(u.s).lastOkAt).toBeNull();
    expect(u.s.inFlight?.kind).toBe("push");
  });

  test("a late stateOk for the old target, while the new target's resync is in flight, applies nothing", () => {
    const u = new U();
    u.step({ type: "loaded", outbox: emptyOutbox(), persistence: "durable" });
    u.step({ type: "appended", inputs: [hr(1_000), hr(2_000)] });
    u.step({ type: "linkUp" });
    const oldGen = u.s.gen;
    u.step({ type: "target", id: "computer-b" });
    u.step({ type: "linkUp" });
    expect(u.s.inFlight?.kind).toBe("state");
    // computer-a's answer: its high-water is above both entries.
    u.step({ type: "stateOk", gen: oldGen, acks: [{ sensor: SENSOR, channel: "hr", seq: 9 }] });
    expect(u.s.synced).toBe(false);
    expect(viewOf(u.s).queued).toBe(2);
    expect(u.s.outbox.target).toBeUndefined();
  });

  test("expire spans are reported before a write", () => {
    const u = new U();
    u.ready();
    u.step({ type: "linkDown" });
    u.step({ type: "appended", inputs: [hr(1_000)] });
    u.now += 25 * 3_600_000;
    const cmds = u.step({ type: "tick" });
    expect(cmds.some((c) => c.type === "note" && c.note.kind === "dropped")).toBe(true);
    expect(viewOf(u.s).dropped).toHaveLength(1);
    expect(viewOf(u.s).queued).toBe(0);
  });
});

// Review — S5 (second reviewer), findings 9, 10, 11.
describe("second review: stale writes, clock, background flush", () => {
  test("X → Y → X: a re-sequencing resync invalidates the last landed write (no push before a new one lands)", () => {
    const u = new U();
    const hwA = [{ sensor: SENSOR, channel: "hr", seq: 97 }];
    u.ready(hwA); // computer-a at hw 97, its write landed
    u.step({ type: "appended", inputs: [hr(1_000), hr(2_000), hr(2_500)] });
    u.step({ type: "tick" });
    expect(u.s.persisting).not.toBeNull();
    u.step({ type: "persisted", ok: true }); // a's write: seqs 98–100 under a
    expect(u.s.persisted?.target).toBe("computer-a");
    const toA = u.unread[0];
    if (toA !== undefined) u.step({ type: "pushErr", gen: toA.gen, kind: "link" });
    u.unread = [];
    // To b (re-sequenced above b's hw 50); b's write FAILS.
    u.step({ type: "target", id: "computer-b" });
    u.step({ type: "linkUp" });
    u.step({ type: "stateOk", gen: u.s.gen, acks: [{ sensor: SENSOR, channel: "hr", seq: 50 }] });
    u.step({ type: "appended", inputs: [hr(3_000)] });
    u.step({ type: "tick" });
    if (u.s.persisting !== null) u.step({ type: "persisted", ok: false });
    // Back to a: re-sequenced again from 0 — the disk still holds a's OLD write.
    u.step({ type: "target", id: "computer-a" });
    u.step({ type: "linkUp" });
    u.unread = [];
    u.step({ type: "stateOk", gen: u.s.gen, acks: hwA });
    u.now += 60_000;
    u.step({ type: "tick" });
    // 98–100 again, but the 3rd is now b's sample: nothing may go out until a
    // write naming THIS sequence lands (the old a write covers seq < 101).
    expect(u.unread).toEqual([]);
    expect(u.s.persisting).not.toBeNull();
    u.step({ type: "persisted", ok: true });
    expect(u.unread[0]?.params.batches.map((b) => b.seq)).toEqual([98, 99, 100, 101]);
  });

  test("a write in flight across a re-sequencing does not count for the new sequence", () => {
    const u = new U();
    u.ready();
    u.step({ type: "appended", inputs: [hr(1_000)] });
    u.step({ type: "tick" });
    expect(u.s.persisting).not.toBeNull(); // a's write in flight
    const toA = u.unread[0];
    if (toA !== undefined) u.step({ type: "pushErr", gen: toA.gen, kind: "link" });
    u.step({ type: "target", id: "computer-b" });
    u.step({ type: "linkUp" });
    u.step({ type: "stateOk", gen: u.s.gen, acks: [] });
    u.step({ type: "target", id: "computer-a" });
    u.step({ type: "linkUp" });
    u.step({ type: "stateOk", gen: u.s.gen, acks: [] });
    u.unread = [];
    u.step({ type: "persisted", ok: true }); // the OLD write lands now
    expect(u.unread).toEqual([]);
  });

  test("a phone clock set back an hour does not stop pushes for an hour", () => {
    const u = new U();
    u.ready();
    u.step({ type: "foreground", on: false });
    u.step({ type: "appended", inputs: [hr(1_000)] });
    const first = u.land();
    if (first === undefined) throw new Error("no first push");
    u.ok(first);
    u.step({ type: "persisted", ok: true });
    u.now -= 3_600_000; // the clock goes back
    u.step({ type: "appended", inputs: [hr(2_000)] });
    u.now += 60_000;
    expect(u.land()).toBeDefined();
  });

  test("samples that arrive while the background write is in flight are written when it lands", () => {
    const u = new U();
    u.ready();
    u.step({ type: "appended", inputs: [hr(500)] });
    const first = u.land();
    if (first === undefined) throw new Error("no first push");
    u.ok(first); // a push just went: the next is a whole interval away
    u.step({ type: "tick" });
    if (u.s.persisting !== null) u.step({ type: "persisted", ok: true });
    u.now += 1_000;
    u.step({ type: "appended", inputs: [hr(1_000)] });
    u.step({ type: "foreground", on: false });
    u.step({ type: "tick" });
    expect(u.s.persisting).not.toBeNull(); // the background transition's write
    u.step({ type: "appended", inputs: [hr(2_000)] }); // arrives meanwhile
    const cmds = u.step({ type: "persisted", ok: true });
    expect(u.has(cmds, "persist")).toBe(true); // at once, not 30 s later
  });
});

describe("persistence modes (rev 1, finding 3)", () => {
  test("memory: pushes without a write; a 'kill' + reload re-sequences above the daemon's hw", () => {
    const u = new U();
    u.step({ type: "loaded", outbox: emptyOutbox(), persistence: "memory" });
    u.step({ type: "appended", inputs: [hr(1_000), hr(2_000)] });
    u.step({ type: "linkUp" });
    const synced = u.step({ type: "stateOk", gen: u.s.gen, acks: [] });
    expect(u.has(synced, "persist")).toBe(false);
    const push = u.pushes(synced)[0];
    expect(push?.params.batches.map((b) => b.seq)).toEqual([0, 1]);
    // Killed before the answer. The next launch finds the same refused file:
    // an empty state with no target.
    const k = new U();
    k.step({ type: "loaded", outbox: emptyOutbox(), persistence: "memory" });
    k.step({ type: "appended", inputs: [hr(3_000)] });
    k.step({ type: "linkUp" });
    const again = k.pushes(
      k.step({ type: "stateOk", gen: k.s.gen, acks: [{ sensor: SENSOR, channel: "hr", seq: 1 }] }),
    )[0];
    expect(again?.params.batches.map((b) => [b.t0, b.seq])).toEqual([[3_000, 2]]);
  });

  test("loading: no push, no write; after `loaded`, the pre-load entries follow the file's, with their gaps", () => {
    const u = new U();
    const pre = [
      ...u.step({ type: "appended", inputs: [hr(5_000, { gapBefore: true }), hr(6_000)] }),
      ...u.step({ type: "linkUp" }),
      ...u.step({ type: "tick" }),
    ];
    expect(pre.some((c) => c.type === "push" || c.type === "persist" || c.type === "resync")).toBe(
      false,
    );
    expect(viewOf(u.s).phase).toBe("loading");
    expect(viewOf(u.s).queued).toBe(2);
    let file: OutboxState = append(emptyOutbox(), hr(1_000), 0).state;
    file = append(file, hr(2_000), 0).state;
    u.step({ type: "loaded", outbox: file, persistence: "durable" });
    expect(
      u.s.outbox.entries.map((e) => [e.batch.t0, e.batch.seq, e.batch.gapBefore ?? false]),
    ).toEqual([
      [1_000, 0, false],
      [2_000, 1, false],
      [5_000, 2, true],
      [6_000, 3, false],
    ]);
  });
});
