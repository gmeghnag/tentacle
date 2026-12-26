/**
 * docs/feat/tui-tokens-per-second.md — the fold: `applyEvent` feeds the rate
 * from events the TUI already receives, `turn_end` appends the summary item,
 * every turn starter resets it, and a `null` rate (key `off`) does nothing.
 */
import { describe, expect, test } from "bun:test";
import { transcriptToMarkdown } from "../src/commands.ts";
import { messagesToItems } from "../src/resume.ts";
import {
  type DisplayItem,
  type DisplayState,
  applyEvent,
  freshState,
  initialState,
  startContinuation,
  startHopWake,
  startTurn,
} from "../src/state.ts";
import { type RateMode, createRate } from "../src/token-rate.ts";

const withRate = (mode: RateMode): DisplayState => ({
  ...initialState,
  rate: createRate(mode, 0),
});
const usage = (completionTokens: number) =>
  ({
    type: "usage" as const,
    usage: { promptTokens: 10, completionTokens, totalTokens: 10 + completionTokens },
  }) as const;
const end = { type: "turn_end" as const, reason: "end_turn" as const };
const rateItems = (s: DisplayState) => s.items.filter((i: DisplayItem) => i.kind === "rate");

function turn(s: DisplayState, t0: number): DisplayState {
  let st = startTurn(s, "hi", t0);
  st = applyEvent(st, { type: "text", delta: "x".repeat(40) }, t0 + 1_000);
  st = applyEvent(st, usage(100), t0 + 3_000);
  return applyEvent(st, end, t0 + 3_000);
}

describe("summary item", () => {
  test("`summary` and `both` append one `rate` item at turn_end; `live` and `off` none", () => {
    for (const mode of ["summary", "both"] as const) {
      const items = rateItems(turn(withRate(mode), 0));
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        kind: "rate",
        text: "100 tok in 2.0 s · 50 tok/s · first token 1.0 s",
      });
    }
    expect(rateItems(turn(withRate("live"), 0))).toHaveLength(0);
    expect(rateItems(turn(initialState, 0))).toHaveLength(0);
  });

  test("a turn with no generation (tool-only) adds no line", () => {
    let s = startTurn(withRate("both"), "hi", 0);
    s = applyEvent(s, usage(50), 1_000);
    expect(rateItems(applyEvent(s, end, 1_000))).toHaveLength(0);
  });

  test("a cancelled turn that generated still reports; one that did not does not", () => {
    let s = startTurn(withRate("both"), "hi", 0);
    s = applyEvent(s, { type: "text", delta: "x".repeat(80) }, 1_000);
    s = applyEvent(s, { type: "text", delta: "y".repeat(80) }, 3_000);
    const done = applyEvent(s, { type: "turn_end", reason: "cancelled" }, 3_100);
    expect(rateItems(done)[0]).toMatchObject({ text: expect.stringContaining("~40 tok in 2.0 s") });
    const none = applyEvent(
      startTurn(withRate("both"), "hi", 0),
      { type: "turn_end", reason: "cancelled" },
      500,
    );
    expect(rateItems(none)).toHaveLength(0);
  });

  test("only the LAST reply keeps a speed line: a new one replaces every earlier one", () => {
    let s = turn(withRate("both"), 0);
    expect(rateItems(s)).toHaveLength(1);
    const first = rateItems(s).slice(0, 1);
    // The old line stays while the next reply streams…
    s = startTurn(s, "again", 100_000);
    s = applyEvent(s, { type: "text", delta: "x".repeat(40) }, 101_000);
    expect(rateItems(s)).toEqual(first);
    // …and is replaced when that turn ends (also: three turns, one line).
    s = applyEvent(s, usage(200), 103_000);
    s = applyEvent(s, end, 103_000);
    expect(rateItems(s)).toHaveLength(1);
    expect(rateItems(s)[0]).toMatchObject({
      text: "200 tok in 2.0 s · 100 tok/s · first token 1.0 s",
    });
    s = turn(s, 200_000);
    expect(rateItems(s)).toHaveLength(1);
    // The line is the LAST item; the replies before it are untouched.
    expect(s.items.at(-1)?.kind).toBe("rate");
    expect(s.items.filter((i: DisplayItem) => i.kind === "user")).toHaveLength(3);
  });

  test("a cancelled turn that generated replaces the old line; one that did not keeps it", () => {
    let s = turn(withRate("both"), 0);
    const old = rateItems(s).slice(0, 1);
    const none = applyEvent(
      startTurn(s, "again", 100_000),
      { type: "turn_end", reason: "cancelled" },
      100_500,
    );
    expect(rateItems(none)).toEqual(old);
    s = startTurn(s, "again", 100_000);
    s = applyEvent(s, { type: "text", delta: "x".repeat(80) }, 101_000);
    s = applyEvent(s, { type: "text", delta: "y".repeat(80) }, 103_000);
    s = applyEvent(s, { type: "turn_end", reason: "cancelled" }, 103_100);
    expect(rateItems(s)).toHaveLength(1);
    expect(rateItems(s)).not.toEqual(old);
  });

  test("the previous turn is never added: every starter resets", () => {
    const first = turn(withRate("both"), 0);
    for (const start of [
      (s: DisplayState) => startTurn(s, "again", 100_000),
      (s: DisplayState) => startContinuation(s, 100_000),
      (s: DisplayState) => startHopWake(s, 100_000),
    ]) {
      let s = start(first);
      s = applyEvent(s, { type: "text", delta: "x".repeat(40) }, 101_000);
      s = applyEvent(s, usage(100), 103_000);
      s = applyEvent(s, end, 103_000);
      const last = rateItems(s).at(-1);
      expect(last).toMatchObject({ text: "100 tok in 2.0 s · 50 tok/s · first token 1.0 s" });
    }
  });

  test("an attach to a running turn (joined) never reports a measured figure or a first-token time", () => {
    let s = startContinuation(withRate("both"), 0, true);
    for (let t = 10_000; t <= 12_000; t += 100) {
      s = applyEvent(s, { type: "text", delta: "abcdefghijklmn" }, t);
    }
    s = applyEvent(s, usage(2_000), 12_000);
    s = applyEvent(s, end, 12_000);
    const text = (rateItems(s).at(-1) as { text: string } | undefined)?.text ?? "";
    expect(text).toContain("~");
    expect(text).not.toContain("first token");
    expect(text).not.toContain("1000 tok/s");
  });

  test("/clear (freshState) keeps the mode; off stays null", () => {
    expect(freshState(withRate("live")).rate?.mode).toBe("live");
    expect(freshState(initialState).rate).toBeNull();
  });
});

describe("rate: null (key off) does nothing", () => {
  test("no rate state is ever created, no extra item, starters keep null", () => {
    let s = startTurn(initialState, "hi", 0);
    expect(s.rate).toBeNull();
    s = applyEvent(s, { type: "text", delta: "hello" }, 100);
    s = applyEvent(s, { type: "reasoning", delta: "hmm" }, 200);
    s = applyEvent(s, usage(10), 300);
    s = applyEvent(s, end, 400);
    expect(s.rate).toBeNull();
    expect(s.items.map((i) => i.kind)).toEqual(["user", "assistant"]);
    expect(startContinuation(s, 500).rate).toBeNull();
    expect(startHopWake(s, 500).rate).toBeNull();
  });
});

describe("the item is display-only", () => {
  test("/save omits it and a resume never rebuilds it", () => {
    const s = turn(withRate("both"), 0);
    expect(rateItems(s)).toHaveLength(1);
    expect(transcriptToMarkdown(s.items)).not.toContain("tok/s");
    expect(messagesToItems([{ role: "user", content: "hi" }]).some((i) => i.kind === "rate")).toBe(
      false,
    );
  });
});
