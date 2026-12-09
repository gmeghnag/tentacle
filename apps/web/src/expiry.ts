/**
 * Time labels (docs/feat/web-app-chat.md §6): the header's grant expiry and the
 * landing's QR renewal countdown. Pure; the clock is the caller's.
 */
import { WEB_QR_ROTATE_MS } from "@tentacle/protocol";

const MINUTE = 60_000;

/** "expires in 7 h 58 min" · "expires in 5 min" · "expires in less than a minute" · "expired". */
export function expiryLabel(expiresAt: number, now: number): string {
  const left = expiresAt - now;
  if (left <= 0) {
    return "expired";
  }
  const minutes = Math.floor(left / MINUTE);
  if (minutes < 1) {
    return "expires in less than a minute";
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) {
    return `expires in ${rest} min`;
  }
  return rest === 0 ? `expires in ${hours} h` : `expires in ${hours} h ${rest} min`;
}

/** "The code renews in 0:42", from when the QR was shown (S4 rotates it every `WEB_QR_ROTATE_MS`). */
export function renewsIn(
  shownAt: number,
  now: number,
  rotateMs: number = WEB_QR_ROTATE_MS,
): string {
  const left = Math.max(0, Math.ceil((shownAt + rotateMs - now) / 1000));
  const m = Math.floor(left / 60);
  const s = left % 60;
  return `The code renews in ${m}:${String(s).padStart(2, "0")}`;
}
