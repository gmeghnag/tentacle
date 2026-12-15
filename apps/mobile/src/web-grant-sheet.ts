/**
 * The ONE confirm sheet for connecting a browser (docs/feat/web-grant-pairing.md
 * §5, owner pick 3A): pure — it decides every row, the origin warning, the
 * compare code, the default target and whether Connect may be pressed; the
 * component (`ui/WebGrantSheet.tsx`) only draws it.
 *
 * Trust: everything in the card is BROWSER-SUPPLIED. The label is shown "as it
 * describes itself"; the origin is judged by `webOriginVerdict` (a foreign one
 * warns in WORDS and an icon, never colour alone — the owner is colour-blind);
 * the compare code uses the computer key the phone PINNED at pairing, never one
 * a QR or relay could supply.
 */
import {
  type DeviceWebGrantParams,
  type WebOriginVerdict,
  type WebPayload,
  decodeBase64Url,
  encodeBase64Url,
  isRelayDeviceAddress,
  webOriginVerdict,
} from "@tentacle/protocol";
import { formatPairingSas, webSas } from "@tentacle/transport/noise";

export type GrantScope = "chat" | "read";
export const GRANT_DURATIONS_H = [1, 8, 24] as const;
export type GrantDurationH = (typeof GRANT_DURATIONS_H)[number];
const HOUR_MS = 60 * 60 * 1000;

export const FOREIGN_ORIGIN_WARNING =
  "Warning: this code doesn't come from tentacle. Don't continue.";
export const INVALID_ORIGIN_TEXT = "This code names no valid web address. It can't be used.";
export const NO_COMPUTER_TEXT = "No computer is connected. Open tentacle on one and try again.";
export const NO_SESSION_TEXT = "This computer has no open session. Start one, then try again.";
export const REPAIR_TEXT = "Pair this computer again to connect a browser to it.";
export const NO_PASSCODE_NOTE =
  "This phone has no passcode, so anyone holding it could connect a browser.";
/** The per-grant auto-accept choice (docs/feat/web-grant-auto-accept.md). */
export const AUTO_ACCEPT_LABEL = "Auto-accept";
export const AUTO_ACCEPT_DETAIL =
  "Follows this session's auto-accept, like your computer. Off: every ask comes to this phone.";
/** The relay mailbox (docs/feat/web-relay-mailbox.md §5): Connect waits for the browser to have the code. */
export const noRelayText = (computer: string): string =>
  `${computer} has no relay address, and a browser can only reach it through one.`;
export const MAILBOX_SENDING_TEXT = "Sending the code to the browser…";
export const MAILBOX_GONE_TEXT = "The browser's code changed or expired. Scan it again.";
export const MAILBOX_FAILED_TEXT =
  "Couldn't reach the browser. Check your connection and scan again.";

/** Where the card stands: Connect is enabled only once the browser got it (`delivered`). */
export type SheetMailbox = "sending" | "delivered" | "gone" | "failed";

/**
 * The last card posted: for WHICH computer and WHICH scanned code (`rv`, the
 * payload's rendezvous, base64url). Its status counts only while both match
 * what the sheet resolves now — a stale `delivered` never enables Connect for
 * another computer or a newer scan (decision 5).
 */
export interface SheetCardDelivery {
  readonly computerId: string;
  readonly rv: string;
  readonly status: SheetMailbox;
}

/** One paired computer as the sheet sees it (from the store + the live link). */
export interface SheetComputer {
  readonly id: string;
  readonly name: string;
  readonly projectLabel?: string;
  /** base64url of the PINNED X25519 key. */
  readonly computerKey: string;
  /** base64url of the PINNED ML-DSA fingerprint; absent on a v1 record. */
  readonly computerPqId?: string;
  /** The computer's RELAY addresses (`wss:` only): the only ones a browser is ever given. */
  readonly relayAddresses: readonly string[];
  readonly connected: boolean;
}

export interface SheetSession {
  readonly computerId: string;
  readonly id: string;
  readonly title: string;
  readonly lastChangeAt: number;
  readonly archived: boolean;
}

/** What the person picked; `undefined` = the default. */
export interface SheetChoices {
  readonly computerId?: string;
  readonly sessionId?: string;
  readonly scope: GrantScope;
  readonly durationH: GrantDurationH;
  readonly expanded?: "computer" | "session";
  /**
   * docs/feat/web-grant-auto-accept.md: let this browser's turns follow the
   * session's auto-accept, like the computer's. Off unless asked; cleared when
   * the scope becomes `read` (a read-only browser starts no turn).
   */
  readonly autoAccept?: boolean;
}

export const DEFAULT_CHOICES: SheetChoices = { scope: "chat", durationH: 8 };

export interface SheetInput {
  readonly payload: WebPayload;
  readonly computers: readonly SheetComputer[];
  readonly sessions: readonly SheetSession[];
  /** The computer the person used last (the default target's computer). */
  readonly lastComputerId?: string;
  readonly choices: SheetChoices;
  /** `none` = the phone has no passcode at all (decision 3: the grant proceeds, the sheet says so). */
  readonly passcode: "ok" | "none" | "unknown";
  /** The last card's delivery; absent (nothing posted yet) or for another target = `sending`. */
  readonly mailbox: SheetCardDelivery | undefined;
}

export interface SheetRow {
  readonly key: "address" | "browser" | "computer" | "project" | "session" | "access" | "duration";
  readonly label: string;
  readonly value: string;
  readonly note?: string;
  /** Tapping it opens an inline choice list (Computer / Session). */
  readonly expandable?: "computer" | "session";
}

export interface SheetChoice {
  readonly id: string;
  readonly label: string;
  readonly selected: boolean;
}

export interface WebGrantSheetView {
  readonly origin: WebOriginVerdict;
  /** Present for a foreign origin: an icon AND these words. */
  readonly warning?: { readonly icon: "warning"; readonly text: string };
  readonly rows: readonly SheetRow[];
  /** "Does the browser show 482 913?" — absent when no SAS can be computed. */
  readonly sasLine?: string;
  readonly sas?: string;
  readonly scopes: readonly SheetChoice[];
  readonly durations: readonly SheetChoice[];
  /**
   * docs/feat/web-grant-auto-accept.md: present ONLY for the `chat` scope (a
   * read-only browser starts no turn, so the choice would mislead). The state
   * is a WORD the component draws; a switch reinforces it.
   */
  readonly autoAccept?: {
    readonly on: boolean;
    readonly label: string;
    readonly detail: string;
  };
  readonly computerChoices: readonly SheetChoice[];
  readonly sessionChoices: readonly SheetChoice[];
  readonly expanded?: "computer" | "session";
  /** Cancel is drawn before the primary button for a foreign origin. */
  readonly cancelFirst: boolean;
  readonly primary: { readonly label: string; readonly enabled: boolean; readonly reason?: string };
  readonly note?: string;
  /** The resolved target (what Connect would grant), when there is one. */
  readonly target?: { readonly computer: SheetComputer; readonly session: SheetSession };
  /**
   * The computer whose card the browser should have now: resolved, pinned key
   * + fingerprint, a relay address and a usable origin — independent of the
   * mailbox state (it is what DRIVES the delivery). `cardPlan` reads it.
   */
  readonly cardComputer?: SheetComputer;
}

function pickComputer(input: SheetInput): SheetComputer | undefined {
  const connected = input.computers.filter((c) => c.connected);
  return (
    connected.find((c) => c.id === input.choices.computerId) ??
    connected.find((c) => c.id === input.lastComputerId) ??
    connected[0]
  );
}

function liveSessionsOf(input: SheetInput, computerId: string): SheetSession[] {
  return input.sessions
    .filter((s) => s.computerId === computerId && !s.archived)
    .sort((a, b) => b.lastChangeAt - a.lastChangeAt);
}

/** The compare code from the PINNED computer key and the card's browser key. */
export function sasOf(computer: SheetComputer, payload: WebPayload): string | undefined {
  if (computer.computerPqId === undefined) return undefined;
  const key = decodeBase64Url(computer.computerKey);
  const pq = decodeBase64Url(computer.computerPqId);
  if (key?.length !== 32 || pq?.length !== 32) return undefined;
  return formatPairingSas(webSas(key, pq, payload.key, payload.pqId));
}

export function webGrantSheetView(input: SheetInput): WebGrantSheetView {
  const origin = webOriginVerdict(input.payload.origin);
  const computer = pickComputer(input);
  const sessions = computer ? liveSessionsOf(input, computer.id) : [];
  const session = sessions.find((s) => s.id === input.choices.sessionId) ?? sessions[0];
  const sas = computer ? sasOf(computer, input.payload) : undefined;

  const cardComputer =
    origin !== "invalid" && computer !== undefined && sas !== undefined && hasRelay(computer)
      ? computer
      : undefined;

  const mailbox =
    input.mailbox !== undefined &&
    computer !== undefined &&
    input.mailbox.computerId === computer.id &&
    input.mailbox.rv === encodeBase64Url(input.payload.rendezvous)
      ? input.mailbox.status
      : "sending";

  let reason: string | undefined;
  if (origin === "invalid") reason = INVALID_ORIGIN_TEXT;
  else if (computer === undefined) reason = NO_COMPUTER_TEXT;
  else if (computer.computerPqId === undefined || sas === undefined) reason = REPAIR_TEXT;
  else if (!hasRelay(computer)) reason = noRelayText(computer.name);
  else if (session === undefined) reason = NO_SESSION_TEXT;
  else if (mailbox === "sending") reason = MAILBOX_SENDING_TEXT;
  else if (mailbox === "gone") reason = MAILBOX_GONE_TEXT;
  else if (mailbox === "failed") reason = MAILBOX_FAILED_TEXT;

  const rows: SheetRow[] = [
    { key: "address", label: "Address", value: input.payload.origin },
    {
      key: "browser",
      label: "Browser",
      value: input.payload.label,
      note: "as it describes itself",
    },
    {
      key: "computer",
      label: "Computer",
      value: computer?.name ?? "None connected",
      expandable: "computer",
    },
    ...(computer?.projectLabel !== undefined
      ? [{ key: "project" as const, label: "Project", value: computer.projectLabel }]
      : []),
    {
      key: "session",
      label: "Session",
      value: session?.title ?? "No open session",
      expandable: "session",
    },
    {
      key: "access",
      label: "Access",
      value: input.choices.scope === "chat" ? "Chat" : "Read-only",
      note:
        input.choices.scope === "chat"
          ? "approvals stay on this phone"
          : "can read the session, not write",
    },
    { key: "duration", label: "Duration", value: `${input.choices.durationH} h` },
  ];

  const enabled = reason === undefined;
  return {
    origin,
    ...(origin === "foreign" ? { warning: { icon: "warning", text: FOREIGN_ORIGIN_WARNING } } : {}),
    rows,
    ...(sas !== undefined && enabled ? { sas, sasLine: `Does the browser show ${sas}?` } : {}),
    scopes: [
      { id: "chat", label: "Chat", selected: input.choices.scope === "chat" },
      { id: "read", label: "Read-only", selected: input.choices.scope === "read" },
    ],
    durations: GRANT_DURATIONS_H.map((h) => ({
      id: String(h),
      label: `${h} h`,
      selected: input.choices.durationH === h,
    })),
    ...(input.choices.scope === "chat"
      ? {
          autoAccept: {
            on: input.choices.autoAccept === true,
            label: AUTO_ACCEPT_LABEL,
            detail: AUTO_ACCEPT_DETAIL,
          },
        }
      : {}),
    computerChoices: input.computers
      .filter((c) => c.connected)
      .map((c) => ({
        id: c.id,
        label: c.projectLabel ? `${c.name} · ${c.projectLabel}` : c.name,
        selected: c.id === computer?.id,
      })),
    sessionChoices: sessions.map((s) => ({
      id: s.id,
      label: s.title,
      selected: s.id === session?.id,
    })),
    ...(input.choices.expanded !== undefined ? { expanded: input.choices.expanded } : {}),
    cancelFirst: origin === "foreign",
    primary: {
      label: origin === "foreign" ? "Connect anyway" : "Connect",
      enabled,
      ...(reason !== undefined ? { reason } : {}),
    },
    ...(input.passcode === "none" ? { note: NO_PASSCODE_NOTE } : {}),
    ...(enabled && computer && session ? { target: { computer, session } } : {}),
    ...(cardComputer !== undefined ? { cardComputer } : {}),
  };
}

/** A browser can reach a computer only through a `wss:` relay address. */
function hasRelay(computer: SheetComputer): boolean {
  return computer.relayAddresses.some((a) => a.startsWith("wss://") && isRelayDeviceAddress(a));
}

/** The wire params for the sheet's target, or `undefined` when Connect is disabled. */
export function grantParamsOf(
  view: WebGrantSheetView,
  payload: WebPayload,
  choices: SheetChoices,
): DeviceWebGrantParams | undefined {
  if (!view.primary.enabled || view.target === undefined) return undefined;
  return {
    browserKey: encodeBase64Url(payload.key),
    browserPqId: encodeBase64Url(payload.pqId),
    label: payload.label,
    origin: payload.origin,
    sessionId: view.target.session.id,
    scope: choices.scope,
    ttlMs: choices.durationH * HOUR_MS,
    ...(choices.autoAccept === true && choices.scope === "chat" ? { autoAccept: true } : {}),
  };
}
