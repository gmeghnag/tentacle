/**
 * `serve`'s in-memory sensor window (docs/feat/mobile-sensors-daemon-store.md,
 * slice S2 of docs/feat/mobile-sensors.md).
 *
 * Plain class: no I/O, no timers, no `Date.now()` (`recvAt` is a parameter), and
 * EVERY method is synchronous — `push` is atomic with respect to every other
 * handler because nothing in it awaits (the load-bearing assumption; AGENTS §7
 * "don't serialize the RPC peer"). Memory only (owner Q3): a restart loses the
 * window and `state` says so. Keyed `device → sensor → channel`; the device id
 * comes from the connection's principal, never from a parameter.
 *
 * Raw batches are kept as received (phone time, out-of-range values counted in
 * `droppedValues`, never altered): the folds are S3's.
 */
import {
  type ClockState,
  emptyClock,
  observe,
  sampleTimes,
  skewMs,
  validateBatch,
  wireBytes,
} from "@tentacle/core";
import {
  JsonRpcErrorCode,
  SENSOR_PUSH_MAX_BYTES,
  SENSOR_PUSH_MAX_SOURCES,
  type SensorAck,
  type SensorBatch,
  type SensorInfo,
  type SensorPushParams,
  type SensorPushResult,
  type SensorRejected,
  type SensorStateResult,
} from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";

const HOUR_MS = 60 * 60 * 1000;

/** Retention for one channel: values per key, and age (ms of PHONE time) from the key's newest sample. */
export interface ChannelLimit {
  readonly maxValues: number;
  readonly maxAgeMs: number | undefined;
}

export interface SensorStoreLimits {
  /** Per channel name; `other` covers every unknown channel. */
  readonly channels: Readonly<Record<string, ChannelLimit>>;
  readonly other: ChannelLimit;
  readonly maxSensorsPerDevice: number;
  readonly maxKeysPerDevice: number;
  readonly maxValuesPerDevice: number;
}

export const DEFAULT_SENSOR_LIMITS: SensorStoreLimits = {
  channels: {
    hr: { maxValues: 43_200, maxAgeMs: 12 * HOUR_MS },
    contact: { maxValues: 43_200, maxAgeMs: 12 * HOUR_MS },
    battery: { maxValues: 43_200, maxAgeMs: 12 * HOUR_MS },
    rr: { maxValues: 172_800, maxAgeMs: 12 * HOUR_MS },
    acc: { maxValues: 270_000, maxAgeMs: 30 * 60 * 1000 },
    ecg: { maxValues: 39_000, maxAgeMs: undefined },
  },
  other: { maxValues: 43_200, maxAgeMs: 12 * HOUR_MS },
  maxSensorsPerDevice: SENSOR_PUSH_MAX_SOURCES,
  maxKeysPerDevice: 32,
  maxValuesPerDevice: 1_500_000,
};

/** One stored batch, as received. */
export interface StoredBatch {
  readonly batch: SensorBatch;
  /** The phone-time ms of this batch's last sample. */
  readonly endAt: number;
  readonly gapBefore: boolean;
  /** Device-wide arrival counter: the device budget evicts the smallest first. */
  readonly arrival: number;
}

export interface ChannelView {
  readonly channel: string;
  readonly highWater: number;
  readonly batches: number;
  readonly values: number;
  /** Phone-time ms of the newest stored sample, if any. */
  readonly lastSampleAt: number | undefined;
  readonly droppedValues: number;
  readonly rejectedCount: number;
  /** Values evicted by a size cap (not by age): "older data dropped: memory cap". */
  readonly evictedByCap: number;
}

export interface SourceView {
  readonly deviceId: string;
  readonly sensor: string;
  readonly info: SensorInfo | undefined;
  /** |daemon − phone| clock offset, `undefined` when nothing was observed. */
  readonly skewMs: number | undefined;
  readonly channels: readonly ChannelView[];
}

interface Key {
  hw: number;
  batches: StoredBatch[];
  values: number;
  droppedValues: number;
  rejectedCount: number;
  evictedByCap: number;
}

interface Device {
  clock: ClockState;
  /** sensor → last info (undefined until a `sources[]` entry names it). */
  sensors: Map<string, SensorInfo | undefined>;
  /** `${sensor}\u0000${channel}` → key. */
  keys: Map<string, { sensor: string; channel: string; key: Key }>;
  values: number;
  arrival: number;
}

const keyId = (sensor: string, channel: string): string => `${sensor}\u0000${channel}`;

export class SensorStore {
  private readonly limits: SensorStoreLimits;
  private readonly devices = new Map<string, Device>();

  constructor(limits: Partial<SensorStoreLimits> = {}) {
    this.limits = { ...DEFAULT_SENSOR_LIMITS, ...limits };
  }

  /**
   * Apply one `sensor/push` from `deviceId`. All-or-nothing on the byte budget
   * (an over-budget call throws before ANY mutation); otherwise per-batch
   * outcomes are acked (and listed in `rejected` when refused, so the phone's
   * outbox drains and the drop is visible).
   */
  push(deviceId: string, params: SensorPushParams, recvAt: number): SensorPushResult {
    let bytes = 0;
    for (const batch of params.batches) bytes += wireBytes(batch);
    if (bytes > SENSOR_PUSH_MAX_BYTES) {
      throw new RpcError(
        JsonRpcErrorCode.InvalidParams,
        `sensor/push over ${SENSOR_PUSH_MAX_BYTES} bytes`,
      );
    }

    const device = this.device(deviceId);
    device.clock = observe(device.clock, { sentAt: params.sentAt, recvAt });

    for (const info of params.sources) {
      if (
        device.sensors.has(info.sensor) ||
        device.sensors.size < this.limits.maxSensorsPerDevice
      ) {
        device.sensors.set(info.sensor, info);
      }
    }

    const ackSeq = new Map<string, SensorAck>();
    const rejected: SensorRejected[] = [];
    const touched = new Set<Key>();
    const reject = (batch: SensorBatch, reason: string): void => {
      rejected.push({ sensor: batch.sensor, channel: batch.channel, seq: batch.seq, reason });
    };

    for (const batch of params.batches) {
      const id = keyId(batch.sensor, batch.channel);
      const held = device.keys.get(id)?.key;
      const call = ackSeq.get(id);
      if (call === undefined) {
        ackSeq.set(id, { sensor: batch.sensor, channel: batch.channel, seq: batch.seq });
      } else if (batch.seq > call.seq) {
        ackSeq.set(id, { ...call, seq: batch.seq });
      }

      if (held !== undefined && batch.seq <= held.hw) continue; // dedup: acked, not stored

      let key = held;
      if (key === undefined) {
        const newSensor = !device.sensors.has(batch.sensor);
        if (
          (newSensor && device.sensors.size >= this.limits.maxSensorsPerDevice) ||
          device.keys.size >= this.limits.maxKeysPerDevice
        ) {
          reject(batch, "too many sensors/channels from this phone");
          continue;
        }
        if (newSensor) device.sensors.set(batch.sensor, undefined);
        key = {
          hw: -1,
          batches: [],
          values: 0,
          droppedValues: 0,
          rejectedCount: 0,
          evictedByCap: 0,
        };
        device.keys.set(id, { sensor: batch.sensor, channel: batch.channel, key });
      }

      const check = validateBatch(batch);
      key.hw = batch.seq;
      if (!check.ok) {
        key.rejectedCount++;
        reject(batch, check.reason);
        continue;
      }
      key.droppedValues += check.dropped;
      const times = sampleTimes(batch);
      key.batches.push({
        batch,
        endAt: times[times.length - 1] ?? batch.t0,
        gapBefore: batch.gapBefore === true,
        arrival: device.arrival++,
      });
      key.values += batch.v.length;
      device.values += batch.v.length;
      touched.add(key);
    }

    for (const entry of device.keys.values()) {
      if (touched.has(entry.key)) this.trimKey(device, entry.channel, entry.key);
    }
    this.trimDevice(device);

    // Acks: held high-water wins over the call's max (a dedup'd lower seq).
    const acks: SensorAck[] = [];
    for (const [id, ack] of ackSeq) {
      const held = device.keys.get(id)?.key;
      acks.push(held === undefined ? ack : { ...ack, seq: Math.max(held.hw, ack.seq) });
    }
    return { acks, rejected };
  }

  /** The high-water of every key held for this device (`[]` for an unknown device or a fresh daemon). */
  state(deviceId: string): SensorStateResult {
    const device = this.devices.get(deviceId);
    if (device === undefined) return { acks: [] };
    const acks: SensorAck[] = [];
    for (const { sensor, channel, key } of device.keys.values()) {
      acks.push({ sensor, channel, seq: key.hw });
    }
    return { acks };
  }

  /** Drop everything held for a device (a revoked phone's data does not outlive its pairing). */
  forgetDevice(deviceId: string): void {
    this.devices.delete(deviceId);
  }

  /** One view per `(device, sensor)` the store knows. */
  sources(): readonly SourceView[] {
    const out: SourceView[] = [];
    for (const [deviceId, device] of this.devices) {
      for (const [sensor, info] of device.sensors) {
        const channels: ChannelView[] = [];
        for (const entry of device.keys.values()) {
          if (entry.sensor !== sensor) continue;
          const { key } = entry;
          let lastSampleAt: number | undefined;
          for (const b of key.batches) {
            if (lastSampleAt === undefined || b.endAt > lastSampleAt) lastSampleAt = b.endAt;
          }
          channels.push({
            channel: entry.channel,
            highWater: key.hw,
            batches: key.batches.length,
            values: key.values,
            lastSampleAt,
            droppedValues: key.droppedValues,
            rejectedCount: key.rejectedCount,
            evictedByCap: key.evictedByCap,
          });
        }
        out.push({ deviceId, sensor, info, skewMs: skewMs(device.clock), channels });
      }
    }
    return out;
  }

  /** Stored batches of one key, oldest first (a copy of the list). */
  batches(deviceId: string, sensor: string, channel: string): readonly StoredBatch[] {
    const key = this.devices.get(deviceId)?.keys.get(keyId(sensor, channel))?.key;
    return key === undefined ? [] : [...key.batches];
  }

  /** Total values held for a device (tests, S3 status). */
  totalValues(deviceId: string): number {
    return this.devices.get(deviceId)?.values ?? 0;
  }

  private device(deviceId: string): Device {
    let device = this.devices.get(deviceId);
    if (device === undefined) {
      device = { clock: emptyClock(), sensors: new Map(), keys: new Map(), values: 0, arrival: 0 };
      this.devices.set(deviceId, device);
    }
    return device;
  }

  private limitFor(channel: string): ChannelLimit {
    return this.limits.channels[channel] ?? this.limits.other;
  }

  /** Age (from the key's newest phone sample), then the per-key value cap; whole batches, oldest first. */
  private trimKey(device: Device, channel: string, key: Key): void {
    const limit = this.limitFor(channel);
    if (limit.maxAgeMs !== undefined) {
      let newest = Number.NEGATIVE_INFINITY;
      for (const b of key.batches) newest = Math.max(newest, b.endAt);
      const cutoff = newest - limit.maxAgeMs;
      while (key.batches.length > 0 && (key.batches[0]?.endAt ?? newest) < cutoff) {
        this.evict(device, key, false);
      }
    }
    while (key.values > limit.maxValues && key.batches.length > 0) this.evict(device, key, true);
  }

  /** Device budget: evict the device-wide oldest-arrived batch across keys. */
  private trimDevice(device: Device): void {
    while (device.values > this.limits.maxValuesPerDevice) {
      let victim: Key | undefined;
      let oldest = Number.POSITIVE_INFINITY;
      for (const { key } of device.keys.values()) {
        const first = key.batches[0];
        if (first !== undefined && first.arrival < oldest) {
          oldest = first.arrival;
          victim = key;
        }
      }
      if (victim === undefined) return;
      this.evict(device, victim, true);
    }
  }

  private evict(device: Device, key: Key, byCap: boolean): void {
    const gone = key.batches.shift();
    if (gone === undefined) return;
    const n = gone.batch.v.length;
    key.values -= n;
    device.values -= n;
    if (byCap) key.evictedByCap += n;
  }
}
