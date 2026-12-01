/**
 * The status line's background sub-agent count
 * (docs/feat/subagent-background-ui.md, Design 6). Pure: the component paints
 * the string this returns.
 *
 * `undefined` means the daemon does not report the list (an older one): that is
 * "nothing to say", never `0 sub-agents` — a claim needs a report.
 */

import { isSubagentName } from "@tentacle/client";

/**
 * What this module reads of a row: its id, for the quit confirmation. The TUI
 * does not depend on `@tentacle/protocol` (its wire types are mirrored, as the
 * queue's are), and the count needs nothing more.
 */
export interface BackgroundAgentRow {
  readonly id: string;
  /**
   * The rendered fields (docs/feat/subagent-panel.md): absent on a bare id-only
   * report (a test's fake, a listener that only counts), so the dock treats a
   * row without them as "nothing to say yet" rather than inventing figures.
   */
  readonly agentType?: string;
  readonly description?: string;
  readonly state?: string;
  readonly toolUses?: number;
  readonly tokens?: number;
  readonly startedAt?: number;
  readonly tail?: readonly string[];
  /**
   * The child's `models` NAME when it runs a different model than the main agent
   * (`SubagentRow.model`, docs/feat/subagent-panel.md). Absent = the main one.
   */
  readonly model?: string;
  /**
   * The slug the model chose for this child (`SubagentRow.name`,
   * docs/feat/subagent-slug-model.md). Absent = the child is its `sa-N`.
   */
  readonly name?: string;
  /**
   * How many of the USER's messages this child has read (`SubagentRow.userRead`):
   * compared with a `subagent_message`'s own `n`, so the drawer can say
   * `✓ read` (docs/fix/autoaccept-wake-turns.md, part B). Absent = an older daemon.
   */
  readonly userRead?: number;
}

/** How many are running now; 0 when there is nothing to report. */
export function backgroundCount(rows: readonly BackgroundAgentRow[] | undefined): number {
  return rows?.length ?? 0;
}

/** The status line's suffix: `""` at zero, ` · 2 sub-agents` otherwise. */
export function backgroundSuffix(count: number): string {
  if (count <= 0) {
    return "";
  }
  return count === 1 ? " · 1 sub-agent" : ` · ${count} sub-agents`;
}

/**
 * The running children's names, in launch order: what the quit confirmation says
 * (a label, D9 — `agent #N` for an unnamed child, amendment 4).
 */
export function backgroundNames(rows: readonly BackgroundAgentRow[] | undefined): string[] {
  return (rows ?? []).map((row) => agentLabel(row.id, rows));
}

/**
 * The label an UNNAMED child paints: `agent #N`, the N of its `sa-N` wire id
 * (owner amendment 4: the person never reads `sa-N`; it stays internal — the log,
 * the wire, the text the MODEL gets). Any other id (`bg-3`, a fake) is itself.
 */
export function unnamedLabel(id: string): string {
  const match = /^sa-(\d+)$/.exec(id);
  return match === null ? id : `agent #${match[1]}`;
}

/**
 * The label a person reads and addresses a child by (D9): its NAME when the
 * daemon sent a valid one and it is UNIQUE among the rows shown, else
 * `agent #N` (amendment 4).
 *
 * The id stays the key everywhere (the wire, the session log, every method);
 * this is a paint-time label, resolved from the rows in hand — a name is never
 * sent back to the daemon. A duplicate (a buggy or hostile pod daemon) shows
 * both `agent #N`s, so two rows can never read alike.
 */
export function agentLabel(
  id: string,
  rows: readonly BackgroundAgentRow[] | undefined,
  /** A row NOT in `rows` (a FROZEN drawer's own row, D9) still names itself. */
  fallback?: BackgroundAgentRow,
): string {
  const list = rows ?? [];
  const inList = list.find((r) => r.id === id);
  const row = inList ?? (fallback?.id === id ? fallback : undefined);
  const name = row?.name;
  // Readers validate (D5): a name outside the grammar is no name at all.
  if (name === undefined || !isSubagentName(name)) {
    return unnamedLabel(id);
  }
  // The fallback counts itself: a frozen row's slug is unique among the rows
  // shown unless a LIVE row carries the same one.
  const sameName = list.filter((r) => r.name === name).length + (inList === undefined ? 1 : 0);
  return sameName === 1 ? name : unnamedLabel(id);
}

/**
 * Whether two reports name the same shell jobs, in the same order. Same reason as
 * `sameIds`: the daemon sends the full list on every start/exit, and the TUI reads
 * only the ids and the rows it paints — an unchanged set must not re-render.
 */
export function sameJobIds(
  a: readonly { readonly id: string }[] | undefined,
  b: readonly { readonly id: string }[] | undefined,
): boolean {
  if (a === undefined || b === undefined) {
    return a === b;
  }
  if (a.length !== b.length) {
    return false;
  }
  return a.every((row, i) => row.id === b[i]?.id);
}

/**
 * Whether two reports name the same children, in the same order. The daemon
 * sends a full state up to 4×/s and the TUI reads only the count and the ids,
 * so an unchanged set must not re-render the whole `App` (LOW-4). A row's other
 * fields are not read here, so they cannot make this false.
 */
export function sameIds(
  a: readonly BackgroundAgentRow[] | undefined,
  b: readonly BackgroundAgentRow[] | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (a === undefined || b === undefined || a.length !== b.length) {
    return false;
  }
  return a.every((row, i) => row.id === b[i]?.id);
}

/**
 * Whether the same children report the same READ COUNTS. `sameIds` alone drops a
 * report whose only change is a read, so the frame never repaints and the
 * drawer keeps saying `read before its next step` (docs/fix/autoaccept-wake-turns.md
 * part B — the TUI half of the daemon's `sameRows` fix). A read happens once per
 * message, never four times a second, so this does not undo LOW-4: it adds a
 * render exactly when the drawer's own state moved.
 */
export function sameReads(
  a: readonly BackgroundAgentRow[] | undefined,
  b: readonly BackgroundAgentRow[] | undefined,
): boolean {
  if (a === undefined || b === undefined || a.length !== b.length) {
    return false;
  }
  return a.every((row, i) => row.userRead === b[i]?.userRead);
}
