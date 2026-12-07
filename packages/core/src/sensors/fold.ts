import type { SensorSample, SensorStoredBatch } from "./reader.ts";
/**
 * Pure folds over the sensor window (docs/feat/mobile-sensors-tools.md D4).
 *
 * `now` and the window are always parameters, and nothing here formats text —
 * the tools do (`@tentacle/tools`). Every rule is stated once here and tested
 * without a store, an RPC frame or a clock (AGENTS §7 "logic lives in pure
 * modules").
 */
import { inBounds, sampleTimes } from "./sample.ts";

export type { SensorSample };

/** A window's samples, plus the values dropped for being out of range. */
export interface WindowSamples {
  readonly samples: readonly SensorSample[];
  readonly dropped: number;
  /** Phone-time ms of each in-window batch start the phone flagged `gapBefore` (data lost before it). */
  readonly gapAt: readonly number[];
}

export const NO_WINDOW: WindowSamples = { samples: [], dropped: 0, gapAt: [] };

/** One emptied stretch of phone time. */
export interface SensorGap {
  readonly fromMs: number;
  readonly toMs: number;
}

/** How much of the window a channel actually covered. */
export interface Coverage {
  readonly coveredS: number;
  readonly windowS: number;
  readonly gaps: readonly SensorGap[];
}

export interface HeartRateCoverage extends Coverage {
  readonly noContactS: number;
}

export interface HeartRateSummary {
  readonly samples: number;
  readonly dropped: number;
  /** Excluded: HR arrived with `contact = 0` (umbrella F2), counted here. */
  readonly noContactSamples: number;
  readonly minBpm: number | undefined;
  readonly avgBpm: number | undefined;
  readonly maxBpm: number | undefined;
  /** Seconds per zone (1..5), only with `maxHr`; values under 50 % count in no zone. */
  readonly zones: readonly number[] | undefined;
  readonly coverage: HeartRateCoverage;
}

export interface HrvSummary {
  readonly rmssdMs: number;
  readonly sdnnMs: number;
  readonly beats: number;
  readonly artefactPct: number;
}

export interface MovementSummary {
  /** Mean |a| deviation from 1 g, in mG. */
  readonly meanDeviationMg: number;
  readonly coverage: Coverage;
  readonly samples: number;
  readonly dropped: number;
}

export interface GenericSummary {
  readonly n: number;
  readonly min: number;
  readonly max: number;
  readonly avg: number;
  readonly last: number;
}

/** One sample's scalar value: the value itself, or the vector's magnitude (ACC). */
function sampleValue(
  batch: { readonly v: readonly number[]; readonly dim?: number | undefined },
  index: number,
): number {
  const dim = batch.dim ?? 1;
  let sum = 0;
  for (let d = 0; d < dim; d++) {
    const value = batch.v[index * dim + d] ?? 0;
    sum += value * value;
  }
  return dim === 1 ? (batch.v[index] ?? 0) : Math.sqrt(sum);
}

/**
 * The window's samples in PHONE time, out-of-range values dropped and counted
 * (never "fixed": umbrella §2). A multi-axis batch contributes its vector
 * magnitude, because a per-axis report is not what a tool answer states.
 */
export function windowSamples(
  batches: readonly SensorStoredBatch[],
  channel: string,
  fromMs: number,
  toMs: number,
): WindowSamples {
  const samples: SensorSample[] = [];
  let dropped = 0;
  const gapAt: number[] = [];
  for (const stored of batches) {
    if (stored.batch.channel !== channel) continue;
    const times = sampleTimes(stored.batch);
    const dim = stored.batch.dim ?? 1;
    for (let i = 0; i < times.length; i++) {
      const t = times[i] ?? stored.batch.t0;
      if (t < fromMs || t > toMs) continue;
      // The loss is BEFORE the batch's first sample: inside the window only then.
      if (stored.gapBefore && i === 0) gapAt.push(t);
      let ok = true;
      for (let d = 0; d < dim; d++) {
        if (!inBounds(channel, stored.batch.v[i * dim + d] ?? 0)) ok = false;
      }
      if (!ok) {
        dropped++;
        continue;
      }
      samples.push({ t, v: sampleValue(stored.batch, i) });
    }
  }
  return { samples, dropped, gapAt };
}

/** The last contact value at or before `t` (samples ascending), or `undefined`. */
export function contactAt(contactSamples: readonly SensorSample[], t: number): number | undefined {
  let value: number | undefined;
  for (const sample of contactSamples) {
    if (sample.t > t) break;
    value = sample.v;
  }
  return value;
}

const secondOf = (t: number): number => Math.floor(t / 1000);

/**
 * The seconds a window covered, plus its emptied stretches: a hole over 5 s,
 * or a non-empty hole before a sample the phone flagged `gapBefore` (`gapAt`).
 */
export function coverageOf(
  samples: readonly SensorSample[],
  fromMs: number,
  toMs: number,
  gapAt: readonly number[] = [],
): Coverage {
  const seconds = [...new Set(samples.map((s) => secondOf(s.t)))].sort((a, b) => a - b);
  const reported = new Set(gapAt.map(secondOf));
  const gaps: SensorGap[] = [];
  const windowS = Math.max(0, (toMs - fromMs) / 1000);
  const first = seconds[0];
  if (first !== undefined) {
    const firstMs = first * 1000;
    if (firstMs - fromMs > 5000 || (reported.has(first) && firstMs > fromMs)) {
      gaps.push({ fromMs, toMs: firstMs });
    }
    for (let i = 1; i < seconds.length; i++) {
      const prev = seconds[i - 1];
      const next = seconds[i];
      if (prev === undefined || next === undefined) continue;
      if (next - prev > 5 || (reported.has(next) && next - prev > 1)) {
        gaps.push({ fromMs: (prev + 1) * 1000, toMs: next * 1000 });
      }
    }
    const last = seconds[seconds.length - 1];
    if (last !== undefined && toMs - (last + 1) * 1000 > 5000) {
      gaps.push({ fromMs: (last + 1) * 1000, toMs });
    }
  }
  return { coveredS: seconds.length, windowS, gaps };
}

const mean = (values: readonly number[]): number =>
  values.reduce((sum, v) => sum + v, 0) / values.length;

const stddev = (values: readonly number[], avg: number): number =>
  Math.sqrt(values.reduce((sum, v) => sum + (v - avg) ** 2, 0) / values.length);

/** 5-zone split of `maxHr`: 50–60–70–80–90–100 %. */
const zoneOf = (bpm: number, maxHr: number): number => {
  const pct = (bpm / maxHr) * 100;
  if (pct < 50) return 0;
  if (pct < 60) return 1;
  if (pct < 70) return 2;
  if (pct < 80) return 3;
  if (pct < 90) return 4;
  return 5;
};

/**
 * Heart rate over the window: avg/min/max, seconds in each zone (with `maxHr`),
 * and coverage. A sample whose contact reads 0 is EXCLUDED and counted.
 */
export function hrSummary(
  hr: readonly SensorSample[],
  contact: readonly SensorSample[],
  fromMs: number,
  toMs: number,
  maxHr?: number,
  dropped = 0,
  gapAt: readonly number[] = [],
): HeartRateSummary {
  let contactIndex = 0;
  let noContactSamples = 0;
  let sum = 0;
  let minBpm: number | undefined;
  let maxBpm: number | undefined;
  const perSecond = new Map<number, number>();
  const noContactSeconds = new Set<number>();
  for (const sample of hr) {
    while (contactIndex + 1 < contact.length && (contact[contactIndex + 1]?.t ?? 0) <= sample.t) {
      contactIndex++;
    }
    const at = contact[contactIndex];
    const contactValue = at !== undefined && at.t <= sample.t ? at.v : undefined;
    if (contactValue === 0) {
      noContactSamples++;
      noContactSeconds.add(secondOf(sample.t));
      continue;
    }
    const second = secondOf(sample.t);
    perSecond.set(second, sample.v);
    sum += sample.v;
    minBpm = minBpm === undefined ? sample.v : Math.min(minBpm, sample.v);
    maxBpm = maxBpm === undefined ? sample.v : Math.max(maxBpm, sample.v);
  }
  const covered = [...perSecond.entries()].map(([second, v]) => ({ second, v }));
  const samplePoints = covered.map(({ second, v }) => ({ t: second * 1000, v }));
  const coverage = coverageOf(samplePoints, fromMs, toMs, gapAt);
  const zones =
    maxHr === undefined
      ? undefined
      : covered.reduce<number[]>(
          (out, { v }) => {
            const zone = zoneOf(v, maxHr);
            if (zone > 0) out[zone - 1] = (out[zone - 1] ?? 0) + 1;
            return out;
          },
          [0, 0, 0, 0, 0],
        );
  const samples = hr.length;
  return {
    samples,
    dropped,
    noContactSamples,
    minBpm,
    avgBpm: samples - noContactSamples > 0 ? sum / (samples - noContactSamples) : undefined,
    maxBpm,
    zones,
    coverage: { ...coverage, noContactS: noContactSeconds.size },
  };
}

/** A successive RR beat differs from the previous ACCEPTED one by more than this. */
const HRV_ARTEFACT_FRACTION = 0.2;
/** Fewer accepted beats than this says "not enough beats", never a made-up metric. */
export const HRV_MIN_BEATS = 10;

/**
 * RR-interval HRV: RMSSD and SDNN in ms, the accepted beat count and the
 * artefact share (out-of-range values + successive differences > 20 %).
 * `undefined` when fewer than 10 beats survive.
 */
export function hrvSummary(
  rr: readonly SensorSample[],
  fromMs: number,
  toMs: number,
  dropped = 0,
): HrvSummary | undefined {
  void fromMs;
  void toMs;
  const accepted: number[] = [];
  let artefacts = dropped;
  // A beat that disagreed with the anchor but may be the first of a new LEVEL
  // (fix round 1: anchoring on the window's first beat alone lets one premature
  // beat, or a real step change, mark every later beat an artefact).
  let pending: number | undefined;
  const sameLevel = (a: number, b: number): boolean => Math.abs(a - b) <= b * HRV_ARTEFACT_FRACTION;
  for (const sample of rr) {
    const previous = accepted[accepted.length - 1];
    if (previous === undefined) {
      accepted.push(sample.v);
      continue;
    }
    if (sameLevel(sample.v, previous)) {
      if (pending !== undefined) {
        // The lone disagreeing beat was noise.
        artefacts++;
        pending = undefined;
      }
      accepted.push(sample.v);
      continue;
    }
    if (pending !== undefined && sameLevel(sample.v, pending)) {
      // Two beats agree with each other on a new level: the reference moved.
      // Re-anchor on them; a lone FIRST beat the rest disagrees with is itself
      // the artefact (a premature beat at the window's start).
      if (accepted.length === 1) {
        accepted.pop();
        artefacts++;
      }
      accepted.push(pending, sample.v);
      pending = undefined;
      continue;
    }
    if (pending !== undefined) artefacts++;
    pending = sample.v;
  }
  if (pending !== undefined) artefacts++;
  const attempted = rr.length + dropped;
  if (accepted.length < HRV_MIN_BEATS) return undefined;
  const differences: number[] = [];
  for (let i = 1; i < accepted.length; i++) {
    const a = accepted[i - 1] ?? 0;
    const b = accepted[i] ?? 0;
    differences.push(b - a);
  }
  const avg = mean(accepted);
  return {
    rmssdMs: Math.sqrt(mean(differences.map((d) => d * d))),
    sdnnMs: stddev(accepted, avg),
    beats: accepted.length,
    artefactPct: attempted === 0 ? 0 : (artefacts / attempted) * 100,
  };
}

/** Movement: mean |a| deviation from 1 g (mG) and the window's coverage. */
export function movementSummary(
  acc: readonly SensorSample[],
  fromMs: number,
  toMs: number,
  dropped = 0,
  gapAt: readonly number[] = [],
): MovementSummary {
  const deviations = acc.map((s) => Math.abs(s.v - 1000));
  return {
    meanDeviationMg: deviations.length === 0 ? 0 : mean(deviations),
    coverage: coverageOf(acc, fromMs, toMs, gapAt),
    samples: acc.length,
    dropped,
  };
}

/** A channel this build has no rule for: n/min/max/avg/last, never a guess. */
export function genericSummary(samples: readonly SensorSample[]): GenericSummary | undefined {
  if (samples.length === 0) return undefined;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let sum = 0;
  for (const sample of samples) {
    min = Math.min(min, sample.v);
    max = Math.max(max, sample.v);
    sum += sample.v;
  }
  return {
    n: samples.length,
    min,
    max,
    avg: sum / samples.length,
    last: samples[samples.length - 1]?.v ?? 0,
  };
}
