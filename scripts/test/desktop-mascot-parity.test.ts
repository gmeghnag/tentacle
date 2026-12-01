import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mascotMask } from "../../apps/mobile/src/mascot-glyph.ts";

// The desktop helpers draw the app's mascot (feat/desktop-indicator-icon). Swift
// and Rust cannot import the TS module, so each carries the 81 cells as a
// literal; this pins both to `mascotMask()`.
const expected = mascotMask().map((row) => row.map((on) => (on ? "X" : ".")).join(""));

function literal(path: string, open: RegExp): string[] {
  const text = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const start = text.search(open);
  expect(start).toBeGreaterThanOrEqual(0);
  const rows: string[] = [];
  for (const m of text.slice(start).matchAll(/"([X.]{9})"/g)) {
    rows.push(m[1] ?? "");
    if (rows.length === 9) break;
  }
  return rows;
}

test("the mascot mask has 9 rows of 9 cells with eye holes", () => {
  expect(expected).toHaveLength(9);
  expect(expected.every((row) => row.length === 9)).toBe(true);
  expect(expected[3]).toBe("XX.XXX.XX");
});

test("the Swift mascot literal equals mascotMask()", () => {
  expect(
    literal("native/desktop-mac/Sources/TentacleDesktop/IconFrame.swift", /let mascotRows/),
  ).toEqual(expected);
});

test("the Rust mascot literal equals mascotMask()", () => {
  expect(literal("native/desktop-win/src/icon.rs", /pub const MASCOT_ROWS/)).toEqual(expected);
});
