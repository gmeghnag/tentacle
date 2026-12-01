/**
 * How the phone NAMES a sub-agent (docs/feat/subagent-slug-model.md D9 + owner
 * amendment 4): the slug the model gave it when it is a valid name and UNIQUE
 * among the rows shown, else `agent #N` (the N of its `sa-N`). The id stays the
 * key everywhere (testIDs, the stop and message calls); this is a paint-time
 * label, never sent back. Mirrors the TUI's `agentLabel` (same grammar:
 * `isSubagentName`, the one in `@tentacle/protocol`).
 *
 * Pure, React-free (AGENTS §7).
 */
import { isSubagentName } from "@tentacle/protocol";

interface Named {
  readonly id: string;
  readonly name?: string;
}

/** `agent #N` for `sa-N`; any other id (`bg-3`) is itself. */
export function unnamedLabel(id: string): string {
  const match = /^sa-(\d+)$/.exec(id);
  return match === null ? id : `agent #${match[1]}`;
}

/**
 * The label of `id`: looked up in `rows`, else in `fallback` (a finished child,
 * gone from the live list). A name a live row shares is no name (a buggy or
 * hostile pod daemon must not make two rows read alike).
 */
export function subagentLabel(id: string, rows: readonly Named[], fallback?: Named): string {
  const inList = rows.find((r) => r.id === id);
  const row = inList ?? (fallback?.id === id ? fallback : undefined);
  const name = row?.name;
  if (name === undefined || !isSubagentName(name)) {
    return unnamedLabel(id);
  }
  const same = rows.filter((r) => r.name === name).length + (inList === undefined ? 1 : 0);
  return same === 1 ? name : unnamedLabel(id);
}
