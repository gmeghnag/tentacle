/**
 * Which relay addresses the page may dial (docs/feat/web-app-chat.md
 * decision 4): only those on the CSP's one `connect-src` origin, the official
 * relay. A computer reachable only through a self-hosted relay gets the
 * `relay-unreachable` screen instead of a dial the browser would block.
 */
import { WEB_MAILBOX_RELAY_URL } from "@tentacle/protocol";

function hostOf(address: string): { readonly protocol: string; readonly host: string } | null {
  try {
    const url = new URL(address);
    return { protocol: url.protocol, host: url.host };
  } catch {
    return null;
  }
}

/** `granted.relays` filtered to the official relay's `wss:` origin, order kept. */
export function dialableRelays(
  relays: readonly string[],
  allowed: string = WEB_MAILBOX_RELAY_URL,
): readonly string[] {
  const origin = hostOf(allowed);
  if (origin === null || origin.protocol !== "wss:") {
    return [];
  }
  return relays.filter((address) => {
    const parsed = hostOf(address);
    return parsed !== null && parsed.protocol === "wss:" && parsed.host === origin.host;
  });
}
