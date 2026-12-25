/**
 * Adaptive repaint interval for the streamed text (docs/fix/tui-adaptive-repaint.md).
 *
 * Pure and React-free: the clock is injected, so the decision is unit-testable.
 * `usePaintScheduler` (hooks.ts) owns one pacer and only reads `frameMs()`.
 *
 * Rule: keep the render time under `share` of wall time. After a paint that took
 * `cost` ms the next throttled flush waits `cost / share`, never less than
 * `minMs` (today's 33 ms) and never more than `maxMs` (the text must still
 * visibly flow). The cost is smoothed (EMA) so one slow frame does not stretch
 * the interval for long. A person's input resets it at once.
 */

export interface PacerOptions {
  /** Floor: the interval of a cheap render (30 fps). */
  readonly minMs: number;
  /** Ceiling: the longest the text may stand still while it streams. */
  readonly maxMs: number;
  /** Fraction of wall time a render may take (0 < share <= 1). */
  readonly share: number;
  /** EMA weight of the newest sample (0 < alpha <= 1). */
  readonly alpha: number;
}

export const DEFAULT_PACER: PacerOptions = { minMs: 33, maxMs: 250, share: 0.25, alpha: 0.5 };

/** The interval for a given (smoothed) render cost. Pure. */
export function frameFor(costMs: number, opts: PacerOptions = DEFAULT_PACER): number {
  const wanted = Number.isFinite(costMs) && costMs > 0 ? Math.ceil(costMs / opts.share) : 0;
  return Math.min(opts.maxMs, Math.max(opts.minMs, wanted));
}

export interface RepaintPacer {
  /** Interval to use for the next throttled flush. */
  frameMs(): number;
  /** A paint is about to be requested (t = clock now). */
  paintStart(now: number): void;
  /** The paint committed (t = clock now); a no-op without a matching start. */
  paintEnd(now: number): void;
  /** Input / scroll / a discrete event: back to the normal interval at once. */
  reset(): void;
}

export function createRepaintPacer(opts: PacerOptions = DEFAULT_PACER): RepaintPacer {
  let cost = 0;
  let startedAt: number | null = null;
  return {
    frameMs: () => frameFor(cost, opts),
    paintStart(now) {
      // Keep the EARLIEST pending start: two requests before one commit are one paint.
      startedAt ??= now;
    },
    paintEnd(now) {
      if (startedAt === null) {
        return;
      }
      const sample = Math.max(0, now - startedAt);
      startedAt = null;
      cost = cost === 0 ? sample : opts.alpha * sample + (1 - opts.alpha) * cost;
    },
    reset() {
      cost = 0;
      startedAt = null;
    },
  };
}
