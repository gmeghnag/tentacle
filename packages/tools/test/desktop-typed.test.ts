/**
 * What `desktop_type` says about a text that did not go in whole: the newlines and
 * tabs left out at its start, and how far it got when it was cut short.
 */
import { describe, expect, test } from "bun:test";
import { leftOutWords, typedSoFar } from "../src/desktop-typed.ts";
import { DesktopHelperError, parseDesktopReply } from "../src/desktop-wire.ts";

describe("leftOutWords", () => {
  const cases: [string, number, string | undefined][] = [
    ["hello", 0, undefined],
    [
      "\nhello",
      1,
      'the newline at its start was left out: typing never presses Return. To press it, use desktop_keys "return"',
    ],
    [
      "\n\n\nhello",
      3,
      'the 3 newlines at its start were left out: typing never presses Return. To press it, use desktop_keys "return"',
    ],
    // A Windows line end is one newline, not two.
    [
      "\r\n\r\nhello",
      4,
      'the 2 newlines at its start were left out: typing never presses Return. To press it, use desktop_keys "return"',
    ],
    [
      "\thello",
      1,
      'the tab at its start was left out: typing never presses Tab. To press it, use desktop_keys "tab"',
    ],
    [
      "\n\t\thello",
      3,
      'the newline and 2 tabs at its start were left out: typing never presses Return or Tab. To press one, use desktop_keys "return" or "tab"',
    ],
    ["\u001bhello", 1, "the control character at its start was left out"],
    [
      "\n\u001bhello",
      2,
      'the newline and control character at its start were left out: typing never presses Return. To press it, use desktop_keys "return"',
    ],
  ];
  // Mutation: count units for "\r\n", or drop any of the three kinds → red.
  test.each(cases)("%j, %d left out", (text, leftOut, words) => {
    expect(leftOutWords(text, leftOut)).toBe(words as string);
  });
});

describe("typedSoFar", () => {
  const text = `${"a".repeat(40)}the rest of it`;
  test("how many of how many, and where the rest starts", () => {
    expect(typedSoFar(text, 40)).toBe(
      'typed the first 40 of 54 characters; the rest starts with "the rest of it"',
    );
  });
  test("a long rest is cut, never inside an emoji", () => {
    const long = `ab${"😀".repeat(60)}`;
    expect(typedSoFar(long, 2)).toBe(
      `typed the first 2 of 122 characters; the rest starts with "${"😀".repeat(30)}"…`,
    );
  });
  // Mutation: count the characters left out as typed → red.
  test("nothing but what was left out: none was typed", () => {
    expect(typedSoFar("\n\nhello", 2)).toBe("typed none of the 7 characters");
    expect(typedSoFar("hello", 0)).toBe("typed none of the 5 characters");
  });
  test("the newlines left out before the cut are told too", () => {
    expect(typedSoFar(`\n${text}`, 41)).toBe(
      'typed the first 41 of 55 characters; the rest starts with "the rest of it"; the newline at its start was left out: typing never presses Return. To press it, use desktop_keys "return"',
    );
  });
  test("a count that cannot be true says nothing", () => {
    expect(typedSoFar("hello", 6)).toBeUndefined();
  });
});

describe("the wire", () => {
  const reply = (typed: unknown) =>
    parseDesktopReply(
      `${JSON.stringify({ id: 1, ok: false, error: { code: "stopped", message: "", typed } })}`,
    );
  test("`typed` is read; a malformed one is dropped, the error stays", () => {
    expect(reply(23)).toMatchObject({ ok: false, error: { code: "stopped", typed: 23 } });
    for (const bad of ["23", -1, 1.5, null]) {
      const read = reply(bad);
      expect(read).toMatchObject({ ok: false, error: { code: "stopped" } });
      expect(read?.ok === false ? read.error.typed : 0).toBeUndefined();
    }
    expect(new DesktopHelperError("stopped", "", undefined, 23).typed).toBe(23);
  });
});
