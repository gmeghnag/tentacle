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

  test("an unknown marker is dropped by default and kept on request", () => {
    expect(expandTokenText(`a${A}b`, new Map()).text).toBe("ab");
    expect(expandTokenText(`a${A}b`, new Map(), { unknown: "keep" }).text).toBe(`a${A}b`);
  });

  test("removedTokenMarkers reports only what an edit removed", () => {
    expect(removedTokenMarkers(`a${A}b${B}`, `a${A}b`)).toEqual([B]);
    expect(removedTokenMarkers(`a${A}b`, `a${A}b`)).toEqual([]);
    expect(removedTokenMarkers(`${A}${A}`, `${A}`)).toEqual([A]);
    expect(removedTokenMarkers(`${A}`, `${A}${B}`)).toEqual([]);
  });
});
