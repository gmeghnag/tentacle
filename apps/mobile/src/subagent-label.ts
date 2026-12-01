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
// ONE `unnamedLabel` for both clients, in core (`bg-N` ⇒ `job #N`, `sa-N` ⇒
// `agent #N` — docs/feat/job-rows-s3.md D6). Re-exported here so this module's
// callers keep importing it from where they always did.
import { unnamedLabel } from "@tentacle/core";

export { unnamedLabel };

interface Named {
  readonly id: string;
  readonly name?: string;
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
