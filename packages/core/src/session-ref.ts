/**
 * Short session ids and prefix resolution (docs/feat/session-short-id.md).
 *
 * A session is NAMED by a short id (the first 6 characters of its uid) wherever
 * sessions are listed, and ACCEPTED by any unique prefix of at least 4
 * characters wherever one is given. Pure and import-free, so the phone can use
 * it too. No new id format: the short id is only a display of the full one.
 */

/** How many characters a listed session id shows, unless two sessions collide. */
export const SHORT_SESSION_ID = 6;
/** The shortest prefix accepted as a session reference. */
export const MIN_SESSION_REF = 4;

const FULL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_REF = /^[0-9a-f][0-9a-f-]{0,35}$/i;

/** A full UUID — a session id as minted, taken as given (no listing needed). */
export function isFullSessionId(word: string): boolean {
  return FULL_ID.test(word);
}

/**
 * A word that can only be a session id or a prefix of one. Anything else (a run
 * name, a project, a typo like `nope`) is not a ref and keeps today's handling.
 */
export function isHexRef(word: string): boolean {
  return HEX_REF.test(word);
}

/** Whether the next word after `--resume` is its value: a hex ref of ≥ 4 characters. */
export function acceptsResumeWord(word: string): boolean {
  return word.length >= MIN_SESSION_REF && isHexRef(word);
}

export type SessionRefMatch<Item extends { id: string }> =
  | { readonly kind: "one"; readonly item: Item }
  | { readonly kind: "many"; readonly items: Item[] }
  | { readonly kind: "short" }
  | { readonly kind: "none" };

/**
 * Resolve a reference against a listing: an exact id wins (a client-chosen or
 * non-hex id must keep working), then a case-insensitive prefix of at least
 * `MIN_SESSION_REF` characters. One candidate is a match, several are an
 * ambiguity to report, fewer than 4 characters is `short` — never a match.
 */
export function matchSessionRef<Item extends { id: string }>(
  ref: string,
  items: readonly Item[],
): SessionRefMatch<Item> {
  const exact = items.find((i) => i.id === ref);
  if (exact !== undefined) return { kind: "one", item: exact };
  if (ref.length < MIN_SESSION_REF) return { kind: "short" };
  const wanted = ref.toLowerCase();
  const seen = new Set<string>();
  const hits: Item[] = [];
  for (const item of items) {
    const id = item.id.toLowerCase();
    if (!id.startsWith(wanted)) continue;
    const key = item.id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push(item);
  }
  if (hits.length === 0) return { kind: "none" };
  if (hits.length === 1) {
    const only = hits[0];
    if (only === undefined) return { kind: "none" };
    return { kind: "one", item: only };
  }
  return { kind: "many", items: hits };
}

/**
 * The short id of each listed session: `SHORT_SESSION_ID` characters, extended
 * until no OTHER id of the same listing starts with it, and never ending in a
 * `-` (which reads back as a truncated word). An id shorter than that is shown
 * whole.
 */
export function shortSessionIds(ids: readonly string[]): Map<string, string> {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(id);
  }
  const lowered = unique.map((id) => id.toLowerCase());
  const out = new Map<string, string>();
  for (let i = 0; i < unique.length; i++) {
    const id = unique[i] ?? "";
    const self = lowered[i] ?? "";
    let len = Math.min(SHORT_SESSION_ID, id.length);
    for (;;) {
      const prefix = self.slice(0, len);
      const collides = lowered.some((other, j) => j !== i && other.startsWith(prefix));
      if (!collides && !prefix.endsWith("-")) break;
      if (len >= id.length) break;
      len += 1;
    }
    out.set(id, id.slice(0, len));
  }
  return out;
}

/** The short id of ONE session, with nothing to collide against (6 characters). */
export function shortSessionId(id: string): string {
  return id.slice(0, SHORT_SESSION_ID);
}

/** One ambiguity candidate: the strings must already be sanitized by the caller. */
export interface SessionRefRow {
  readonly id: string;
  readonly name: string;
  readonly folder: string;
}

const AMBIGUOUS_CAP = 10;

/**
 * The text an ambiguous ref fails with: the candidates, each with its short id
 * (lengthened among themselves), its name and its folder — at most ten, then a
 * count of the rest.
 */
export function ambiguousSessionText(ref: string, rows: readonly SessionRefRow[]): string {
  const shorts = shortSessionIds(rows.map((r) => r.id));
  const lines = [`session "${ref}" is ambiguous; type more of the id:`];
  for (const row of rows.slice(0, AMBIGUOUS_CAP)) {
    const short = shorts.get(row.id) ?? row.id;
    // An unreadable file has no folder to name; the line ends at its name.
    lines.push(`  ${short} · ${row.name}${row.folder === "" ? "" : ` · ${row.folder}`}`);
  }
  const rest = rows.length - AMBIGUOUS_CAP;
  if (rest > 0) lines.push(`  … and ${rest} more`);
  return lines.join("\n");
}
