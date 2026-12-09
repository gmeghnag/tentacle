import { useMemo } from "react";
import { tableView } from "../table-view.ts";

/** A markdown table: a real grid, semibold header, numeric columns right-aligned with tabular digits. */
export function Table({
  header,
  rows,
}: {
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
}) {
  const view = useMemo(() => tableView({ header, rows }), [header, rows]);
  const cls = (column: number): string | undefined =>
    view.align[column] === "right" ? "num" : undefined;
  return (
    <div className="md-table">
      <table>
        <thead>
          <tr>
            {view.header.map((cell, c) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional
              <th key={c} className={cls(c)}>
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {view.rows.map((row, r) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
            <tr key={r}>
              {row.map((cell, c) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional
                <td key={c} className={cls(c)}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
