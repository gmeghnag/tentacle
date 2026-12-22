import { describe, expect, test } from "bun:test";
import {
  type EditorState,
  deleteBack,
  deleteWord,
  insert,
  insertToken,
  moveCursor,
  moveWord,
  selectionRange,
} from "../src/editor.ts";
import { tokenChar } from "../src/token-text.ts";

const A = tokenChar(0);
const B = tokenChar(1);
const state = (value: string, cursor: number, anchor: number | null = null): EditorState => ({
  value,
  cursor,
  anchor,
});

describe("editor attachment tokens", () => {
  test("insert puts the token at the cursor as one unit", () => {
    const s = insertToken(state("abcd", 2), A);
    expect(s.value).toBe(`ab${A}cd`);
    expect(s.cursor).toBe(3);
    // A non-marker is not a token (a caller cannot smuggle text through it).
    expect(insertToken(state("abcd", 2), "xy")).toEqual(state("abcd", 2));
  });

  test("one Backspace after a token removes it whole", () => {
    const s = deleteBack(state(`ab${A}cd`, 3));
    expect(s.value).toBe("abcd");
    expect(s.cursor).toBe(2);
  });

  test("Delete (the same key path) removes a token the cursor is after, never half", () => {
    const s = deleteBack(state(`ab${A}`, 3));
    expect(s.value).toBe("ab");
    expect(s.cursor).toBe(2);
  });

  test("Backspace with the cursor ON the token removes the token, not the char before", () => {
    // The display puts the inverse cursor on the whole token when the raw
    // cursor is at its first cell — Backspace must act on that same unit.
    const s = deleteBack(state(`ab${A}cd`, 2));
    expect(s.value).toBe("abcd");
    expect(s.cursor).toBe(2);
  });

  test("plain arrows step over the token; the cursor never lands inside", () => {
    const right = moveCursor(state(`a${A}b`, 1), 1);
    expect(right.cursor).toBe(2);
    const left = moveCursor(right, -1);
    expect(left.cursor).toBe(1);
  });

  test("shift+arrow selects the whole token", () => {
    const s = moveCursor(state(`a${A}b`, 1), 1, true);
    expect(selectionRange(s)).toEqual([1, 2]);
  });

  test("word movement and Ctrl+W treat a token as one standalone word", () => {
    const value = `ab ${A} cd`;
    // From the start: over "ab", then over the token (not the space + token +
    // the glued word).
    expect(moveWord(state(value, 0), 1).cursor).toBe(2);
    expect(moveWord(state(value, 2), 1).cursor).toBe(4);
    const del = deleteWord(state(value, 4), -1);
    expect(del.value).toBe("ab  cd");
    expect(del.cursor).toBe(3);
    // A token glued to a word is still its own word.
    expect(deleteWord(state(`ab${A}`, 3), -1).value).toBe("ab");
    // Cursor ON a token: Ctrl+W deletes the token, not the word before it.
    expect(deleteWord(state(`ab ${A} cd`, 3), -1).value).toBe("ab  cd");
  });

  test("two tokens are independent units; removing one keeps the other", () => {
    const value = `${A}x${B}`;
    const s = deleteBack(state(value, 3)); // after B
    expect(s.value).toBe(`${A}x`);
    const t = deleteBack(state(s.value, 1)); // after A
    expect(t.value).toBe("x");
  });

  test("inserting text over a selected token replaces the whole token", () => {
    const sel = state(`a${A}b`, 2, 1); // token selected
    const s = insert(sel, "X");
    expect(s.value).toBe("aXb");
    expect(s.cursor).toBe(2);
  });
});
