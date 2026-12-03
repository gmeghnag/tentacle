/**
 * The `/sessions` panel's logic (docs/feat/connect-sessions.md), React-free:
 * the rows of a daemon's session list, the cursor, the keys, and the two
 * decisions — switch (or not) and delete (armed, then confirmed). A flat list,
 * not a tree: `panel.ts` dispatches here for its `sessions` kind, and the view
 * is a `PanelView` the existing `ListPanel` renders.
 *
 * Every string is the daemon's (a pod is not trusted, AGENTS §7): titles pass
 * `oneLine`, an id is shown as its first 8 characters and used verbatim only
 * as the opaque key.
 */
import {
  MIN_SESSION_REF,
  type Notice,
  ambiguousSessionText,
  info,
  matchSessionRef,
  shortSessionId,
  shortSessionIds,
  warning,
} from "@tentacle/core";
import { oneLine, paletteWindow } from "./commands.ts";
import { glyphs } from "./glyphs.ts";
import { pickerAge } from "./session-picker.ts";
import { type PanelKeyState, type PanelView, fit, noteView } from "./tree-panel.ts";

/** One entry of the daemon's `session/list` (structural: the TUI does not import the protocol). */
export interface SessionsEntry {
  readonly id: string;
  readonly title: string;
  /** The daemon's clock, ms since the epoch. */
  readonly updatedAt: number;
  readonly running: boolean;
  /** Clients attached right now (this TUI counts on the session it shows). */
  readonly attached: number;
  readonly archived: boolean;
  /** Pinned (`session/pin`). Absent: not pinned, or an older daemon. */
  readonly pinned?: boolean;
  /** The session's folder (the daemon's `cwd`), named when a `/sessions <id>` is ambiguous. */
  readonly cwd?: string;
}

/** The first page of the list, as the daemon ordered it. */
export interface SessionsView {
  readonly sessions: readonly SessionsEntry[];
  /** The daemon has more than this page (a footer says so; paging is later). */
  readonly more: boolean;
  /**
   * The FIRST page's `pinned` array: every pinned session on the daemon, live or
   * archived, in list order — so a pin older than this page still shows. Absent:
   * none pinned, or an older daemon (docs/feat/mobile-session-actions.md).
   */
  readonly pinned?: readonly SessionsEntry[];
}

/** The pin marker before a pinned row's title: thin, no emoji (owner taste). */
export const PIN_MARK = "·";

/**
 * The rows `/sessions` shows, in the order it shows them: the first page's pins
 * first (deduped by id, so a pinned row on the page is not shown twice), then
 * the page's own daemon order. With no pins this is exactly `data.sessions`,
 * so the order, the cursor and the keys are today's.
 */
export function sessionRows(data: SessionsView | null): readonly SessionsEntry[] {
  if (!data) {
    return [];
  }
  const pins = data.pinned ?? [];
  if (pins.length === 0) {
    return data.sessions;
  }
  // Being IN the `pinned` array IS the pin: the flag is carried for the row's
  // marker even if an older/other client filled the array without it.
  const pinned = pins.map((p) => (p.pinned === true ? p : { ...p, pinned: true }));
  const shown = new Set(pinned.map((p) => p.id));
  return [...pinned, ...data.sessions.filter((s) => !shown.has(s.id))];
}

export interface SessionsState {
  readonly cursor: number;
  /** The id a first `x` armed for deletion, or null. */
  readonly armed: string | null;
}

export const SESSIONS_START: SessionsState = { cursor: 0, armed: null };

export type SessionsKeyAction = "up" | "down" | "choose" | "delete" | "close" | "none";

export type SessionsChoice =
  | { readonly kind: "stay" }
  | { readonly kind: "switch"; readonly id: string; readonly reopen: boolean }
  | { readonly kind: "refused"; readonly text: Notice };

export type SessionsDelete =
  | { readonly kind: "arm"; readonly state: SessionsState }
  | { readonly kind: "delete"; readonly id: string; readonly state: SessionsState }
  | { readonly kind: "refused"; readonly text: Notice; readonly state: SessionsState };

const HINT = "↑↓ select · enter switch · x delete · esc close";

export const SWITCH_BUSY_NOTICE = info(
  "Can't switch while a turn is running — stop it (esc), or wait.",
);

export const SWITCHING_NOTICE = info("A session switch is in progress — wait until it finishes.");

export const SWITCHING_PROMPT_NOTICE = info(
  "A session switch is in progress — your message is back in the input; send it once the switch finishes.",
);

/**
 * Commands refused while a `/sessions` switch is in flight (Review R1): each
 * would act on the old session, which is already detaching (`/clear` would only
 * detach it, `/retry` / `/compact` / `/rename` hit a session this view is
 * leaving; `/sessions` would mark the detaching session as current). `/quit`
 * (ending the session this view is leaving, never the one it moves to) and the
 * read-only commands stay allowed. `/close` is gone (docs/eval/session-verbs.md
 * D3) and answers a notice wherever it is typed, so it needs no guard.
 */
const SWITCH_GUARDED = new Set([
  "/clear",
  "/retry",
  "/compact",
  "/rename",
  // Its panel would take the detaching session as current (Review R2-1).
  "/sessions",
]);

/**
 * What the view refuses while a switch is in flight: a prompt (a skill
 * activation too) or a guarded command → its notice; else null (allowed).
 */
export function switchingRefusal(
  switching: boolean,
  input: { readonly kind: "prompt" } | { readonly kind: "command"; readonly name: string },
): Notice | null {
  if (!switching) {
    return null;
  }
  if (input.kind === "prompt") {
    return SWITCHING_PROMPT_NOTICE;
  }
  return SWITCH_GUARDED.has(input.name) ? SWITCHING_NOTICE : null;
}

/** One row's text (no cursor marker): title · age · id · markers, `age · id · marks` always kept. */
export function sessionsRowText(
  entry: SessionsEntry,
  currentId: string | null,
  now: number,
  opts: { readonly short?: string; readonly width?: number } = {},
): string {
  const current = entry.id === currentId;
  // On the current row this TUI is one of the attached clients: count the others.
  const others = current ? Math.max(0, entry.attached - 1) : entry.attached;
  const marks = [
    pickerAge(entry.updatedAt, now),
    // 6 characters, lengthened when another row of this listing shares them.
    opts.short ?? shortSessionId(oneLine(entry.id)),
    ...(current ? ["current"] : []),
    ...(entry.running ? ["running"] : []),
    ...(others > 0 ? [`on ${others} ${others === 1 ? "device" : "devices"}`] : []),
    ...(entry.archived ? ["archived"] : []),
  ];
  const tail = `  ${marks.join(" · ")}`;
  // A long title gives way to `age · id · marks` (never fewer than 8 columns of it).
  const room =
    opts.width === undefined ? Number.POSITIVE_INFINITY : Math.max(8, opts.width - tail.length);
  const title = `${entry.pinned === true ? `${PIN_MARK} ` : ""}${oneLine(entry.title)}`;
  return `${fit(title, room)}${tail}`;
}

/** The panel at `width` columns with at most `maxBody` body rows, windowed on the cursor. */
export function sessionsView(
  data: SessionsView | null,
  state: SessionsState,
  currentId: string | null,
  now: number,
  width: number,
  maxBody: number,
): PanelView {
  if (!data) {
    return noteView("Sessions · loading…", "Asking the daemon…", width);
  }
  const order = sessionRows(data);
  if (order.length === 0) {
    return noteView("Sessions", "No sessions on this daemon.", width);
  }
  const count = order.length;
  const cursor = clamp(state.cursor, count);
  const win = paletteWindow(count, cursor, Math.max(1, maxBody - (data.more ? 1 : 0)));
  // Over the WHOLE view, not the window: two sessions sharing a 6-character
  // prefix must not be shown alike because one is off-screen (D8).
  const shorts = shortSessionIds(order.map((entry) => oneLine(entry.id)));
  const rows = order.slice(win.start, win.end).map((entry, i) => {
    const selected = win.start + i === cursor;
    const short = shorts.get(oneLine(entry.id));
    const text = `${selected ? `${glyphs().pointer} ` : "  "}${sessionsRowText(
      entry,
      currentId,
      now,
      {
        ...(short !== undefined ? { short } : {}),
        width: Math.max(1, width - 2),
      },
    )}`;
    return { text: fit(text, width), kind: "head" as const, selected };
  });
  const footer = data.more
    ? [
        {
          text: fit(`  … more on the daemon (the newest ${data.sessions.length} shown)`, width),
          kind: "note" as const,
          selected: false,
        },
      ]
    : [];
  const armed = order.find((s) => s.id === state.armed);
  const hint = armed
    ? deleteConfirmHint(armed)
    : win.end - win.start < count
      ? `${HINT} · ${win.start + 1}–${win.end} of ${count}`
      : HINT;
  return {
    title: `Sessions (${count}${data.more ? "+" : ""})`,
    rows: [...rows, ...footer],
    hint,
    start: win.start,
  };
}

/**
 * The confirmation an armed `x` shows (owner R3, 2026-10-26): deleting a
 * session whose turn runs — the daemon's `session/list` `running`, never text —
 * stops that turn, so it says so; any other session gets the plain one. The
 * armed row is never the current session (`sessionsDelete` refuses it), so its
 * `attached` count is other devices only.
 */
export function deleteConfirmHint(entry: SessionsEntry): string {
  const title = oneLine(entry.title);
  if (!entry.running) {
    return `press x again to delete ${title} · any other key cancels`;
  }
  // A turn left running after a quit has no device attached (owner R2-5).
  const where = entry.attached > 0 ? "on another device" : "(no device attached)";
  return `press x again to delete ${title} — its running turn ${where} will stop · any other key cancels`;
}

/** ↑↓ move · Enter switch · x delete · Esc or q close. */
export function sessionsKey(input: string, key: PanelKeyState): SessionsKeyAction {
  if (key.escape || input === "q") {
    return "close";
  }
  if (key.upArrow) {
    return "up";
  }
  if (key.downArrow) {
    return "down";
  }
  if (key.return) {
    return "choose";
  }
  if (input === "x") {
    return "delete";
  }
  return "none";
}

/** The state after a move (wrapping, like the tree panels); any move disarms a delete. */
export function sessionsMove(
  state: SessionsState,
  action: "up" | "down",
  count: number,
): SessionsState {
  if (count <= 0) {
    return { cursor: 0, armed: null };
  }
  const cursor = clamp(state.cursor, count);
  const next = action === "up" ? (cursor - 1 + count) % count : (cursor + 1) % count;
  return { cursor: next, armed: null };
}

/** The entry under the cursor, if any. */
export function sessionsAt(
  data: SessionsView | null,
  state: SessionsState,
): SessionsEntry | undefined {
  const order = sessionRows(data);
  return order.length > 0 ? order[clamp(state.cursor, order.length)] : undefined;
}

/**
 * Enter on `entry`: the current one → stay (close the panel); while a turn of
 * ANY device runs, or my compaction, in the view (`busy`) → refused (v1: no
 * mid-turn switch, owner Q2); else switch, reopening it iff it was listed
 * archived (a person's explicit choice).
 */
export function sessionsChoose(
  entry: SessionsEntry,
  currentId: string | null,
  busy: boolean,
  switching = false,
): SessionsChoice {
  // A switch in flight (Review R1): its old session is already detaching —
  // nothing else may switch until it settles.
  if (switching) {
    return { kind: "refused", text: SWITCHING_NOTICE };
  }
  if (entry.id === currentId) {
    return { kind: "stay" };
  }
  if (busy) {
    return { kind: "refused", text: SWITCH_BUSY_NOTICE };
  }
  return { kind: "switch", id: entry.id, reopen: entry.archived };
}

/** The id a `/sessions <id>` line names (`""`: none — the panel opens, as before). */
export function sessionsArg(raw: string): string {
  return raw
    .trim()
    .replace(/^\/sessions\b/, "")
    .trim();
}

/** What a `/sessions <ref>` names: one entry, or the notice to show instead. */
export type SessionsByRef =
  | { readonly kind: "one"; readonly entry: SessionsEntry }
  | { readonly kind: "notice"; readonly text: Notice };

/**
 * `/sessions <ref>` over EVERY listed session (docs/feat/session-short-id.md
 * D7): an exact id or a unique prefix of 4+ characters names one entry; the
 * rest is a notice (ambiguous with the candidates, none, too short). The
 * caller then applies `sessionsChoose`, so the refusals are Enter's.
 */
export function sessionsByRef(view: SessionsView, ref: string): SessionsByRef {
  const match = matchSessionRef(ref, [...(view.pinned ?? []), ...view.sessions]);
  const shown = oneLine(ref);
  switch (match.kind) {
    case "one":
      return { kind: "one", entry: match.item };
    case "many":
      return {
        kind: "notice",
        text: info(
          ambiguousSessionText(
            shown,
            match.items.map((e) => ({
              id: oneLine(e.id),
              name: oneLine(e.title),
              folder: oneLine(e.cwd ?? ""),
            })),
          ),
        ),
      };
    case "short":
      return {
        kind: "notice",
        text: info(`Give at least ${MIN_SESSION_REF} characters of the session id.`),
      };
    case "none":
      return { kind: "notice", text: info(`No session matches "${shown}" on this daemon.`) };
  }
}

/** `x` on `entry`: the first press arms, a second on the same row deletes; never the current session. */
export function sessionsDelete(
  state: SessionsState,
  entry: SessionsEntry,
  currentId: string | null,
): SessionsDelete {
  if (entry.id === currentId) {
    return {
      kind: "refused",
      text: info("This is the session you are in — /close it first."),
      state: { ...state, armed: null },
    };
  }
  if (state.armed === entry.id) {
    return { kind: "delete", id: entry.id, state: { ...state, armed: null } };
  }
  return { kind: "arm", state: { ...state, armed: entry.id } };
}

/** The codes these notices act on: a copy of `@tentacle/protocol`'s (the TUI does not depend on it). */
const Code = { MethodNotFound: -32601, SessionArchived: -32014 } as const;

/** Why `/sessions` could not list (decided by CODE, never text). */
export function sessionsListError(error: unknown): Notice {
  if (errorCode(error) === Code.MethodNotFound) {
    return info("This daemon is too old to list sessions.");
  }
  return warning(
    `Couldn't list sessions: ${oneLine(error instanceof Error ? error.message : String(error))}`,
  );
}

/** A `/sessions` delete that failed. */
export function deleteFailedNotice(error: unknown): Notice {
  return warning(
    `Couldn't delete the session: ${oneLine(error instanceof Error ? error.message : String(error))}`,
  );
}

/** A switch the daemon cannot do (its detach failed: an older daemon answers `MethodNotFound`). */
export function switchRefusedNotice(id: string): Notice {
  // D5: a command a person copies carries the FULL id (a command never carries
  // a prefix). `/detach` (docs/feat/tui-detach.md) is the command that LEAVES
  // the session running, and `tentacle attach <id>` (docs/feat/session-verbs.md
  // D1: one verb for "get into a live session") comes back to it — `/quit`
  // would END it, which is the opposite of what this hint is for.
  return info(
    `This daemon can't switch sessions on one connection — /detach here, then tentacle attach ${oneLine(id)}.`,
  );
}

/** Why the session the view switched to could not be opened (a fresh one takes its place). */
export function openFailedNotice(error: unknown): Notice {
  if (errorCode(error) === Code.SessionArchived) {
    return warning("could not open the session: it was ended meanwhile — /sessions to reopen it");
  }
  return warning(
    `could not open the session: ${oneLine(error instanceof Error ? error.message : String(error))}`,
  );
}

/** QN2: my queued rows that stay on the daemon when this view leaves a session (0 → no notice). */
export function stayingNotice(count: number): Notice | null {
  if (count <= 0) {
    return null;
  }
  return info(`${count} queued ${count === 1 ? "message stays" : "messages stay"} on the daemon`);
}

function errorCode(error: unknown): number | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" ? code : undefined;
}

/**
 * A delete's list refresh lands (Review R3-1): it may update ONLY the very
 * panel the delete was made in — still open (the same panel generation) and
 * still `/sessions`, with no switch in flight. A panel closed meanwhile (Esc,
 * a switch, another panel) is never re-opened.
 */
export function sessionsRefreshApplies(input: {
  readonly startedGen: number;
  readonly gen: number;
  readonly open: boolean;
  readonly switching: boolean;
}): boolean {
  return input.open && input.gen === input.startedGen && !input.switching;
}

/** The panel's state over a refreshed list: the cursor kept in range, any armed delete dropped. */
export function refreshedSessions(state: SessionsState, view: SessionsView): SessionsState {
  return { cursor: clamp(state.cursor, sessionRows(view).length), armed: null };
}

const clamp = (cursor: number, count: number): number =>
  Math.min(Math.max(0, cursor), Math.max(0, count - 1));
