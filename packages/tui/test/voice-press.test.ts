import { describe, expect, test } from "bun:test";
import { DOUBLE_PRESS_MS, PRESS_START, countPresses, foldPress } from "../src/voice-press.ts";

/** T10-b: the press fold (docs/feat/voice-tui-conversation.md, decision 4). */
const idle = { dictating: false, conversationOn: false } as const;
const dictating = { dictating: true, conversationOn: false } as const;

describe("T10-b countPresses", () => {
  test("one byte is one press, two bytes in one chunk are two", () => {
    expect(countPresses("\x12", "r")).toBe(1);
    expect(countPresses("\x12\x12", "r")).toBe(2);
    expect(countPresses("a", "r")).toBe(0);
  });

  test("the CSI u spelling is a press", () => {
    expect(countPresses("\x1b[114;5u", "r")).toBe(1);
    expect(countPresses("\x1b[114;5u\x1b[114;5u", "r")).toBe(2);
    expect(countPresses("\x1b[103;5u", "r")).toBe(0);
  });

  test("another letter maps to its own control byte", () => {
    expect(countPresses("\x07", "g")).toBe(1);
    expect(countPresses("\x07", "r")).toBe(0);
  });
});

describe("T10-b foldPress", () => {
  test("one press → dictation", () => {
    const r = foldPress(PRESS_START, { presses: 1, atMs: 1000, ...idle });
    expect(r.verdict).toBe("dictationToggle");
    expect(r.state.lastAtMs).toBe(1000);
  });

  test("two presses in one chunk → conversation", () => {
    expect(foldPress(PRESS_START, { presses: 2, atMs: 1000, ...idle }).verdict).toBe(
      "conversationToggle",
    );
  });

  test("two presses in one chunk while a dictation is live upgrade (cancel first)", () => {
    const r = foldPress(PRESS_START, { presses: 2, atMs: 1000, ...dictating });
    expect(r.verdict).toBe("upgrade");
    expect(r.state).toEqual(PRESS_START);
  });

  test("a second press at 399 ms upgrades, at 401 ms it finishes the dictation", () => {
    const first = foldPress(PRESS_START, { presses: 1, atMs: 1000, ...idle });
    expect(foldPress(first.state, { presses: 1, atMs: 1399, ...dictating }).verdict).toBe(
      "upgrade",
    );
    expect(foldPress(first.state, { presses: 1, atMs: 1401, ...dictating }).verdict).toBe(
      "dictationToggle",
    );
  });

  test("a press while the mode is on turns it off", () => {
    expect(
      foldPress(PRESS_START, { presses: 1, atMs: 5, dictating: false, conversationOn: true })
        .verdict,
    ).toBe("conversationOff");
  });

  test("a second press with no dictation running is a fresh first press", () => {
    const first = foldPress(PRESS_START, { presses: 1, atMs: 1000, ...idle });
    expect(foldPress(first.state, { presses: 1, atMs: 1100, ...idle }).verdict).toBe(
      "dictationToggle",
    );
  });

  test("no press, no verdict", () => {
    expect(foldPress(PRESS_START, { presses: 0, atMs: 1, ...idle }).verdict).toBe("none");
  });

  test("the window is the documented 400 ms", () => {
    expect(DOUBLE_PRESS_MS).toBe(400);
  });
});
