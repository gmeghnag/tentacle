/**
 * The connect-a-browser flow (docs/feat/web-grant-pairing.md §5): a pure
 * reducer `scanning → confirm → authenticating → granting → granted | failed`.
 *
 * The scanner intake accepts ONLY a browser card (`parseWebPayload`); a
 * pairing QR gets its own sentence. Device authentication comes before every
 * grant (decision 3): a failed or cancelled one returns to `confirm` and sends
 * nothing. Every daemon refusal and RPC error maps to a sentence; an unknown
 * reason to a generic one.
 */
import {
  type DeviceWebGrantParams,
  type DeviceWebGrantResult,
  JsonRpcErrorCode,
  WebGrantRefusal,
  type WebPayload,
  parseWebPayload,
} from "@tentacle/protocol";

export const PAIRING_QR_TEXT = "This is a pairing code — use Add computer.";
export const NOT_A_BROWSER_CODE_TEXT = "This isn't a tentacle browser code.";
export const DAMAGED_CODE_TEXT = "This browser code is damaged. Reload the page and scan again.";
export const OTHER_VERSION_TEXT = "This browser code is from another version of tentacle.";
export const AUTH_FAILED_TEXT = "Not connected: this phone couldn't confirm it's you.";
export const SESSION_ENDED_TEXT = "That session has ended. Pick another one.";
export const GENERIC_REFUSAL_TEXT = "The computer refused this browser.";
/** A `granted` the browser did not receive is revoked by the screen (decision 5: no orphan grant). */
export const UNDELIVERED_TEXT =
  "The browser didn't get the answer, so the access was withdrawn. Scan again.";
/** The revoke itself failed: the grant dies at its idle expiry (S2), and the person is told. */
export const REVOKE_FAILED_TEXT =
  "The browser didn't get the answer, and the access couldn't be withdrawn: it may still be listed until it expires.";
/**
 * docs/feat/web-grant-auto-accept.md decision 5: a grant asked WITH the flag and
 * echoed WITHOUT it was minted by an older daemon (its parse drops the field),
 * so the person is told instead of silently getting OFF.
 */
export const AUTO_ACCEPT_UNSUPPORTED_TEXT =
  "This computer's version doesn't support auto-accept. Every ask will come to this phone.";

export type WebGrantFlow =
  | { readonly name: "scanning"; readonly error?: string }
  | { readonly name: "confirm"; readonly payload: WebPayload; readonly notice?: string }
  | {
      readonly name: "authenticating" | "granting";
      readonly payload: WebPayload;
      readonly params: DeviceWebGrantParams;
      readonly computerName: string;
    }
  /** The computer granted; the outcome is on its way to the browser's mailbox. */
  | {
      readonly name: "delivering";
      readonly payload: WebPayload;
      readonly params: DeviceWebGrantParams;
      readonly computerName: string;
      readonly grantId: string;
      readonly expiresAt: number;
      /** The daemon stored no auto-accept, so it does not exist on that computer. */
      readonly notice?: string;
    }
  | {
      readonly name: "granted";
      readonly label: string;
      readonly computerName: string;
      readonly expiresAt: number;
    }
  | {
      readonly name: "failed";
      readonly message: string;
      readonly payload?: WebPayload;
      /** Set when the screen must revoke this fresh grant (the browser never got it). */
      readonly revoke?: string;
    };

export type WebGrantFlowEvent =
  | { readonly type: "scanned"; readonly text: string }
  | {
      readonly type: "connect";
      readonly params: DeviceWebGrantParams;
      readonly computerName: string;
    }
  | { readonly type: "auth"; readonly ok: boolean }
  | { readonly type: "result"; readonly result: DeviceWebGrantResult }
  | { readonly type: "error"; readonly error: unknown }
  /** The `granted` outcome's deposit: `delivered`, or anything else (`undelivered`). */
  | { readonly type: "outcome"; readonly delivered: boolean }
  /** The screen's revoke of an undelivered grant finished. */
  | { readonly type: "revoked"; readonly ok: boolean }
  | { readonly type: "rescan" };

export const INITIAL_WEB_GRANT_FLOW: WebGrantFlow = { name: "scanning" };

const REFUSAL_TEXT: Readonly<Record<string, (computer: string) => string>> = {
  [WebGrantRefusal.Ttl]: () => "That duration isn't allowed. Pick 24 hours or less.",
  [WebGrantRefusal.IssuerCap]: () =>
    "This phone already has 4 browsers connected. Disconnect one first.",
  [WebGrantRefusal.DuplicateKey]: () => "This browser is already connected.",
  [WebGrantRefusal.RegistryKey]: () => "This code belongs to a paired device, not a browser.",
  [WebGrantRefusal.SessionNotLive]: () => SESSION_ENDED_TEXT,
  [WebGrantRefusal.Unavailable]: (computer) => `${computer} can't connect browsers right now.`,
};

/** The sentence for a daemon refusal reason; an unknown one is generic. */
export function refusalText(reason: string, computerName: string): string {
  return REFUSAL_TEXT[reason]?.(computerName) ?? GENERIC_REFUSAL_TEXT;
}

/** The sentence for an RPC rejection: an older daemon, or a link that is down. */
export function errorText(error: unknown, computerName: string): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === JsonRpcErrorCode.MethodNotFound) {
    return `Update tentacle on ${computerName} to connect browsers.`;
  }
  return `${computerName} is offline.`;
}

function scanText(text: string): WebGrantFlow {
  const parsed = parseWebPayload(text);
  if (parsed.ok) return { name: "confirm", payload: parsed.payload };
  switch (parsed.reason) {
    case "pairing-qr":
      return { name: "scanning", error: PAIRING_QR_TEXT };
    case "prefix":
      return { name: "scanning", error: NOT_A_BROWSER_CODE_TEXT };
    case "version":
      return { name: "scanning", error: OTHER_VERSION_TEXT };
    default:
      return { name: "scanning", error: DAMAGED_CODE_TEXT };
  }
}

export function webGrantFlowReduce(state: WebGrantFlow, event: WebGrantFlowEvent): WebGrantFlow {
  switch (event.type) {
    case "scanned":
      return state.name === "scanning" ? scanText(event.text) : state;
    case "connect":
      return state.name === "confirm"
        ? {
            name: "authenticating",
            payload: state.payload,
            params: event.params,
            computerName: event.computerName,
          }
        : state;
    case "auth":
      if (state.name !== "authenticating") return state;
      return event.ok
        ? { ...state, name: "granting" }
        : { name: "confirm", payload: state.payload, notice: AUTH_FAILED_TEXT };
    case "result":
      if (state.name !== "granting") return state;
      if (event.result.status === "granted") {
        return {
          name: "delivering",
          payload: state.payload,
          params: state.params,
          computerName: state.computerName,
          grantId: event.result.grantId,
          expiresAt: event.result.expiresAt,
          // Decision 5: the echo is what the daemon STORED; absent = not applied.
          ...(state.params.autoAccept === true && event.result.autoAccept !== true
            ? { notice: AUTO_ACCEPT_UNSUPPORTED_TEXT }
            : {}),
        };
      }
      // A session that ended between the list and Connect: back to the sheet,
      // which re-lists the sessions.
      if (event.result.reason === WebGrantRefusal.SessionNotLive) {
        return { name: "confirm", payload: state.payload, notice: SESSION_ENDED_TEXT };
      }
      return {
        name: "failed",
        message: refusalText(event.result.reason, state.computerName),
        payload: state.payload,
      };
    case "error":
      if (state.name !== "granting") return state;
      return {
        name: "failed",
        message: errorText(event.error, state.computerName),
        payload: state.payload,
      };
    case "outcome":
      if (state.name !== "delivering") return state;
      return event.delivered
        ? {
            name: "granted",
            label: state.payload.label,
            computerName: state.computerName,
            expiresAt: state.expiresAt,
          }
        : { name: "failed", message: UNDELIVERED_TEXT, revoke: state.grantId };
    case "revoked":
      if (state.name !== "failed" || state.revoke === undefined) return state;
      return { name: "failed", message: event.ok ? UNDELIVERED_TEXT : REVOKE_FAILED_TEXT };
    case "rescan":
      return INITIAL_WEB_GRANT_FLOW;
  }
}

/** Should the `granted` outcome be deposited now? Only in `delivering`. */
export function shouldDeliver(state: WebGrantFlow): boolean {
  return state.name === "delivering";
}

/** Should the RPC be sent now? Only in `granting` (never after a failed auth). */
export function shouldGrant(state: WebGrantFlow): boolean {
  return state.name === "granting";
}
