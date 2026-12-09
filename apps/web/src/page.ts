/**
 * The page machine (docs/feat/web-app-chat.md §1, §9), pure:
 *
 *   detecting → unsupported{reason}
 *             → linking{S4's WebLinkState} → connecting → session → ended{why}
 *
 * Linking is S4's `webLinkStart`/`webLinkStep` verbatim; this module only lifts
 * its `linked` into `connecting` (with ONE dial over the dialable relays, or
 * `ended{relay-unreachable}` when there is none). `ended` is final: no retry
 * loop (eval D5) — only the person's "Start again", which re-enters linking
 * with fresh keys (memory-only, eval D2).
 */
import { ChannelError } from "@tentacle/client";
import {
  type WebLinkCode,
  type WebLinkEffect,
  type WebLinkEvent,
  type WebLinkGranted,
  type WebLinkState,
  webLinkStart,
  webLinkStep,
} from "@tentacle/client/web-link";
import { DomainErrorCode } from "@tentacle/protocol";
import type { WasmPqRefusal } from "@tentacle/transport/pq-wasm";
import type { WebPqRefusal } from "@tentacle/transport/pq-webcrypto";
import { dialableRelays } from "./relays.ts";

export type EndedWhy =
  /** The handshake was denied (the grant expired or the phone revoked it), or the local clock passed `expiresAt`. */
  | "expired-or-revoked"
  /** The session is not on the computer any more (unknown, archived, refused). */
  | "session-gone"
  /** No relay address this page may dial (official relay only). */
  | "relay-unreachable"
  /** `initialize` refused the page's protocol version. */
  | "version-mismatch"
  /** The link stopped for another reason. */
  | "disconnected"
  /** The person pressed «Disconnect this browser»: the keys are dropped from memory. */
  | "left";

interface Linked {
  readonly granted: WebLinkGranted;
  readonly code: WebLinkCode;
  /** The addresses the dial may use (`dialableRelays`). */
  readonly relays: readonly string[];
}

/** Why neither PQ path works: the native WebCrypto refusal, then the WebAssembly one. */
export interface PqRefusals {
  readonly native: WebPqRefusal;
  readonly wasm: WasmPqRefusal;
}

export type PageState =
  | { readonly kind: "detecting" }
  | { readonly kind: "unsupported"; readonly reason: PqRefusals }
  | { readonly kind: "linking"; readonly link: WebLinkState }
  | ({ readonly kind: "connecting" } & Linked)
  | ({ readonly kind: "session" } & Linked)
  | { readonly kind: "ended"; readonly why: EndedWhy };

export type PageEvent =
  /** The PQ trial ran (native, then WebAssembly): `refusal` when both failed. */
  | { readonly kind: "detected"; readonly refusal?: PqRefusals }
  | { readonly kind: "link"; readonly event: WebLinkEvent }
  | { readonly kind: "tick"; readonly now: number }
  /** The session opened (attach succeeded). */
  | { readonly kind: "attached" }
  /** The dial, the attach or the link ended for good. */
  | { readonly kind: "ended"; readonly why: EndedWhy }
  /** «Disconnect this browser»: a LOCAL close (no daemon revoke — that stays on the phone/TUI). */
  | { readonly kind: "disconnect" }
  | { readonly kind: "start-again" };

export type PageEffect =
  | { readonly kind: "detect" }
  | WebLinkEffect
  | ({ readonly kind: "dial" } & Linked)
  | { readonly kind: "close-session" };

export interface PageStep {
  readonly state: PageState;
  readonly effects: readonly PageEffect[];
}

const stay = (state: PageState): PageStep => ({ state, effects: [] });

export function pageStart(): PageStep {
  return { state: { kind: "detecting" }, effects: [{ kind: "detect" }] };
}

function relink(): PageStep {
  const start = webLinkStart();
  return { state: { kind: "linking", link: start.state }, effects: start.effects };
}

export function pageStep(state: PageState, event: PageEvent): PageStep {
  switch (state.kind) {
    case "detecting":
      if (event.kind !== "detected") return stay(state);
      return event.refusal !== undefined
        ? stay({ kind: "unsupported", reason: event.refusal })
        : relink();
    case "unsupported":
      return stay(state);
    case "linking":
      return stepLinking(state, event);
    case "connecting":
    case "session":
      return stepLive(state, event);
    case "ended":
      return event.kind === "start-again" ? relink() : stay(state);
  }
}

function stepLinking(state: Extract<PageState, { kind: "linking" }>, event: PageEvent): PageStep {
  if (event.kind === "start-again") {
    return state.link.kind === "expired" || state.link.kind === "refused" ? relink() : stay(state);
  }
  const linkEvent: WebLinkEvent | null =
    event.kind === "link"
      ? event.event
      : event.kind === "tick"
        ? { kind: "tick", now: event.now }
        : null;
  if (linkEvent === null) {
    return stay(state);
  }
  const step = webLinkStep(state.link, linkEvent);
  if (step.state.kind !== "linked") {
    return { state: { kind: "linking", link: step.state }, effects: step.effects };
  }
  const { granted, code } = step.state;
  const relays = dialableRelays(granted.relays);
  if (relays.length === 0) {
    return { state: { kind: "ended", why: "relay-unreachable" }, effects: step.effects };
  }
  return {
    state: { kind: "connecting", granted, code, relays },
    effects: [...step.effects, { kind: "dial", granted, code, relays }],
  };
}

function stepLive(
  state: Extract<PageState, { kind: "connecting" | "session" }>,
  event: PageEvent,
): PageStep {
  const end = (why: EndedWhy): PageStep => ({
    state: { kind: "ended", why },
    effects: [{ kind: "close-session" }],
  });
  switch (event.kind) {
    case "attached":
      return state.kind === "connecting" ? stay({ ...state, kind: "session" }) : stay(state);
    case "tick":
      // Presentation only: the daemon's expiry is the authority (a skewed clock only moves the screen).
      return event.now >= state.granted.expiresAt ? end("expired-or-revoked") : stay(state);
    case "ended":
      return end(event.why);
    case "disconnect":
      return end("left");
    default:
      return stay(state);
  }
}

const SESSION_GONE_CODES: ReadonlySet<number> = new Set([
  DomainErrorCode.UnknownSession,
  DomainErrorCode.SessionArchived,
  DomainErrorCode.Unauthorized,
]);

/**
 * Why the link ended, from the error the dial/attach threw or the client's
 * `stopped` reason (its `terminalReason` wording, `client/link-machine.ts`).
 * The error wins when it is one the page can name.
 */
export function endedWhy(error: unknown, reason?: string): EndedWhy {
  if (error instanceof ChannelError) {
    if (error.kind === "unauthorized") return "expired-or-revoked";
    if (error.kind === "gone") return "session-gone";
  }
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (typeof code === "number") {
    if (code === DomainErrorCode.VersionMismatch) return "version-mismatch";
    if (SESSION_GONE_CODES.has(code)) return "session-gone";
  }
  // The client's own wording (`RemoteClient.failSession`) for a re-attach the
  // daemon refused after a drop — e.g. its recreate (`create`/`messages`) is
  // not on the web allowlist: the session is in its terminal `failed` phase.
  if (error instanceof Error && /^session .+: recovery failed: /.test(error.message)) {
    return "session-gone";
  }
  if (reason !== undefined) {
    if (reason.startsWith("the daemon rejected the credentials")) return "expired-or-revoked";
    if (reason.startsWith("incompatible daemon")) return "version-mismatch";
    if (reason.startsWith("the connection target is gone")) return "session-gone";
  }
  return "disconnected";
}
