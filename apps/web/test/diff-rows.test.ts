/**
 * docs/feat/web-chat-polish.md Tests §3: the diff's sign is TEXT on every
 * changed line (never hue alone), the counts are the tool row's, and a cut is
 * never silent. Mutation: drop the sign → red.
 */
import { describe, expect, test } from "bun:test";
import type { ToolDiffDetail } from "@tentacle/core";
import { DIFF_MAX_CHARS, DIFF_MAX_LINES, countDiff } from "../../mobile/src/diff-view.ts";
import { diffRows } from "../src/diff-rows.ts";

const PATCH = [
  "--- a/src/x.ts",
  "+++ b/src/x.ts",
  "@@ -1,3 +1,4 @@",
  " keep",
  "-old line",
  "+new line",
  "+another",
  " tail",
].join("\n");

/** A tool's diff detail, its counts the `countDiff` rule (as the client builds it). */
const d = (path: string, patch: string): ToolDiffDetail => ({
  kind: "diff",
  path,
  patch,
  ...countDiff(patch),
});

describe("diffRows", () => {
  test("add → +, del → − (U+2212), ctx → space; a word for each change", () => {
    const v = diffRows(d("src/x.ts", PATCH));
    expect(v.path).toBe("src/x.ts");
    const lines = v.hunks[0]?.lines ?? [];
    expect(lines.map((l) => [l.sign, l.text])).toEqual([
      [" ", "keep"],
      ["−", "old line"],
      ["+", "new line"],
      ["+", "another"],
      [" ", "tail"],
    ]);
    expect(lines.map((l) => l.label)).toEqual([null, "removed", "added", "added", null]);
    expect(lines.map((l) => [l.oldNo, l.newNo])).toEqual([
      [1, 1],
      [2, null],
      [null, 2],
      [null, 3],
      [3, 4],
    ]);
    expect(v.hunks[0]?.heading).toBe("@@ -1,3 +1,4 @@");
    expect(v.more).toBeNull();
  });

  test("every changed line has a visible sign; only context has a space", () => {
    const v = diffRows(d("x", PATCH));
    for (const line of v.hunks.flatMap((h) => h.lines)) {
      expect(line.kind === "ctx" ? line.sign === " " : line.sign.trim() !== "").toBe(true);
    }
  });

  test("the counts string is countDiff's, as the tool row shows it", () => {
    const { added, removed } = countDiff(PATCH);
    expect(diffRows(d("x", PATCH)).counts).toBe(`+${added} −${removed}`);
    expect(diffRows(d("x", PATCH)).counts).toBe("+2 −1");
  });

  test("over DIFF_MAX_LINES → the held-back count is said", () => {
    const body = Array.from({ length: DIFF_MAX_LINES + 50 }, (_, i) => `+line ${i}`);
    const patch = [`@@ -0,0 +1,${body.length} @@`, ...body].join("\n");
    const v = diffRows(d("big", patch));
    expect(v.hunks.flatMap((h) => h.lines)).toHaveLength(DIFF_MAX_LINES);
    expect(v.more).toBe("+50 more lines not shown");
  });

  test("an unparsed huge patch → header counts and the marker only", () => {
    const patch = `@@ -1 +1 @@\n+${"x".repeat(DIFF_MAX_CHARS)}`;
    const v = diffRows(d("huge", patch));
    expect(v.hunks).toEqual([]);
    expect(v.counts).toBe("+1 −0");
    expect(v.more).toBe("+2 more lines not shown");
  });
});
