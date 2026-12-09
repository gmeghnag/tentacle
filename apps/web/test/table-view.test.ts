/** docs/feat/web-chat-polish.md Tests §4: numeric columns right-aligned, ragged rows padded. */
import { describe, expect, test } from "bun:test";
import { tableView } from "../src/table-view.ts";

describe("tableView", () => {
  test("a numeric column → right, a text column → left", () => {
    const v = tableView({
      header: ["File", "Lines", "Delta"],
      rows: [
        ["a.ts", "1,204", "+12"],
        ["b.ts", "88", "-3.5%"],
      ],
    });
    expect(v.align).toEqual(["left", "right", "right"]);
  });

  test("a short row is padded to the header's width (cells never shift left)", () => {
    const v = tableView({ header: ["A", "B", "C"], rows: [["x"], ["1", "2", "3"]] });
    expect(v.rows).toEqual([
      ["x", "", ""],
      ["1", "2", "3"],
    ]);
  });

  test("empty body / header-only numeric-looking column → left", () => {
    expect(tableView({ header: ["2024", "n"], rows: [] }).align).toEqual(["left", "left"]);
    expect(tableView({ header: ["n"], rows: [[""], [""]] }).align).toEqual(["left"]);
  });
});
