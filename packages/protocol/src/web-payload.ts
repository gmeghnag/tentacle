/**
 * The browser card a web client shows as a QR (docs/eval/web-client.md D4
 * step 1; docs/feat/web-grant-pairing.md §1):
 *
 *   tentacle://web?v=1&k=<b64url Bx>&q=<b64url fp(Bq)>&r=<b64url 16 B rv>&s=<b64url 32 B secret>&o=<origin>&n=<label>
 *
 * The paired phone scans it with its IN-APP scanner only (never an OS deep
 * link: `tentacle://web` is not routed). `v` is the payload's OWN version, the
 * `pairing.ts` rule. `rv` names the relay mailbox the phone posts to
 * (docs/feat/web-relay-mailbox.md); `s` is the mailbox seal's secret (an HPKE
 * PSK) and is NEVER sent to the relay: only someone who saw the QR has it, so
 * the relay, which sees every `rv`, can neither read nor forge a message. Everything in it is BROWSER-SUPPLIED: the label is
 * shown "as it describes itself", the origin is judged by `webOriginVerdict`.
 *
 * Not a wire type (no schema exported, like the pairing payload).
 */
import { z } from "zod";
import { PAIRING_PAYLOAD_PREFIX, decodeBase64Url, encodeBase64Url } from "./pairing.ts";
import { line } from "./text-line.ts";
import { WEB_GRANT_LABEL_MAX, WEB_GRANT_ORIGIN_MAX } from "./web-grant.ts";

export const WEB_PAYLOAD_VERSION = 1;
/** `tentacle://web?…` */
export const WEB_PAYLOAD_PREFIX = "tentacle://web?";
/** The one origin the official web client is served from. */
export const WEB_OFFICIAL_ORIGIN = "https://web.tentacle.so";
/** The rendezvous value's length in bytes. */
export const WEB_RENDEZVOUS_BYTES = 16;
/** The mailbox seal's secret length in bytes (an HPKE PSK). */
export const WEB_SECRET_BYTES = 32;

const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const RV_RE = /^[A-Za-z0-9_-]{22}$/;

export interface WebPayload {
  readonly v: number;
  /** The browser's X25519 static public key (32 bytes). */
  readonly key: Uint8Array;
  /** The browser's ML-DSA-65 fingerprint (32 bytes). */
  readonly pqId: Uint8Array;
  /** The relay rendezvous value (16 bytes, S4). */
  readonly rendezvous: Uint8Array;
  /** The mailbox seal's secret (32 bytes): never sent to the relay. */
  readonly secret: Uint8Array;
  /** The origin the page claims (judge it with `webOriginVerdict`). */
  readonly origin: string;
  /** The browser's self-described label. */
  readonly label: string;
}

/** Why a card was refused; a client shows one sentence per reason. */
export type WebPayloadRefusal =
  | "prefix"
  | "pairing-qr"
  | "version"
  | "key"
  | "rendezvous"
  | "secret"
  | "origin"
  | "label";

export type WebPayloadResult =
  | { readonly ok: true; readonly payload: WebPayload }
  | { readonly ok: false; readonly reason: WebPayloadRefusal };

const ParamsSchema = z.object({
  v: z.literal(String(WEB_PAYLOAD_VERSION)),
  k: z.string().regex(KEY_RE),
  q: z.string().regex(KEY_RE),
  r: z.string().regex(RV_RE),
  s: z.string().regex(KEY_RE),
  o: line(WEB_GRANT_ORIGIN_MAX),
  n: line(WEB_GRANT_LABEL_MAX),
});

function reasonOf(field: unknown): WebPayloadRefusal {
  if (field === "v") return "version";
  if (field === "k" || field === "q") return "key";
  if (field === "r") return "rendezvous";
  if (field === "s") return "secret";
  if (field === "o") return "origin";
  return "label";
}

/** Parse a scanned card. Unknown params are ignored; a bad required one is refused. */
export function parseWebPayload(text: string): WebPayloadResult {
  const trimmed = text.trim();
  if (trimmed.startsWith(PAIRING_PAYLOAD_PREFIX)) {
    return { ok: false, reason: "pairing-qr" };
  }
  if (!trimmed.startsWith(WEB_PAYLOAD_PREFIX)) {
    return { ok: false, reason: "prefix" };
  }
  const params = new URLSearchParams(trimmed.slice(WEB_PAYLOAD_PREFIX.length));
  const parsed = ParamsSchema.safeParse({
    v: params.get("v") ?? "",
    k: params.get("k") ?? "",
    q: params.get("q") ?? "",
    r: params.get("r") ?? "",
    s: params.get("s") ?? "",
    o: params.get("o") ?? "",
    n: params.get("n") ?? "",
  });
  if (!parsed.success) {
    return { ok: false, reason: reasonOf(parsed.error.issues[0]?.path[0]) };
  }
  const key = decodeBase64Url(parsed.data.k);
  const pqId = decodeBase64Url(parsed.data.q);
  if (key === undefined || pqId === undefined) {
    return { ok: false, reason: "key" };
  }
  const rendezvous = decodeBase64Url(parsed.data.r);
  if (rendezvous === undefined || rendezvous.length !== WEB_RENDEZVOUS_BYTES) {
    return { ok: false, reason: "rendezvous" };
  }
  const secret = decodeBase64Url(parsed.data.s);
  if (secret === undefined || secret.length !== WEB_SECRET_BYTES) {
    return { ok: false, reason: "secret" };
  }
  return {
    ok: true,
    payload: {
      v: WEB_PAYLOAD_VERSION,
      key,
      pqId,
      rendezvous,
      secret,
      origin: parsed.data.o,
      label: parsed.data.n,
    },
  };
}

/** Encode a card (S3's fake browser, S4/S5's producer). A throw is a caller bug. */
export function formatWebPayload(payload: Omit<WebPayload, "v">): string {
  if (payload.key.length !== 32 || payload.pqId.length !== 32) {
    throw new Error("web payload: the key and fingerprint must be 32 bytes");
  }
  if (payload.rendezvous.length !== WEB_RENDEZVOUS_BYTES) {
    throw new Error("web payload: the rendezvous must be 16 bytes");
  }
  if (payload.secret.length !== WEB_SECRET_BYTES) {
    throw new Error("web payload: the secret must be 32 bytes");
  }
  if (!line(WEB_GRANT_ORIGIN_MAX).safeParse(payload.origin).success) {
    throw new Error("web payload: invalid origin");
  }
  if (!line(WEB_GRANT_LABEL_MAX).safeParse(payload.label).success) {
    throw new Error("web payload: invalid label");
  }
  return `${WEB_PAYLOAD_PREFIX}${[
    `v=${WEB_PAYLOAD_VERSION}`,
    `k=${encodeBase64Url(payload.key)}`,
    `q=${encodeBase64Url(payload.pqId)}`,
    `r=${encodeBase64Url(payload.rendezvous)}`,
    `s=${encodeBase64Url(payload.secret)}`,
    `o=${encodeURIComponent(payload.origin)}`,
    `n=${encodeURIComponent(payload.label)}`,
  ].join("&")}`;
}

export type WebOriginVerdict = "official" | "foreign" | "invalid";

/**
 * `official` only for exactly `https://web.tentacle.so` (no port, path, query,
 * credentials, trailing dot); `foreign` for any other parseable http(s) origin;
 * `invalid` otherwise. Compared on the RAW string, so a look-alike that a URL
 * parser would normalise never reads as official.
 */
export function webOriginVerdict(origin: string): WebOriginVerdict {
  if (origin === WEB_OFFICIAL_ORIGIN) return "official";
  try {
    const url = new URL(origin);
    const web = url.protocol === "https:" || url.protocol === "http:";
    return web && url.hostname.length > 0 ? "foreign" : "invalid";
  } catch {
    return "invalid";
  }
}
