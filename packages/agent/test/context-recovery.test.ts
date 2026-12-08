/**
 * The recovery ladder's pure decisions (docs/feat/context-recovery-ladder.md):
 * room-left instructions, the step order and the replaced history's turn index.
 */
import { describe, expect, test } from "bun:test";
import { type ContextBudget, planContextBudget } from "@tentacle/core";
import {
  ladderRecovery,
  ladderStep,
  pressureInstruction,
  turnFromAfterReplacement,
} from "../src/context-recovery.ts";

/** The budget a request of this size has in this window. */
const budgetOf = (window: number, room: number): ContextBudget =>
  planContextBudget({ window, promptTokens: window - Math.ceil(window / 50) - room });

const WINDOWS = [32_768, 262_144, 1_000_000] as const;

describe("pressureInstruction (T2: thresholds on room left)", () => {
  test("room = 12,288 is a warn, 12,289 is not — in every window", () => {
    for (const window of WINDOWS) {
      const warn = pressureInstruction(budgetOf(window, 12_288), true);
      expect(warn).toContain("tokens of room left in a");
      expect(warn).toContain("call context_reset");
      expect(warn).not.toContain("nothing else");
      expect(pressureInstruction(budgetOf(window, 12_289), true)).toBeUndefined();
    }
  });

  test("room = 6,144 is the ultimatum, 6,145 is the warn", () => {
    for (const window of WINDOWS) {
      const now = pressureInstruction(budgetOf(window, 6_144), true);
      expect(now).toContain("Call context_reset now");
      expect(now).toContain("nothing else");
      expect(pressureInstruction(budgetOf(window, 6_145), true)).not.toContain("nothing else");
    }
  });

  test("room = 4,095 is full: no instruction (the ladder speaks, not this)", () => {
    for (const window of WINDOWS) {
      expect(budgetOf(window, 4_095).level).toBe("full");
      expect(pressureInstruction(budgetOf(window, 4_095), true)).toBeUndefined();
    }
  });

  test("no instruction when context_reset is not offered (D3), or with no plan", () => {
    expect(pressureInstruction(budgetOf(262_144, 12_288), false)).toBeUndefined();
    expect(pressureInstruction(undefined, true)).toBeUndefined();
  });

  test("carries the room and the window, not a percentage", () => {
    const line = pressureInstruction(budgetOf(262_144, 12_000), true) ?? "";
    expect(line).toContain("~12k tokens");
    expect(line).toContain("262.1k window");
    const small = pressureInstruction(budgetOf(32_768, 6_000), true) ?? "";
    expect(small).toContain("~6k tokens");
  });
});

describe("ladderStep (T3: class × step × outcome)", () => {
  test("prune first only when configured and not yet tried", () => {
    expect(
      ladderStep({ pruneConfigured: true, pruned: false, autoCompact: true, compacted: false }),
    ).toBe("prune");
    expect(
      ladderStep({ pruneConfigured: false, pruned: false, autoCompact: true, compacted: false }),
    ).toBe("compact");
    expect(
      ladderStep({ pruneConfigured: true, pruned: true, autoCompact: true, compacted: false }),
    ).toBe("compact");
  });

  test("compaction off → fail (after the prune, if any)", () => {
    expect(
      ladderStep({ pruneConfigured: false, pruned: false, autoCompact: false, compacted: false }),
    ).toBe("fail");
    expect(
      ladderStep({ pruneConfigured: true, pruned: true, autoCompact: false, compacted: false }),
    ).toBe("fail");
  });

  test("never twice in one turn", () => {
    expect(
      ladderStep({ pruneConfigured: true, pruned: true, autoCompact: true, compacted: true }),
    ).toBe("fail");
  });
});

describe("ladderRecovery", () => {
  test("off, compacted (with figures), failed (with the reason)", () => {
    expect(ladderRecovery({ autoCompact: false })).toEqual({ kind: "off" });
    expect(
      ladderRecovery({ autoCompact: true, compacted: { fromTokens: 255_200, toTokens: 40_000 } }),
    ).toEqual({
      kind: "compacted",
      fromTokens: 255_200,
      toTokens: 40_000,
    });
    expect(ladderRecovery({ autoCompact: true, failure: "the summary was empty" })).toEqual({
      kind: "failed",
      reason: "the summary was empty",
    });
  });
});

describe("turnFromAfterReplacement (T6: the turn's images survive)", () => {
  test("the opener inside the tail keeps its distance from the end", () => {
    // 100 old messages, opener at 90, tail from 60 → the new history is 50 long
    // (system + summary + the 40-message tail): the opener is 10 from the end.
    expect(
      turnFromAfterReplacement({ oldLength: 100, newLength: 50, turnFrom: 90, tailStart: 60 }),
    ).toBe(40);
  });

  test("an opener that was summarised starts the turn at the tail's first message", () => {
    // Tail index in the new history: 50 − (100 − 60) = 10.
    expect(
      turnFromAfterReplacement({ oldLength: 100, newLength: 50, turnFrom: 30, tailStart: 60 }),
    ).toBe(10);
  });

  test("no tail (a whole-history summary) → the turn starts at the end", () => {
    expect(
      turnFromAfterReplacement({ oldLength: 100, newLength: 3, turnFrom: 30, tailStart: 100 }),
    ).toBe(3);
  });

  test("a turn that began before the tail is never before it in the new history", () => {
    const moved = turnFromAfterReplacement({
      oldLength: 10,
      newLength: 2,
      turnFrom: 0,
      tailStart: 8,
    });
    expect(moved).toBe(0);
    expect(moved).toBeLessThanOrEqual(2);
  });
});
