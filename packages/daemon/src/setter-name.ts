/**
 * Who switched a session's auto-accept, as the daemon words it
 * (docs/fix/auto-accept-news-device.md): the label an `auto_accept` update (and
 * a `capabilities` one) carries as `by`.
 *
 * It comes from the AUTHENTICATED principal, never from free text a client
 * chooses — a paired phone must not be able to declare another device's name.
 * The one exception is a remote holder of the owner's own bearer token: naming
 * their own computer is not naming somebody else's device, and the token can
 * already approve every ask.
 *
 * Pure (AGENTS §7): no socket, no store, no `Connection` import.
 */

/** The slice of a connection principal this reads (`ConnectionPrincipal` imports this). */
export interface SetterPrincipal {
  readonly kind: string;
  /** A device principal's registry name, fixed at the handshake (never declared). */
  readonly name?: string;
}

/** The wire's own bound (`AutoAcceptUpdateSchema.by`, at most 64 characters). */
export const SETTER_NAME_MAX = 64;

/** One trimmed label, bounded; blank is "no name" (the surface says «another device»). */
function bounded(name: string | undefined): string | undefined {
  const trimmed = name?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed.slice(0, SETTER_NAME_MAX);
}

/**
 * The setter's display name: `undefined` when nobody can honestly be named.
 * - `device`: its registry name; `clientInfo` is IGNORED (a spoof otherwise).
 * - `token`: the transport-vouched computer name when the peer is this computer
 *   (a loopback TUI), else the host the owner's own client declared.
 * - `web` / `pairing`: `undefined` — neither may call the setter at all.
 */
export function setterNameOf(
  principal: SetterPrincipal,
  peerName: string | undefined,
  declaredHost: string | undefined,
): string | undefined {
  if (principal.kind === "device") {
    return bounded(principal.name);
  }
  if (principal.kind === "token") {
    return bounded(peerName) ?? bounded(declaredHost);
  }
  return undefined;
}

/**
 * Is this peer ON this computer? The plain route admits a loopback peer without
 * a token (`ws-server.ts`), and only that peer's name the daemon vouches for:
 * a remote `--token` holder may live on another laptop.
 */
export function isLoopbackAddress(address: string): boolean {
  const trimmed = address.trim().toLowerCase();
  // An IPv4-mapped address (`::ffff:127.0.0.1`) is a loopback IPv4 peer.
  const v4 = trimmed.startsWith("::ffff:") ? trimmed.slice("::ffff:".length) : trimmed;
  if (v4 === "::1") {
    return true;
  }
  const parts = v4.split(".");
  if (parts.length !== 4 || parts[0] !== "127") {
    return false;
  }
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}
