/**
 * The render-time projection of the transcript's job calls
 * (docs/feat/job-rows-s2.md D2): folded reads dropped, job rows carrying their
 * view. The rules are core's (`job-reads.ts`); this adapter only keeps object
 * IDENTITY stable, because the row cache is keyed on it — an unchanged row must
 * be the same object on every frame.
 */
import {
  type BackgroundJob,
  type JobLedger,
  type JobMetaRow,
  type JobReadInput,
  type JobRowView,
  jobNaming,
  jobReadViews,
  ledgerWith,
} from "@tentacle/core";
import type { DisplayItem, ToolItem } from "./state.ts";

/** The ledger and the session it describes: another session starts it over. */
export interface SessionLedger {
  readonly owner: unknown;
  readonly ledger: JobLedger;
}

export function emptyLedger(owner: unknown): SessionLedger {
  return { owner, ledger: new Map() };
}

/**
 * The live reports folded in. `ledger` keeps its identity while nothing is new,
 * so this is safe to run on every render.
 */
export function foldReports(
  state: SessionLedger,
  owner: unknown,
  jobs: readonly JobMetaRow[] = [],
  agents: readonly JobMetaRow[] = [],
): SessionLedger {
  const base = state.owner === owner ? state : emptyLedger(owner);
  const ledger = ledgerWith(ledgerWith(base.ledger, "job", jobs), "agent", agents);
  return ledger === base.ledger ? base : { owner, ledger };
}

/** How an exit notice names its job (docs/feat/job-rows-s3.md D10). */
export interface ExitNaming {
  readonly label: string;
  readonly note: string;
}

/**
 * One exit folded in, and the naming its notice takes. Its `startedAt` is NOT
 * folded: the RPC runtime stamps it at the exit (`cli/local-runtime.ts`).
 */
export function foldExit(
  state: SessionLedger,
  owner: unknown,
  job: BackgroundJob,
): { readonly state: SessionLedger; readonly naming: ExitNaming } {
  const kind = job.agent ? "agent" : "job";
  const base = state.owner === owner ? state : emptyLedger(owner);
  const ledger = ledgerWith(base.ledger, kind, [
    {
      id: job.id,
      command: job.command,
      ...(job.description !== undefined ? { description: job.description } : {}),
      ...(job.name !== undefined ? { name: job.name } : {}),
    },
  ]);
  return {
    state: ledger === base.ledger ? base : { owner, ledger },
    naming: jobNaming(ledger.get(job.id) ?? job, job.id),
  };
}

interface Projected {
  readonly key: string;
  /** The calls whose outputs the view's bodies came from. */
  readonly sources: readonly ToolItem[];
  readonly out: ToolItem;
}

// By the drawn call: an entry dies with it.
const projected = new WeakMap<ToolItem, Projected>();

let last:
  | {
      readonly items: readonly DisplayItem[];
      readonly ledger: JobLedger;
      readonly out: readonly DisplayItem[];
    }
  | undefined;

function inputOf(item: DisplayItem): JobReadInput {
  if (item.kind === "tool") return item;
  return item.kind === "assistant" && item.text.trim() === "" ? "transparent" : "gap";
}

function withView(tool: ToolItem, view: JobRowView, items: readonly DisplayItem[]): ToolItem {
  const sources: ToolItem[] = [];
  if (view.kind === "read") {
    for (const body of view.bodies) {
      const source = items[body.source];
      if (source?.kind === "tool") sources.push(source);
    }
  }
  // The bodies are a function of the sources, so they stay out of the key.
  const key = JSON.stringify(view.kind === "read" ? { ...view, bodies: undefined } : view);
  const hit = projected.get(tool);
  if (
    hit?.key === key &&
    hit.sources.length === sources.length &&
    sources.every((s, i) => hit.sources[i] === s)
  ) {
    return hit.out;
  }
  const out: ToolItem = { ...tool, job: view };
  projected.set(tool, { key, sources, out });
  return out;
}

/** The items to DRAW. `items` itself when no call is about a job. */
export function projectJobItems(
  items: readonly DisplayItem[],
  ledger: JobLedger,
): readonly DisplayItem[] {
  if (last?.items === items && last.ledger === ledger) {
    return last.out;
  }
  const views = jobReadViews(items.map(inputOf), ledger);
  let out = items;
  if (views.some((v) => v !== null)) {
    out = items.flatMap((item, i) => {
      const view = views[i] ?? null;
      if (view === "folded") return [];
      return view === null || item.kind !== "tool" ? [item] : [withView(item, view, items)];
    });
  }
  last = { items, ledger, out };
  return out;
}
