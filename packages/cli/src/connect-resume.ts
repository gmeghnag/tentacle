/**
 * `tentacle connect --resume [id] | --continue` (docs/feat/connect-sessions.md):
 * which daemon session the first view attaches to, decided from the flags and
 * the daemon's own `session/list` — never from the laptop's store (`connect`
 * keeps no laptop copy, AGENTS §7 "Persistence"). Pure: the caller fetches the
 * list (only when `needsList` says so), runs the picker, and opens.
 *
 * Mirrors the local `--resume` (`session-resume.ts`): an id → that session (an
 * explicit reopen, so an archived one comes back); `--continue`, or `--resume`
 * without a terminal → the newest; `--resume` on a terminal with two or more →
 * the picker. Never a silent new session when the list fails.
 */
import {
  MIN_SESSION_REF,
  type SessionRefRow,
  ambiguousSessionText,
  isFullSessionId,
  isHexRef,
  matchSessionRef,
  shortSessionId,
} from "@tentacle/core";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  type SessionListEntry,
  type SessionListResult,
} from "@tentacle/protocol";
import { type SessionChoice, oneLine } from "@tentacle/tui";
import { type Message, msg } from "./say.ts";

export interface ConnectResumeRequest {
  /** `--resume <id>` / `--resume=<id>`: the session named. */
  readonly id?: string;
  /** `--resume` with no id. */
  readonly resume: boolean;
  /** `--continue`. */
  readonly latest: boolean;
  /** A terminal can show the picker. */
  readonly tty: boolean;
}

export type ConnectResumePlan =
  | { readonly kind: "new"; readonly line?: Message }
  | {
      readonly kind: "open";
      readonly id: string;
      readonly reopen: boolean;
      readonly line?: Message;
    }
  | { readonly kind: "pick"; readonly choices: readonly SessionChoice[] }
  | { readonly kind: "error"; readonly message: string };

/** The first `session/list` page, or why it could not be read. */
export type ListOutcome =
  | { readonly ok: true; readonly result: SessionListResult }
  | { readonly ok: false; readonly error: unknown };

/** The daemon id as shown: one line, its first 6 characters (the full id stays the opaque key). */
export const shortId = (id: string): string => shortSessionId(oneLine(id));

/** At most this many pages of `session/list` read for one `--resume <ref>` (a bound, not a limit). */
export const MAX_SESSION_LIST_PAGES = 50;

/** One page of the daemon's list: the whole fetch is injected, so this stays pure. */
export type SessionPageFetch = (cursor?: string) => Promise<SessionListResult>;

/**
 * EVERY page of `session/list`, in order: a prefix may name a session that is
 * on page 3 (docs/feat/session-short-id.md D1). Past the page bound it gives up
 * and asks for the full id rather than paging forever.
 */
export async function listAllSessions(fetch: SessionPageFetch): Promise<SessionListEntry[]> {
  const sessions: SessionListEntry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_SESSION_LIST_PAGES; page++) {
    const result = await fetch(cursor);
    sessions.push(...result.sessions);
    const next = result.cursor;
    // An empty page with a cursor would loop forever: stop on it too.
    if (next === undefined || next === "" || result.sessions.length === 0) return sessions;
    cursor = next;
  }
  throw new Error(
    `this daemon lists more than ${MAX_SESSION_LIST_PAGES} pages of sessions; pass --resume <full id>`,
  );
}

/** Every page, or why they could not be read (the caller's `--resume <ref>` input). */
export type AllSessionsOutcome =
  | { readonly ok: true; readonly sessions: readonly SessionListEntry[] }
  | { readonly ok: false; readonly error: unknown };

/** Whether the plan needs the daemon's list (a full id, or no id at all, does not). */
export function needsList(request: ConnectResumeRequest): boolean {
  return request.id === undefined ? request.resume || request.latest : !isFullSessionId(request.id);
}

export function planConnectResume(
  request: ConnectResumeRequest,
  list?: ListOutcome,
  all?: AllSessionsOutcome,
): ConnectResumePlan {
  if (request.id !== undefined) {
    // A full id names the session outright (an explicit reopen, ignored by a
    // live session); anything else is a REF, matched over the daemon's list.
    return isFullSessionId(request.id)
      ? { kind: "open", id: request.id, reopen: true }
      : planRef(request.id, all);
  }
  if (!request.resume && !request.latest) {
    return { kind: "new" };
  }
  if (!list) {
    return { kind: "error", message: "internal: the session list was not read" };
  }
  if (!list.ok) {
    return { kind: "error", message: listError(list.error) };
  }
  const sessions = list.result.sessions;
  const newest = sessions[0];
  if (!newest) {
    return {
      kind: "new",
      line: msg.info("resume.none_saved", "No session on this daemon · starting a new one"),
    };
  }
  if (request.resume && request.tty && sessions.length >= 2) {
    return { kind: "pick", choices: sessions.map(toChoice) };
  }
  return openEntry(newest);
}

/** The picker's answer, on the list it was given. */
export function planPicked(list: SessionListResult, id: string): ConnectResumePlan {
  const entry = list.sessions.find((s) => s.sessionId === id);
  return entry
    ? openEntry(entry)
    : { kind: "error", message: `the picker returned an unknown session "${shortId(id)}"` };
}

/** Why a `session/open` of a resumed id failed, said plainly (decided by CODE). */
export function openError(id: string, error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  // Archived (only without reopen), deleted, never existed.
  if (
    code === DomainErrorCode.SessionArchived ||
    code === DomainErrorCode.SessionDeleted ||
    code === DomainErrorCode.UnknownSession
  ) {
    return `no session ${shortId(id)} on this daemon (ended, deleted, or never created)`;
  }
  return `could not open session ${shortId(id)}: ${oneLine(message)}`;
}

/**
 * A session-id PREFIX (docs/feat/session-short-id.md D1/D2): matched over every
 * page of the daemon's own list. Exactly one → open it by its full id; several →
 * the candidates; a hex ref that matches nothing → an error, never a silent new
 * session; a word that is not a ref at all → today's path (the daemon answers it).
 */
function planRef(ref: string, all?: AllSessionsOutcome): ConnectResumePlan {
  if (!all) return { kind: "error", message: "internal: the session list was not read" };
  if (!all.ok) return { kind: "error", message: listError(all.error) };
  const match = matchSessionRef(
    ref,
    all.sessions.map((entry) => ({ id: entry.sessionId, entry })),
  );
  switch (match.kind) {
    case "one": {
      const { sessionId } = match.item.entry;
      return {
        kind: "open",
        id: sessionId,
        reopen: true,
        line: msg.info(
          "resume.resuming",
          `Resuming ${shortId(sessionId)} · ${oneLine(match.item.entry.title)}`,
        ),
      };
    }
    case "many":
      return { kind: "error", message: ambiguousSessionText(ref, match.items.map(refRow)) };
    case "short":
      return { kind: "error", message: `give at least ${MIN_SESSION_REF} characters of the id` };
    case "none":
      return isHexRef(ref)
        ? {
            kind: "error",
            message: `no session matches "${ref}" on this daemon (ended, deleted, or never created)`,
          }
        : { kind: "open", id: ref, reopen: true };
  }
}

/** A listed session as the ambiguity text needs it (its title and folder are the daemon's text). */
function refRow(item: { readonly entry: SessionListEntry }): SessionRefRow {
  return {
    id: item.entry.sessionId,
    name: oneLine(item.entry.title),
    folder: oneLine(item.entry.cwd),
  };
}

function openEntry(entry: SessionListEntry): ConnectResumePlan {
  return {
    kind: "open",
    id: entry.sessionId,
    reopen: entry.archived,
    line: msg.info(
      "resume.resuming",
      `Resuming ${shortId(entry.sessionId)} · ${oneLine(entry.title)}`,
    ),
  };
}

function toChoice(entry: SessionListEntry): SessionChoice {
  return {
    id: entry.sessionId,
    title: oneLine(entry.title),
    updatedAt: entry.updatedAt,
    running: entry.running,
    attached: entry.attached,
    archived: entry.archived,
  };
}

function listError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === JsonRpcErrorCode.MethodNotFound) {
    return "this daemon cannot list sessions (no session/list) — update tentacle on the daemon, or pass --resume <full id>";
  }
  const message = error instanceof Error ? error.message : String(error);
  return `could not list the daemon's sessions: ${oneLine(message)}`;
}
