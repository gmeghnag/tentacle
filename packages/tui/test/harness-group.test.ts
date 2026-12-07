/**
 * Harness lines group into ONE block: no blank row between them, and `○` on
 * every one (docs/fix/notice-typed.md). `transcriptLines` (logical rows) and
 * `layoutTranscript` (wrapped, scrollable) must agree row for row — the
 * scroll/selection maths reads the second (AGENTS §6).
 */
import { describe, expect, test } from "bun:test";
import { isHarness, joinsPrevious } from "../src/harness-group.ts";
import { layoutTranscript, transcriptLines, transcriptRows } from "../src/render-lines.ts";
import type { DisplayItem } from "../src/state.ts";

const info = (text: string): DisplayItem => ({ kind: "notice", text });
const warn = (text: string): DisplayItem => ({
  kind: "notice",
  text,
  level: "warn",
  detail: "the reason",
});
const rule = (text: string): DisplayItem => ({ kind: "notice", text, separator: true });
const reply = (text: string): DisplayItem => ({ kind: "assistant", text });
// biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "").trimEnd();

describe("isHarness / joinsPrevious", () => {
  test("every non-separator notice is a harness line; nothing else is", () => {
    expect(isHarness(info("a"))).toBe(true);
    expect(isHarness(warn("a"))).toBe(true);
    expect(isHarness(rule("a"))).toBe(false);
    expect(isHarness(reply("a"))).toBe(false);
    expect(isHarness({ kind: "assistant", text: "a", notice: true })).toBe(false);
    expect(isHarness(undefined)).toBe(false);
  });

  test("two harness lines run together; anything else gets a blank row", () => {
    expect(joinsPrevious(info("a"), warn("b"))).toBe(true);
    expect(joinsPrevious(reply("r"), info("a"))).toBe(false);
    expect(joinsPrevious(info("a"), rule("x"))).toBe(false);
  });
});

describe("a run of info, warning, info", () => {
  const items = [info("a"), warn("b"), info("c")];

  test("one block, every line with its own glyph, the reason under ⎿", () => {
    expect(transcriptLines(items, { width: 80, expandAll: false }).map(strip)).toEqual([
      "○ a",
      "○ Warning · b",
      "  ⎿ the reason",
      "○ c",
    ]);
  });

  test("the layout agrees with the logical rows", () => {
    const opts = { width: 80, expandAll: false };
    expect(transcriptRows(items, opts).map(strip)).toEqual(transcriptLines(items, opts).map(strip));
    expect(layoutTranscript(items, opts).total).toBe(4);
  });
});
