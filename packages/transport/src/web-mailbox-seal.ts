/**
 * `sealWebMailbox` / `openWebMailbox` — the sealed messages the paired phone
 * posts to a browser's relay mailbox (docs/feat/web-relay-mailbox.md §2).
 *
 * HPKE (RFC 9180) **PSK mode**, the push suite (DHKEM(X25519, HKDF-SHA256) /
 * HKDF-SHA256 / ChaCha20-Poly1305), single shot:
 *  - recipient = the browser's X25519 key `Bx` (in its QR);
 *  - `psk` = the QR's 32-byte secret `s`, which never reaches the relay. With
 *    Base mode anyone who knows `Bx` — the relay included, which sees every
 *    `rv` — could seal a `granted` that opens; with `s` only someone who saw
 *    the QR can (orchestrator decision 1);
 *  - `aad` = the rendezvous `rv`, so a blob cannot be moved to another mailbox.
 *
 * Every message is padded to ONE size (decision 6), so the deposit is always
 * {@link WEB_MAILBOX_SEALED_CHARS} characters and the relay cannot tell a card
 * from an outcome. Pure and synchronous; the ephemeral key is injected.
 */
import {
  WEB_MAILBOX_MAX_JSON_BYTES,
  WEB_MAILBOX_PADDED_BYTES,
  WEB_MAILBOX_SEALED_BYTES,
  WEB_MAILBOX_SEALED_CHARS,
  WEB_MAILBOX_VERSION,
  type WebMailboxMessage,
  decodeBase64Url,
  encodeBase64Url,
  parseWebMailboxMessage,
} from "@tentacle/protocol";
import { type PushRng, PushSealError, hpkePskOpen, hpkePskSeal } from "./push-seal.ts";

/** The HPKE `info`: its own domain, never a push's or an activity's. */
export const WEB_MAILBOX_INFO = `tentacle-web-mailbox/${WEB_MAILBOX_VERSION}`;
/** The PSK's identifier (a fixed label: the secret is per-QR, there is nothing to pick). */
export const WEB_MAILBOX_PSK_ID = `tentacle-web-mailbox-psk/${WEB_MAILBOX_VERSION}`;

const ENC_BYTES = 32;
const LENGTH_BYTES = 2;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** What the phone seals to: the browser's key, the QR's secret, the mailbox's `rv` (16 bytes). */
export interface WebMailboxSealKey {
  readonly browserKey: Uint8Array;
  readonly secret: Uint8Array;
  readonly rv: Uint8Array;
}

/** What the browser opens with: its private key, its secret, its `rv`. */
export interface WebMailboxOpenKey {
  readonly browserPrivate: Uint8Array;
  readonly secret: Uint8Array;
  readonly rv: Uint8Array;
}

/** Why a deposit did not open. Every one means "not from someone who saw this QR": ignore it. */
export type WebMailboxRefusal = "size" | "encoding" | "bad-tag" | "padding" | "schema";

export type WebMailboxOpenResult =
  | { readonly ok: true; readonly message: WebMailboxMessage }
  | { readonly ok: false; readonly reason: WebMailboxRefusal };

/**
 * Seal one message. The message is validated (and stripped) by the shared
 * schema first and JSON over {@link WEB_MAILBOX_MAX_JSON_BYTES} is THROWN — a
 * caller bug, never truncated. The result is always exactly
 * {@link WEB_MAILBOX_SEALED_CHARS} base64url characters.
 */
export function sealWebMailbox(
  message: WebMailboxMessage,
  key: WebMailboxSealKey,
  rng: PushRng,
): string {
  const valid = parseWebMailboxMessage(message);
  if (valid === undefined) {
    throw new Error("sealWebMailbox: not a web mailbox message");
  }
  const json = encoder.encode(JSON.stringify(valid));
  if (json.length > WEB_MAILBOX_MAX_JSON_BYTES) {
    throw new PushSealError(
      "too-large",
      `a web mailbox message must be at most ${WEB_MAILBOX_MAX_JSON_BYTES} bytes of JSON`,
    );
  }
  const padded = new Uint8Array(WEB_MAILBOX_PADDED_BYTES);
  padded[0] = (json.length >> 8) & 0xff;
  padded[1] = json.length & 0xff;
  padded.set(json, LENGTH_BYTES);
  const sealed = hpkePskSeal({
    plaintext: padded,
    aad: key.rv,
    info: encoder.encode(WEB_MAILBOX_INFO),
    recipient: { publicKey: key.browserKey, psk: key.secret },
    pskId: encoder.encode(WEB_MAILBOX_PSK_ID),
    rng,
  });
  const bytes = new Uint8Array(WEB_MAILBOX_SEALED_BYTES);
  bytes.set(sealed.enc, 0);
  bytes.set(sealed.ciphertext, ENC_BYTES);
  const text = encodeBase64Url(bytes);
  if (text.length !== WEB_MAILBOX_SEALED_CHARS) {
    throw new Error("sealWebMailbox: the sealed size drifted from WEB_MAILBOX_SEALED_CHARS");
  }
  return text;
}

/**
 * Open one deposit as the browser does. Never throws on hostile input: a
 * relay-forged or QR-less blob is `bad-tag`, anything malformed its own reason.
 */
export function openWebMailbox(text: string, key: WebMailboxOpenKey): WebMailboxOpenResult {
  if (text.length !== WEB_MAILBOX_SEALED_CHARS) {
    return { ok: false, reason: "size" };
  }
  const bytes = decodeBase64Url(text);
  if (bytes === undefined || bytes.length !== WEB_MAILBOX_SEALED_BYTES) {
    return { ok: false, reason: "encoding" };
  }
  let padded: Uint8Array;
  try {
    padded = hpkePskOpen({
      sealed: { enc: bytes.subarray(0, ENC_BYTES), ciphertext: bytes.subarray(ENC_BYTES) },
      aad: key.rv,
      info: encoder.encode(WEB_MAILBOX_INFO),
      recipient: { privateKey: key.browserPrivate, psk: key.secret },
      pskId: encoder.encode(WEB_MAILBOX_PSK_ID),
    });
  } catch (error) {
    // A low-order `enc` (bad-key) is as unauthenticated as a flipped byte.
    if (error instanceof PushSealError) {
      return { ok: false, reason: "bad-tag" };
    }
    throw error;
  }
  const length = ((padded[0] ?? 0) << 8) | (padded[1] ?? 0);
  if (length + LENGTH_BYTES > padded.length) {
    return { ok: false, reason: "padding" };
  }
  for (let i = LENGTH_BYTES + length; i < padded.length; i++) {
    if (padded[i] !== 0) {
      return { ok: false, reason: "padding" };
    }
  }
  let raw: unknown;
  try {
    raw = JSON.parse(decoder.decode(padded.subarray(LENGTH_BYTES, LENGTH_BYTES + length)));
  } catch {
    return { ok: false, reason: "schema" };
  }
  const message = parseWebMailboxMessage(raw);
  return message !== undefined ? { ok: true, message } : { ok: false, reason: "schema" };
}
