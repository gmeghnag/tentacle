/**
 * A markdown table for the page (docs/feat/web-chat-polish.md §4), pure: rows
 * padded to the header's width (a short row must not shift its cells left)
 * and the phone's `columnAlign` (an all-number column is right-aligned).
 */
import { type ColumnAlign, columnAlign } from "../../mobile/src/table-layout.ts";

export interface TableView {
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly align: readonly ColumnAlign[];
}

export function tableView(block: {
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
}): TableView {
  const width = block.header.length;
  const rows = block.rows.map((row) =>
    row.length >= width ? row : [...row, ...Array<string>(width - row.length).fill("")],
  );
  return { header: block.header, rows, align: columnAlign({ header: block.header, rows }) };
}
