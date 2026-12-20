/**
 * What `desktop_type` says about a text that did not go in whole: the newlines and
 * tabs left out at its start, and how far it got when it was cut short.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  joinsBeforeWords,
  leadingControls,
  leftOutWords,
  nextJoinsWords,
  typedSoFar,
} from "../src/desktop-typed.ts";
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

// docs/fix/desktop-hand-test.md, b.
describe("a long text in pieces", () => {
  const long = "word ".repeat(50).trim();
  test.each([
    ["a long piece", long, true],
    ["two lines of a chat", "Hi Ann,\nare you free at 3?", true],
    ["a long piece with its blank line", `${long}\n\n`, false],
    ["a Windows line end", "a\r\n", false],
    ["a word in a form", "Ada", false],
    ["199 characters", "x".repeat(199), false],
  ])("%s: told that the next goes on the same line: %s", (_what, text, told) => {
    expect(nextJoinsWords(text)?.includes("the same line") === true).toBe(told);
  });

  test.each([
    ["\n\nhello", 2, true],
    ["\r\nhello", 2, true],
    ["\thello", 1, false],
    ["\n", 1, false],
    ["hello\n", 0, false],
  ])("%j, %d left out: told what to correct: %p", (text, leftOut, told) => {
    expect(joinsBeforeWords(text, leftOut)?.includes("Correct only that point") === true).toBe(
      told,
    );
  });
});

describe("the helper's leading table", () => {
  // The SAME file the Swift test reads: the two sides cannot drift.
  const table = JSON.parse(
    readFileSync(join(import.meta.dir, "fixtures/desktop-leading-controls.json"), "utf8"),
  ) as { text: string; leftOut: number }[];
  test("leadingControls agrees with Input.swift", () => {
    const swift = readFileSync(
      join(import.meta.dir, "../../../native/desktop-mac/Sources/TentacleDesktop/Input.swift"),
      "utf8",
    );
    // Mutation: change either predicate on one side only → red.
    expect(
      /func isControlUnit\(_ unit: UInt16\) -> Bool \{([^\n]*)\}/.exec(swift)?.[1]?.trim(),
    ).toBe("unit < 0x20 || unit == 0x7F || (0xF700...0xF7FF).contains(unit)");
    for (const { text, leftOut } of table) expect(leadingControls(text)).toBe(leftOut);
  });

  test("a function-key character at the start is left out and said", () => {
    expect(leadingControls("\uf728\uf728x")).toBe(2);
    expect(leftOutWords("\uf728\uf728x", 2)).toBe(
      "the 2 control characters at its start were left out",
    );
  });

  test("U+007F is left out at the start and is text inside", () => {
    expect(leadingControls("\u007fhello")).toBe(1);
    expect(leftOutWords("\u007fhello", 1)).toBe("the control character at its start was left out");
    expect(typedSoFar("a\u007fb", 1)).toBe(
      'typed the first 1 of 3 characters; the rest starts with "\u007fb"',
    );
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

  // LOW 3. Mutation: keep «typing never presses Return» for a name field → red.
  test("a last newline pressed as Return is said, not denied", () => {
    expect(leftOutWords("\n\n", 2, "pressed")).toBe(
      "the 2 newlines at its start were left out; the last newline was pressed as Return",
    );
    expect(leftOutWords("\nname\n", 1, "pressed")).toBe(
      "the newline at its start was left out; the last newline was pressed as Return",
    );
    expect(leftOutWords("\n\tname\n", 2, "pressed")).toBe(
      'the newline and tab at its start were left out: typing never presses Tab. To press it, use desktop_keys "tab"; the last newline was pressed as Return',
    );
  });

  // LOW 3. Mutation: no count on the Stop error → «not done» with the name typed.
  test("a Stop between the name and its Return says both", () => {
    expect(typedSoFar("name\n", 4, "left")).toBe(
      'typed the first 4 of 5 characters; the rest starts with "\\n"; the name went in, Return did not',
    );
    expect(typedSoFar("\nname\n", 5, "left")).toBe(
      'typed the first 5 of 6 characters; the rest starts with "\\n"; the newline at its start was left out; the name went in, Return did not',
    );
    expect(typedSoFar("\n\n", 1, "left")).toBe(
      "typed none of the 2 characters; the 2 newlines at its start were left out; Return did not",
    );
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
  // Mutation: no `returnLeft` in the schema → red.
  test("`returnLeft` is read; a malformed one is dropped, the error stays", () => {
    const left = (returnLeft: unknown) => {
      const error = { code: "stopped", message: "", typed: 4, returnLeft };
      const read = parseDesktopReply(JSON.stringify({ id: 1, ok: false, error }));
      return read?.ok === false ? read.error : undefined;
    };
    expect(left(true)).toMatchObject({ typed: 4, returnLeft: true });
    expect(left("yes")).toMatchObject({ code: "stopped", typed: 4 });
    expect(left("yes")?.returnLeft).toBeUndefined();
  });
});
