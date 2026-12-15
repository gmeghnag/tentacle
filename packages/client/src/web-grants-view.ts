/**
 * What the laptop says about browser grants (docs/feat/devices-web-grants.md):
 * the words of `tentacle devices` and `/devices`, decided once. Pure, React-free
 * and Node-free (this package is in the phone bundle).
 */
import { DomainErrorCode, JsonRpcErrorCode, type WebGrantInfo } from "@tentacle/protocol";

export interface WebGrantRow {
  readonly grantId: string;
  readonly id8: string;
  readonly label: string;
  readonly origin: string;
  readonly scope: string;
  /** The session's title, else the first 8 characters of its id. */
  readonly session: string;
  /** `in 3h 12m` / `in 45s` / `expired`. */
  readonly expires: string;
  readonly connected: boolean;
  /** The live flag of docs/feat/web-grant-auto-accept.md (absent = false). */
  readonly autoAccept: boolean;
}

/** What a listing came back with; `refused` carries the one line to show. */
export type WebGrantsAnswer =
  | { readonly kind: "ok"; readonly rows: readonly WebGrantRow[] }
  | { readonly kind: "none" }
  | { readonly kind: "refused"; readonly text: string };

export const WEB_GRANTS_NO_DAEMON =
  "no tentacle daemon runs for this folder — no browser is connected";
export const WEB_GRANTS_EMPTY = "no browser is connected to this project";
export const DEVICES_USAGE = "usage: /devices | /devices disconnect <grant-id-prefix>";

/** The fewest characters of a grant id that name a browser (D3). */
export const GRANT_PREFIX_MIN = 4;

/** One terminal line: a title is the only field the schema lets carry controls. */
function oneLine(text: string): string {
  return text.replace(/\p{Cc}+/gu, " ").trim();
}

export function expiresIn(now: number, at: number): string {
  const ms = at - now;
  if (ms <= 0) return "expired";
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `in ${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `in ${minutes}m`;
  return `in ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Soonest to expire first. */
export function webGrantRows(grants: readonly WebGrantInfo[], now: number): WebGrantRow[] {
  return [...grants]
    .sort((a, b) => a.expiresAt - b.expiresAt)
    .map((grant) => ({
      grantId: grant.grantId,
      id8: grant.grantId.slice(0, 8),
      label: grant.label,
      origin: grant.origin,
      scope: grant.scope,
      session: oneLine(grant.sessionTitle ?? "") || grant.sessionId.slice(0, 8),
      expires: expiresIn(now, grant.expiresAt),
      connected: grant.connected,
      autoAccept: grant.autoAccept === true,
    }));
}

export function webGrantLine(row: WebGrantRow): string {
  const expires = row.expires === "expired" ? row.expires : `expires ${row.expires}`;
  const parts = [row.label, row.origin, row.scope, row.session, expires];
  // Display only (the laptop can revoke, not switch): the word, never a hue.
  if (row.autoAccept) parts.push("auto-accept");
  if (row.connected) parts.push("connected");
  return `${row.id8}  ${parts.join(" · ")}`;
}

/** The lines a listing prints, whatever it came back with. */
export function webGrantsLines(answer: WebGrantsAnswer): string[] {
  if (answer.kind === "none") return [WEB_GRANTS_NO_DAEMON];
  if (answer.kind === "refused") return [answer.text];
  return answer.rows.length === 0 ? [WEB_GRANTS_EMPTY] : answer.rows.map(webGrantLine);
}

export type ResolvedGrant =
  | { readonly kind: "one"; readonly grant: WebGrantInfo }
  | { readonly kind: "none" }
  | { readonly kind: "many"; readonly ids: readonly string[] }
  /** Fewer than 4 characters, or not hex: nothing is looked up. */
  | { readonly kind: "short" };

/** A typed grant-id prefix, resolved to exactly one grant or to a refusal (D3). */
export function resolveGrant(grants: readonly WebGrantInfo[], word: string): ResolvedGrant {
  const wanted = word.toLowerCase();
  if (wanted.length < GRANT_PREFIX_MIN || !/^[0-9a-f]+$/.test(wanted)) {
    return { kind: "short" };
  }
  const matches = grants.filter((grant) => grant.grantId.startsWith(wanted));
  const [first] = matches;
  if (first === undefined) return { kind: "none" };
  return matches.length === 1
    ? { kind: "one", grant: first }
    : { kind: "many", ids: matches.map((grant) => grant.grantId) };
}

/**
 * A failed `device/web_*` call, as one line. `Unauthorized` has two causes on
 * the plain route, and the code cannot tell them apart: a daemon older than the
 * admin capability, or one serving without its device route.
 */
export function webGrantErrorLine(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === DomainErrorCode.Unauthorized) {
    return "the daemon refused: it is older than this tentacle, or its browser access is off — restart it: tentacle daemon stop && tentacle daemon";
  }
  if (code === JsonRpcErrorCode.MethodNotFound) {
    return "browser access is off on this daemon";
  }
  const message = error instanceof Error ? error.message : String(error);
  return `the daemon could not be read: ${oneLine(message)}`;
}

export function revokeOutcomeLine(row: WebGrantRow, revoked: boolean): string {
  return revoked ? `disconnected ${row.label} (${row.id8})` : `${row.id8} was already gone`;
}

export type DevicesArgs =
  | { readonly kind: "list" }
  | { readonly kind: "disconnect"; readonly word: string }
  | { readonly kind: "usage" };

/** The whole `/devices …` line as typed. */
export function parseDevicesArgs(raw: string): DevicesArgs {
  const [, verb, word, ...rest] = raw.trim().split(/\s+/);
  if (verb === undefined) return { kind: "list" };
  return verb === "disconnect" && word !== undefined && rest.length === 0
    ? { kind: "disconnect", word }
    : { kind: "usage" };
}
