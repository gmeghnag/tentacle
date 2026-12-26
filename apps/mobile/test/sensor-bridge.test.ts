/**
 * The pure sensor bridge (docs/feat/mobile-sensors.md, Implementation — S4,
 * Design 5), driven by the fake driver: native port events → `@tentacle/core`
 * registry events, outbox `AppendInput`s and a written status key.
 *
 * Mutations, each applied once and seen red (Execution — S4):
 * - drop the `gapBefore` propagation → "a gap whose values are all out of bounds";
 * - skip the paired check for a batch after `forget` → "a batch after forget";
 * - stop counting out-of-bounds values → "an out-of-bounds HR is dropped and counted";
 * - filter `v` without `dt` → "v and dt stay aligned";
 * - route `restored: true` through a scan → "restored with a paired id".
 *
 * Round 2 (Review — S4, findings 1–2), each also seen red on the round-1 code:
 * - apply pre-seed batches at once (no hold) → "batches before the first snapshot";
 * - seed from the old guess, ignoring the snapshot's `link` → "the snapshot's link";
 * - replay every held event, ignoring `seq` → "held events already in the snapshot".
 */
import { describe, expect, test } from "bun:test";
import { type AppendInput, append, emptyOutbox, entryOf, validateBatch } from "@tentacle/core";
import type { SensorBatch } from "@tentacle/protocol";
import {
  BRIDGE_HOLD_MAX,
  type BridgeState,
  type BridgeStep,
  type SensorStatusKey,
  emptyBridge,
  statusOf,
  stepBridge,
} from "../src/sensor-bridge.ts";
import type { NativeSensorInfo, SensorPortEvent, SensorSnapshot } from "../src/sensor-native.ts";
import {
  FakeSensorPort,
  SNAPSHOT,
  STRAP,
  batch,
  batches,
  info,
  link,
  state,
} from "./fake-sensor-port.ts";

/** Wire the fake to the bridge; collect every step's output. */
function drive(script: readonly SensorPortEvent[], start: BridgeState = emptyBridge()) {
  const port = new FakeSensorPort(script);
  let current = start;
  const steps: BridgeStep[] = [];
  port.addListener((event) => {
    const step = stepBridge(current, event, 50_000);
    current = step.state;
    steps.push(step);
  });
  port.run();
  return {
    port,
    state: () => current,
    appends: () => steps.flatMap((s) => s.appends),
    commands: () => steps.flatMap((s) => s.commands),
  };
}

const asBatch = (input: AppendInput): SensorBatch => ({ ...input, seq: 0 });

/** A strap already paired and streaming (JS always seeds from `state()` first). */
const PAIRED: readonly SensorPortEvent[] = [state(), link("pairing", 1_000), info()];

describe("pairing and streaming", () => {
  test("scan → pair → info → the registry streams the info's channels", () => {
    const run = drive([
      { type: "discovered", peripheralId: "P1", name: "Strap", rssi: -60, services: ["180D"] },
      ...PAIRED,
    ]);
    expect(run.state().found.P1).toEqual({ name: "Strap", rssi: -60 });
    const entry = entryOf(run.state().registry, STRAP);
    expect(entry.status).toBe("paired");
    if (entry.status !== "paired") return;
    expect(entry.info).toEqual({
      sensor: STRAP,
      driver: "hrs",
      name: "Strap",
      channels: ["hr", "rr"],
    });
    expect(entry.link).toEqual({ kind: "streaming", channels: ["hr", "rr"] });
  });

  test("a pair failure leaves the sensor unpaired with its reason", () => {
    const run = drive([
      state(),
      link("pairing", 1_000),
      link("pairFailed", 2_000, { reason: "connect-failed" }),
    ]);
    expect(entryOf(run.state().registry, STRAP)).toEqual({
      status: "unpaired",
      lastError: "connect-failed",
    });
  });

  test("batches become AppendInputs that pass validateBatch", () => {
    const run = drive([
      ...PAIRED,
      batches([batch(), batch({ channel: "rr", dt: [0, 0, 0], v: [420, 424, 430] })]),
    ]);
    expect(run.appends()).toEqual([
      { sensor: STRAP, channel: "hr", t0: 10_000, dt: [0, 1_000, 2_000], v: [140, 142, 145] },
      { sensor: STRAP, channel: "rr", t0: 10_000, dt: [0, 0, 0], v: [420, 424, 430] },
    ]);
    for (const input of run.appends())
      expect(validateBatch(asBatch(input))).toEqual({ ok: true, dropped: 0 });
  });

  test("several RR values of one notification share one dt, in order", () => {
    const run = drive([
      ...PAIRED,
      batches([batch({ channel: "rr", dt: [0, 0, 0, 1_000], v: [380, 384, 390, 400] })]),
    ]);
    expect(run.appends()[0]?.dt).toEqual([0, 0, 0, 1_000]);
    expect(run.appends()[0]?.v).toEqual([380, 384, 390, 400]);
  });

  test("an unknown channel is kept, never rejected for being unknown", () => {
    const run = drive([...PAIRED, batches([batch({ channel: "spo2", dt: [0], v: [97] })])]);
    expect(run.appends()).toEqual([
      { sensor: STRAP, channel: "spo2", t0: 10_000, dt: [0], v: [97] },
    ]);
  });

  test("native ring drops and malformed notifications are counted", () => {
    const run = drive([...PAIRED, batches([batch()], { dropped: 3, malformed: 2 })]);
    expect(run.state().counts.nativeDropped).toBe(3);
    expect(run.state().counts.malformed).toBe(2);
  });
});

describe("bounds (never fixed, always counted)", () => {
  test("an out-of-bounds HR is dropped and counted", () => {
    const run = drive([...PAIRED, batches([batch({ v: [140, 400, 145] })])]);
    expect(run.appends()[0]?.v).toEqual([140, 145]);
    expect(run.state().counts.outOfBounds).toBe(1);
  });

  test("v and dt stay aligned: dropping the 2nd of 3 values drops the 2nd dt", () => {
    const run = drive([...PAIRED, batches([batch({ dt: [0, 1_000, 2_000], v: [140, 9, 145] })])]);
    expect(run.appends()).toEqual([
      { sensor: STRAP, channel: "hr", t0: 10_000, dt: [0, 2_000], v: [140, 145] },
    ]);
    const first = run.appends()[0];
    if (first !== undefined) expect(validateBatch(asBatch(first)).ok).toBe(true);
  });

  test("a gap whose values are all out of bounds still reaches the next batch (F-S4-15)", () => {
    const run = drive([
      ...PAIRED,
      batches([batch({ v: [5, 6, 7], gapBefore: true })]),
      batches([batch({ t0: 20_000 })]),
    ]);
    // Nothing queued now, but the marker travels …
    expect(run.appends()[0]).toEqual({
      sensor: STRAP,
      channel: "hr",
      t0: 10_000,
      dt: [],
      v: [],
      gapBefore: true,
    });
    // … and the outbox puts it on the next non-empty batch.
    let outbox = emptyOutbox();
    for (const input of run.appends()) outbox = append(outbox, input, 0).state;
    expect(outbox.entries.map((e) => [e.batch.t0, e.batch.gapBefore])).toEqual([[20_000, true]]);
  });

  test("a native gap on a normal batch is kept", () => {
    const run = drive([...PAIRED, batches([batch({ gapBefore: true })])]);
    expect(run.appends()[0]?.gapBefore).toBe(true);
  });
});

describe("link lifecycle", () => {
  test("disconnect ⇒ registry disconnected; the next batch's gap is passed through", () => {
    const run = drive([
      ...PAIRED,
      link("disconnected", 30_000, { reason: "cb-6" }),
      link("connecting", 30_100),
      link("connected", 31_900),
      link("channel", 32_000, { channel: "hr" }),
      batches([batch({ t0: 32_000, gapBefore: true })]),
    ]);
    const entry = entryOf(run.state().registry, STRAP);
    expect(entry.status === "paired" ? entry.link : undefined).toEqual({
      kind: "streaming",
      channels: ["hr"],
    });
    expect(run.appends()[0]?.gapBefore).toBe(true);
  });

  test("a disconnect alone leaves the reason and the time", () => {
    const run = drive([...PAIRED, link("disconnected", 30_000, { reason: "bluetooth-off" })]);
    const entry = entryOf(run.state().registry, STRAP);
    expect(entry.status === "paired" ? entry.link : undefined).toEqual({
      kind: "disconnected",
      since: 30_000,
      reason: "bluetooth-off",
    });
  });

  test("a batch after forget is ignored, and so is a late link callback (F-S4-8)", () => {
    const run = drive([
      ...PAIRED,
      link("forgotten", 40_000),
      batches([batch()]),
      link("disconnected", 40_100, { reason: "cb-7" }),
    ]);
    expect(run.appends()).toEqual([]);
    expect(entryOf(run.state().registry, STRAP)).toEqual({ status: "forgotten" });
    expect(run.state().counts.ignored).toBe(2);
  });

  test("a strap that never reports contact has no contact channel, never a 0 (F-S4-16)", () => {
    const run = drive([...PAIRED, batches([batch()])]);
    const entry = entryOf(run.state().registry, STRAP);
    expect(entry.status === "paired" ? entry.info.channels : []).not.toContain("contact");
    expect(run.appends().map((a) => a.channel)).not.toContain("contact");
  });
});

describe("the written status key", () => {
  const cases: [Partial<SensorSnapshot>, SensorStatusKey][] = [
    [{ bluetooth: "off" }, "bluetooth-off"],
    [{ auth: "denied", bluetooth: "unauthorized" }, "permission-denied"],
    [{ auth: "restricted", bluetooth: "unauthorized" }, "permission-restricted"],
    [{ auth: "undetermined", bluetooth: "unknown" }, "permission-undetermined"],
    [{ bluetooth: "unsupported" }, "unsupported"],
    [{ bluetooth: "resetting" }, "bluetooth-resetting"],
    [{ background: false }, "background-off"],
    [{}, "ready"],
  ];
  test.each(cases)("%p ⇒ %s", (over, key) => {
    expect(statusOf({ ...SNAPSHOT, ...over })).toBe(key);
    expect(drive([state(over)]).state().status).toBe(key);
  });
});

describe("a relaunch (the first snapshot seeds the registry)", () => {
  const paired = [{ sensor: STRAP, driver: "hrs", name: "Strap", channels: ["hr", "rr"] }];

  test("restored with a paired id ⇒ connecting, a drain, and no scan", () => {
    const run = drive([state({ restored: true, recording: true, lastSampleAt: 9_000, paired })]);
    const entry = entryOf(run.state().registry, STRAP);
    expect(entry.status === "paired" ? entry.link : undefined).toEqual({ kind: "connecting" });
    expect(run.commands()).toEqual([{ type: "drain" }]);
    expect(run.port.calls).toEqual([]);
  });

  test("recording persisted and access now denied ⇒ permission-revoked since the last sample", () => {
    const run = drive([
      state({
        auth: "denied",
        bluetooth: "unauthorized",
        recording: true,
        lastSampleAt: 9_000,
        paired,
      }),
    ]);
    const entry = entryOf(run.state().registry, STRAP);
    expect(entry.status === "paired" ? entry.link : undefined).toEqual({
      kind: "disconnected",
      since: 9_000,
      reason: "permission-revoked",
    });
    expect(run.state().status).toBe("permission-denied");
  });

  test("recording persisted, not restored ⇒ app-closed since the last sample (F-S4-5)", () => {
    const run = drive([state({ recording: true, lastSampleAt: 9_000, paired })]);
    const entry = entryOf(run.state().registry, STRAP);
    expect(entry.status === "paired" ? entry.link : undefined).toEqual({
      kind: "disconnected",
      since: 9_000,
      reason: "app-closed",
    });
  });

  test("not recording ⇒ paired and disconnected, no reason invented", () => {
    const run = drive([state({ paired })]);
    const entry = entryOf(run.state().registry, STRAP);
    expect(entry.status === "paired" ? entry.link : undefined).toEqual({
      kind: "disconnected",
      since: 50_000,
    });
  });

  test("a later snapshot never re-seeds an entry the registry already has", () => {
    const run = drive([...PAIRED, state({ paired }), state({ bluetooth: "off", paired })]);
    const entry = entryOf(run.state().registry, STRAP);
    expect(entry.status === "paired" ? entry.link : undefined).toEqual({
      kind: "streaming",
      channels: ["hr", "rr"],
    });
    expect(run.state().status).toBe("bluetooth-off");
  });
});

/**
 * Review — S4, finding 1: the hub may flush before JS has seeded the registry
 * (`OnStartObserving` fires on the first listener). Batches that arrive before
 * the first snapshot are HELD and replayed after the seed, never dropped.
 */
describe("batches before the first snapshot (finding 1)", () => {
  const paired = [{ sensor: STRAP, driver: "hrs", name: "Strap", channels: ["hr", "rr"] }];

  test("a restoration's buffered batch, gap included, survives the order batches → state", () => {
    const run = drive([
      batches([batch({ gapBefore: true })], { dropped: 2 }),
      state({ restored: true, recording: true, lastSampleAt: 9_000, paired }),
    ]);
    expect(run.appends()).toEqual([
      {
        sensor: STRAP,
        channel: "hr",
        t0: 10_000,
        dt: [0, 1_000, 2_000],
        v: [140, 142, 145],
        gapBefore: true,
      },
    ]);
    expect(run.state().counts.ignored).toBe(0);
    expect(run.state().counts.nativeDropped).toBe(2);
  });

  test("a held batch of a sensor the snapshot does not list is still ignored", () => {
    const run = drive([batches([batch({ sensor: "hrs:OTHER" })]), state({ paired })]);
    expect(run.appends()).toEqual([]);
    expect(run.state().counts.ignored).toBe(1);
  });

  test("the hold is bounded: an overflow drops the oldest, counts it, and keeps its gap", () => {
    const held: SensorPortEvent[] = [];
    for (let i = 0; i <= BRIDGE_HOLD_MAX; i++)
      held.push(batches([batch({ t0: 10_000 + i, dt: [0], v: [140] })]));
    const run = drive([...held, state({ paired })]);
    // The oldest event fell out: one sample counted, and the next batch of its
    // key carries the gap (the outbox keeps an empty gap input for it).
    expect(run.state().counts.nativeDropped).toBe(1);
    const first = run.appends()[0];
    expect(first?.gapBefore).toBe(true);
    let outbox = emptyOutbox();
    for (const input of run.appends()) outbox = append(outbox, input, 0).state;
    expect(outbox.entries).toHaveLength(BRIDGE_HOLD_MAX);
    expect(outbox.entries[0]?.batch.gapBefore).toBe(true);
    expect(outbox.entries[0]?.batch.t0).toBe(10_001);
  });
});

/**
 * Review — S4, finding 2: JS was not listening when the hub emitted
 * `connecting`/`connected`, so the snapshot carries each sensor's link and the
 * seed uses it; held link events newer than the snapshot (`seq`) are replayed.
 */
describe("the snapshot's link seeds the registry (finding 2)", () => {
  const withLink = (link: NativeSensorInfo["link"]) => [
    { sensor: STRAP, driver: "hrs", name: "Strap", channels: ["hr", "rr"], link },
  ];
  const linkOf = (run: ReturnType<typeof drive>) => {
    const entry = entryOf(run.state().registry, STRAP);
    return entry.status === "paired" ? entry.link : undefined;
  };

  test("(a) restored with the strap still connected ⇒ streaming, and channel events apply", () => {
    const run = drive([
      state({
        restored: true,
        recording: true,
        lastSampleAt: 9_000,
        paired: withLink({ kind: "streaming", channels: ["hr"] }),
      }),
      link("channel", 51_000, { channel: "rr", seq: 1 }),
    ]);
    expect(linkOf(run)).toEqual({ kind: "streaming", channels: ["hr", "rr"] });
    expect(run.state().counts.ignored).toBe(0);
  });

  test("(b) cold launch, connecting missed ⇒ connecting, then connected is accepted", () => {
    const run = drive([
      state({ paired: withLink({ kind: "connecting" }) }),
      link("connected", 52_000, { seq: 1 }),
    ]);
    expect(linkOf(run)).toEqual({ kind: "streaming", channels: [] });
    expect(run.state().counts.ignored).toBe(0);
  });

  test("a disconnected link keeps the hub's reason", () => {
    const run = drive([
      state({ lastSampleAt: 9_000, paired: withLink({ kind: "disconnected", reason: "cb-6" }) }),
    ]);
    expect(linkOf(run)).toEqual({ kind: "disconnected", since: 9_000, reason: "cb-6" });
  });

  test("a revoke still wins over the hub's last link", () => {
    const run = drive([
      state({
        auth: "denied",
        bluetooth: "unauthorized",
        recording: true,
        lastSampleAt: 9_000,
        paired: withLink({ kind: "disconnected" }),
      }),
    ]);
    expect(linkOf(run)).toEqual({
      kind: "disconnected",
      since: 9_000,
      reason: "permission-revoked",
    });
  });

  test("held events already in the snapshot are dropped; newer ones are replayed", () => {
    const run = drive([
      link("connecting", 40_000, { seq: 3 }),
      link("connected", 41_000, { seq: 5 }),
      state({ seq: 4, paired: withLink({ kind: "connecting" }) }),
    ]);
    // seq 3 is older than the snapshot (it would be a no-op or worse); seq 5 is newer.
    expect(linkOf(run)).toEqual({ kind: "streaming", channels: [] });
    expect(run.state().counts.ignored).toBe(0);
  });

  test("a held stale event never rolls the snapshot back", () => {
    const run = drive([
      link("connecting", 40_000, { seq: 3 }),
      state({ seq: 4, paired: withLink({ kind: "streaming", channels: ["hr"] }) }),
    ]);
    expect(linkOf(run)).toEqual({ kind: "streaming", channels: ["hr"] });
  });
});
