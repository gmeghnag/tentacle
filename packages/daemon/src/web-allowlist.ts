/**
 * What a `web` connection may call (docs/feat/web-grant-core.md §4, eval D1):
 * a browser admitted by a phone-issued grant is the LEAST trusted client, so
 * the gate is daemon-side (the pairing pattern, `Connection.onRequest`), pure
 * and synchronous — no await, no lock (AGENTS §7 "don't serialize the peer").
 *
 * An ALLOWLIST, not a denylist: a method added later is denied to a browser
 * until someone decides otherwise here. The attachments slice adds `blob/*` to
 * `WEB_CHAT_METHODS` and nothing else.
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

/** Read scope: follow the granted session, nothing that changes it. */
export const WEB_READ_METHODS: ReadonlySet<string> = new Set([
  Method.Open,
  Method.Detach,
  Method.Snapshot,
  Method.Log,
  Method.Watch,
  Method.WatchNext,
  Method.Unwatch,
]);

/** Chat scope: read + send messages. Never answers an ask (phone only, eval D1). */
export const WEB_CHAT_METHODS: ReadonlySet<string> = new Set([
  ...WEB_READ_METHODS,
  Method.Prompt,
  Method.Enqueue,
  Method.Unqueue,
  Method.SendNow,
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

/** The one notification a `web` connection may send: `session/cancel` of its session, chat scope. */
export function webNotificationAllowed(
  principal: WebPrincipal,
  method: string,
  params: unknown,
): boolean {
  if (method !== Notification.Cancel || principal.scope !== "chat") {
    return false;
  }
  const p =
    typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
  return p.sessionId === principal.sessionId;
}
