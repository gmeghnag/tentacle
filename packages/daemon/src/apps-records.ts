/**
 * What is kept of a session's published apps (docs/fix/apps-down-on-exit.md):
 * the wire's `AppRecord` (a `serve`'s sidecar, the log's `apps` entry,
 * `session/open{apps}`), plus the checks one record cannot say alone. Pure.
 */
import { type AppRecord, AppRecordSchema } from "@tentacle/protocol";

export type { AppRecord };

/** The records of a list, or `null` when any is malformed or an id repeats. */
export function parseAppRecords(value: unknown): AppRecord[] | null {
  if (!Array.isArray(value)) return null;
  const records: AppRecord[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const parsed = AppRecordSchema.safeParse(raw);
    if (!parsed.success) return null;
    const record = parsed.data;
    // The address must be this app's own, and one record per id.
    if (!record.url.startsWith(`https://${record.app}.`) || seen.has(record.app)) return null;
    seen.add(record.app);
    records.push(record);
  }
  return records;
}
