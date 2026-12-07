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

  test("the body is the code only: the header is in the row, not repeated", () => {
    const plain = read({ args: '{"path":"src/routes/auth.ts"}' });
    for (const expandAll of [false, true]) {
      const at = expandAll ? 2 : 1;
      const body = lines(read(), 80, expandAll).slice(at);
      expect(body.join("\n")).not.toContain("lines 40-120 of 310]");
      expect(body[0]).toContain("l40");
      // A whole read (same text, no range asked) keeps its first line verbatim.
      expect(lines(plain, 80, expandAll).slice(at)[0]).toContain(HEADER);
      expect(body.length).toBe(lines(plain, 80, expandAll).slice(at).length - 1);
    }
  });

  test("the +N more lines count is code lines, not the header", () => {
    const code = Array.from({ length: 20 }, (_, i) => `l${i}`);
    const item = read({ resultText: `${HEADER}\n${code.join("\n")}` });
    const out = itemLines(item, {
      expandAll: false,
      width: 80,
      collapseThreshold: 10,
      previewLines: 5,
    }).map((l) => strip(l).trimEnd());
    expect(out.some((l) => l.includes("+15 more lines"))).toBe(true);
    expect(out.some((l) => l.includes("lines 40-120 of 310]"))).toBe(false);
  });

  test("expanded: every code line, no header", () => {
    const code = Array.from({ length: 20 }, (_, i) => `l${i}`);
    const out = lines(read({ resultText: `${HEADER}\n${code.join("\n")}` }), 80, true).slice(2);
    expect(out.length).toBe(20);
    expect(out[0]).toContain("l0");
  });

  test("a whole read whose first line looks like a header shows it verbatim", () => {
    const item = read({
      args: '{"path":"src/routes/auth.ts"}',
      resultText: "[x lines 1-2 of 3]\nb",
    });
    expect(lines(item)[1]).toContain("[x lines 1-2 of 3]");
  });

  test("a hook note stays, the header goes", () => {
    const note = '[hook] input modified by hook h; ran with: {"path":"src/routes/auth.ts"}';
    const out = lines(read({ resultText: `${note}\n${HEADER}\n${BODY}` })).join("\n");
    expect(out).toContain("[hook] input modified by hook h");
    expect(out).not.toContain("lines 40-120 of 310]");
    expect(out).toContain("l40");
  });

  test("a header-only result keeps the row header alone, no bare ⎿", () => {
    expect(lines(read({ resultText: HEADER }))).toEqual([`● Read src/routes/auth.ts ${RANGE}`]);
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
