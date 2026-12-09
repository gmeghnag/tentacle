/**
 * docs/feat/web-chat-polish.md Tests §2: Copy → «Copied» for COPIED_MS, a
 * refusal → «Couldn't copy», a second press restarts the window. The
 * confirmation is a word and a glyph, never a colour.
 */
import { describe, expect, test } from "bun:test";
import {
  COPIED_MS,
  COPY_IDLE,
  type CopyEvent,
  type CopyState,
  copyButton,
  copyStep,
} from "../src/copy-state.ts";

const run = (...events: CopyEvent[]): CopyState => events.reduce(copyStep, COPY_IDLE);

describe("copy state", () => {
  test("idle and pressed read «Copy»", () => {
    expect(copyButton(COPY_IDLE, 0)).toEqual({ word: "Copy", glyph: "⧉" });
    expect(copyButton(run({ kind: "press" }), 0).word).toBe("Copy");
  });

  test("press + ok → «Copied» ✓ until COPIED_MS, then «Copy»", () => {
    const s = run({ kind: "press" }, { kind: "ok", now: 1000 });
    expect(copyButton(s, 1000)).toEqual({ word: "Copied", glyph: "✓" });
    expect(copyButton(s, 1000 + COPIED_MS - 1).word).toBe("Copied");
    expect(copyButton(s, 1000 + COPIED_MS).word).toBe("Copy");
    expect(copyStep(s, { kind: "tick", now: 1000 + COPIED_MS })).toEqual(COPY_IDLE);
    expect(copyStep(s, { kind: "tick", now: 1500 })).toBe(s);
  });

  test("a refused clipboard → «Couldn't copy» for the window, then «Copy»", () => {
    const s = run({ kind: "press" }, { kind: "fail", now: 0 });
    expect(copyButton(s, 10)).toEqual({ word: "Couldn't copy", glyph: "!" });
    expect(copyButton(copyStep(s, { kind: "tick", now: COPIED_MS }), COPIED_MS).word).toBe("Copy");
  });

  test("a second press restarts the window: no stuck «Copied», no early «Copy»", () => {
    const s = run(
      { kind: "press" },
      { kind: "ok", now: 0 },
      { kind: "press" },
      { kind: "ok", now: 1500 },
    );
    // The first window's tick must not end the second one.
    const ticked = copyStep(s, { kind: "tick", now: COPIED_MS });
    expect(copyButton(ticked, COPIED_MS).word).toBe("Copied");
    expect(copyButton(ticked, 1500 + COPIED_MS).word).toBe("Copy");
  });

  test("the three words and glyphs are distinct", () => {
    const words = [
      copyButton(COPY_IDLE, 0),
      copyButton(run({ kind: "ok", now: 0 }), 0),
      copyButton(run({ kind: "fail", now: 0 }), 0),
    ];
    expect(new Set(words.map((w) => w.word)).size).toBe(3);
    expect(new Set(words.map((w) => w.glyph)).size).toBe(3);
  });
});
