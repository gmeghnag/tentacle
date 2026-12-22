import { describe, expect, test } from "bun:test";
import { type InputRow, inputRender, inputRowCount, inputView } from "../src/input-view.ts";
import { tokenChar } from "../src/token-text.ts";

const A = tokenChar(0);
const B = tokenChar(1);
const labels = new Map([
  [A, "a.png"],
  [B, "b.png"],
]);
const text = (row: InputRow): string => row.segments.map((s) => s.text).join("");

describe("input tokens", () => {
  test("a token renders as [label] in place", () => {
    const view = inputView(`x${A}y`, 3, 10, 80, labels);
    expect(view.lines).toEqual(["x[a.png]y"]);
  });

  test("the cursor maps from the one-code-unit token to its display edge", () => {
    const value = `ab${A}cd`;
    expect(inputView(value, 2, 10, 80, labels).cursorCol).toBe(2); // before `[`
    expect(inputView(value, 3, 10, 80, labels).cursorCol).toBe(9); // after `]`
  });

  test("a token that does not fit moves WHOLE to the next row", () => {
    const value = `abcde${A}z`; // room = 10: "abcde" + "[a.png]" = 12
    const view = inputView(value, value.length, 10, 12, labels);
    expect(view.lines).toEqual(["abcde", "[a.png]z"]);
  });

  test("two tokens keep their order and wrap as separate units", () => {
    const value = `abcdefgh${A}${B}`; // room 10: text 8, then two 7-cell tokens
    const view = inputView(value, value.length, 10, 12, labels);
    expect(view.lines).toEqual(["abcdefgh", "[a.png]", "[b.png]"]);
  });

  test("the cursor at a token boundary paints the boundary cell, never the whole token", () => {
    const { rows } = inputRender(`a${A}b`, 1, null, 10, 40, "", labels);
    const segs = rows[0]?.segments ?? [];
    expect(segs.map((s) => s.text).join("")).toBe("a[a.png]b");
    const tokenSegs = segs.filter((s) => s.token !== undefined);
    expect(tokenSegs.map((s) => s.token)).toEqual(["bracket", "body", "bracket"]);
    // Only the `[` boundary cell is the cursor; the token as a unit is not.
    expect(segs.filter((s) => s.inverse).map((s) => s.text)).toEqual(["["]);
    expect(tokenSegs.every((s) => s.inverse)).toBe(false);
    // The text on either side is not inverse.
    expect(segs.find((s) => s.text === "a")?.inverse).toBe(false);
    expect(segs.find((s) => s.text === "b")?.inverse).toBe(false);
  });

  test("a selection covering a token highlights it whole", () => {
    const { rows } = inputRender(`a${A}b`, 2, 1, 10, 40, "", labels);
    const tokenSegs = (rows[0]?.segments ?? []).filter((s) => s.token !== undefined);
    expect(tokenSegs.map((s) => s.text).join("")).toBe("[a.png]");
    expect(tokenSegs.every((s) => s.inverse)).toBe(true);
  });

  test("row count uses the token's display width, not its one buffer cell", () => {
    // 12 cells of text + a 7-cell token, room 10 → 2 rows (the token moves).
    expect(inputRowCount(`abcdefghijkl${A}`, 13, 12, 10, { tokens: labels })).toBe(2);
    expect(inputRowCount("", 0, 12, 10, { tokens: labels })).toBe(1);
  });

  test("a token too wide for the row shortens whole instead of splitting", () => {
    const long = new Map([[A, "Screenshot 17.09.08.png"]]);
    // room = width - 2: at 24 the full 25-cell token cannot fit, at 27 it can.
    expect(inputView(A, 1, 10, 24, long).lines).toEqual(["[Screenshot…]"]);
    expect(inputRowCount(A, 1, 24, 10, { tokens: long })).toBe(1);
    expect(inputView(A, 1, 10, 28, long).lines).toEqual(["[Screenshot 17.09.08.png]"]);
    // A label with no space is truncated to the same fit.
    const other = new Map([[A, "abcdefghijklmnopqrstuvwxyz"]]);
    expect(inputView(A, 0, 10, 12, other).lines).toEqual(["[abcdefg…]"]);
  });
});
