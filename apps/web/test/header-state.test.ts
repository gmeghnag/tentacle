/** docs/feat/web-chat-polish.md Tests §6: the header's turn state, in words. */
import { describe, expect, test } from "bun:test";
import { linkGlyph, turnSince, turnWords } from "../src/header-state.ts";
import { linkWords } from "../src/strings.ts";

describe("link glyph (T6)", () => {
  test("each state has a distinct glyph and keeps its word", () => {
    const states = ["up", "reconnecting", "stopped"] as const;
    expect(new Set(states.map((s) => linkGlyph(s))).size).toBe(3);
    expect(linkWords({ state: "up" })).toBe("Connected");
    expect(linkWords({ state: "stopped" } as never)).toBe("Disconnected");
  });
});

describe("header turn state", () => {
  test("running → «Working · 2 min 14 s» from the first sight of the turn", () => {
    const since = turnSince(null, "t1", 10_000);
    expect(turnWords({ running: true, asks: 0, since, now: 10_000 + 134_000 })).toBe(
      "Working · 2 min 14 s",
    );
    expect(turnWords({ running: true, asks: 0, since, now: 10_000 + 9_400 })).toBe("Working · 9 s");
    expect(turnWords({ running: true, asks: 0, since, now: 10_000 + 3_723_000 })).toBe(
      "Working · 1 h 2 min",
    );
  });

  test("running with a pending ask → «Waiting for your phone»", () => {
    const since = turnSince(null, "t1", 0);
    expect(turnWords({ running: true, asks: 1, since, now: 5000 })).toBe("Waiting for your phone");
  });

  test("idle → empty, even with a stale ask", () => {
    expect(turnWords({ running: false, asks: 0, since: null, now: 0 })).toBe("");
    expect(turnWords({ running: false, asks: 2, since: null, now: 0 })).toBe("");
  });

  test("the same key keeps its stamp; a new key resets it; idle clears it", () => {
    const first = turnSince(null, "t1", 100);
    expect(turnSince(first, "t1", 900)).toBe(first);
    expect(turnSince(first, "t2", 900)).toEqual({ key: "t2", at: 900 });
    expect(turnSince(first, null, 900)).toBeNull();
  });
});
