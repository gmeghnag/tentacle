/**
 * What a sensor tool needs to READ (docs/feat/mobile-sensors-tools.md D3): the
 * daemon's in-memory window, seen through the smallest interface that keeps
 * `@tentacle/tools` from importing the daemon. Types only — no I/O, no clock.
 */
import type { SensorBatch, SensorInfo } from "@tentacle/protocol";

/** One scalar sample in PHONE time (a multi-axis batch folds to its magnitude). */
export interface SensorSample {
  readonly t: number;
  readonly v: number;
}

/** One stored batch, as the window keeps it. `arrival` stays the store's own. */
export interface SensorStoredBatch {
  readonly batch: SensorBatch;
  /** The phone-time ms of this batch's last sample. */
  readonly endAt: number;
  readonly gapBefore: boolean;
}

/** One channel of one source: what the window holds for it. */
export interface SensorChannelView {
  readonly channel: string;
  readonly highWater: number;
  readonly batches: number;
  readonly values: number;
  /** Phone-time ms of the newest stored sample, if any. */
  readonly lastSampleAt: number | undefined;
  readonly droppedValues: number;
  readonly rejectedCount: number;
  readonly evictedByCap: number;
}

/** One `(device, sensor)` the window knows. */
export interface SensorSourceView {
  readonly deviceId: string;
  readonly sensor: string;
  readonly info: SensorInfo | undefined;
  /** |daemon − phone| clock offset, `undefined` when nothing was observed. */
  readonly skewMs: number | undefined;
  /** Daemon time − phone time (ms); `undefined` when never observed. */
  readonly offsetMs: number | undefined;
  readonly channels: readonly SensorChannelView[];
}

/** The read side of the daemon's sensor window (S2's `SensorStore`). */
export interface SensorReader {
  /** Whether any device holds a sensor entry — the tools are offered only then. */
  hasSources(): boolean;
  /** One view per `(device, sensor)`, oldest-first as the store holds them. */
  sources(): readonly SensorSourceView[];
  /** Stored batches of one key, oldest first. */
  batches(deviceId: string, sensor: string, channel: string): readonly SensorStoredBatch[];
}
