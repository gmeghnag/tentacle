/**
 * docs/feat/web-modern-shell.md T2–T4: a run of ≥ 2 consecutive non-block tool
 * rows is one group; order and count are preserved; the words name errors.
 * Mutation: drop the error clause in `groupWords` → red.
 */
import { describe, expect, test } from "bun:test";
import type { ToolRow, Row as TranscriptRow } from "../../mobile/src/transcript-rows.ts";
import { groupRows, groupWords } from "../src/tool-groups.ts";

const tool = (key: string, status: ToolRow["status"] = "ok"): ToolRow =>
  ({ kind: "tool", key, id: key, name: "bash", status }) as unknown as ToolRow;
const asst = (key: string): TranscriptRow =>
  ({ kind: "assistant", key, text: "hi", version: 1 }) as unknown as TranscriptRow;
const never = () => false;

const flatten = (items: ReturnType<typeof groupRows>): readonly TranscriptRow[] => {
  const out: TranscriptRow[] = [];
  for (const i of items) {
    if (i.kind === "row") out.push(i.row);
    else out.push(...i.rows);
  }
  return out;
};

describe("groupRows", () => {
  test("two consecutive tools → one group; one tool → a row", () => {
    expect(groupRows([tool("a"), tool("b")], never).map((i) => i.kind)).toEqual(["group"]);
    expect(groupRows([tool("a")], never).map((i) => i.kind)).toEqual(["row"]);
    expect(groupRows([], never)).toEqual([]);
  });

  test("an assistant row between tools breaks the run", () => {
    const items = groupRows([tool("a"), asst("x"), tool("b")], never);
    expect(items.map((i) => i.kind)).toEqual(["row", "row", "row"]);
  });

  test("a block row breaks the run and stays standalone", () => {
    const rows = [tool("a"), tool("b"), tool("blk"), tool("c"), tool("d")];
    const items = groupRows(rows, (r) => r.key === "blk");
    expect(items.map((i) => i.kind)).toEqual(["group", "row", "group"]);
  });

  test("order and count are preserved", () => {
    const rows = [tool("a"), tool("b"), asst("x"), tool("c"), tool("d"), tool("e")];
    expect(flatten(groupRows(rows, never))).toEqual(rows);
  });

  test("T4: the group key is the first member's key and survives a tail append", () => {
    const before = groupRows([tool("a"), tool("b")], never)[0];
    const after = groupRows([tool("a"), tool("b"), tool("c")], never)[0];
    expect(before?.kind === "group" ? before.key : null).toBe("a");
    expect(after?.kind === "group" ? after.key : null).toBe("a");
  });
});

describe("groupWords", () => {
  test("all ok → «Ran 3 tools», closed", () => {
    expect(groupWords([tool("a"), tool("b"), tool("c")])).toEqual({
      summary: "Ran 3 tools",
      open: false,
      errors: 0,
    });
  });
  test("errors are words", () => {
    expect(groupWords([tool("a"), tool("b", "error"), tool("c")]).summary).toBe(
      "Ran 3 tools · 1 error",
    );
    expect(groupWords([tool("a", "error"), tool("b", "error")]).summary).toBe(
      "Ran 2 tools · 2 errors",
    );
  });
  test("denied is its own word", () => {
    expect(groupWords([tool("a"), tool("b", "denied")]).summary).toBe("Ran 2 tools · 1 denied");
  });
  test("a running or queued member → «Running», open", () => {
    const r = groupWords([tool("a"), tool("b"), tool("c", "running")]);
    expect(r.summary).toBe("Running 3 tools · 1 running");
    expect(r.open).toBe(true);
    expect(groupWords([tool("a"), tool("b", "queued")]).open).toBe(true);
  });
});
