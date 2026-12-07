/**
 * What ML-KEM-768 costs on this device (docs/feat/pq-kem-primitive.md, Gate
 * (b)/(c)): the phone pays one keygen and one decapsulation per connection. Pure:
 * the clock, the randomness and the kem are injected (`kem-timing-expo.ts`).
 */
import type { PqKem } from "@tentacle/transport/pq-native";
import type { PhoneSigner } from "./pq-cryptokit.ts";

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

/**
 * G0-AWS (docs/feat/pq-ios-awslc.md O8): the same budget over what the phone
 * runs on the NATIVE backend — keygen + decapsulation + ML-DSA sign + verify —
 * through the very `PqKem` / `PhoneSigner` objects the app uses. Async (the
 * native calls are), pure (clock and objects injected).
 */
export interface PqTimingDeps {
  readonly runs: number;
  readonly warmup: number;
  readonly now: () => number;
  readonly kem: PqKem;
  readonly signer: PhoneSigner;
}

export interface PqTiming {
  readonly runs: number;
  readonly keygen: KemStats;
  readonly decaps: KemStats;
  readonly sign: KemStats;
  readonly verify: KemStats;
  /** keygen + decaps + sign + verify, summed per iteration. */
  readonly total: KemStats;
}

const PROBE_MESSAGE = new Uint8Array(32);
const PROBE_CONTEXT = new TextEncoder().encode("tentacle-e2e/4 initiator");

export async function measurePq(deps: PqTimingDeps): Promise<PqTiming> {
  const samples = {
    keygen: [] as number[],
    decaps: [] as number[],
    sign: [] as number[],
    verify: [] as number[],
    total: [] as number[],
  };
  const key = await deps.signer.generate(false);
  for (let i = 0; i < deps.warmup + deps.runs; i++) {
    let at = deps.now();
    const lap = (): number => {
      const before = at;
      at = deps.now();
      return at - before;
    };
    const pair = await deps.kem.kemKeygen();
    const keygenMs = lap();
    // The other side's work: needed for a ciphertext, not timed.
    const sent = await deps.kem.kemEncaps(pair.ek);
    at = deps.now();
    await deps.kem.kemDecaps(pair.dk, sent.ct);
    const decapsMs = lap();
    const signature = await deps.signer.sign(key, PROBE_MESSAGE, PROBE_CONTEXT);
    const signMs = lap();
    const valid = await deps.signer.verify(key.pk, PROBE_MESSAGE, signature, PROBE_CONTEXT);
    const verifyMs = lap();
    if (!valid) throw new Error("pq-timing: verify refused the probe's own signature");
    if (i >= deps.warmup) {
      samples.keygen.push(keygenMs);
      samples.decaps.push(decapsMs);
      samples.sign.push(signMs);
      samples.verify.push(verifyMs);
      samples.total.push(keygenMs + decapsMs + signMs + verifyMs);
    }
  }
  return {
    runs: samples.total.length,
    keygen: stats(samples.keygen),
    decaps: stats(samples.decaps),
    sign: stats(samples.sign),
    verify: stats(samples.verify),
    total: stats(samples.total),
  };
}

/** G0-AWS's app-log line: p95 of the four-operation total against the same budget. */
export function pqTimingFields(backend: PqKem["backend"], result: PqTiming) {
  return {
    probe: "pq-timing",
    backend,
    runs: result.runs,
    keygenP95: rounded(result.keygen.p95),
    decapsP95: rounded(result.decaps.p95),
    signP95: rounded(result.sign.p95),
    verifyP95: rounded(result.verify.p95),
    totalP50: rounded(result.total.p50),
    totalP95: rounded(result.total.p95),
    budget: KEM_BUDGET_MS,
    verdict: result.total.p95 <= KEM_BUDGET_MS ? "ok" : "OVER",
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
