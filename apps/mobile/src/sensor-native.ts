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

/**
 * A paired sensor's link as the hub holds it NOW (Review — S4, finding 2): the
 * snapshot carries it, so the registry is seeded from the hub's truth, not
 * guessed from events JS was not listening to.
 */
export type NativeLinkState =
  | { readonly kind: "streaming"; readonly channels: readonly string[] }
  | { readonly kind: "connecting" }
  | { readonly kind: "disconnected"; readonly reason?: string };

/** One paired sensor as the native side persisted it (`UserDefaults`, local only). */
export interface NativeSensorInfo {
  readonly sensor: string;
  readonly driver: string;
  readonly name: string;
  readonly channels: readonly string[];
  /** In a snapshot's `paired` list only: the current link. */
  readonly link?: NativeLinkState;
  /** On an `info` event: the hub's event sequence number (see `SensorSnapshot.seq`). */
  readonly seq?: number;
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
  /**
   * The hub's event sequence number when this snapshot was taken. A `link` or
   * `info` event with `seq <= this` is already reflected in it (Review — S4,
   * finding 2: events and the `state()` result travel on different channels).
   */
  readonly seq: number;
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
  /** The hub's event sequence number (see `SensorSnapshot.seq`). */
  readonly seq?: number;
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
  /**
   * Set the outbox file protection (`completeUntilFirstUserAuthentication`) and
   * the backup exclusion on a file or directory URI, and read them back
   * (docs/feat/mobile-sensors.md S5 Design 6). A missing path is created as a
   * directory ONLY with `createDirectory: true` (the `sensors/` call); for a
   * file, a missing path rejects.
   */
  protect(uri: string, options: { readonly createDirectory: boolean }): Promise<ProtectResult>;
}

/** What `protect` read back (`protection` is the raw `FileProtectionType`, or `"none"`). */
export interface ProtectResult {
  readonly protection: string;
  readonly excludedFromBackup: boolean;
}
