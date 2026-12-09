/**
 * The relay mailbox `/w/<rv>` a browser opens before it shows its QR, and the
 * sealed messages the paired phone posts to it (docs/feat/web-relay-mailbox.md;
 * docs/eval/web-client.md D4 steps 3-4).
 *
 * Shape (orchestrator decisions 2, 3, 6):
 *  - The browser is the RECEIVER: it holds a WebSocket on `<relay>/w/<rv>` and
 *    the relay forwards each deposit to it at once; the relay stores nothing.
 *  - The phone DEPOSITS with an HTTP `POST <relay>/w/<rv>`, the body being the
 *    sealed text — always exactly {@link WEB_MAILBOX_SEALED_CHARS} characters,
 *    so the relay cannot tell a card from an outcome, and the length check is
 *    its size cap.
 *  - The seal (`@tentacle/transport` `sealWebMailbox`) is HPKE PSK mode keyed by
 *    the QR's secret `s`, which never reaches the relay: the relay can neither
 *    read nor forge a message.
 *  - Least privilege: a `card` carries only what the SAS needs; relay addresses,
 *    the session and the names ride the `granted` outcome, and only RELAY
 *    addresses ever reach a browser (never a LAN one).
 *
 * Not an RPC type: not in `Method`, not in the JSON-schema export. Strip
 * schemas (never `.strict()`), every field bounded.
 */
import { z } from "zod";
import { DEFAULT_RELAY_URL, isRelayDeviceAddress, isRelayUrl } from "./relay.ts";
import { SessionIdSchema } from "./session.ts";
import { line } from "./text-line.ts";
import { WebGrantScopeSchema, WebKey32Schema } from "./web-grant.ts";

/** The sealed message format's OWN version (the seal's `info` names it). */
export const WEB_MAILBOX_VERSION = 1;
/** The browser shows a fresh QR (keys, `rv`, `s`) this often until a card arrives. */
export const WEB_QR_ROTATE_MS = 60_000;
/** How long a mailbox lives on the relay: a QR's ≤ 60 s plus the person's confirm. */
export const WEB_MAILBOX_TTL_MS = 180_000;
/** The most deposits one mailbox delivers: a card, two re-sent cards, the outcome. */
export const WEB_MAILBOX_MAX_DEPOSITS = 4;
/** Every plaintext is padded to this many bytes (a u16 length prefix, so ≤ 2046 B of JSON). */
export const WEB_MAILBOX_PADDED_BYTES = 2048;
/** The JSON bytes a message may take: the padded size minus the u16 length prefix. */
export const WEB_MAILBOX_MAX_JSON_BYTES = WEB_MAILBOX_PADDED_BYTES - 2;
/** `enc` (32) ‖ ChaCha20-Poly1305 ciphertext of the padded plaintext (2048 + 16 tag). */
export const WEB_MAILBOX_SEALED_BYTES = 32 + WEB_MAILBOX_PADDED_BYTES + 16;
/** The unpadded base64url length of {@link WEB_MAILBOX_SEALED_BYTES} — the ONE deposit size. */
export const WEB_MAILBOX_SEALED_CHARS = 2795;
/** The mailbox lives on the official relay only: an untrusted page cannot steer the phone's request (decision 4). */
export const WEB_MAILBOX_RELAY_URL = DEFAULT_RELAY_URL;
/** A second receiver on a live or spent `rv`. */
export const WEB_MAILBOX_CLOSE_TAKEN = 4409;
/** The mailbox's TTL passed (the sweep closed the receiver). */
export const WEB_MAILBOX_CLOSE_EXPIRED = 4410;
/** A relay address is a URL; this bounds one in a `granted` message. */
export const WEB_MAILBOX_RELAY_ADDRESS_MAX = 512;
/** The most relay addresses a `granted` message carries. */
export const WEB_MAILBOX_RELAYS_MAX = 2;

const RV_RE = /^[A-Za-z0-9_-]{22}$/;

/** `true` iff `text` is a well-formed rendezvous (16 bytes = 22 unpadded base64url characters). */
export function isWebRendezvous(text: string): boolean {
  return RV_RE.test(text);
}

export interface WebMailboxUrls {
  /** The browser's receiver leg: `wss://<relay>/w/<rv>`. */
  readonly receive: string;
  /** The phone's deposit: `https://<relay>/w/<rv>` (`POST`). */
  readonly deposit: string;
}

/**
 * The two URLs of mailbox `rv` on `relayUrl`. `wss:` → `https:`; `ws:` → `http:`
 * only for the loopback hosts `isRelayUrl` already admits (dev and tests). A
 * non-relay URL or a malformed `rv` is a caller bug: thrown.
 */
export function webMailboxUrls(relayUrl: string, rv: string): WebMailboxUrls {
  if (!isWebRendezvous(rv)) {
    throw new Error("webMailboxUrls: malformed rendezvous");
  }
  const base = relayUrl.trim().replace(/\/+$/, "");
  if (!isRelayUrl(base)) {
    throw new Error("webMailboxUrls: not a relay URL");
  }
  const receive = `${base}/w/${rv}`;
  const deposit = base.startsWith("wss:")
    ? `https:${receive.slice("wss:".length)}`
    : `http:${receive.slice("ws:".length)}`;
  return { receive, deposit };
}

/** A relay device address a browser may dial: relay-shaped, `wss:` only, bounded. */
const WebRelayAddressSchema = z
  .string()
  .max(WEB_MAILBOX_RELAY_ADDRESS_MAX)
  .refine((value) => value.startsWith("wss://") && isRelayDeviceAddress(value), {
    message: "not a wss relay address",
  });

/** Sent as soon as the phone resolved a computer: only what the browser's SAS needs. */
const WebMailboxCardSchema = z.object({
  t: z.literal("card"),
  computerKey: WebKey32Schema,
  computerPqId: WebKey32Schema,
});

/** The person confirmed and the computer granted: everything the browser's dialer needs. */
const WebMailboxGrantedSchema = z.object({
  t: z.literal("granted"),
  computerKey: WebKey32Schema,
  computerPqId: WebKey32Schema,
  relays: z.array(WebRelayAddressSchema).min(1).max(WEB_MAILBOX_RELAYS_MAX),
  sessionId: SessionIdSchema.max(200),
  scope: WebGrantScopeSchema,
  expiresAt: z.number().int().nonnegative(),
  computerName: line(64),
  projectLabel: line(120).optional(),
});

/** The computer refused, or the person cancelled (`cancelled`). */
const WebMailboxRefusedSchema = z.object({
  t: z.literal("refused"),
  reason: line(40),
});

// Module-private: the package's JSON-schema export collects every exported
// `*Schema`, and a mailbox message is not an RPC type (it never rides the
// daemon wire). Callers validate through `parseWebMailboxMessage`.
const WebMailboxMessageSchema = z.discriminatedUnion("t", [
  WebMailboxCardSchema,
  WebMailboxGrantedSchema,
  WebMailboxRefusedSchema,
]);
export type WebMailboxMessage = z.infer<typeof WebMailboxMessageSchema>;
export type WebMailboxCard = z.infer<typeof WebMailboxCardSchema>;
export type WebMailboxGranted = z.infer<typeof WebMailboxGrantedSchema>;

/** The message, validated and stripped of unknown fields, or `undefined` when it is not one. */
export function parseWebMailboxMessage(value: unknown): WebMailboxMessage | undefined {
  const parsed = WebMailboxMessageSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
