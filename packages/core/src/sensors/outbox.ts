/**
 * The phone's outbox — a pure reducer over JSON-serialisable state
 * (docs/feat/mobile-sensors-protocol.md §4). S5 persists this state verbatim;
 * S5's uploader feeds it `ack`/`resync` and sends `nextPush`.
 *
 * Invariants that make the failure modes converge:
 * - **Seq, not time, drives dedup** (F7): every batch gets the next seq for its
 *   `(sensor, channel)` key, whatever the phone's wall clock does.
 * - **A droppable entry is acked-away only by `seq ≤ hw`** (F4 lost ack): a
 *   daemon that already applied a push answers with the same hw, so a resend is
 *   idempotent.
 * - **`resync` also RAISES the counter** (F-reinstall): a reinstalled phone with
 *   `nextSeq = 0` learns the daemon's `hw = 500` and must not hand new data a
 *   seq the daemon would dedup as old.
 * - **Nothing is dropped silently** (F3): `expire` returns the dropped span and
 *   makes the key's next batch carry `gapBefore`.
 * - **`nextPush` always progresses**: `append` splits anything over the value
 *   cap or the byte budget, so the first entry always fits a full budget.
 *
 * Pure: no I/O, no `Date.now()` (every action takes `now`).
 */
import {
  SENSOR_BATCH_MAX_VALUES,
  SENSOR_PUSH_MAX_BYTES,
  type SensorAck,
  type SensorBatch,
} from "@tentacle/protocol";
import { sampleTimes } from "./sample.ts";

/** One key of the per-channel counters and pending-gap flags. */
export function outboxKey(sensor: string, channel: string): string {
  return `${sensor}\u0000${channel}`;
}

/** A batch the caller wants to queue, without its seq (the outbox assigns it). */
export interface AppendInput {
  readonly sensor: string;
  readonly channel: string;
  readonly t0: number;
  readonly hz?: number;
  readonly dt?: number[];
  readonly dim?: number;
  readonly v: number[];
  readonly gapBefore?: true;
}

/**
 * A queued batch plus WHEN it was queued. `addedAt` is the phone's own `now`
 * (a monotonic-ish local clock), never the batch's `t0`: expiry must not be
 * fooled by a phone wall clock that jumped (F7).
 */
export interface OutboxEntry {
  readonly batch: SensorBatch;
  readonly addedAt: number;
}

/** The whole persisted state — `JSON.stringify` → `JSON.parse` resumes it. */
export interface OutboxState {
  readonly nextSeq: Readonly<Record<string, number>>;
  /** Oldest first. */
  readonly entries: readonly OutboxEntry[];
  readonly bytes: number;
  readonly pendingGap: Readonly<Record<string, true>>;
}

export function emptyOutbox(): OutboxState {
  return { nextSeq: {}, entries: [], bytes: 0, pendingGap: {} };
}

/** The wire size of one batch. Every field is ASCII, so code units = bytes. */
export function wireBytes(batch: SensorBatch): number {
  return JSON.stringify(batch).length;
}

const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface ExpireOptions {
  /** Drop entries queued longer ago than this (default 24 h). */
  readonly maxAgeMs?: number;
  /** Drop oldest entries until the queue is at or under this many wire bytes. */
  readonly maxBytes?: number;
}

/** What `expire` dropped, per key — the UI reports it, so nothing vanishes silently. */
export interface DroppedSpan {
  readonly key: string;
  /** Phone wall-clock ms of the first dropped sample. */
  readonly fromT: number;
  /** Phone wall-clock ms of the last dropped sample. */
  readonly toT: number;
}

/** Build the chunk a slice of samples becomes, without its seq. */
function chunkOf(
  input: AppendInput,
  startSample: number,
  samples: number,
): Omit<SensorBatch, "seq"> {
  const dim = input.dim ?? 1;
  const v = input.v.slice(startSample * dim, (startSample + samples) * dim);
  // A later chunk's `t0` is its first sample's time, so its offsets must be
  // rebased too — otherwise `sampleTimes` counts `dt[start]` twice.
  const dtBase = input.dt?.[startSample] ?? 0;
  const t0 =
    input.dt !== undefined
      ? input.t0 + dtBase
      : input.t0 + Math.round((startSample * 1000) / (input.hz ?? 1));
  const chunk: Omit<SensorBatch, "seq"> = {
    sensor: input.sensor,
    channel: input.channel,
    t0,
    ...(input.hz !== undefined ? { hz: input.hz } : {}),
    ...(input.dt !== undefined
      ? { dt: input.dt.slice(startSample, startSample + samples).map((d) => d - dtBase) }
      : {}),
    ...(input.dim !== undefined ? { dim: input.dim } : {}),
    v,
  };
  return chunk;
}

/**
 * Split one append into wire batches: at most `SENSOR_BATCH_MAX_VALUES` values
 * (aligned to `dim`) and at most `SENSOR_PUSH_MAX_BYTES` each. A later chunk's
 * `t0` is the time of ITS first sample, so the time base stays honest.
 */
function split(input: AppendInput): Omit<SensorBatch, "seq">[] {
  const dim = input.dim ?? 1;
  const totalSamples = Math.floor(input.v.length / dim);
  // An empty batch is `validateBatch`'s `{ok:false,"empty"}`: the outbox never
  // queues one (a keep-alive is an empty PUSH, not an empty batch).
  if (totalSamples === 0) return [];
  const chunks: Omit<SensorBatch, "seq">[] = [];
  let start = 0;
  while (start < totalSamples) {
    let samples = Math.min(Math.floor(SENSOR_BATCH_MAX_VALUES / dim), totalSamples - start);
    while (
      samples > 1 &&
      wireBytes({ ...chunkOf(input, start, samples), seq: 0 }) > SENSOR_PUSH_MAX_BYTES
    ) {
      samples = Math.floor(samples / 2);
    }
    chunks.push(chunkOf(input, start, samples));
    start += samples;
  }
  return chunks;
}

/**
 * Queue a batch (or the several chunks one oversized batch becomes). The key's
 * next batch carries `gapBefore` when something was dropped since the last one.
 */
export function append(
  state: OutboxState,
  input: AppendInput,
  now: number,
): { state: OutboxState; seqs: number[] } {
  const key = outboxKey(input.sensor, input.channel);
  const needsGap = state.pendingGap[key] === true || input.gapBefore === true;
  const nextSeq = { ...state.nextSeq };
  let seq = nextSeq[key] ?? 0;
  const added: OutboxEntry[] = [];
  const seqs: number[] = [];
  for (const [index, chunk] of split(input).entries()) {
    const batch: SensorBatch = { ...chunk, seq };
    added.push({
      batch: needsGap && index === 0 ? { ...batch, gapBefore: true } : batch,
      addedAt: now,
    });
    seqs.push(seq);
    seq++;
  }
  nextSeq[key] = seq;
  const pendingGap = { ...state.pendingGap };
  // Only a queued batch can CARRY the gap: an empty append queues nothing, so
  // the marker must stay — or be SET, when the empty input itself reported the
  // gap (F3, F-S4-15: the gap is never lost without a trace).
  if (needsGap && added.length > 0) delete pendingGap[key];
  else if (needsGap) pendingGap[key] = true;
  return {
    state: {
      nextSeq,
      entries: [...state.entries, ...added],
      bytes: state.bytes + added.reduce((sum, entry) => sum + wireBytes(entry.batch), 0),
      pendingGap,
    },
    seqs,
  };
}

/** The daemon's high-water seq per key, applied: drop `seq ≤ hw`, keep the counter ahead. */
function applyHighWater(state: OutboxState, acks: readonly SensorAck[]): OutboxState {
  if (acks.length === 0) return state;
  const highWater = new Map<string, number>();
  for (const ack of acks) {
    const key = outboxKey(ack.sensor, ack.channel);
    highWater.set(key, Math.max(highWater.get(key) ?? 0, ack.seq));
  }
  const nextSeq = { ...state.nextSeq };
  for (const [key, hw] of highWater) {
    // F-reinstall: a phone whose state was lost must not reuse a seq the daemon
    // already holds (it would dedup new data as old).
    nextSeq[key] = Math.max(nextSeq[key] ?? 0, hw + 1);
  }
  const kept = state.entries.filter((entry) => {
    const key = outboxKey(entry.batch.sensor, entry.batch.channel);
    const hw = highWater.get(key);
    return hw === undefined || entry.batch.seq > hw;
  });
  return {
    ...state,
    nextSeq,
    entries: kept,
    bytes: kept.reduce((sum, entry) => sum + wireBytes(entry.batch), 0),
  };
}

/** Apply a push result's acks (F4: idempotent). */
export function ack(state: OutboxState, acks: readonly SensorAck[]): OutboxState {
  return applyHighWater(state, acks);
}

/**
 * Apply `sensor/state`'s answer (F13/F-reinstall). `[]` trims nothing — the
 * daemon holds nothing, so everything retained is resent.
 */
export function resync(state: OutboxState, acks: readonly SensorAck[]): OutboxState {
  return applyHighWater(state, acks);
}

/**
 * Drop what is too old or does not fit, OLDEST first, and report each key's
 * dropped span. An entry dropped this way makes the key's next batch carry
 * `gapBefore`, so the gap is visible on the wire (F3).
 */
export function expire(
  state: OutboxState,
  now: number,
  options: ExpireOptions = {},
): { state: OutboxState; dropped: DroppedSpan[] } {
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const drop = new Set<OutboxEntry>();
  for (const entry of state.entries) {
    if (now - entry.addedAt > maxAgeMs) drop.add(entry);
  }
  let bytes = state.entries
    .filter((entry) => !drop.has(entry))
    .reduce((sum, entry) => sum + wireBytes(entry.batch), 0);
  if (options.maxBytes !== undefined) {
    for (const entry of state.entries) {
      if (bytes <= options.maxBytes) break;
      if (drop.has(entry)) continue;
      drop.add(entry);
      bytes -= wireBytes(entry.batch);
    }
  }
  if (drop.size === 0) return { state, dropped: [] };

  const spans = new Map<string, { fromT: number; toT: number }>();
  for (const entry of drop) {
    const key = outboxKey(entry.batch.sensor, entry.batch.channel);
    const times = sampleTimes(entry.batch);
    const fromT = entry.batch.t0;
    const toT = times.at(-1) ?? entry.batch.t0;
    const span = spans.get(key);
    spans.set(key, {
      fromT: Math.min(span?.fromT ?? fromT, fromT),
      toT: Math.max(span?.toT ?? toT, toT),
    });
  }
  const pendingGap = { ...state.pendingGap };
  for (const key of spans.keys()) pendingGap[key] = true;
  return {
    state: {
      ...state,
      entries: state.entries.filter((entry) => !drop.has(entry)),
      bytes,
      pendingGap,
    },
    dropped: [...spans].map(([key, span]) => ({ key, ...span })),
  };
}

/**
 * The oldest batches that fit one `sensor/push` call, never splitting one.
 * Oldest-first, so a full budget always makes progress (append guarantees the
 * first entry fits a full budget).
 */
export function nextPush(
  state: OutboxState,
  budgetBytes: number = SENSOR_PUSH_MAX_BYTES,
): { batches: SensorBatch[]; bytes: number } {
  const batches: SensorBatch[] = [];
  let bytes = 0;
  for (const entry of state.entries) {
    const size = wireBytes(entry.batch);
    if (bytes + size > budgetBytes) break;
    batches.push(entry.batch);
    bytes += size;
  }
  return { batches, bytes };
}
