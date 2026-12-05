import { describe, expect, test } from "bun:test";
import stringWidth from "string-width";
import { itemLines } from "../src/render-lines.ts";
import type { ToolItem } from "../src/state.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI SGR codes
const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

const BODY = "l40\nl41\nl42";
const HEADER = "[src/routes/auth.ts lines 40-120 of 310]";
const RANGE = "· lines 40–120 of 310";

function read(over: Partial<ToolItem> = {}, args: object = {}): ToolItem {
  return {
    kind: "tool",
    id: "t1",
    name: "fs_read",
    args: JSON.stringify({ path: "src/routes/auth.ts", offset: 40, limit: 81, ...args }),
    status: "ok",
    resultText: `${HEADER}\n${BODY}`,
    ...over,
  };
}

const lines = (item: ToolItem, width = 80, expandAll = false): string[] =>
  itemLines(item, { expandAll, width }).map((l) => strip(l).trimEnd());

describe("a ranged Read row", () => {
  test("the header says which lines were read", () => {
    expect(lines(read())[0]).toBe(`● Read src/routes/auth.ts ${RANGE}`);
  });

  test("a path:start:end suffix is dropped for the served path and range", () => {
    const item = read({ args: '{"path":"src/routes/auth.ts:300:400"}' });
    const out = { ...item, resultText: "[src/routes/auth.ts lines 300-310 of 310]\nx" };
    expect(lines(out)[0]).toBe("● Read src/routes/auth.ts · lines 300–310 of 310");
  });

  test("a narrow row cuts the path, never the range, and stays one row", () => {
    const long = "src/some/very/deeply/nested/directory/of/routes/auth.ts";
    const item = read({ resultText: `[${long} lines 40-120 of 310]\n${BODY}` }, { path: long });
    const header = lines(item, 44)[0] ?? "";
    expect(header).toContain(`… ${RANGE}`);
    expect(header.startsWith("● Read src/")).toBe(true);
    expect(stringWidth(header)).toBeLessThanOrEqual(44);
  });

  test("a terminal too narrow for the range shows one cut line", () => {
    const out = lines(read(), 24);
    expect(stringWidth(out[0] ?? "")).toBeLessThanOrEqual(24);
    expect(out[0]).toStartWith("● Read src/");
    expect(out[0]).toEndWith("…");
  });

  test("the expanded target shows the range", () => {
    const out = lines(read(), 80, true);
    expect(out[0]).toBe("● Read");
    expect(out[1]).toContain(`src/routes/auth.ts ${RANGE}`);
  });

  test("the body is what it was", () => {
    // The same result under args that ask for no range: today's body.
    const plain = read({ args: '{"path":"src/routes/auth.ts"}' });
    for (const expandAll of [false, true]) {
      const body = lines(read(), 80, expandAll).slice(expandAll ? 2 : 1);
      expect(body).toEqual(lines(plain, 80, expandAll).slice(expandAll ? 2 : 1));
      expect(body.length).toBeGreaterThan(0);
    }
  });

  test("a whole-file read and an error keep today's header", () => {
    expect(lines(read({ args: '{"path":"src/routes/auth.ts"}' }))[0]).toBe(
      "● Read src/routes/auth.ts",
    );
    expect(lines(read({ status: "error", resultText: "no such file" }))[0]).toBe(
      "● Read src/routes/auth.ts",
    );
  });
});
