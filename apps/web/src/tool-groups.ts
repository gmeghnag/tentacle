/**
 * Tool rows grouped like the phone's steps (docs/feat/web-modern-shell.md), pure:
 * a run of ≥ 2 consecutive non-block tool rows becomes one group, summarised in
 * WORDS («Ran 3 tools · 1 error»). A projection only: order and count of rows
 * are preserved, nothing is written back.
 */
import type { ToolRow, Row as TranscriptRow } from "../../mobile/src/transcript-rows.ts";

export type Item =
  | { readonly kind: "row"; readonly row: TranscriptRow }
  | { readonly kind: "group"; readonly key: string; readonly rows: readonly ToolRow[] };

export function groupRows(
  rows: readonly TranscriptRow[],
  isBlock: (row: ToolRow) => boolean,
): readonly Item[] {
  const items: Item[] = [];
  let run: ToolRow[] = [];
  const flush = (): void => {
    const first = run[0];
    if (first !== undefined) {
      if (run.length === 1) {
        items.push({ kind: "row", row: first });
      } else {
        // A run only grows at its tail, so the first member's key is stable.
        items.push({ kind: "group", key: first.key, rows: run });
      }
    }
    run = [];
  };
  for (const row of rows) {
    if (row.kind === "tool" && !isBlock(row)) {
      run.push(row);
      continue;
    }
    flush();
    items.push({ kind: "row", row });
  }
  flush();
  return items;
}

export interface GroupWords {
  readonly summary: string;
  /** Open while any member is running or queued (live work is visible). */
  readonly open: boolean;
  readonly errors: number;
}

export function groupWords(rows: readonly ToolRow[]): GroupWords {
  const count = (s: (r: ToolRow) => boolean): number => rows.filter(s).length;
  const errors = count((r) => r.status === "error");
  const denied = count((r) => r.status === "denied");
  const live = count((r) => r.status === "running" || r.status === "queued");
  const parts = [`${live > 0 ? "Running" : "Ran"} ${rows.length} tools`];
  if (errors > 0) parts.push(`${errors} ${errors === 1 ? "error" : "errors"}`);
  if (denied > 0) parts.push(`${denied} denied`);
  if (live > 0) parts.push(`${live} running`);
  return { summary: parts.join(" · "), open: live > 0, errors };
}
