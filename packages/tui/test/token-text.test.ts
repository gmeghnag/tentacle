import { describe, expect, test } from "bun:test";
import {
  TOKEN_FIRST,
  expandTokenText,
  isTokenChar,
  removedTokenMarkers,
  tokenChar,
  tokenChars,
} from "../src/token-text.ts";

const A = tokenChar(0);
const B = tokenChar(1);
const PUA = "\uE0A0";
const labels = new Map([
  [A, "a.png"],
  [B, "Screenshot 17.09.08.png"],
]);

describe("token-text", () => {
  test("markers are private-use code units, one per token", () => {
    expect(A.codePointAt(0)).toBe(TOKEN_FIRST);
    expect(isTokenChar(A)).toBe(true);
    expect(isTokenChar("a")).toBe(false);
    expect(isTokenChar("")).toBe(false);
    expect(tokenChars(`x${A}${B}${A}`)).toEqual([A, B, A]);
  });

  test("expandTokenText puts [label] in place and maps raw offsets to display", () => {
    const out = expandTokenText(`ab${A}cd`, labels);
    expect(out.text).toBe("ab[a.png]cd");
    expect(out.spans).toEqual([{ start: 2, end: 9, token: A }]);
    // raw: a|b|A|c|d → display: a|b|[|a|.|p|n|g|]|c|d
    expect(out.toDisplay[0]).toBe(0);
    expect(out.toDisplay[2]).toBe(2); // before the token
    expect(out.toDisplay[3]).toBe(9); // after the token
    expect(out.toDisplay[5]).toBe(11);
  });

  test("an unlabelled private-use char is plain text, not a token", () => {
    // Nerd Font / Powerline glyphs pasted from a terminal must survive.
    expect(expandTokenText(`a${PUA}b`, new Map()).text).toBe(`a${PUA}b`);
    expect(expandTokenText(`a${A}b`, new Map()).text).toBe(`a${A}b`);
    // A caller may still ask for unlabelled markers to be removed.
    expect(expandTokenText(`a${A}b`, new Map(), { unknown: "drop" }).text).toBe("ab");
  });

  test("only live markers count as tokens", () => {
    const live = new Set([A]);
    expect(tokenChars(`x${A}${PUA}`, live)).toEqual([A]);
    expect(tokenChars(`x${A}${PUA}`)).toEqual([A, PUA]);
    expect(removedTokenMarkers(`${A}${PUA}`, `${A}`, live)).toEqual([]);
    expect(removedTokenMarkers(`${A}${PUA}`, PUA, live)).toEqual([A]);
  });

  test("removedTokenMarkers reports only what an edit removed", () => {
    expect(removedTokenMarkers(`a${A}b${B}`, `a${A}b`)).toEqual([B]);
    expect(removedTokenMarkers(`a${A}b`, `a${A}b`)).toEqual([]);
    expect(removedTokenMarkers(`${A}${A}`, `${A}`)).toEqual([A]);
    expect(removedTokenMarkers(`${A}`, `${A}${B}`)).toEqual([]);
  });
});
