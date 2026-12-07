/**
 * Sensor samples — the cross-field and physiological rules the WIRE does not
 * carry (docs/feat/mobile-sensors-protocol.md, decision O4).
 *
 * The wire (`@tentacle/protocol`'s `SensorBatchSchema`) is structural only: a
 * `.superRefine` does not survive the JSON-Schema export, so zod and Ajv would
 * stop agreeing. Everything here is called by BOTH ends — the phone before it
 * queues a batch, the daemon before it stores one — so neither invents its own
 * copy (AGENTS §7 "logic lives in pure modules").
 *
 * Pure: no I/O, no `Date.now()`, no imports beyond the wire types.
 */
import { SENSOR_KNOWN_CHANNELS, type SensorBatch } from "@tentacle/protocol";

/** One inclusive range per channel THIS build understands. */
export interface Bounds {
  readonly min: number;
  readonly max: number;
}

/**
 * Physiological bounds. Out-of-range values are COUNTED, never "fixed" or
 * replaced (umbrella §2): a wrong strap contact must show as a drop, not as a
 * plausible-looking number.
 */
export const CHANNEL_BOUNDS: Readonly<Record<string, Bounds>> = {
  hr: { min: 20, max: 250 },
  rr: { min: 200, max: 3000 },
  ecg: { min: -20_000, max: 20_000 },
  acc: { min: -16_000, max: 16_000 },
  contact: { min: 0, max: 1 },
  battery: { min: 0, max: 100 },
};

/** A batch is valid-as-a-whole, or refused with a reason; `dropped` counts out-of-range values. */
export type BatchCheck = { ok: true; dropped: number } | { ok: false; reason: string };

/**
 * Whether one value is plausible on a channel. An UNKNOWN channel (a newer
 * phone's `spo2`) is never bounded — it is kept and shown as unknown, never
 * rejected for being unknown (umbrella §2, F-unknown-channel). A known channel
 * takes a finite integer: no sensor we speak to reports fractions.
 */
export function inBounds(channel: string, value: number): boolean {
  const bounds = CHANNEL_BOUNDS[channel];
  if (bounds === undefined) return true;
  return Number.isInteger(value) && value >= bounds.min && value <= bounds.max;
}

/**
 * Validate one batch's cross-field shape and count out-of-range values.
 *
 * Refused (`ok: false`): an empty batch, a batch with neither or both of
 * `hz`/`dt`, `hz` not a positive finite number, a negative `dt` entry, `v` not
 * a multiple of `dim`, `dt` not covering every sample.
 */
export function validateBatch(batch: SensorBatch): BatchCheck {
  const dim = batch.dim ?? 1;
  if (batch.v.length === 0) return { ok: false, reason: "empty" };

  const hz = batch.hz;
  const dt = batch.dt;
  if ((hz === undefined) === (dt === undefined)) {
    return { ok: false, reason: "exactly one of hz or dt is required" };
  }
  if (hz !== undefined && !(Number.isFinite(hz) && hz > 0)) {
    return { ok: false, reason: "hz must be a positive finite number" };
  }
  if (batch.v.length % dim !== 0) return { ok: false, reason: "v length is not a multiple of dim" };
  const samples = batch.v.length / dim;
  if (dt !== undefined) {
    if (dt.some((d) => !Number.isInteger(d) || d < 0)) {
      return { ok: false, reason: "dt must be non-negative integers" };
    }
    if (dt.length !== samples)
      return { ok: false, reason: "dt length does not match the sample count" };
  }

  let dropped = 0;
  if (CHANNEL_BOUNDS[batch.channel] !== undefined) {
    for (const value of batch.v) if (!inBounds(batch.channel, value)) dropped++;
  }
  return { ok: true, dropped };
}

/**
 * The phone wall-clock ms of every sample: `t0 + i·1000/hz` (regular) or
 * `t0 + dt[i]` (per-sample offsets), one entry per SAMPLE (`v.length / dim`).
 */
export function sampleTimes(batch: SensorBatch): number[] {
  const dim = batch.dim ?? 1;
  const samples = Math.floor(batch.v.length / dim);
  if (batch.dt !== undefined) {
    return batch.dt.slice(0, samples).map((offset) => batch.t0 + offset);
  }
  const hz = batch.hz ?? 1;
  return Array.from({ length: samples }, (_, i) => batch.t0 + (i * 1000) / hz);
}

/** The channels this build knows, for a UI's "unknown channel" row. */
export const KNOWN_CHANNELS: readonly string[] = SENSOR_KNOWN_CHANNELS;
