/**
 * What a `web` connection may call (docs/feat/web-grant-core.md §4, eval D1):
 * a browser admitted by a phone-issued grant is the LEAST trusted client, so
 * the gate is daemon-side (the pairing pattern, `Connection.onRequest`), pure
 * and synchronous — no await, no lock (AGENTS §7 "don't serialize the peer").
 *
 * An ALLOWLIST, not a denylist: a method added later is denied to a browser
 * until someone decides otherwise here. Uploads (docs/feat/web-attachments.md
 * OD1): `blob/open` on the granted session, chat scope, plus its `blob/close`
 * notification — nothing else; the bytes then reach only that session's store.
 * Artifacts (docs/fix/web-artifact-read.md, owner 2026-12-10): `artifact/read`
 * of the granted session, both scopes — never `artifact/list`, never a write.
 */
import { Method, Notification } from "@tentacle/protocol";
import { DomainErrorCode, RpcError } from "@tentacle/transport";
import type { WebGrantScope } from "./web-grants.ts";

/** A browser admitted by a live web grant: one session, one scope. Fixed at the handshake. */
export interface WebPrincipal {
  readonly kind: "web";
  readonly grantId: string;
  readonly sessionId: string;
  readonly scope: WebGrantScope;
}

/**
 * Read scope: follow the granted session, nothing that changes it.
 * `artifact/read` (owner 2026-12-10) reads the artifacts of the granted session
 * only: its `sessionId` is pinned by the generic check in `assertWebAllowed`, and
 * the bytes come only from that session's own store (an unlisted sha256 is
 * refused there), on a connection that still holds the session.
 */
export const WEB_READ_METHODS: ReadonlySet<string> = new Set([
  Method.Open,
  Method.Detach,
  Method.Snapshot,
  Method.Log,
  Method.Watch,
  Method.WatchNext,
  Method.Unwatch,
  Method.ArtifactRead,
]);

/**
 * Chat scope: read + send messages, with attachments (`blob/open` names the
 * session it uploads into, checked below). Never answers an ask (phone only,
 * eval D1).
 */
export const WEB_CHAT_METHODS: ReadonlySet<string> = new Set([
  ...WEB_READ_METHODS,
  Method.Prompt,
  Method.Enqueue,
  Method.Unqueue,
  Method.SendNow,
  Method.BlobOpen,
]);

/**
 * Methods keyed by a CONNECTION-scoped watch id, not a session id: the id is in
 * this connection's own map (`Connection.watches`), reachable only through a
 * `session/watch` this gate already checked.
 */
const WATCH_ID_METHODS: ReadonlySet<string> = new Set([Method.WatchNext, Method.Unwatch]);

function deny(method: string, why?: string): never {
  throw new RpcError(
    DomainErrorCode.Unauthorized,
    `a web connection may not call ${method}${why === undefined ? "" : ` (${why})`}`,
  );
}

/**
 * Throw `Unauthorized` unless `principal` may call `method` with `params`.
 * Every allowed session method must name the granted session; `session/open`
 * may only attach to it — never create, seed, reopen or adopt.
 */
export function assertWebAllowed(principal: WebPrincipal, method: string, params: unknown): void {
  const allowed = principal.scope === "chat" ? WEB_CHAT_METHODS : WEB_READ_METHODS;
  if (!allowed.has(method)) {
    deny(method);
  }
  if (WATCH_ID_METHODS.has(method)) {
    return;
  }
  const p = (typeof params === "object" && params !== null ? params : {}) as Record<
    string,
    unknown
  >;
  if (p.sessionId !== principal.sessionId) {
    deny(method, "not the granted session");
  }
  if (method === Method.Open) {
    // A browser attaches to the LIVE granted session only: creating or seeding
    // it would put browser-supplied history into a session the trusted daemon
    // persists; reopen/adopt are a person's decisions on the computer.
    for (const flag of ["reopen", "adopt", "create", "messages"] as const) {
      if (p[flag] !== undefined && p[flag] !== false) {
        deny(method, flag);
      }
    }
  }
}

/**
 * The notifications a `web` connection may send, chat scope only:
 * `session/cancel` of its session, and `blob/close` — keyed by a
 * CONNECTION-scoped stream id (this connection's own `BlobIntake`, reachable
 * only through a `blob/open` the gate checked) and idempotent on an unknown id.
 */
export function webNotificationAllowed(
  principal: WebPrincipal,
  method: string,
  params: unknown,
): boolean {
  if (principal.scope !== "chat") {
    return false;
  }
  if (method === Notification.BlobClose) {
    return true;
  }
  if (method !== Notification.Cancel) {
    return false;
  }
  const p =
    typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
  return p.sessionId === principal.sessionId;
}
