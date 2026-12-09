/**
 * The phone's side of the relay mailbox (docs/feat/web-relay-mailbox.md §5):
 * which message to post to the browser's mailbox, when, and how a deposit's
 * HTTP status reads. Pure but for the injected `fetch`; the screen wires it.
 *
 * Least privilege (decision 3): a `card` carries only the PINNED computer key
 * and fingerprint (what the browser's SAS needs); relay addresses, session and
 * names ride the `granted` outcome, and only RELAY `wss:` addresses ever — no
 * LAN address reaches a browser. The request carries `rv` in its path and the
 * sealed text as its body; the QR's secret `s` never leaves the phone.
 */
import {
  type DeviceWebGrantParams,
  type DeviceWebGrantResult,
  WEB_MAILBOX_RELAYS_MAX,
  WEB_MAILBOX_RELAY_ADDRESS_MAX,
  type WebMailboxMessage,
  type WebPayload,
  encodeBase64Url,
  isRelayDeviceAddress,
  parseWebMailboxMessage,
  webMailboxUrls,
} from "@tentacle/protocol";
import { sealWebMailbox } from "@tentacle/transport/noise";
import type { SheetComputer, SheetMailbox, WebGrantSheetView } from "./web-grant-sheet.ts";

/** How a deposit went: 204 → `delivered`; 404/410 → `gone`; 429 → `full`; anything else → `failed`. */
export type DepositOutcome = "delivered" | "gone" | "full" | "failed";

/** The relay addresses a browser may be given: `wss:` relay-shaped, bounded, at most two. */
export function relayAddressesOf(addresses: readonly string[]): string[] {
  const out: string[] = [];
  for (const address of addresses) {
    if (
      address.startsWith("wss://") &&
      address.length <= WEB_MAILBOX_RELAY_ADDRESS_MAX &&
      isRelayDeviceAddress(address) &&
      !out.includes(address)
    ) {
      out.push(address);
    }
  }
  return out.slice(0, WEB_MAILBOX_RELAYS_MAX);
}

/** The card for a computer: its PINNED key and fingerprint, nothing else. */
export function cardMessageOf(computer: SheetComputer): WebMailboxMessage | undefined {
  if (computer.computerPqId === undefined) return undefined;
  return parseWebMailboxMessage({
    t: "card",
    computerKey: computer.computerKey,
    computerPqId: computer.computerPqId,
  });
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: replacing them is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/** A display name as the mailbox schema's `line(max)` admits it. */
function lineOf(text: string, max: number): string | undefined {
  const clean = text.replace(CONTROL, " ").trim().slice(0, max);
  return clean.length > 0 ? clean : undefined;
}

/** The outcome for the browser, or `undefined` when there is nothing to send. */
export function outcomeMessageOf(
  computer: SheetComputer,
  params: DeviceWebGrantParams,
  result: DeviceWebGrantResult,
): WebMailboxMessage | undefined {
  if (result.status === "refused") {
    return refusedMessageOf(result.reason);
  }
  const projectLabel =
    computer.projectLabel === undefined ? undefined : lineOf(computer.projectLabel, 120);
  return parseWebMailboxMessage({
    t: "granted",
    computerKey: computer.computerKey,
    computerPqId: computer.computerPqId,
    relays: relayAddressesOf(computer.relayAddresses),
    sessionId: params.sessionId,
    scope: params.scope,
    expiresAt: result.expiresAt,
    computerName: lineOf(computer.name, 64) ?? "computer",
    ...(projectLabel !== undefined ? { projectLabel } : {}),
  });
}

/** `{t:"refused"}`; the person's Cancel is `cancelled`. */
export function refusedMessageOf(reason: string): WebMailboxMessage {
  return { t: "refused", reason: lineOf(reason, 40) ?? "refused" };
}

/**
 * The computer whose card to deposit now, or `undefined`: the sheet's card
 * computer when it differs from the one last sent (`sent` = its id). A switch
 * of computer in the sheet sends a new card; a re-render never re-sends.
 */
export function cardPlan(
  view: Pick<WebGrantSheetView, "cardComputer">,
  sent: string | undefined,
): SheetComputer | undefined {
  const computer = view.cardComputer;
  return computer !== undefined && computer.id !== sent ? computer : undefined;
}

/** A deposit's outcome as the sheet shows it (`full` reads as a failure to reach the browser). */
export function sheetMailboxOf(outcome: DepositOutcome): SheetMailbox {
  return outcome === "delivered" ? "delivered" : outcome === "gone" ? "gone" : "failed";
}

export type DepositFetch = (
  url: string,
  init: { method: "POST"; body: string; headers: Record<string, string> },
) => Promise<{ readonly status: number }>;

/** Seal `message` to the scanned browser and post it to its mailbox. Never throws. */
export async function depositWebMailbox(input: {
  readonly fetch: DepositFetch;
  readonly relayUrl: string;
  readonly payload: WebPayload;
  readonly message: WebMailboxMessage;
  readonly rng: (length: number) => Uint8Array;
}): Promise<DepositOutcome> {
  let url: string;
  let body: string;
  try {
    url = webMailboxUrls(input.relayUrl, encodeBase64Url(input.payload.rendezvous)).deposit;
    body = sealWebMailbox(
      input.message,
      {
        browserKey: input.payload.key,
        secret: input.payload.secret,
        rv: input.payload.rendezvous,
      },
      input.rng,
    );
  } catch {
    return "failed";
  }
  try {
    const response = await input.fetch(url, {
      method: "POST",
      body,
      headers: { "content-type": "text/plain" },
    });
    if (response.status === 204 || response.status === 200) return "delivered";
    if (response.status === 404 || response.status === 410) return "gone";
    if (response.status === 429) return "full";
    return "failed";
  } catch {
    return "failed";
  }
}
