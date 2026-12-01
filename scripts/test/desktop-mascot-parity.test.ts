import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mascotMask } from "../../apps/mobile/src/mascot-glyph.ts";
import { MASCOT_BITMAP } from "../../apps/mobile/src/mascot-scenes.ts";

// The desktop helpers draw the app's mascot (feat/desktop-indicator-icon). Swift
// and Rust cannot import the TS module, so each carries the 81 cells as a
// literal; this pins both to `mascotMask()`.
const expected = mascotMask().map((row) => row.map((on) => (on ? "X" : ".")).join(""));

const expectedClasses = MASCOT_BITMAP.slice(0, 9).map((row) => row.slice(0, 9));

function literal(path: string, open: RegExp, cells = /"([X.]{9})"/g): string[] {
  const text = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const start = text.search(open);
  expect(start).toBeGreaterThanOrEqual(0);
  const rows: string[] = [];
  for (const m of text.slice(start).matchAll(cells)) {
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

test("the Swift mascot class map equals MASCOT_BITMAP (K S F B E, filled eyes)", () => {
  const swift = literal(
    "native/desktop-mac/Sources/TentacleDesktop/IconFrame.swift",
    /let mascotClasses/,
    /"([KSFBE.]{9})"/g,
  );
  expect(swift).toEqual(expectedClasses);
  // The silhouette is mascotMask() plus the eyes (the app draws them as holes).
  expect(
    swift.map((row) => [...row].map((c) => (c === "." || c === "E" ? "." : "X")).join("")),
  ).toEqual(expected);
});

test("the Rust mascot class map equals MASCOT_BITMAP (K S F B E, filled eyes)", () => {
  const rust = literal(
    "native/desktop-win/src/icon.rs",
    /pub const MASCOT_CLASSES/,
    /"([KSFBE.]{9})"/g,
  );
  expect(rust).toEqual(expectedClasses);
  expect(
    rust.map((row) => [...row].map((c) => (c === "." || c === "E" ? "." : "X")).join("")),
  ).toEqual(expected);
});
