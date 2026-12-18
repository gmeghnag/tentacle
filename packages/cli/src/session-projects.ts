/**
 * Client sessions live per project: `<root>/<projectKey(cwd)>/<uid>.jsonl`
 * (docs/fix/session-store-per-project.md, docs/feat/session-log-laptop-store.md),
 * so `--resume` only ever offers this folder's conversations. `LogSessionStore`
 * stays a plain directory store; the cross-project lookup lives here. Files of
 * the old flat layout (`<root>/<uid>.json`) and legacy `<uid>.json` records are
 * ignored: pre-v0.1.0, no migration (owner decisions).
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { type LoadResult, type SessionRecord, projectKey, recordTitleText } from "@tentacle/agent";
import type { SessionRefRow } from "@tentacle/core";
import { ambiguousSessionText, matchSessionRef } from "@tentacle/core";
import type { LogSessionStore } from "@tentacle/daemon";
import { laptopSessionStore } from "./session-dirs.ts";
import { untrustedText } from "./untrusted-text.ts";

/**
 * Look for `uid` in every project directory except `key`. The newest valid
 * copy wins; else an unreadable one (the user asked for THAT session); else
 * absent.
 */
export async function findInOtherProjects(
  root: string,
  key: string,
  uid: string,
): Promise<LoadResult> {
  let best: SessionRecord | undefined;
  let unreadable: LoadResult | undefined;
  for (const dir of await otherProjectDirs(root, key)) {
    const result = await laptopSessionStore(dir).load(uid);
    if (result.status === "ok") {
      if (!best || result.record.updatedAt > best.updatedAt) {
        best = result.record;
      }
    } else if (result.status === "unreadable") {
      unreadable ??= result;
    }
  }
  if (best) {
    return { status: "ok", record: best };
  }
  return unreadable ?? { status: "absent" };
}

/**
 * One store's sessions as prefix candidates: the id, a name and the folder it
 * belongs to, sanitized (a log's own title/cwd is untrusted text, AGENTS §7).
 * An unreadable file is still a candidate — the user asked for THAT session —
 * with no name and no folder to show.
 */
export async function sessionRows(
  store: Pick<LogSessionStore, "summarize">,
  ids: readonly string[],
): Promise<SessionRefRow[]> {
  const rows: (SessionRefRow & { readonly updatedAt: number })[] = [];
  for (const id of ids) {
    const result = await store.summarize(id);
    if (result.status === "ok") {
      rows.push({
        id,
        name: untrustedText(recordTitleText(result.summary)),
        folder: untrustedText(result.summary.cwd),
        updatedAt: result.summary.updatedAt,
      });
    } else if (result.status === "unreadable") {
      rows.push({ id, name: "(unreadable)", folder: "", updatedAt: 0 });
    }
  }
  // The candidate list is `readdir` order, which the filesystem decides (and
  // differs between macOS and Linux): newest first, like `list()`, then by id
  // so the SAME prefix always names its candidates in the same order.
  rows.sort(
    (a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return rows;
}

/**
 * The OTHER projects' sessions matching `ref` — what a prefix that matched
 * nothing in this folder may be (docs/feat/session-short-id.md D3). Matching is
 * the pure one (`matchSessionRef`), over the other dirs' IDS only: a summary
 * reads a whole log, so only the hits are read. One row is a hit elsewhere,
 * several are an ambiguity among them.
 */
export async function findRefInOtherProjects(
  root: string,
  key: string,
  ref: string,
): Promise<SessionRefRow[]> {
  const owner = new Map<string, LogSessionStore>();
  for (const dir of await otherProjectDirs(root, key)) {
    const store = laptopSessionStore(dir);
    for (const id of await store.ids()) {
      if (!owner.has(id)) owner.set(id, store);
    }
  }
  const match = matchSessionRef(
    ref,
    [...owner.keys()].map((id) => ({ id })),
  );
  const hits =
    match.kind === "one"
      ? [match.item.id]
      : match.kind === "many"
        ? match.items.map((item) => item.id)
        : [];
  const rows: SessionRefRow[] = [];
  for (const id of hits) {
    const store = owner.get(id);
    if (store === undefined) continue;
    rows.push(...(await sessionRows(store, [id])));
  }
  return rows;
}

/** How a prefix reads in ONE folder's store (docs/feat/session-short-id.md). */
export type RefInStore =
  | { readonly kind: "one"; readonly id: string }
  | { readonly kind: "ambiguous"; readonly text: string }
  /** Nothing to change: a full id, a word that is no ref, or no match here. */
  | null;

/**
 * A session-id PREFIX matched over ONE POOL of stores (ids deduped; the first
 * store holding an id names it), plus ids no store holds (`also`: a detached
 * run's owner record names its session before, or without, a laptop copy). The
 * EDGE for `attach` and `logs`: everything that opens, loads or sends then sees
 * a full id. `ambiguous` carries the text to print; `null` leaves the word
 * alone, for the caller's own path to refuse.
 */
export async function expandRefInStores(
  stores: readonly Pick<LogSessionStore, "ids" | "summarize">[],
  ref: string,
  also: readonly string[] = [],
): Promise<RefInStore> {
  const ids = new Set<string>();
  const owner = new Map<string, Pick<LogSessionStore, "ids" | "summarize">>();
  for (const store of stores) {
    for (const id of await store.ids()) {
      ids.add(id);
      if (!owner.has(id)) owner.set(id, store);
    }
  }
  for (const id of also) {
    if (id !== "") ids.add(id);
  }
  const match = matchSessionRef(
    ref,
    [...ids].map((id) => ({ id })),
  );
  if (match.kind === "one") return { kind: "one", id: match.item.id };
  if (match.kind !== "many") return null;
  const rows: SessionRefRow[] = [];
  const named = new Set<string>();
  for (const item of match.items) {
    const store = owner.get(item.id);
    if (store === undefined) continue;
    for (const row of await sessionRows(store, [item.id])) {
      rows.push(row);
      named.add(row.id);
    }
  }
  for (const item of match.items) {
    // Named by the record but not in this folder's store: still a candidate, so
    // the text never shows one of two (an unreadable file reads the same way).
    if (!named.has(item.id)) rows.push({ id: item.id, name: "(not saved here)", folder: "" });
  }
  return { kind: "ambiguous", text: ambiguousSessionText(ref, rows) };
}

/** `expandRefInStores` over one store. */
export async function expandRefInStore(
  store: Pick<LogSessionStore, "ids" | "summarize">,
  ref: string,
  also: readonly string[] = [],
): Promise<RefInStore> {
  return expandRefInStores([store], ref, also);
}

/** `expandRefInStore` over the store of ONE project folder (`<root>/<projectKey(cwd)>`). */
export async function expandRefInProject(
  root: string,
  cwd: string,
  ref: string,
  also: readonly string[] = [],
): Promise<RefInStore> {
  return expandRefInStore(laptopSessionStore(join(root, projectKey(cwd))), ref, also);
}

/** Every project directory under `root` except `key` (a missing root: none). */
async function otherProjectDirs(root: string, key: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() && e.name !== key).map((e) => join(root, e.name));
  } catch {
    return [];
  }
}
