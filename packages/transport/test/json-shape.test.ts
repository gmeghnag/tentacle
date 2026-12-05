import { describe, expect, test } from "bun:test";
import {
  MAX_INBOUND_JSON_DEPTH,
  MAX_INBOUND_JSON_VALUES,
  scanJsonShape,
} from "../src/json-shape.ts";

const LIMITS = { maxValues: 1000, maxDepth: 8 };

describe("scanJsonShape", () => {
  test("the default caps", () => {
    expect(MAX_INBOUND_JSON_VALUES).toBe(1_000_000);
    expect(MAX_INBOUND_JSON_DEPTH).toBe(512);
  });

  test("counts 1 + openers + commas, and the deepest nesting", () => {
    const cases: [string, number, number][] = [
      ["1", 1, 0],
      ["{}", 2, 1],
      ["[]", 2, 1],
      ["[1,2]", 3, 1],
      ['{"a":[1,{"b":2}]}', 5, 3],
    ];
    for (const [text, values, depth] of cases) {
      expect(scanJsonShape(text, LIMITS)).toEqual({ ok: true, values, depth });
    }
  });

  test("structural characters inside strings don't count", () => {
    expect(scanJsonShape('",[{]},[{"', LIMITS)).toEqual({ ok: true, values: 1, depth: 0 });
  });

  test("escapes: an escaped quote stays inside, an escaped backslash does not", () => {
    // ["\",["] — one string holding a quote, a comma and a bracket.
    expect(scanJsonShape(JSON.stringify(['",[']), LIMITS)).toEqual({
      ok: true,
      values: 2,
      depth: 1,
    });
    // ["\\",1] — the string ends after the escaped backslash; the comma counts.
    expect(scanJsonShape(JSON.stringify(["\\", 1]), LIMITS)).toEqual({
      ok: true,
      values: 3,
      depth: 1,
    });
  });

  test("a lone backslash or an unterminated string at the end is harmless", () => {
    for (const text of ['"\\', '"abc', ""]) {
      expect(scanJsonShape(text, LIMITS)).toEqual({ ok: true, values: 1, depth: 0 });
    }
  });

  test("stops at the first unit past the value cap", () => {
    const text = `[${"0,".repeat(1 << 19)}0]`;
    const verdict = scanJsonShape(text, { maxValues: 10, maxDepth: 8 });
    expect(verdict).toMatchObject({ ok: false, reason: "values", limit: 10 });
    expect(verdict.ok ? -1 : verdict.offset).toBeLessThan(100);
  });

  test("the value cap itself passes; one more is refused", () => {
    expect(scanJsonShape("[0,0]", { maxValues: 3, maxDepth: 8 }).ok).toBe(true);
    expect(scanJsonShape("[0,0,0]", { maxValues: 3, maxDepth: 8 }).ok).toBe(false);
    expect(scanJsonShape("[[]]", { maxValues: 2, maxDepth: 8 })).toMatchObject({
      ok: false,
      reason: "values",
      offset: 1,
    });
  });

  test("refuses nesting past the depth cap", () => {
    expect(scanJsonShape("[[[]]]", { maxValues: 100, maxDepth: 3 }).ok).toBe(true);
    expect(scanJsonShape("[[[{}]]]", { maxValues: 100, maxDepth: 3 })).toEqual({
      ok: false,
      reason: "depth",
      limit: 3,
      offset: 3,
    });
  });

  test("depth goes back down: siblings don't accumulate", () => {
    expect(scanJsonShape("[[],{},[],{}]", { maxValues: 100, maxDepth: 2 })).toEqual({
      ok: true,
      values: 9,
      depth: 2,
    });
  });
});
