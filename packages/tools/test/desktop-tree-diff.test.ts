import { describe, expect, test } from "bun:test";
import {
  DESKTOP_DIFF_MAX_LINES,
  type TreeRow,
  diffTreeRows,
  focusLine,
  renderTreeRow,
} from "../src/desktop-tree-diff.ts";

const row = (i: number, role: string, name = "", extra: Partial<TreeRow> = {}): TreeRow => ({
  i,
  depth: 1,
  role,
  name,
  value: "",
  password: false,
  enabled: true,
  focused: false,
  ...extra,
});
const base = [row(0, "AXWindow", "Doc"), row(1, "AXButton", "OK"), row(2, "AXTextArea", "body")];

describe("diffTreeRows", () => {
  test("identical rows → same", () => {
    expect(diffTreeRows(base, base)).toEqual({ kind: "same" });
  });

  test("an inserted row shifts later indexes but is reported only as + for the new one", () => {
    const after = [
      base[0],
      row(1, "AXSheet", "Save"),
      row(2, "AXButton", "OK"),
      row(3, "AXTextArea", "body"),
    ];
    const diff = diffTreeRows(base, after as TreeRow[]);
    expect(diff).toEqual({ kind: "changes", lines: ['+ 1 · AXSheet "Save"'] });
  });

  test("a value change → ~ with the old value; focus change too", () => {
    const after = [
      base[0],
      row(1, "AXButton", "OK"),
      row(2, "AXTextArea", "body", { value: "hello", focused: true }),
    ] as TreeRow[];
    const diff = diffTreeRows(base, after);
    expect(diff.kind).toBe("changes");
    if (diff.kind !== "changes") return;
    expect(diff.lines).toEqual([
      '~ 2 · AXTextArea "body" = "hello" · focused (was = "", not focused)',
    ]);
  });

  test("a removed row → - was <old index>", () => {
    const before = [...base, row(3, "AXStaticText", "Loading")];
    expect(diffTreeRows(before, base)).toEqual({
      kind: "changes",
      lines: ['- was 3 · AXStaticText "Loading"'],
    });
  });

  test("a password row never renders its value, old or new, and a change in it is invisible", () => {
    const a = [row(0, "AXSecureTextField", "pw", { password: true, value: "hunter2" })];
    const b = [row(0, "AXSecureTextField", "pw", { password: true, value: "hunter3" })];
    expect(diffTreeRows(a, b)).toEqual({ kind: "same" });
    expect(renderTreeRow(a[0] as TreeRow)).not.toContain("hunter2");
    const c = [row(0, "AXSecureTextField", "pw", { password: true, enabled: false })];
    const diff = diffTreeRows(a, c);
    expect(JSON.stringify(diff)).not.toContain("hunter");
  });

  test("prefix/suffix trimmed: a change in the middle only", () => {
    const rows = (mid: string): TreeRow[] => [
      ...Array.from({ length: 50 }, (_, k) => row(k, "AXRow", `r${k}`)),
      row(50, "AXRow", mid),
      ...Array.from({ length: 50 }, (_, k) => row(51 + k, "AXRow", `s${k}`)),
    ];
    const diff = diffTreeRows(rows("a"), rows("b"));
    expect(diff).toEqual({
      kind: "changes",
      lines: ['- was 50 · AXRow "a"', '+ 50 · AXRow "b"'],
    });
  });

  test("over the line bound → large", () => {
    const many = Array.from({ length: DESKTOP_DIFF_MAX_LINES + 1 }, (_, k) =>
      row(k, "AXRow", `n${k}`),
    );
    expect(diffTreeRows([], many)).toEqual({ kind: "large" });
  });

  test("over the cell bound → large", () => {
    const a = Array.from({ length: 600 }, (_, k) => row(k, "AXRow", `a${k}`));
    const b = Array.from({ length: 600 }, (_, k) => row(k, "AXRow", `b${k}`));
    expect(diffTreeRows(a, b)).toEqual({ kind: "large" });
  });

  test("empty old or empty new", () => {
    expect(diffTreeRows([], [])).toEqual({ kind: "same" });
    expect(diffTreeRows([], [row(0, "AXWindow")])).toEqual({
      kind: "changes",
      lines: ["+ 0 · AXWindow"],
    });
    expect(diffTreeRows([row(0, "AXWindow")], [])).toEqual({
      kind: "changes",
      lines: ["- was 0 · AXWindow"],
    });
  });
});

describe("focusLine", () => {
  test("names the focused row, or nothing", () => {
    expect(focusLine(base)).toBeUndefined();
    expect(focusLine([row(2, "AXTextArea", "body", { focused: true })])).toBe(
      '2 · AXTextArea "body"',
    );
  });
});
