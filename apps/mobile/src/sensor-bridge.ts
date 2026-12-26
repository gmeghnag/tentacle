/**
 * The sensor bridge (docs/feat/mobile-sensors.md, Implementation — S4, Design 5):
 * a PURE reducer from native port events to `@tentacle/core`'s registry events,
 * the outbox's `AppendInput`s, and a written status key S6 renders. React-free,
 * no I/O, no `Date.now()` (every step takes `now`).
 *
 * Rules that make the failure modes converge:
 * - **Bounds are core's** (`inBounds`, no second table): an out-of-range value
 *   is DROPPED and COUNTED, never fixed; `v` and `dt` are filtered together,
 *   index by index, so every kept value keeps its own time.
 * - **A gap is never lost** (F-S4-15): a native `gapBefore` is passed through
 *   even when filtering empties the batch — the outbox keeps the marker for the
 *   key's next batch.
 * - **A late callback after `forget` is ignored** (F-S4-8): a batch for a sensor
 *   that is not paired is dropped and counted; a link event the registry refuses
 *   returns the same state, counted.
 * - **The first snapshot seeds the registry** from the native paired list, and
 *   says why a recording stopped (`permission-revoked`, `app-closed`) — or, for a
 *   restoration, that the link is `connecting`. It never scans: a scan follows a
 *   user action only.
 */
import {
  type AppendInput,
  type RegistryEvent,
  type RegistryState,
  emptyRegistry,
  entryOf,
  inBounds,
  reduceRegistry,
} from "@tentacle/core";
import type { SensorInfo } from "@tentacle/protocol";
import type {
  NativeBatch,
  NativeSensorInfo,
  SensorPortEvent,
  SensorSnapshot,
} from "./sensor-native.ts";

/** What S6 writes; never a colour alone. */
export type SensorStatusKey =
  | "ready"
  | "unsupported"
  | "permission-denied"
  | "permission-restricted"
  | "permission-undetermined"
  | "bluetooth-off"
  | "bluetooth-resetting"
  | "bluetooth-unknown"
  | "background-off";

export interface BridgeCounts {
  /** Values out of core's bounds, dropped. */
  readonly outOfBounds: number;
  /** Samples the native ring dropped (F-S4-7). */
  readonly nativeDropped: number;
  /** Notifications that did not parse (F-S4-10). */
  readonly malformed: number;
  /** Events and batches refused for a sensor that is not paired (F-S4-8). */
  readonly ignored: number;
}

export interface BridgeState {
  readonly registry: RegistryState;
  readonly status: SensorStatusKey;
  /** Scan results, by peripheral id. */
  readonly found: Readonly<Record<string, { readonly name: string; readonly rssi: number }>>;
  readonly counts: BridgeCounts;
  /** The first snapshot was applied. */
  readonly seeded: boolean;
  /**
   * `link`, `info` and `batches` events that arrived before the first snapshot,
   * oldest first, replayed after the seed (Review — S4, findings 1–2).
   */
  readonly held: readonly HeldEvent[];
  /** `sensor\u0000channel` keys whose held batches overflowed: their next batch carries `gapBefore`. */
  readonly heldGaps: readonly {
    readonly sensor: string;
    readonly channel: string;
    readonly t0: number;
  }[];
}

type HeldEvent = Extract<SensorPortEvent, { type: "link" | "info" | "batches" }>;

/** Native `batches` events held before the first snapshot, at most (Review — S4, finding 1). */
export const BRIDGE_HOLD_MAX = 64;

export type BridgeCommand = { readonly type: "drain" };

export interface BridgeStep {
  readonly state: BridgeState;
  readonly appends: readonly AppendInput[];
  readonly commands: readonly BridgeCommand[];
}

export function emptyBridge(): BridgeState {
  return {
    registry: emptyRegistry(),
    status: "bluetooth-unknown",
    found: {},
    counts: { outOfBounds: 0, nativeDropped: 0, malformed: 0, ignored: 0 },
    seeded: false,
    held: [],
    heldGaps: [],
  };
}

/** The one written status of a snapshot, most blocking first. */
export function statusOf(s: SensorSnapshot): SensorStatusKey {
  if (s.bluetooth === "unsupported") return "unsupported";
  if (s.auth === "denied") return "permission-denied";
  if (s.auth === "restricted") return "permission-restricted";
  if (s.bluetooth === "off") return "bluetooth-off";
  if (s.bluetooth === "resetting") return "bluetooth-resetting";
  if (s.auth === "undetermined") return "permission-undetermined";
  if (!s.background) return "background-off";
  if (s.bluetooth !== "on") return "bluetooth-unknown";
  return "ready";
}

const infoOf = (n: NativeSensorInfo): SensorInfo => ({
  sensor: n.sensor,
  driver: n.driver,
  name: n.name,
  channels: [...n.channels],
});

/** Filter one native batch through core's bounds; `v` and `dt` together. */
export function appendInputOf(b: NativeBatch): { input: AppendInput | null; dropped: number } {
  const v: number[] = [];
  const dt: number[] = [];
  let dropped = 0;
  b.v.forEach((value, i) => {
    if (inBounds(b.channel, value)) {
      v.push(value);
      dt.push(b.dt[i] ?? 0);
    } else {
      dropped++;
    }
  });
  if (v.length === 0 && b.gapBefore !== true) return { input: null, dropped };
  const input: AppendInput = {
    sensor: b.sensor,
    channel: b.channel,
    t0: b.t0,
    dt,
    v,
    ...(b.gapBefore === true ? { gapBefore: true as const } : {}),
  };
  return { input, dropped };
}

/** Apply registry events in order, counting the refused ones. */
function applyAll(state: BridgeState, events: readonly RegistryEvent[]): BridgeState {
  let registry = state.registry;
  let ignored = state.counts.ignored;
  for (const event of events) {
    const result = reduceRegistry(registry, event);
    registry = result.state;
    if (result.ignored === true) ignored++;
  }
  return { ...state, registry, counts: { ...state.counts, ignored } };
}

/** The registry events that seed one persisted sensor on the first snapshot. */
function seedEvents(s: SensorSnapshot, n: NativeSensorInfo, now: number): RegistryEvent[] {
  const since = s.lastSampleAt ?? now;
  const sensor = n.sensor;
  const events: RegistryEvent[] = [
    { sensor, type: "pairStart", at: now },
    { sensor, type: "pairOk", at: since, info: infoOf(n) },
  ];
  const appClosed = s.recording && s.lastSampleAt !== null;
  if (s.recording && s.auth === "denied") {
    // iOS terminates the app on a revoke and never relaunches it for Bluetooth.
    events.push({ sensor, type: "disconnected", at: since, reason: "permission-revoked" });
    return events;
  }
  const link = n.link;
  if (link === undefined) {
    // A hub that reports no link: the round-1 inference.
    if (s.restored) events.push({ sensor, type: "connectStart", at: now });
    else if (appClosed)
      events.push({ sensor, type: "disconnected", at: since, reason: "app-closed" });
    return events;
  }
  // The hub's link NOW (finding 2): JS was not listening when it changed.
  switch (link.kind) {
    case "streaming":
      events.push(
        { sensor, type: "connectStart", at: now },
        { sensor, type: "connected", at: now },
        ...link.channels.map(
          (channel): RegistryEvent => ({ sensor, type: "channel", at: now, channel, on: true }),
        ),
      );
      break;
    case "connecting":
      events.push({ sensor, type: "connectStart", at: now });
      break;
    case "disconnected": {
      const reason = link.reason ?? (appClosed ? "app-closed" : undefined);
      if (reason !== undefined) events.push({ sensor, type: "disconnected", at: since, reason });
      break;
    }
  }
  return events;
}

function onSnapshot(state: BridgeState, s: SensorSnapshot, now: number): BridgeStep {
  const next = { ...state, status: statusOf(s) };
  if (state.seeded) return { state: next, appends: [], commands: [] };
  const fresh = s.paired.filter((n) => entryOf(state.registry, n.sensor).status === "unpaired");
  let current: BridgeState = {
    ...applyAll(
      next,
      fresh.flatMap((n) => seedEvents(s, n, now)),
    ),
    seeded: true,
    held: [],
    heldGaps: [],
  };
  // Replay what arrived before the seed (findings 1–2): the overflow gaps first
  // (they are the oldest), then every held batch, and every link/info event
  // NEWER than the snapshot (an older one is already in it, and replaying it
  // could roll the link back).
  const appends: AppendInput[] = [];
  const gapBatches = state.heldGaps.map(
    (g): NativeBatch => ({
      sensor: g.sensor,
      channel: g.channel,
      t0: g.t0,
      dt: [],
      v: [],
      gapBefore: true,
    }),
  );
  const replay: HeldEvent[] = [
    ...(gapBatches.length > 0
      ? [{ type: "batches" as const, batches: gapBatches, dropped: 0, malformed: 0 }]
      : []),
    ...state.held,
  ];
  for (const event of replay) {
    if (event.type !== "batches" && event.seq !== undefined && event.seq <= s.seq) continue;
    const step = stepBridge(current, event, now);
    current = step.state;
    appends.push(...step.appends);
  }
  // Whatever the hub still buffers (a restoration relaunch).
  return { state: current, appends, commands: [{ type: "drain" }] };
}

/** Hold an event that arrived before the first snapshot; bounded (finding 1). */
function hold(state: BridgeState, event: HeldEvent): BridgeStep {
  let held = [...state.held, event];
  let heldGaps = state.heldGaps;
  let counts = state.counts;
  const batchEvents = held.filter((e) => e.type === "batches").length;
  if (batchEvents > BRIDGE_HOLD_MAX) {
    const oldest = held.findIndex((e) => e.type === "batches");
    const dropped = held[oldest];
    held = held.filter((_, i) => i !== oldest);
    if (dropped?.type === "batches") {
      const samples = dropped.batches.reduce((sum, b) => sum + b.v.length, 0);
      counts = {
        ...counts,
        nativeDropped: counts.nativeDropped + dropped.dropped + samples,
        malformed: counts.malformed + dropped.malformed,
      };
      // Never a silent loss: the key's next batch carries the gap.
      const gaps = [...heldGaps];
      for (const b of dropped.batches) {
        if (!gaps.some((g) => g.sensor === b.sensor && g.channel === b.channel)) {
          gaps.push({ sensor: b.sensor, channel: b.channel, t0: b.t0 });
        }
      }
      heldGaps = gaps;
    }
  }
  return { state: { ...state, held, heldGaps, counts }, appends: [], commands: [] };
}

function onLink(
  state: BridgeState,
  e: Extract<SensorPortEvent, { type: "link" }>,
): RegistryEvent[] {
  const { sensor, at } = e;
  switch (e.kind) {
    case "pairing":
      return [{ sensor, type: "pairStart", at }];
    case "pairFailed":
      return [{ sensor, type: "pairFail", at, reason: e.reason ?? "failed" }];
    case "connecting":
      return [{ sensor, type: "connectStart", at }];
    case "connected":
      return [{ sensor, type: "connected", at }];
    case "channel":
      return e.channel === undefined
        ? []
        : [{ sensor, type: "channel", at, channel: e.channel, on: true }];
    case "disconnected":
      return [{ sensor, type: "disconnected", at, reason: e.reason ?? "disconnected" }];
    case "forgotten":
      return entryOf(state.registry, sensor).status === "forgotten"
        ? []
        : [{ sensor, type: "forget" }];
  }
}

/** One native event → the next bridge state, what to queue, what to run. */
export function stepBridge(state: BridgeState, event: SensorPortEvent, now: number): BridgeStep {
  if (
    !state.seeded &&
    (event.type === "link" || event.type === "info" || event.type === "batches")
  ) {
    return hold(state, event);
  }
  switch (event.type) {
    case "state":
      return onSnapshot(state, event, now);

    case "discovered":
      return {
        state: {
          ...state,
          found: { ...state.found, [event.peripheralId]: { name: event.name, rssi: event.rssi } },
        },
        appends: [],
        commands: [],
      };

    case "link":
      return { state: applyAll(state, onLink(state, event)), appends: [], commands: [] };

    case "info": {
      // The pairing completed at the strap's first measurement: the link is up
      // and streams the channels the strap actually sent.
      const { sensor } = event;
      if (entryOf(state.registry, sensor).status !== "pairing") {
        return {
          state: applyAll(state, [{ sensor, type: "pairOk", at: now, info: infoOf(event) }]),
          appends: [],
          commands: [],
        };
      }
      const events: RegistryEvent[] = [
        { sensor, type: "pairOk", at: now, info: infoOf(event) },
        { sensor, type: "connectStart", at: now },
        { sensor, type: "connected", at: now },
        ...event.channels.map(
          (channel): RegistryEvent => ({ sensor, type: "channel", at: now, channel, on: true }),
        ),
      ];
      return { state: applyAll(state, events), appends: [], commands: [] };
    }

    case "batches": {
      const appends: AppendInput[] = [];
      let { outOfBounds, ignored } = state.counts;
      for (const b of event.batches) {
        if (entryOf(state.registry, b.sensor).status !== "paired") {
          ignored++;
          continue;
        }
        const { input, dropped } = appendInputOf(b);
        outOfBounds += dropped;
        if (input !== null) appends.push(input);
      }
      const counts: BridgeCounts = {
        outOfBounds,
        ignored,
        nativeDropped: state.counts.nativeDropped + event.dropped,
        malformed: state.counts.malformed + event.malformed,
      };
      return { state: { ...state, counts }, appends, commands: [] };
    }
  }
}
