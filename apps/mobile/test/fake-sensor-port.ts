/**
 * The FAKE DRIVER (docs/feat/mobile-sensors.md, Implementation — S4, Design 5):
 * a `SensorPort` that replays a scripted stream of native events — synthetic
 * HR/RR series and lifecycle events — one per `tick()`. No timers, no sleeps:
 * the test decides when each event lands.
 */
import type {
  NativeBatch,
  NativeBatches,
  NativeSensorInfo,
  ProtectResult,
  SensorPort,
  SensorPortEvent,
  SensorSnapshot,
} from "../src/sensor-native.ts";

export const SNAPSHOT: SensorSnapshot = {
  bluetooth: "on",
  auth: "granted",
  restored: false,
  background: true,
  recording: false,
  lastSampleAt: null,
  paired: [],
  seq: 0,
};

export type FakeCall =
  | { kind: "state"; ask: boolean }
  | { kind: "scan"; on: boolean }
  | { kind: "pair"; peripheralId: string }
  | { kind: "forget"; sensor: string }
  | { kind: "setRecording"; on: boolean }
  | { kind: "drain" }
  | { kind: "protect"; uri: string; createDirectory: boolean };

export class FakeSensorPort implements SensorPort {
  readonly calls: FakeCall[] = [];
  private readonly listeners = new Set<(event: SensorPortEvent) => void>();
  private script: SensorPortEvent[];

  constructor(
    script: readonly SensorPortEvent[] = [],
    private snapshot: SensorSnapshot = SNAPSHOT,
    private buffered: NativeBatches = { batches: [], dropped: 0, malformed: 0 },
  ) {
    this.script = [...script];
  }

  /** Deliver the next scripted event; false when the script is done. */
  tick(): boolean {
    const next = this.script.shift();
    if (next === undefined) return false;
    for (const l of this.listeners) l(next);
    return true;
  }

  /** Deliver every remaining event. */
  run(): void {
    while (this.tick()) {}
  }

  push(...events: SensorPortEvent[]): void {
    this.script.push(...events);
  }

  async state(options: { ask: boolean }): Promise<SensorSnapshot> {
    this.calls.push({ kind: "state", ask: options.ask });
    return this.snapshot;
  }
  async scan(on: boolean): Promise<void> {
    this.calls.push({ kind: "scan", on });
  }
  async pair(peripheralId: string): Promise<void> {
    this.calls.push({ kind: "pair", peripheralId });
  }
  async forget(sensor: string): Promise<void> {
    this.calls.push({ kind: "forget", sensor });
  }
  async setRecording(on: boolean): Promise<void> {
    this.calls.push({ kind: "setRecording", on });
  }
  async drain(): Promise<NativeBatches> {
    this.calls.push({ kind: "drain" });
    const out = this.buffered;
    this.buffered = { batches: [], dropped: 0, malformed: 0 };
    return out;
  }

  async protect(uri: string, o: { createDirectory: boolean }): Promise<ProtectResult> {
    this.calls.push({ kind: "protect", uri, createDirectory: o.createDirectory });
    return {
      protection: "NSFileProtectionCompleteUntilFirstUserAuthentication",
      excludedFromBackup: true,
    };
  }

  addListener(listener: (event: SensorPortEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

// Builders for scripted events.

export const STRAP = "hrs:00000000-0000-4000-8000-000000000001";

export const info = (over: Partial<NativeSensorInfo> = {}): SensorPortEvent => ({
  type: "info",
  sensor: STRAP,
  driver: "hrs",
  name: "Strap",
  channels: ["hr", "rr"],
  ...over,
});

export const link = (
  kind: Extract<SensorPortEvent, { type: "link" }>["kind"],
  at: number,
  over: { reason?: string; channel?: string; sensor?: string; seq?: number } = {},
): SensorPortEvent => ({ type: "link", sensor: STRAP, kind, at, ...over });

export const batch = (over: Partial<NativeBatch> = {}): NativeBatch => ({
  sensor: STRAP,
  channel: "hr",
  t0: 10_000,
  dt: [0, 1_000, 2_000],
  v: [140, 142, 145],
  ...over,
});

export const batches = (
  list: readonly NativeBatch[],
  over: { dropped?: number; malformed?: number } = {},
): SensorPortEvent => ({
  type: "batches",
  batches: list,
  dropped: over.dropped ?? 0,
  malformed: over.malformed ?? 0,
});

export const state = (over: Partial<SensorSnapshot> = {}): SensorPortEvent => ({
  type: "state",
  ...SNAPSHOT,
  ...over,
});
