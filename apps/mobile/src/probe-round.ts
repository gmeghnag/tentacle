/**
 * One round of the Computers screen's probes, and how each result folds into
 * what the screen already knows (docs/fix/mobile-probe-dead-project.md).
 */
import { type ComputerRecordLike, type ComputerRow, computerRows } from "./computer-rows.ts";
import type { ComputerEntry } from "./computer-store.ts";
import type { ProjectObservation, ProjectRecordLike } from "./project-rows.ts";

/** The Computers screen's inputs, before they are projected. */
export interface SectionInputs {
  readonly records: readonly ProjectRecordLike[];
  /** Parallel to `records`; a hole is a probe that has not landed → `checking`. */
  readonly observations: readonly (ProjectObservation | undefined)[];
}

/** A record the store cannot read is never dialled (F-K2): this is its observation. */
const BROKEN: ProjectObservation = {
  probe: { ok: true, entries: [] },
  diagnosis: "ok",
  absent: false,
};

/**
 * Probe every entry at once; `onLanded` fires as EACH one settles (a broken one
 * at once), so one hanging dial holds back its own row only. Resolves, parallel
 * to `entries`, when all have landed.
 */
export function probeRound(
  entries: readonly ComputerEntry[],
  observe: (entry: Extract<ComputerEntry, { state: "paired" }>) => Promise<ProjectObservation>,
  onLanded?: (id: string, observation: ProjectObservation) => void,
): Promise<readonly ProjectObservation[]> {
  return Promise.all(
    entries.map(async (entry) => {
      // A `broken` or `repair` record is never dialled (F-K2; pq-identity O8).
      const observation = entry.state === "paired" ? await observe(entry) : BROKEN;
      onLanded?.(entry.id, observation);
      return observation;
    }),
  );
}

/**
 * `current` re-based onto `records` (this read's list) with `id`'s observation
 * set. Every other record keeps its own BY ID from `current`; one `current`
 * never saw is a hole.
 */
export function withObservation(
  current: SectionInputs | undefined,
  records: readonly ProjectRecordLike[],
  id: string,
  observation: ProjectObservation,
): SectionInputs {
  const known = new Map(
    current?.records.map((record, index) => [record.id, current.observations[index]]),
  );
  known.set(id, observation);
  return { records, observations: records.map((record) => known.get(record.id)) };
}

/** `rows` with `row` set by its id (replacing the one the screen had). */
export function mergeRow(rows: readonly ComputerRow[], row: ComputerRow): readonly ComputerRow[] {
  return [...rows.filter((known) => known.id !== row.id), row];
}

function rowOf(entry: ComputerEntry, observation: ProjectObservation): ComputerRow {
  const record: ComputerRecordLike = {
    id: entry.id,
    name: entry.state === "broken" ? entry.name : entry.computer.name,
    ...(entry.state === "broken" ? { broken: true } : {}),
    ...(entry.state === "repair" ? { repair: true } : {}),
  };
  const [row] = computerRows([record], [observation.probe], [observation.diagnosis]);
  return row as ComputerRow;
}

/**
 * The drawer's probe round (docs/fix/mobile-offline-scope.md): every entry's
 * `ComputerRow`, delivered through `onRow` AS EACH probe lands, so one slow
 * project holds back its own row only. Resolves, in `entries` order, when all
 * have landed. The wording is `computerRows`'s, never decided here.
 */
export async function probeRows(
  entries: readonly ComputerEntry[],
  observe: (entry: Extract<ComputerEntry, { state: "paired" }>) => Promise<ProjectObservation>,
  onRow?: (row: ComputerRow) => void,
): Promise<readonly ComputerRow[]> {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const observations = await probeRound(entries, observe, (id, observation) => {
    const entry = byId.get(id);
    if (entry !== undefined) {
      onRow?.(rowOf(entry, observation));
    }
  });
  return entries.map((entry, index) => rowOf(entry, observations[index] as ProjectObservation));
}
