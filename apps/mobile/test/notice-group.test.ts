/**
 * The phone's harness-line view-model (docs/fix/notice-typed.md): every line
 * carries the same `○`, consecutive lines are ONE block — the TUI's rule
 * (`packages/tui/src/harness-group.ts`) over the mobile `Row` — and a long INFO
 * line is clamped. Pure, so it is tested here and the component only draws it.
 */
import { describe, expect, test } from "bun:test";
import {
  NOTICE_INFO_LINES,
  isHarness,
  joinsPrevious,
  noticeClamp,
  noticeLooks,
  noticeOfRow,
} from "../src/notice-group.ts";
import type { NoticeRow, Row } from "../src/transcript-rows.ts";

const info = (key: string): Row => ({ kind: "notice", key, text: "an info line" });
const warn = (key: string): Row => ({ kind: "notice", key, text: "a warning", level: "warn" });
/** A step of the rail (a reset / a compaction): not a harness line, and it breaks a block. */
const step = (key: string): Row => ({ kind: "context", key, event: "compact", body: "" });

/** Each drawn look's `joined`, in row order. */
function looksOf(rows: readonly Row[], cells?: ReadonlyMap<string, { kind: string }>) {
  const looks = noticeLooks(rows, cells);
  return rows.flatMap((row) => {
    const look = looks.get(row.key);
    return look === undefined ? [] : [look.joined];
  });
}

describe("a harness line is a notice, and only a notice", () => {
  test("info and warn are harness lines; a context step and a user row are not", () => {
    expect(isHarness(info("a"))).toBe(true);
    expect(isHarness(warn("a"))).toBe(true);
    expect(isHarness(step("a"))).toBe(false);
    expect(isHarness(undefined)).toBe(false);
    expect(isHarness({ kind: "user", key: "u", text: "hi", images: [] } as Row)).toBe(false);
  });

  test("a row reads back as the typed notice: a warning only when it says so", () => {
    expect(noticeOfRow(warn("a") as NoticeRow)).toEqual({ level: "warning", text: "a warning" });
    expect(noticeOfRow({ ...(info("a") as NoticeRow), detail: "why" })).toEqual({
      level: "info",
      text: "an info line",
      detail: "why",
    });
  });
});

describe("grouping: one block, no per-level reopening", () => {
  test("info, info, warning, info → one block, three joined", () => {
    expect(looksOf([info("a"), info("b"), warn("c"), info("d")])).toEqual([
      false,
      true,
      true,
      true,
    ]);
  });

  test("a context STEP breaks a block: the line after it is unjoined", () => {
    expect(looksOf([info("a"), step("sep"), info("b")])).toEqual([false, false]);
    expect(joinsPrevious(step("sep"), info("b"))).toBe(false);
  });

  test("a non-notice row breaks a block", () => {
    const user: Row = { kind: "user", key: "u", text: "a question", images: [] };
    expect(looksOf([info("a"), user, info("b")])).toEqual([false, false]);
    expect(joinsPrevious(user, info("b"))).toBe(false);
  });
});

describe("noticeClamp (D5): only a long INFO line is cut, and it can be opened", () => {
  const five = "one\ntwo\nthree\nfour\nfive";

  test("a 5-line info text is clamped to two lines; a 5-line warning never", () => {
    expect(NOTICE_INFO_LINES).toBe(2);
    expect(noticeClamp({ level: "info", text: five }, NOTICE_INFO_LINES)).toBe(true);
    expect(noticeClamp({ level: "warning", text: five }, NOTICE_INFO_LINES)).toBe(false);
  });

  test("one long paragraph counts as the lines it wraps to; a short line is left alone", () => {
    expect(noticeClamp({ level: "info", text: "word ".repeat(30) }, NOTICE_INFO_LINES)).toBe(true);
    expect(noticeClamp({ level: "info", text: "chat cleared" }, NOTICE_INFO_LINES)).toBe(false);
    expect(noticeClamp({ level: "info", text: "one\ntwo" }, NOTICE_INFO_LINES)).toBe(false);
  });
});

describe("grouping over the VISIBLE rows (Owner Q5)", () => {
  /** What `stepLayout` puts in `cells` for a row it folds away. */
  const hidden = (keys: readonly string[]) => new Map(keys.map((key) => [key, { kind: "hidden" }]));

  // The bug this rule exists for: a reasoning row folded into a step is not
  // drawn, so the two notices either side of it ARE neighbours on screen. With
  // the raw array as "previous", the glyph re-opens mid-block for no reason.
  test("a hidden cell is transparent: `◇ [hidden] ◇` stays ONE block", () => {
    const reasoning: Row = { kind: "reasoning", key: "think", text: "hmm", version: 4 };
    const rows = [info("a"), reasoning, info("b")];
    expect(looksOf(rows, hidden(["think"]))).toEqual([false, true]);
  });

  test("a hidden cell is not given a look at all (it draws nothing)", () => {
    const reasoning: Row = { kind: "reasoning", key: "think", text: "hmm", version: 4 };
    const looks = noticeLooks([reasoning, info("a")], hidden(["think"]));
    expect(looks.has("think")).toBe(false);
    expect(looks.get("a")).toEqual({ joined: false });
  });

  test("a VISIBLE tool cell still breaks the block", () => {
    const tool: Row = {
      kind: "tool",
      key: "t",
      id: "c1",
      name: "fs_read",
      label: "Read",
      args: "{}",
      status: "ok",
    };
    expect(looksOf([info("a"), tool, info("b")], new Map([["t", { kind: "step" }]]))).toEqual([
      false,
      false,
    ]);
  });
});

test("no look for any row that is not a harness line", () => {
  const rows: readonly Row[] = [
    { kind: "user", key: "u", text: "q", images: [] },
    step("s"),
    info("n"),
  ];
  expect([...noticeLooks(rows).keys()]).toEqual(["n"]);
});
