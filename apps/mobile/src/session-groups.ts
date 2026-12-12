/**
 * The Sessions screen's sections (mockup `Sessions`, plan Design 3): the active
 * rows split into **Running** and **Idle**, **Archived** kept, filtered by the
 * search field (owner decision 2: the search only filters the list on the
 * phone); plus each row's inline meta line (`Running · 2 attached · 5m ago`)
 * in place of filled badges.
 *
 * Pure and React-free (AGENTS §7): a regroup of `session-list.ts`'s rows, no new
 * data. Titles are daemon strings: matched as plain text, never interpreted.
 */
import { wakesMeta } from "./schedule-view.ts";
import type { SessionRow, SessionSections } from "./session-list.ts";

export interface SessionGroups {
  /**
   * The daemon's pins, first, and removed from the three sections below
   * (docs/feat/mobile-session-actions.md: one projection, two renderers).
   */
  readonly pinned: readonly SessionRow[];
  readonly running: readonly SessionRow[];
  readonly idle: readonly SessionRow[];
  readonly archived: readonly SessionRow[];
  /** A search is typed and nothing matches it (the screen says so). */
  readonly noMatch: boolean;
}

function matcher(query: string): (row: SessionRow) => boolean {
  const needle = query.trim().toLowerCase();
  return needle === "" ? () => true : (row) => row.title.toLowerCase().includes(needle);
}

export function groupSessions(sections: SessionSections, query: string): SessionGroups {
  const keep = matcher(query);
  const pinned = sections.pinned.filter(keep);
  const isPinned = new Set(pinned.map((row) => row.sessionId));
  const active = sections.active.filter((row) => keep(row) && !isPinned.has(row.sessionId));
  const running = active.filter((row) => row.running);
  const idle = active.filter((row) => !row.running);
  const archived = sections.archived.filter((row) => keep(row) && !isPinned.has(row.sessionId));
  const total = sections.active.length + sections.archived.length;
  // Pinned rows are hoisted OUT of `active`/`archived` above, so a query only a
  // pin matches must count it: otherwise the screen says "No matches" above the
  // very row that matched (review finding 1).
  const matched = pinned.length + active.length + archived.length;
  return {
    pinned,
    running,
    idle,
    archived,
    noMatch: query.trim() !== "" && total > 0 && matched === 0,
  };
}

/** The Sessions screen's «Archived · n» row and, when shown, its rows. */
export interface ArchivedView {
  readonly count: number;
  /** null = collapsed (or nothing archived): only the toggle row is drawn. */
  readonly rows: readonly SessionRow[] | null;
}

/**
 * Archived is COLLAPSED unless the person opened it (docs/feat/sessions-swipe.md
 * Design 6, the drawer's rule `drawer-list.ts`). `open` is the person's own
 * toggle — undefined until they touch it. Untouched, it opens by itself while a
 * search matches ONLY archived rows: else the screen would show a lone
 * collapsed «Archived · n» with every match hidden behind it.
 */
export function archivedView(
  groups: SessionGroups,
  options: { readonly open: boolean | undefined; readonly query: string },
): ArchivedView {
  const count = groups.archived.length;
  const others = groups.pinned.length + groups.running.length + groups.idle.length;
  const onlyArchivedMatch = options.query.trim() !== "" && count > 0 && others === 0;
  const shown = options.open ?? onlyArchivedMatch;
  return { count, rows: shown && count > 0 ? groups.archived : null };
}

/** The line under a row's title: state, who is attached, armed wakes, and how long ago. */
export function sessionMeta(row: SessionRow): string {
  const state = row.archived ? "Archived" : row.running ? "Running" : "Idle";
  const parts = [state];
  if (!row.archived && row.attached > 0) {
    parts.push(`${row.attached} attached`);
  }
  // Armed wakes (docs/feat/cron-tool.md S6, M8's `◷ 2`): an archived session's
  // are frozen and never fire, so they earn no word there.
  const wakes = row.archived ? "" : wakesMeta(row.wakes);
  if (wakes !== "") {
    parts.push(wakes);
  }
  parts.push(row.subtitle);
  return parts.join(" · ");
}

/**
 * The VISIBLE line: under an "Idle" or "Archived" header the state word only
 * repeats the header (visual review N8), so it is dropped there; "Running" stays,
 * next to its accent dot. VoiceOver keeps the full `sessionMeta`.
 */
export function sessionLine(row: SessionRow): string {
  const meta = sessionMeta(row);
  return row.running && !row.archived ? meta : meta.slice(meta.indexOf(" · ") + 3);
}
