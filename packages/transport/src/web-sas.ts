/**
 * The browser compare code (docs/eval/web-client.md D4 step 4;
 * docs/feat/web-grant-pairing.md §2): the phone and the browser both show
 *
 *   6 digits = uint32_be(SHA-256("tentacle-web-sas/1" ‖ Cx ‖ fp(C) ‖ Bx ‖ fp(Bq))[0..4]) mod 10^6
 *
 * The phone computes it from the computer key it PINNED at pairing (never one
 * a QR or relay supplies) and the browser key from the card; the browser from
 * the computer card the relay hands it (S4) and its own keys. A substituted
 * computer card therefore shows a different code. Byte order and the output
 * shape are part of the definition — S4's browser must agree byte for byte.
 *
 * The `pairingSas` shape with its OWN prefix (domain separation): the same
 * four inputs never give the pairing code. Shown with `formatPairingSas`.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { PAIRING_SAS_DIGITS } from "./pairing-sas.ts";

export const WEB_SAS_PREFIX = "tentacle-web-sas/1";

const prefix = new TextEncoder().encode(WEB_SAS_PREFIX);

/** `"123456"`; every argument is 32 bytes (a wrong length is a caller bug, thrown). */
export function webSas(
  computerPub: Uint8Array,
  computerPqId: Uint8Array,
  browserPub: Uint8Array,
  browserPqId: Uint8Array,
): string {
  const parts = [computerPub, computerPqId, browserPub, browserPqId];
  if (parts.some((p) => p.length !== 32)) {
    throw new Error("webSas: every key and fingerprint must be 32 bytes");
  }
  const input = new Uint8Array(prefix.length + 128);
  input.set(prefix, 0);
  parts.forEach((p, i) => input.set(p, prefix.length + 32 * i));
  const digest = sha256(input);
  const n =
    ((digest[0] ?? 0) * 0x1000000 +
      ((digest[1] ?? 0) << 16) +
      ((digest[2] ?? 0) << 8) +
      (digest[3] ?? 0)) >>>
    0;
  return String(n % 10 ** PAIRING_SAS_DIGITS).padStart(PAIRING_SAS_DIGITS, "0");
}
