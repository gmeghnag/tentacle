/**
 * Per-phase latency spans (docs/feat/desktop-latency-trace.md). Pure and
 * off by default: with no sink nothing is timed. A span carries only a phase
 * name, a duration and a byte count — never titles, text or coordinates.
 */
export interface TraceSpan {
  readonly phase: string;
  readonly ms: number;
  readonly bytes?: number;
  readonly ok: boolean;
  readonly note?: string;
}

export type TraceSink = (span: TraceSpan) => void;

/** Hand a span to the sink; tracing can never fail the work it measures. */
export function emitSpan(sink: TraceSink | undefined, span: TraceSpan): void {
  if (sink === undefined) return;
  try {
    sink(span);
  } catch {
    // swallowed on purpose: a full disk must not fail a tool or a turn
  }
}

/**
 * Run `work`, recording one span on success AND on throw (`ok:false`, the
 * original error rethrown unchanged). `sink === undefined` → `work()` as is,
 * no clock read.
 */
export async function timeSpan<T>(
  sink: TraceSink | undefined,
  phase: string,
  now: () => number,
  work: () => Promise<T>,
  bytesOf?: (result: T) => number | undefined,
): Promise<T> {
  if (sink === undefined) return work();
  const start = now();
  let result: T;
  try {
    result = await work();
  } catch (error) {
    emitSpan(sink, { phase, ms: Math.max(0, now() - start), ok: false });
    throw error;
  }
  let bytes: number | undefined;
  try {
    bytes = bytesOf?.(result);
  } catch {
    bytes = undefined;
  }
  emitSpan(sink, {
    phase,
    ms: Math.max(0, now() - start),
    ok: true,
    ...(bytes === undefined ? {} : { bytes }),
  });
  return result;
}

function quantile(sorted: readonly number[], q: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[index] ?? 0;
}

/** p50/p95 (nearest rank) of `ms` per phase. Empty input → `{}`. */
export function summarize(
  spans: readonly TraceSpan[],
): Record<string, { n: number; p50: number; p95: number }> {
  const byPhase = new Map<string, number[]>();
  for (const span of spans) {
    const list = byPhase.get(span.phase) ?? [];
    list.push(span.ms);
    byPhase.set(span.phase, list);
  }
  const out: Record<string, { n: number; p50: number; p95: number }> = {};
  for (const [phase, list] of byPhase) {
    const sorted = [...list].sort((a, b) => a - b);
    out[phase] = { n: sorted.length, p50: quantile(sorted, 0.5), p95: quantile(sorted, 0.95) };
  }
  return out;
}
