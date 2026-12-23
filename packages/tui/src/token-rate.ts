/**
 * Tokens per second for the TUI (docs/feat/tui-tokens-per-second.md): pure,
 * React-free, no clock (every function takes `now`), no I/O (AGENTS §7).
 *
 * The rate is derived from events the TUI already folds — text/reasoning
 * deltas, the round's `usage`, `tool_start`, `turn_end` — so nothing crosses the
 * wire. While a round streams, the figure is an ESTIMATE (chars ÷ 4 over a
 * rolling 3 s window, shown `~`); when the round's `usage` lands it is replaced
 * by the measured one (real completion tokens ÷ first delta → `usage`). Prompt
 * processing is not inside it (it is the wait BEFORE the first delta, reported as
 * time to first token); tool execution is not either (each round is its own
 * window). Reasoning tokens count as generation. On `connect` and pods the
 * batching of `$/progress` frames is inside the number (same bias both ways).
 */
import { DEFAULT_CHARS_PER_TOKEN } from "@tentacle/core";

/** `tui.tokenRate`. */
export type RateMode = "live" | "summary" | "both" | "off";

/** The label is shown only while the stream is alive: silence past this hides it. */
export const STALL_MS = 1_500;
/** The rolling window of the live figure. */
const WINDOW_MS = 3_000;
/** A sample of cumulative chars is kept at most this often (ring ≤ 12 entries). */
const SAMPLE_EVERY_MS = 250;
/** No figure before the round has generated this long. */
const MIN_GENERATING_MS = 1_000;
/** …nor from a window narrower than this (one batched burst). */
const MIN_WINDOW_MS = 500;
/** The slot's value only moves on this grid (it rides `Thinking`'s 500 ms tick). */
const QUANTUM_MS = 500;

interface Sample {
  readonly t: number;
  readonly chars: number;
}

export interface RateState {
  readonly mode: Exclude<RateMode, "off">;
  /** The turn's start (time to first token counts from here). */
  readonly turnStartedAt: number;
  /** Time of the turn's first delta, or null. */
  readonly firstDeltaAt: number | null;
  /** The OPEN round: its first and last delta, and the chars since. */
  readonly roundFirstAt: number | null;
  readonly roundLastAt: number;
  readonly roundChars: number;
  readonly samples: readonly Sample[];
  /** The turn's closed rounds. */
  readonly genMs: number;
  readonly tokens: number;
  /** Every closed round was measured (a real `usage` count). */
  readonly exact: boolean;
  /**
   * This TUI joined a turn already running (attach): the round open at the
   * join is only partly seen — its `usage` counts tokens from before — so it is
   * closed by the estimate, and the first-token time (not seen) is never shown.
   */
  readonly joined: boolean;
  /** The partial round (if `joined`) is still ahead: the first round to close. */
  readonly partialPending: boolean;
}

export function showLive(mode: RateMode): boolean {
  return mode === "live" || mode === "both";
}

export function showSummary(mode: RateMode): boolean {
  return mode === "summary" || mode === "both";
}

/** The state for a mode; `off` has none at all (no fold ever runs). */
export function createRate(
  mode: RateMode,
  turnStartedAt: number,
  joined = false,
): RateState | null {
  if (mode === "off") {
    return null;
  }
  return {
    mode,
    turnStartedAt,
    firstDeltaAt: null,
    roundFirstAt: null,
    roundLastAt: 0,
    roundChars: 0,
    samples: [],
    genMs: 0,
    tokens: 0,
    exact: true,
    joined,
    partialPending: joined,
  };
}

/** A fresh turn: the previous one is never added. `null` (off) stays `null`. */
export function resetRate(
  s: RateState | null,
  turnStartedAt: number,
  joined = false,
): RateState | null {
  return s === null ? null : createRate(s.mode, turnStartedAt, joined);
}

/** A text or reasoning delta of `chars` characters arrived. O(1). */
export function foldDelta(s: RateState, chars: number, now: number): RateState {
  const roundFirstAt = s.roundFirstAt ?? now;
  const roundChars = s.roundChars + chars;
  const last = s.samples.at(-1);
  let samples = s.samples;
  if (last === undefined || now - last.t >= SAMPLE_EVERY_MS || now < last.t) {
    samples = [...s.samples.filter((x) => x.t >= now - WINDOW_MS), { t: now, chars: roundChars }];
  }
  return {
    ...s,
    firstDeltaAt: s.firstDeltaAt ?? now,
    roundFirstAt,
    roundLastAt: now,
    roundChars,
    samples,
  };
}

function closed(s: RateState, tokens: number, genMs: number, exact: boolean): RateState {
  return {
    ...s,
    partialPending: false,
    roundFirstAt: null,
    roundLastAt: 0,
    roundChars: 0,
    samples: [],
    genMs: s.genMs + genMs,
    tokens: s.tokens + tokens,
    exact: s.exact && exact,
  };
}

/** The open round, closed by the chars estimate over first → last delta. */
function closeByEstimate(s: RateState): RateState {
  if (s.roundFirstAt === null) {
    return s;
  }
  const tokens = Math.round(s.roundChars / DEFAULT_CHARS_PER_TOKEN);
  return closed(s, tokens, Math.max(0, s.roundLastAt - s.roundFirstAt), false);
}

/**
 * The round's `usage` (= the provider's `done`). The measured window runs from
 * the first delta to NOW, not to the last delta: the completion count includes
 * tool-call argument tokens that never arrive as text. A `usage` with no open
 * round (a tool-only round, the forced report's `final`) is ignored; one with
 * no count closes the round by the estimate.
 */
export function foldUsage(s: RateState, completionTokens: number, now: number): RateState {
  if (s.roundFirstAt === null) {
    return s;
  }
  if (!(completionTokens > 0) || s.partialPending) {
    return closeByEstimate(s);
  }
  return closed(s, completionTokens, Math.max(0, now - s.roundFirstAt), true);
}

/** A tool starts: tool time is never inside a window. */
export function foldToolStart(s: RateState, _now: number): RateState {
  return closeByEstimate(s);
}

/** The turn ended (done, cancelled, failed): an open round is closed. */
export function foldTurnEnd(s: RateState, _now: number): RateState {
  return closeByEstimate(s);
}

/**
 * The live figure, or `null` (no round, under 1 s of generation, a window too
 * narrow, a stream that stalled, a clock gone backwards). Never NaN/Infinity.
 */
export function liveRate(
  s: RateState,
  now: number,
): { readonly tokPerSec: number; readonly estimate: true } | null {
  if (s.roundFirstAt === null) {
    return null;
  }
  const at = Math.floor(now / QUANTUM_MS) * QUANTUM_MS;
  if (now < s.roundLastAt || at - s.roundLastAt > STALL_MS) {
    return null;
  }
  if (now - s.roundFirstAt < MIN_GENERATING_MS) {
    return null;
  }
  const from = s.samples.find((x) => x.t >= now - WINDOW_MS);
  if (from === undefined) {
    return null;
  }
  const dt = s.roundLastAt - from.t;
  if (!(dt >= MIN_WINDOW_MS)) {
    return null;
  }
  const tokPerSec = Math.round((s.roundChars - from.chars) / DEFAULT_CHARS_PER_TOKEN / (dt / 1000));
  return Number.isFinite(tokPerSec) && tokPerSec > 0 ? { tokPerSec, estimate: true } : null;
}

export interface TurnRate {
  readonly tokens: number;
  readonly genMs: number;
  readonly tokPerSec: number;
  readonly ttftMs: number | null;
  readonly estimate: boolean;
}

/** The finished turn's figures; `null` when there is nothing honest to say. */
export function turnSummary(s: RateState): TurnRate | null {
  if (s.roundFirstAt !== null || s.tokens <= 0 || s.genMs <= 0) {
    return null;
  }
  return {
    tokens: s.tokens,
    genMs: s.genMs,
    tokPerSec: Math.round(s.tokens / (s.genMs / 1000)),
    ttftMs:
      s.joined || s.firstDeltaAt === null ? null : Math.max(0, s.firstDeltaAt - s.turnStartedAt),
    estimate: !s.exact,
  };
}

export function formatLive(r: { readonly tokPerSec: number; readonly estimate?: boolean }): string {
  return `~${r.tokPerSec} tok/s`;
}

function seconds(ms: number): string {
  const s = ms / 1000;
  return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
}

function count(n: number): string {
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`;
}

/** `1.8k tok in 43 s · 42 tok/s · first token 1.2 s` (`~` before an estimated figure). */
export function formatSummary(x: TurnRate): string {
  const tilde = x.estimate ? "~" : "";
  const parts = [
    `${tilde}${count(x.tokens)} tok in ${seconds(x.genMs)}`,
    `${tilde}${x.tokPerSec} tok/s`,
  ];
  if (x.ttftMs !== null) {
    parts.push(`first token ${seconds(x.ttftMs)}`);
  }
  return parts.join(" · ");
}

/** The label if ` · label` fits after a prefix of `prefixLen` cells in `columns`, else null. */
export function fitRate(prefixLen: number, label: string | null, columns: number): string | null {
  return label !== null && prefixLen + 3 + label.length <= columns ? label : null;
}
