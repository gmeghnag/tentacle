/** Test fixtures for the page's link (the S4 machine's own test pattern, `client/test/web-link.test.ts`). */
import { type WebLinkCode, newWebLinkCode } from "@tentacle/client/web-link";
import { type WebMailboxMessage, encodeBase64Url } from "@tentacle/protocol";
import { type PqIdentity, sealWebMailbox } from "@tentacle/transport/noise";

const fill = (n: number, b: number) => new Uint8Array(n).fill(b);
export const random = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
export const identity = (byte = 0x44): PqIdentity => ({
  publicKey: fill(1952, byte),
  sign: async () => new Uint8Array(0),
});
export const K1 = encodeBase64Url(fill(32, 0x11));
export const P1 = encodeBase64Url(fill(32, 0x22));
export const OFFICIAL = `wss://relay.tentacle.so/d/${"I".repeat(22)}/e2e`;
export const SELF_HOSTED = `wss://relay.example.com/d/${"J".repeat(22)}/e2e`;

export function code(now = 0): WebLinkCode {
  return newWebLinkCode({
    random,
    identity: identity(),
    origin: "https://app.tentacle.so",
    label: "Chrome on macOS",
    now,
  });
}

export function sealFor(c: WebLinkCode, message: WebMailboxMessage): string {
  return sealWebMailbox(
    message,
    { browserKey: c.browserKey, secret: c.secret, rv: c.rvBytes },
    random,
  );
}

export const card = (): WebMailboxMessage => ({ t: "card", computerKey: K1, computerPqId: P1 });

export const granted = (
  relays: readonly string[] = [OFFICIAL],
  expiresAt = 10_000_000,
): WebMailboxMessage => ({
  t: "granted",
  computerKey: K1,
  computerPqId: P1,
  relays: [...relays],
  sessionId: "S",
  scope: "chat",
  expiresAt,
  computerName: "the test computer",
});
