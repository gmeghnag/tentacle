/**
 * feat/desktop-person-pause T1 + T4: the pure pause rules. Every row is a
 * safety property: a kill switch that pauses instead of stopping, or a resume a
 * non-person can give, is exactly what this must refuse.
 */
import { describe, expect, test } from "bun:test";
import {
  POINTER_GATE_START,
  type PointerGate,
  answerAllowed,
  feedPointerGate,
  inputKindOf,
  pauseEnd,
  stopDisposition,
} from "../src/desktop-pause.ts";

describe("stopDisposition (T1)", () => {
  // Mutation: `hotkey` → pause → the kill switch row goes red.
  // feat/desktop-whole-pc P1: a hard ask's one-shot pauses too (the owner, 2026-12-19).
  // Mutation: `hard` → stop → its row goes red.
  test("only the person's input on a token TS knows, with a capable helper, pauses", () => {
    const rows: [string | undefined, boolean, "lease" | "lent" | "hard" | "unknown", string][] = [
      ["user-input", true, "lease", "pause"],
      ["user-input", true, "lent", "pause"],
      ["user-input", true, "hard", "pause"],
      ["user-input", true, "unknown", "stop"],
      ["user-input", false, "lease", "stop"],
      ["user-input", false, "lent", "stop"],
      ["user-input", false, "hard", "stop"],
      ["hotkey", true, "hard", "stop"],
      ["hotkey", true, "lease", "stop"],
      ["menu", true, "lease", "stop"],
      ["controls-lost", true, "lent", "stop"],
      ["window-closed", true, "lease", "stop"],
      ["expired", true, "lease", "stop"],
      ["banana", true, "lease", "stop"],
      [undefined, true, "lease", "stop"],
    ];
    for (const [reason, capable, token, want] of rows) {
      expect([reason, capable, token, stopDisposition(reason, { capable, token })]).toEqual([
        reason,
        capable,
        token,
        want,
      ]);
    }
  });
});

describe("answerAllowed (T1)", () => {
  test("a resume needs a person; a stop is anyone's", () => {
    expect(answerAllowed("resume", { kind: "indicator" })).toBe(true);
    expect(answerAllowed("resume", { kind: "device", deviceId: "d1" })).toBe(true);
    for (const by of [null, undefined, {}, { kind: "model" }, { kind: "device" }, "indicator"]) {
      expect(answerAllowed("resume", by)).toBe(false);
    }
    expect(answerAllowed("stop", null)).toBe(true);
  });
});

describe("pauseEnd (T1)", () => {
  test("each non-resume answer maps to its lease end", () => {
    expect(pauseEnd("stop")).toBe("user-input");
    expect(pauseEnd("timeout")).toBe("pause-timeout");
    expect(pauseEnd("kill")).toBe("stop");
    expect(pauseEnd("turn-end")).toBe("turn-end");
  });
});

describe("inputKindOf", () => {
  test("validates the helper's field", () => {
    expect(inputKindOf("pointer")).toBe("pointer");
    expect(inputKindOf("scroll")).toBe("scroll");
    expect(inputKindOf("rm -rf")).toBeUndefined();
    expect(inputKindOf(3)).toBeUndefined();
  });
});

/** T4: the SAME table runs in Swift (`ControlTests.swift`) and Rust (`tests/pure.rs`). */
describe("pointer gate (T4)", () => {
  const run = (moves: { dx: number; dy: number; at: number; stamped?: boolean }[]): boolean => {
    let gate: PointerGate = POINTER_GATE_START;
    for (const move of moves) {
      const fed = feedPointerGate(gate, { ...move, stamped: move.stamped === true });
      if (fed.trips) return true;
      gate = fed.gate;
    }
    return false;
  };

  test("7 points within 500 ms does not trip", () => {
    expect(
      run([
        { dx: 3, dy: 0, at: 0 },
        { dx: 0, dy: 4, at: 100 },
      ]),
    ).toBe(false);
  });
  test("8 points within 500 ms trips", () => {
    expect(
      run([
        { dx: 5.7, dy: 0, at: 0 },
        { dx: 0, dy: 5.7, at: 400 },
      ]),
    ).toBe(true);
  });
  // A resting hand: two points there and back, a hundred times a second.
  test("jitter never adds up", () => {
    const moves = Array.from({ length: 500 }, (_, i) => ({
      dx: i % 2 === 0 ? 2 : -2,
      dy: 0,
      at: i * 10,
    }));
    expect(run(moves)).toBe(false);
  });
  test("7, a 600 ms gap, 7 does not trip", () => {
    expect(
      run([
        { dx: 7, dy: 0, at: 0 },
        { dx: 7, dy: 0, at: 600 },
      ]),
    ).toBe(false);
  });
  test("a stamped move never counts", () => {
    expect(run([{ dx: 100, dy: 100, at: 0, stamped: true }])).toBe(false);
    expect(
      run([
        { dx: 7, dy: 0, at: 0 },
        { dx: 50, dy: 0, at: 10, stamped: true },
      ]),
    ).toBe(false);
  });
});
