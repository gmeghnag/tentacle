import { describe, expect, test } from "bun:test";
import {
  type EditorState,
  deleteBack,
  deleteForward,
  deleteWord,
  insert,
  insertToken,
  insertTokens,
  moveCursor,
  moveWord,
  selectionRange,
} from "../src/editor.ts";
import { tokenChar } from "../src/token-text.ts";

const A = tokenChar(0);
const B = tokenChar(1);
const PUA = "\uE0A0";
const live = new Set([A, B]);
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

  test("Backspace before a token deletes the letter before it, not the token", () => {
    // The cursor is an insertion point: at the token's first raw boundary
    // Backspace removes what is BEFORE it. The token goes only from after it.
    const s = deleteBack(state(`ab${A}cd`, 2));
    expect(s.value).toBe(`a${A}cd`);
    expect(s.cursor).toBe(1);
    const after = deleteBack(state(`ab${A}cd`, 3));
    expect(after.value).toBe("abcd");
    expect(after.cursor).toBe(2);
  });

  test("forward delete removes the token after the cursor", () => {
    expect(deleteForward(state(`ab${A}cd`, 2))).toMatchObject({ value: "abcd", cursor: 2 });
    expect(deleteForward(state(`ab${A}cd`, 0))).toMatchObject({ value: `b${A}cd`, cursor: 0 });
    expect(deleteForward(state(`ab${A}cd`, 5))).toEqual(state(`ab${A}cd`, 5));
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
    expect(moveWord(state(value, 0), 1, false, live).cursor).toBe(2);
    expect(moveWord(state(value, 2), 1, false, live).cursor).toBe(4);
    const del = deleteWord(state(value, 4), -1, live);
    expect(del.value).toBe("ab  cd");
    expect(del.cursor).toBe(3);
    // A token glued to a word is still its own word.
    expect(deleteWord(state(`ab${A}`, 3), -1, live).value).toBe("ab");
    // Cursor BEFORE a token: Ctrl+W deletes the previous word, not the token.
    expect(deleteWord(state(`ab ${A} cd`, 3), -1, live).value).toBe(`${A} cd`);
  });

  test("a private-use char with no live marker is plain text, not a word boundary", () => {
    const value = `ab ${PUA} cd`;
    expect(moveWord(state(value, 2), 1, false, live).cursor).toBe(value.length);
    expect(deleteWord(state(`ab${PUA}cd`, 3), -1, live).value).toBe("cd");
    // With the live-marker set absent the same char is still plain.
    expect(moveWord(state(value, 2), 1).cursor).toBe(value.length);
  });

  test("two tokens are independent units; removing one keeps the other", () => {
    const value = `${A}x${B}`;
    const s = deleteBack(state(value, 3)); // after B
    expect(s.value).toBe(`${A}x`);
    const t = deleteBack(state(s.value, 1)); // after A
    expect(t.value).toBe("x");
  });

  test("insertTokens spaces a token from non-whitespace neighbours", () => {
    const s = insertTokens(state(`a${A}b`, 1), [B]);
    expect(s.value).toBe(`a ${B} ${A}b`);
    expect(s.cursor).toBe(4);
    // At an empty spot no leading space is added.
    expect(insertTokens(state("", 0), [A]).value).toBe(A);
  });

  test("inserting text over a selected token replaces the whole token", () => {
    const sel = state(`a${A}b`, 2, 1); // token selected
    const s = insert(sel, "X");
    expect(s.value).toBe("aXb");
    expect(s.cursor).toBe(2);
  });
});
