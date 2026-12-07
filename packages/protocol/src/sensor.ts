/**
 * `sensor/*` — live sensor data from a paired phone to a `serve` daemon
 * (docs/feat/mobile-sensors.md Design §2–§3, slice S1 of
 * docs/feat/mobile-sensors-protocol.md).
 *
 * Rules this file encodes:
 * - **Device principal only.** Both methods come from a paired device; the
 *   daemon enforces that per method (AGENTS §7 "a pod is not trusted"), so the
 *   device is never a parameter — it comes from the channel.
 * - **Additive, no `PROTOCOL_VERSION` bump.** Two new request methods, no new
 *   update kind: an older peer answers `MethodNotFound` (peer.ts, before
 *   dispatch) and an older daemon's peer does the same for a newer phone.
 * - **Strip objects**, never `.strict()` (AGENTS §7): a newer phone's extra
 *   field is dropped, the known fields keep full validation.
 * - **Structural only.** Cross-field rules ("exactly one of `hz`/`dt`",
 *   `dt.length === v.length / dim`, the physiological bounds) live in
 *   `@tentacle/core`'s `validateBatch`, so both ends call the same function and
 *   zod ⇔ JSON Schema still agree.
 * - **Phone time, never daemon time.** `t0`/`sentAt` are the phone's wall-clock
 *   ms; the daemon corrects with the clock estimator, it never rewrites them.
 * - Raw sensor data is NOT persisted daemon-side in v1 (owner Q3, 2026-12-07).
 */
import { z } from "zod";
import { line } from "./text-line.ts";

/** Per-call byte budget (umbrella §3). S2 enforces it; S5's outbox chunks to it. */
export const SENSOR_PUSH_MAX_BYTES = 512 * 1024;
export const SENSOR_PUSH_MAX_BATCHES = 256;
export const SENSOR_PUSH_MAX_SOURCES = 8;
/** Per-batch value cap: ECG 130 Hz × 60 s = 7 800; ACC 200 Hz × 3 axes × 20 s = 12 000. */
export const SENSOR_BATCH_MAX_VALUES = 12_288;
export const SENSOR_INFO_MAX_CHANNELS = 16;
/** A seq is a JS safe integer: the phone's per-`(sensor, channel)` counter. */
export const SENSOR_MAX_SEQ = Number.MAX_SAFE_INTEGER;
/** Channels this build knows a bound/tool for — the wire stays OPEN (see `ChannelKindSchema`). */
export const SENSOR_KNOWN_CHANNELS = ["hr", "rr", "ecg", "acc", "contact", "battery"] as const;
export type SensorKnownChannel = (typeof SENSOR_KNOWN_CHANNELS)[number];

const SENSOR_ID_RE = /^[a-z][a-z0-9-]{0,15}:[\x21-\x7e]{1,80}$/;
const DRIVER_RE = /^[a-z][a-z0-9-]{0,15}$/;
const CHANNEL_KIND_RE = /^[a-z][a-z0-9_]{0,23}$/;

/** `"<driver>:<hardware id>"` — printable ASCII, no space, no control character. */
export const SensorIdSchema = z.string().regex(SENSOR_ID_RE);
export type SensorId = z.infer<typeof SensorIdSchema>;

/**
 * A channel name. Deliberately OPEN (no enum): a newer phone's `"spo2"` is
 * kept and shown as unknown, never rejected for being unknown (umbrella §2,
 * failure F-unknown-channel).
 */
export const ChannelKindSchema = z.string().regex(CHANNEL_KIND_RE);
export type ChannelKind = z.infer<typeof ChannelKindSchema>;

/**
 * One source the phone can read. `maxHr` is the person's max heart rate, set on
 * the phone, which travels with the source so HR zones are computed from it
 * (owner Q7, 2026-12-07).
 */
export const SensorInfoSchema = z.object({
  sensor: SensorIdSchema,
  driver: z.string().regex(DRIVER_RE),
  name: line(64),
  model: line(64).optional(),
  channels: z.array(ChannelKindSchema).max(SENSOR_INFO_MAX_CHANNELS),
  maxHr: z.number().int().min(100).max(250).optional(),
});
export type SensorInfo = z.infer<typeof SensorInfoSchema>;

/**
 * One batch of samples on one channel. `v` is FLAT: the sample count is
 * `v.length / dim` (`dim` defaults to 1, ACC sends 3) — one array type keeps the
 * JSON Schema a plain `array<number>` (review decision O3). Exactly one of
 * `hz` (regular sampling) / `dt` (per-sample offsets) is required — checked in
 * core, not here (decision O4).
 */
export const SensorBatchSchema = z.object({
  sensor: SensorIdSchema,
  channel: ChannelKindSchema,
  seq: z.number().int().min(0).max(SENSOR_MAX_SEQ),
  /** The phone's wall-clock ms of the FIRST sample. */
  t0: z.number().int().min(0).max(SENSOR_MAX_SEQ),
  hz: z.number().positive().max(1000).optional(),
  dt: z.array(z.number().int().min(0).max(SENSOR_MAX_SEQ)).max(SENSOR_BATCH_MAX_VALUES).optional(),
  dim: z.number().int().min(1).max(3).optional(),
  v: z.array(z.number()).max(SENSOR_BATCH_MAX_VALUES),
  /** This batch follows a gap the phone dropped (offline expiry, F3). */
  gapBefore: z.literal(true).optional(),
});
export type SensorBatch = z.infer<typeof SensorBatchSchema>;

/** The high-water seq the daemon holds for one `(sensor, channel)` of THIS device. */
export const SensorAckSchema = z.object({
  sensor: SensorIdSchema,
  channel: ChannelKindSchema,
  seq: z.number().int().min(0).max(SENSOR_MAX_SEQ),
});
export type SensorAck = z.infer<typeof SensorAckSchema>;

/** One batch the daemon refused, so the drop is visible, never silent (decision O5). */
export const SensorRejectedSchema = z.object({
  sensor: SensorIdSchema,
  channel: ChannelKindSchema,
  seq: z.number().int().min(0).max(SENSOR_MAX_SEQ),
  reason: line(200),
});
export type SensorRejected = z.infer<typeof SensorRejectedSchema>;

/** `sensor/push` params: what the phone's outbox sends (an empty push is a keep-alive/resync). */
export const SensorPushParamsSchema = z.object({
  sentAt: z.number().int().min(0).max(SENSOR_MAX_SEQ),
  sources: z.array(SensorInfoSchema).max(SENSOR_PUSH_MAX_SOURCES),
  batches: z.array(SensorBatchSchema).max(SENSOR_PUSH_MAX_BATCHES),
});
export type SensorPushParams = z.infer<typeof SensorPushParamsSchema>;

/** `sensor/push` result: per-key high-water acks + the refused batches (O5). */
export const SensorPushResultSchema = z.object({
  acks: z.array(SensorAckSchema),
  rejected: z.array(SensorRejectedSchema),
});
export type SensorPushResult = z.infer<typeof SensorPushResultSchema>;

/** `sensor/state` params: nothing — the device is the channel's principal. */
export const SensorStateParamsSchema = z.object({});
export type SensorStateParams = z.infer<typeof SensorStateParamsSchema>;

/**
 * `sensor/state` result: `acks: []` means "this daemon holds nothing" (a
 * restarted `serve` window is memory-only, F13) — the phone resends everything.
 */
export const SensorStateResultSchema = z.object({
  acks: z.array(SensorAckSchema),
});
export type SensorStateResult = z.infer<typeof SensorStateResultSchema>;
