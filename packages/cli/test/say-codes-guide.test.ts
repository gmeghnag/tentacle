// docs/feat/cli-voice-json.md D6 — the guide's code table and SAY_CODES are the same set.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SAY_CODES } from "../src/say.ts";

const GUIDE = join(import.meta.dir, "..", "..", "..", "docs", "guide", "scripting.md");

/** The codes in the guide's table: rows of `| \`area.code\` | … |`. */
function guideCodes(text: string): string[] {
  const section = text.split("\n## Codes\n")[1] ?? "";
  return [...section.matchAll(/^\| `([a-z]+(?:\.[a-z_]+)+)` \|/gm)].map((m) => m[1] ?? "");
}

describe("docs/guide/scripting.md", () => {
  const rows = guideCodes(readFileSync(GUIDE, "utf8"));

  test("every code has a row", () => {
    expect(SAY_CODES.filter((c) => !rows.includes(c))).toEqual([]);
  });

  test("every row is a code, once", () => {
    expect(rows.filter((r) => !(SAY_CODES as readonly string[]).includes(r))).toEqual([]);
    expect(new Set(rows).size).toBe(rows.length);
  });

  test("the scanner reads rows", () => {
    expect(guideCodes("x\n## Codes\n| `a.b_c` | y |\n| not | z |\n")).toEqual(["a.b_c"]);
  });
});
