import { appStateOf } from "@tentacle/client";
import { type Notice, info, warning } from "@tentacle/core";
/**
 * The TUI's view of the session's published apps
 * (docs/feat/session-apps-publish.md D10): the `/apps` panel's rows and keys,
 * the status line's words and the quit warning. Pure: the rows are already
 * bounded and sanitized by the client.
 *
 * Meaning is never carried by colour alone: every state is a WORD.
 */
import type { AppRow } from "@tentacle/protocol";
import { paletteWindow } from "./commands.ts";
import type { PanelKeyState, PanelView, PanelViewRow } from "./tree-panel.ts";

export { appStateOf };

/** How many apps are public right now (a renewing one still is). */
export function liveAppCount(rows: readonly AppRow[] | undefined): number {
  return (rows ?? []).filter((row) => {
    const state = appStateOf(row.state);
    return state === "up" || state === "renewing";
  }).length;
}

/**
 * The status line's words: `2 apps`, `app down`, `1 app offline` (offline on
 * purpose, apart from a broken one); null with no app.
 */
export function appsStatusLabel(rows: readonly AppRow[] | undefined): string | null {
  if (rows === undefined || rows.length === 0) return null;
  const offline = rows.filter((row) => appStateOf(row.state) === "offline").length;
  const down = rows.length - liveAppCount(rows) - offline;
  const words = [
    ...(down > 0 ? [down === 1 ? "app down" : `${down} apps down`] : []),
    ...(offline > 0 ? [offline === 1 ? "1 app offline" : `${offline} apps offline`] : []),
  ];
  if (words.length > 0) return words.join(" · ");
  return rows.length === 1 ? "1 app" : `${rows.length} apps`;
}

/** What a quit that ENDS the session takes with it, or null. */
export function appsQuitText(live: number): string | null {
  if (live <= 0) return null;
  return `quitting takes ${live} live ${live === 1 ? "app" : "apps"} offline`;
}

/** What `/apps` asks before it publishes or removes an offline app. */
export interface AppsConfirm {
  readonly app: string;
  readonly action: "republish" | "remove";
}

export function appConfirmText(row: AppRow, action: AppsConfirm["action"]): string {
  return action === "republish"
    ? `Republish "${row.title}" at ${row.url}?`
    : `Remove "${row.title}"? Its address stops working for good.`;
}

/** What a key on a row does: ask first, send at once, or say why not. */
export type AppsPress =
  | { readonly kind: "ask"; readonly confirm: AppsConfirm }
  | { readonly kind: "unpublish"; readonly app: string }
  | { readonly kind: "unsync"; readonly app: string }
  | { readonly kind: "notice"; readonly text: Notice };

/**
 * An offline app takes Republish or Remove, each confirmed once; any other one
 * takes Stop, at once.
 */
export function appsPress(row: AppRow, action: "stop" | "republish" | "unsync"): AppsPress {
  const offline = appStateOf(row.state) === "offline";
  if (action === "unsync") {
    return row.sync
      ? { kind: "unsync", app: row.app }
      : { kind: "notice", text: info("This app is not kept updated.") };
  }
  if (action === "republish") {
    return offline
      ? { kind: "ask", confirm: { app: row.app, action: "republish" } }
      : { kind: "notice", text: info("Only an offline app can be republished.") };
  }
  return offline
    ? { kind: "ask", confirm: { app: row.app, action: "remove" } }
    : { kind: "unpublish", app: row.app };
}

/** What the user is told after a republish. */
export function appRepublishNotice(
  app: string,
  result: { readonly ok: boolean; readonly reason?: string; readonly row?: AppRow },
): Notice {
  if (!result.ok)
    return warning(`${app} was not republished: ${result.reason ?? "the daemon refused"}`);
  return info(`Republished ${result.row?.url ?? app}.`);
}

/** What the user is told after «stop syncing». */
export function appSyncNotice(
  app: string,
  result: { readonly ok: boolean; readonly reason?: string },
): Notice {
  return result.ok
    ? info(`${app} is no longer kept updated.`)
    : warning(`${app} is still kept updated: ${result.reason ?? "the daemon refused"}`);
}

/** What the user is told after a stop. */
export function appStopNotice(
  app: string,
  result: { readonly ok: boolean; readonly reason?: string },
): Notice {
  if (!result.ok)
    return warning(`${app} was not stopped: ${result.reason ?? "the daemon refused"}`);
  return result.reason ? info(`Stopped ${app} (${result.reason}).`) : info(`Stopped ${app}.`);
}

const fit = (text: string, width: number): string =>
  text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text;

const note = (text: string, width: number): PanelView => ({
  title: "Apps",
  rows: [{ text: fit(`  ${text}`, width), kind: "note", selected: false }],
  hint: "esc close",
  start: 0,
});

export const clampCursor = (cursor: number, count: number): number =>
  count <= 0 ? 0 : Math.min(Math.max(0, cursor), count - 1);

/** The `/apps` panel: two rows per app — title and state, then URL and reason. */
export function appsView(
  rows: readonly AppRow[] | undefined,
  cursor: number,
  width: number,
  maxBody: number,
  confirm?: AppsConfirm,
): PanelView {
  if (rows === undefined) return note("not reported by this session yet", width);
  if (rows.length === 0) return note("No published apps in this session.", width);
  const at = clampCursor(cursor, rows.length);
  const window = paletteWindow(rows.length, at, Math.max(1, Math.floor(maxBody / 2)));
  const out: PanelViewRow[] = [];
  for (let i = window.start; i < window.end; i += 1) {
    const row = rows[i];
    if (row === undefined) continue;
    const selected = i === at;
    const state = appStateOf(row.state);
    out.push({
      text: fit(
        `${selected ? "▸" : " "} ${state}${row.sync ? " · synced" : ""} · ${row.title}`,
        width,
      ),
      kind: "head",
      selected,
    });
    out.push({
      text: fit(`    ${row.url}${row.reason ? ` — ${row.reason}` : ""}`, width),
      kind: "child",
      selected: false,
    });
  }
  const more =
    window.end - window.start < rows.length
      ? ` · ${window.start + 1}–${window.end} of ${rows.length}`
      : "";
  // A question about a row that left is no question.
  const asked = confirm && rows.find((row) => row.app === confirm.app);
  if (confirm && asked) {
    out.push({
      text: fit(`  ${appConfirmText(asked, confirm.action)}`, width),
      kind: "note",
      selected: false,
    });
  }
  const under = rows[at];
  const keys = [
    under !== undefined && appStateOf(under.state) === "offline"
      ? "r republish · s remove"
      : "s stop",
    ...(under?.sync ? ["u stop syncing"] : []),
  ].join(" · ");
  return {
    title: `Apps (${rows.length})`,
    rows: out,
    hint: asked ? "y yes · any other key cancels" : `↑↓ select · ${keys} · esc close${more}`,
    start: window.start,
  };
}

export type AppsKeyAction =
  | "up"
  | "down"
  | "stop"
  | "republish"
  | "unsync"
  | "yes"
  | "cancel"
  | "close"
  | "none";

/** `asked`: a confirmation is on screen, and only `y` says yes. */
export function appsKey(input: string, key: PanelKeyState, asked = false): AppsKeyAction {
  if (asked) return input === "y" ? "yes" : "cancel";
  if (key.escape === true || input === "q") return "close";
  if (key.upArrow === true) return "up";
  if (key.downArrow === true) return "down";
  if (input === "r") return "republish";
  if (input === "u") return "unsync";
  return input === "s" ? "stop" : "none";
}

/** The cursor after a move, wrapping. */
export function appsMove(cursor: number, action: "up" | "down", count: number): number {
  if (count <= 0) return 0;
  const at = clampCursor(cursor, count);
  return action === "up" ? (at - 1 + count) % count : (at + 1) % count;
}
