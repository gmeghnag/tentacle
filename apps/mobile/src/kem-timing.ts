/**
 * What ML-KEM-768 costs on this device (docs/feat/pq-kem-primitive.md, Gate
 * (b)/(c)): the phone pays one keygen and one decapsulation per connection. Pure:
 * the clock, the randomness and the kem are injected (`kem-timing-expo.ts`).
 */

/** The gate: p95 of keygen + decapsulation, in ms. */
export const KEM_BUDGET_MS = 100;
const SEED_BYTES = 64;
const MESSAGE_BYTES = 32;

export interface KemTimingDeps {
  /** Measured iterations. */
  readonly runs: number;
  /** Iterations run first and thrown away. */
  readonly warmup: number;
  /** Milliseconds, monotonic. */
  readonly now: () => number;
  /** Random bytes for the keygen seed and the encapsulation message. */
  readonly seed: (length: number) => Uint8Array;
  readonly keygen: (seed: Uint8Array) => { publicKey: Uint8Array; secretKey: Uint8Array };
  readonly encapsulate: (publicKey: Uint8Array, message: Uint8Array) => { cipherText: Uint8Array };
  readonly decapsulate: (cipherText: Uint8Array, secretKey: Uint8Array) => unknown;
}

export interface KemStats {
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
}

export interface KemTiming {
  readonly runs: number;
  readonly keygen: KemStats;
  readonly decaps: KemStats;
  /** keygen + decaps, summed per iteration. */
  readonly total: KemStats;
}

/** Nearest rank: the smallest sample with at least `p` % of the samples at or below it. */
export function percentile(samples: readonly number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const value = sorted[Math.max(1, Math.ceil((p * sorted.length) / 100)) - 1];
  if (value === undefined) {
    throw new Error("percentile: no samples");
  }
  return value;
}

function stats(samples: readonly number[]): KemStats {
  return {
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    max: percentile(samples, 100),
  };
}

export function measureKem(deps: KemTimingDeps): KemTiming {
  const keygen: number[] = [];
  const decaps: number[] = [];
  const total: number[] = [];
  for (let i = 0; i < deps.warmup + deps.runs; i++) {
    const seed = deps.seed(SEED_BYTES);
    const beforeKeygen = deps.now();
    const keys = deps.keygen(seed);
    const keygenMs = deps.now() - beforeKeygen;
    // The other side's work: needed for a ciphertext, not timed.
    const sent = deps.encapsulate(keys.publicKey, deps.seed(MESSAGE_BYTES));
    const beforeDecaps = deps.now();
    deps.decapsulate(sent.cipherText, keys.secretKey);
    const decapsMs = deps.now() - beforeDecaps;
    if (i >= deps.warmup) {
      keygen.push(keygenMs);
      decaps.push(decapsMs);
      total.push(keygenMs + decapsMs);
    }
  }
  return { runs: total.length, keygen: stats(keygen), decaps: stats(decaps), total: stats(total) };
}

function verdict(result: KemTiming): "ok" | "OVER" {
  return result.total.p95 <= KEM_BUDGET_MS ? "ok" : "OVER";
}

const rounded = (ms: number): number => Math.round(ms * 100) / 100;

/** The figures as app-log fields (that log takes no free text longer than a word). */
export function kemTimingFields(result: KemTiming) {
  return {
    probe: "kem-timing",
    runs: result.runs,
    keygenP50: rounded(result.keygen.p50),
    keygenP95: rounded(result.keygen.p95),
    decapsP50: rounded(result.decaps.p50),
    decapsP95: rounded(result.decaps.p95),
    totalP95: rounded(result.total.p95),
    budget: KEM_BUDGET_MS,
    verdict: verdict(result),
  };
}

export function formatKemTiming(result: KemTiming): string {
  const ms = (value: number): string => value.toFixed(2);
  return [
    `kem-timing runs=${result.runs}`,
    `keygen p50=${ms(result.keygen.p50)} p95=${ms(result.keygen.p95)}`,
    `decaps p50=${ms(result.decaps.p50)} p95=${ms(result.decaps.p95)}`,
    `total p95=${ms(result.total.p95)}`,
    `budget=${KEM_BUDGET_MS} ${verdict(result)}`,
  ].join(" ");
}
