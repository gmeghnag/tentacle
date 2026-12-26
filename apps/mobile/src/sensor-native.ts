/**
 * The native sensor module as a STRUCTURAL port (docs/feat/mobile-sensors.md,
 * Implementation — S4, Design 5): no native import, so `sensor-bridge.ts` is
 * tested with a fake (`test/fake-sensor-port.ts`). The one implementation over
 * `requireOptionalNativeModule("TentacleSensors")` is `sensor-native-expo.ts`.
 *
 * The surface is deliberately dumb: it REPORTS BLE facts and RUNS commands.
 * Every decision (bounds, registry transitions, status wording) is TS.
 */

export type BluetoothState =
  | "on"
  | "off"
  | "resetting"
  | "unsupported"
  | "unauthorized"
  | "unknown";
export type BluetoothAuth = "granted" | "denied" | "restricted" | "undetermined";

/** One paired sensor as the native side persisted it (`UserDefaults`, local only). */
export interface NativeSensorInfo {
  readonly sensor: string;
  readonly driver: string;
  readonly name: string;
  readonly channels: readonly string[];
}

/** `state({ask})` and the `state` event. */
export interface SensorSnapshot {
  readonly bluetooth: BluetoothState;
  readonly auth: BluetoothAuth;
  /** iOS relaunched the app and handed the central its restored state. */
  readonly restored: boolean;
  /** The bundle declares `bluetooth-central` (F-S4-17). */
  readonly background: boolean;
  readonly recording: boolean;
  /** Phone wall-clock ms of the last sample, persisted (F-S4-5). */
  readonly lastSampleAt: number | null;
  readonly paired: readonly NativeSensorInfo[];
}

/** One event-channel batch as the native batcher emits it. */
export interface NativeBatch {
  readonly sensor: string;
  readonly channel: string;
  readonly t0: number;
  readonly dt: readonly number[];
  readonly v: readonly number[];
  readonly gapBefore?: true;
}

/** `drain()` and the `batches` event. */
export interface NativeBatches {
  readonly batches: readonly NativeBatch[];
  /** Samples the native ring dropped since the last delivery (F-S4-7). */
  readonly dropped: number;
  /** Notifications that did not parse (F-S4-10). */
  readonly malformed: number;
}

export type LinkKind =
  | "pairing"
  | "pairFailed"
  | "connecting"
  | "connected"
  | "channel"
  | "disconnected"
  | "forgotten";

export interface NativeLink {
  readonly sensor: string;
  readonly kind: LinkKind;
  readonly at: number;
  readonly reason?: string;
  readonly channel?: string;
}

export interface Discovered {
  readonly peripheralId: string;
  readonly name: string;
  readonly rssi: number;
  readonly services: readonly string[];
}

export type SensorPortEvent =
  | ({ type: "state" } & SensorSnapshot)
  | ({ type: "discovered" } & Discovered)
  | ({ type: "link" } & NativeLink)
  | ({ type: "info" } & NativeSensorInfo)
  | ({ type: "batches" } & NativeBatches);

export interface SensorPort {
  /** `ask: true` may show the iOS Bluetooth prompt: only after a user action. */
  state(options: { ask: boolean }): Promise<SensorSnapshot>;
  scan(on: boolean): Promise<void>;
  pair(peripheralId: string): Promise<void>;
  forget(sensor: string): Promise<void>;
  setRecording(on: boolean): Promise<void>;
  drain(): Promise<NativeBatches>;
  addListener(listener: (event: SensorPortEvent) => void): () => void;
}
