/**
 * A job's reads folded into ONE phone row apiece (docs/feat/job-rows-s3.md D11):
 * the phone's half of the projection the TUI already draws from core's
 * `jobReadViews` (docs/feat/job-rows-s2.md) — the same rules, so the two
 * surfaces read alike.
 *
 * Pure and React-free (AGENTS §7): it maps rows to rows, and `stepRowView` only
 * draws the `job` it finds. It runs BEFORE `stepLayout`/`liveRow` (in
 * `listFacts`), so the list, the settled array and every reader of it see the
 * projected rows and nothing downstream knows a fold happened.
 *
 * The fold itself is untouched: this is not `applyDelta`'s business, and a
 * projected row is never written back (`transcript-parity` stays as it was).
 */
import { type JobLedger, type JobReadInput, type JobRowView, jobReadViews } from "@tentacle/core";
import type { Row, ToolRow } from "./transcript-rows.ts";

/**
 * What `jobReadViews` sees of one row: a tool call (its output is what a read
 * answers with), an invisible step, or a break in the run of reads.
 *
 * `transparent` is the LIVE rule (s2 D4): a thought, or an empty assistant
 * bubble, does not end a run of reads — a fold that shows nothing on screen must
 * not split a folded row in two. Text, a user turn, a notice: a real `gap`.
 */
function readInput(row: Row): JobReadInput {
  if (row.kind === "tool") {
    return {
      id: row.id,
      name: row.name,
      args: row.args,
      status: row.status,
      resultText: row.output ?? "",
    };
  }
  if (row.kind === "reasoning") {
    return "transparent";
  }
  if (row.kind === "assistant" && row.text.trim() === "") {
    return "transparent";
  }
  return "gap";
}

/**
 * A view's identity key: two views with the same key draw the same row, so the
 * projected row can keep its identity (and the FlatList its cell). The BODIES
 * are left out, as the TUI's `withView` does: a row object is replaced when its
 * output changes (`transcript.ts`), so the key need not carry it.
 */
function viewKey(view: JobRowView): string {
  return JSON.stringify(view.kind === "read" ? { ...view, bodies: undefined } : view);
}

/** A row's projected self, keyed by the view that produced it (identity cache). */
const cache = new WeakMap<Row, { readonly key: string; readonly row: ToolRow }>();

function withJob(row: ToolRow, view: JobRowView): ToolRow {
  const key = viewKey(view);
  const hit = cache.get(row);
  if (hit !== undefined && hit.key === key) {
    return hit.row;
  }
  const next: ToolRow = { ...row, job: view };
  cache.set(row, { key, row: next });
  return next;
}

/**
 * The rows the list draws, with every job call's reads folded (and a job's
 * launch named). `rows` itself when there is nothing to project: a session with
 * no background job costs one pass and no allocation.
 */
export function projectJobRows(rows: readonly Row[], ledger: JobLedger): readonly Row[] {
  const views = jobReadViews(rows.map(readInput), ledger);
  let folded = false;
  let changed = false;
  const out: Row[] = [];
  for (const [index, row] of rows.entries()) {
    // `jobReadViews` answers one entry per row; an absent one projects nothing.
    const view = views[index] ?? null;
    if (view === "folded") {
      folded = true;
      continue;
    }
    if (view === null || row.kind !== "tool") {
      out.push(row);
      continue;
    }
    const projected = withJob(row, view);
    changed = changed || projected !== row;
    out.push(projected);
  }
  // NOTHING projected: the same array, so the memo (and every slice) kept its
  // identity and the publish re-renders nothing.
  return !folded && !changed ? rows : out;
}
