/**
 * docs/feat/tui-tokens-per-second.md — the pure rate maths (no React, no clock:
 * every function takes `now`).
 */
import { describe, expect, test } from "bun:test";
import {
  createRate,
  fitRate,
  foldDelta,
  foldToolStart,
  foldTurnEnd,
  foldUsage,
  formatLive,
  formatSummary,
  liveRate,
  resetRate,
  showLive,
  showSummary,
  turnSummary,
} from "../src/token-rate.ts";

function rate(mode: "live" | "summary" | "both" = "both", at = 0) {
  const r = createRate(mode, at);
  if (r === null) {
    throw new Error("expected a rate state");
  }
  return r;
}

/** 14 chars every 100 ms for `ms` ms starting at `from`: 140 chars/s = 35 tok/s. */
function stream(s: ReturnType<typeof rate>, from: number, ms: number) {
  let r = s;
  for (let t = from; t <= from + ms; t += 100) {
    r = foldDelta(r, 14, t);
  }
  return r;
}

describe("modes", () => {
  test("showLive / showSummary per mode; off creates no state", () => {
    expect([showLive("live"), showLive("both"), showLive("summary"), showLive("off")]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect([
      showSummary("summary"),
      showSummary("both"),
      showSummary("live"),
      showSummary("off"),
    ]).toEqual([true, true, false, false]);
    expect(createRate("off", 0)).toBeNull();
  });
});

describe("liveRate", () => {
  test("null before any delta, and under 1 s of generation", () => {
    expect(liveRate(rate(), 5_000)).toBeNull();
    const r = stream(rate(), 1_000, 800);
    expect(liveRate(r, 1_800)).toBeNull();
  });

  test("window maths: 140 chars/s ÷ 4 = 35 tok/s", () => {
    const r = stream(rate(), 1_000, 3_000);
    expect(liveRate(r, 4_000)).toEqual({ tokPerSec: 35, estimate: true });
  });

  test("the window is rolling: a speed change shows within ~3 s", () => {
    let r = stream(rate(), 1_000, 3_000); // 35 tok/s
    for (let t = 4_100; t <= 8_000; t += 100) {
      r = foldDelta(r, 28, t); // 70 tok/s
    }
    expect(liveRate(r, 8_000)?.tokPerSec).toBe(70);
  });

  test("a single batched burst (zero elapsed) is null, never Infinity/NaN", () => {
    let r = rate();
    r = foldDelta(r, 4_000, 1_000);
    r = foldDelta(r, 4_000, 1_000);
    expect(liveRate(r, 2_500)).toBeNull();
    expect(liveRate(r, 1_000)).toBeNull();
  });

  test("a clock that goes backwards is null", () => {
    const r = stream(rate(), 5_000, 2_000);
    expect(liveRate(r, 1_000)).toBeNull();
  });

  test("reasoning deltas count as generation (same fold)", () => {
    const r = foldDelta(foldDelta(rate(), 14, 1_000), 14, 3_000);
    expect(liveRate(r, 3_000)?.tokPerSec).toBe(2);
  });

  test("a stalled stream (>1.5 s without a delta) is null, and returns on the next delta", () => {
    const r = stream(rate(), 1_000, 3_000);
    expect(liveRate(r, 4_000)).not.toBeNull();
    expect(liveRate(r, 6_000)).toBeNull(); // 2 s of silence
    const back = stream(r, 9_000, 700);
    expect(liveRate(back, 9_700)).not.toBeNull();
  });
});

describe("rounds and the summary", () => {
  test("usage closes the round with the REAL count over first delta → usage", () => {
    let r = stream(rate(), 1_000, 1_900); // text 1.0–2.9 s
    r = foldUsage(r, 200, 3_000); // 200 tok over 2 s
    r = foldTurnEnd(r, 3_000);
    const sum = turnSummary(r);
    expect(sum).toMatchObject({ tokens: 200, genMs: 2_000, tokPerSec: 100, estimate: false });
    expect(liveRate(r, 3_000)).toBeNull(); // no open round
  });

  test("big tool args: 2100 completion tokens, 300 chars of text → window ends at usage, finite", () => {
    let r = rate();
    r = foldDelta(r, 150, 1_000);
    r = foldDelta(r, 150, 2_000);
    r = foldUsage(r, 2_100, 52_000); // the 2k-token fs_write argument took 50 s
    const sum = turnSummary(foldTurnEnd(r, 52_000));
    expect(sum?.tokPerSec).toBe(41); // 2100 tok / 51 s, not 2100 / 1 s
    expect(Number.isFinite(sum?.tokPerSec)).toBe(true);
  });

  test("no usage → closed by the chars estimate over first→last delta, estimate=true", () => {
    let r = foldDelta(rate(), 40, 1_000);
    r = foldDelta(r, 40, 3_000); // 80 chars = 20 tok over 2 s
    const sum = turnSummary(foldTurnEnd(r, 3_500));
    expect(sum).toMatchObject({ tokens: 20, genMs: 2_000, tokPerSec: 10, estimate: true });
  });

  test("usage with completionTokens 0 counts as no usage (estimate)", () => {
    let r = foldDelta(rate(), 40, 1_000);
    r = foldDelta(r, 40, 3_000);
    r = foldUsage(r, 0, 3_100);
    expect(turnSummary(foldTurnEnd(r, 3_100))?.estimate).toBe(true);
  });

  test("a tool-only round is excluded from tokens AND time; a usage with no open round is ignored", () => {
    let r = foldUsage(rate(), 500, 1_000); // tool-only round: usage, no delta
    r = foldToolStart(r, 1_000);
    expect(turnSummary(foldTurnEnd(r, 2_000))).toBeNull();
    // then a real round
    r = foldDelta(r, 40, 10_000);
    r = foldUsage(r, 100, 12_000);
    r = foldUsage(r, 9_999, 12_500); // the forced-report `final` usage: no open round
    expect(turnSummary(foldTurnEnd(r, 12_500))).toMatchObject({ tokens: 100, genMs: 2_000 });
  });

  test("multi-round: Σ tokens ÷ Σ generation ms, tool time excluded", () => {
    let r = foldDelta(rate(), 40, 1_000);
    r = foldUsage(r, 100, 3_000); // 100 tok / 2 s
    r = foldToolStart(r, 3_000);
    r = foldDelta(r, 40, 63_000); // 60 s of tool time in between
    r = foldUsage(r, 100, 65_000); // 100 tok / 2 s
    const sum = turnSummary(foldTurnEnd(r, 65_000));
    expect(sum).toMatchObject({ tokens: 200, genMs: 4_000, tokPerSec: 50, estimate: false });
  });

  test("a mix of measured and estimated rounds is an estimate", () => {
    let r = foldDelta(rate(), 40, 1_000);
    r = foldUsage(r, 100, 3_000);
    r = foldDelta(r, 40, 10_000);
    r = foldDelta(r, 40, 12_000); // closed by turn_end, no usage
    expect(turnSummary(foldTurnEnd(r, 12_000))?.estimate).toBe(true);
  });

  test("time to first token: turn start → first delta", () => {
    let r = rate("both", 1_000);
    r = foldDelta(r, 40, 2_200);
    r = foldUsage(r, 100, 4_200);
    expect(turnSummary(foldTurnEnd(r, 4_200))?.ttftMs).toBe(1_200);
  });

  test("no generation, genMs <= 0, tokens 0 → null", () => {
    expect(turnSummary(foldTurnEnd(rate(), 9_000))).toBeNull();
    const burst = foldTurnEnd(foldDelta(rate(), 40, 1_000), 1_000); // genMs 0
    expect(turnSummary(burst)).toBeNull();
  });

  test("resetRate starts a fresh turn (the summary never adds the previous one) and keeps null", () => {
    let r = foldDelta(rate(), 40, 1_000);
    r = foldUsage(r, 100, 3_000);
    const fresh = resetRate(r, 10_000);
    expect(turnSummary(fresh ?? r)).toBeNull();
    expect(fresh?.mode).toBe("both");
    expect(resetRate(null, 10_000)).toBeNull();
  });
});

describe("a turn joined mid-way (attach to a running turn)", () => {
  test("the open round is never a measured figure, and there is no first-token time", () => {
    // Turn started at 0, this TUI attached at 10 s: the `usage` count covers the 10 s it never saw.
    let r = resetRate(rate("both", 0), 0, true) ?? rate();
    r = stream(r, 10_000, 2_000); // 21 deltas × 14 chars = 294 chars ≈ 74 tok seen
    r = foldUsage(r, 2_000, 12_000);
    const sum = turnSummary(foldTurnEnd(r, 12_000));
    expect(sum?.estimate).toBe(true);
    expect(sum?.tokens).toBeLessThan(200); // the seen chars, not the round's 2000
    expect(sum?.ttftMs).toBeNull();
  });

  test("only the first round is partial: a later round is measured again", () => {
    let r = resetRate(rate("both", 0), 0, true) ?? rate();
    r = stream(r, 10_000, 2_000);
    r = foldUsage(r, 2_000, 12_000);
    r = foldToolStart(r, 12_000);
    r = foldDelta(r, 40, 20_000);
    r = foldUsage(r, 100, 22_000);
    const sum = turnSummary(foldTurnEnd(r, 22_000));
    expect(sum?.tokens).toBeGreaterThan(170); // 100 measured + the seen estimate
    expect(sum?.estimate).toBe(true); // the estimated round keeps the `~`
    expect(sum?.ttftMs).toBeNull();
  });
});

describe("formatters", () => {
  test("live: `~42 tok/s`", () => {
    expect(formatLive({ tokPerSec: 42, estimate: true })).toBe("~42 tok/s");
  });

  test("summary: measured vs estimated, k for thousands, first-token time", () => {
    expect(
      formatSummary({
        tokens: 1_800,
        genMs: 43_000,
        tokPerSec: 42,
        ttftMs: 1_200,
        estimate: false,
      }),
    ).toBe("1.8k tok in 43 s · 42 tok/s · first token 1.2 s");
    expect(
      formatSummary({ tokens: 90, genMs: 2_000, tokPerSec: 45, ttftMs: null, estimate: true }),
    ).toBe("~90 tok in 2.0 s · ~45 tok/s");
  });

  test("fitRate drops the label when the line would not fit the width", () => {
    expect(fitRate(30, "~42 tok/s", 80)).toBe("~42 tok/s");
    expect(fitRate(30, "~42 tok/s", 41)).toBeNull();
    expect(fitRate(30, "~42 tok/s", 42)).toBe("~42 tok/s");
    expect(fitRate(30, null, 80)).toBeNull();
  });
});
