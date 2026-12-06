import { describe, expect, test } from "bun:test";
import {
  MAX_INBOUND_JSON_DEPTH,
  MAX_INBOUND_JSON_VALUES,
  MAX_SCANNED_ID_LENGTH,
  scanFrameEnvelope,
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

describe("scanFrameEnvelope", () => {
  const env = (text: string) => scanFrameEnvelope(text);
  const none = { id: null, hasMethod: false };

  test("reads a number or string id and the method key", () => {
    expect(env('{"jsonrpc":"2.0","id":42,"result":{}}')).toEqual({ id: 42, hasMethod: false });
    expect(env('{"id":"r-7","method":"x/y","params":{}}')).toEqual({ id: "r-7", hasMethod: true });
    expect(env('  {\n"id" :\t-5 }\n ')).toEqual({ id: -5, hasMethod: false });
  });

  test("the last duplicate id wins; an unreadable last one means null", () => {
    expect(env('{"id":1,"id":2}')).toEqual({ id: 2, hasMethod: false });
    expect(env('{"id":1,"id":1.5}')).toEqual(none);
    expect(env('{"id":"a","id":null}')).toEqual(none);
  });

  test("only depth-1 keys count: nested id/method are ignored", () => {
    expect(env('{"params":{"id":9,"method":"m"},"id":3}')).toEqual({ id: 3, hasMethod: false });
    expect(env('{"params":[{"id":9}]}')).toEqual(none);
  });

  test("strings holding braces, quotes, and key-like text do not confuse it", () => {
    expect(env('{"method":"say \\"id\\":7 }{","id":8}')).toEqual({ id: 8, hasMethod: true });
    expect(env('{"a":"{\\"id\\":1}","id":2}')).toEqual({ id: 2, hasMethod: false });
    expect(env('{"a":"id","b":1}')).toEqual(none);
  });

  test("an escaped key spelling is unknown", () => {
    expect(env('{"\\u0069d":5}')).toEqual(none);
    expect(env('{"\\u006dethod":"x","id":1}')).toEqual({ id: 1, hasMethod: false });
  });

  test("id string cap: 128 readable, 129 null, escaped null", () => {
    expect(MAX_SCANNED_ID_LENGTH).toBe(128);
    expect(env(`{"id":"${"a".repeat(128)}"}`).id).toBe("a".repeat(128));
    expect(env(`{"id":"${"a".repeat(129)}"}`).id).toBeNull();
    expect(env('{"id":"a\\nb"}').id).toBeNull();
  });

  test("only canonical safe integers are numeric ids", () => {
    for (const bad of ["01", "1.5", "1e3", "-0", "9007199254740993", "1x", "-", "null", "true"]) {
      expect(env(`{"id":${bad}}`).id).toBeNull();
    }
    expect(env('{"id":9007199254740991}').id).toBe(9007199254740991);
    expect(env('{"id":0}').id).toBe(0);
  });

  test("a frame it cannot delimit yields no id", () => {
    expect(env("[1,2]")).toEqual(none);
    expect(env("x".repeat(50))).toEqual(none);
    expect(env("")).toEqual(none);
    expect(env('{"id":1} x')).toEqual(none);
    expect(env('{"id":1}}')).toEqual(none);
    expect(env('{"id":1,"a":"unterminated')).toEqual(none);
    expect(env('{"id":1,"a":[1,2}')).toEqual(none);
    expect(env('{"id":1,"a":{')).toEqual(none);
    expect(env('{"id":"abc')).toEqual(none);
  });

  test("hostile input: bounded time, no throw", () => {
    const cases = [
      `{"a":${"[".repeat(1_000_000)}`,
      `{"id":"${"a".repeat(5_000_000)}"}`,
      `{"id":"${"\\\\".repeat(2_500_000)}"}`,
      `{"id":${"9".repeat(5_000_000)}}`,
      `{"a":"${"\\".repeat(5_000_000)}`,
    ];
    for (const text of cases) {
      const t0 = performance.now();
      expect(env(text).id).toBeNull();
      expect(performance.now() - t0).toBeLessThan(1000);
    }
  });
});
