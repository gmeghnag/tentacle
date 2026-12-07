/**
 * TURN REST credentials (docs/feat/live-lv4.md), as a pure module: coturn's
 * `use-auth-secret` scheme — `username = "<unix expiry>:<relay id>"`,
 * `credential = base64(HMAC-SHA1(secret, username))`. coturn recomputes the
 * same HMAC with the shared secret, so nothing is stored and nothing calls
 * back; the secret never leaves the relay host.
 *
 * The URLs are built ONLY from the configured host: there is no default list
 * and no third-party server (LV1's OD6 intent holds).
 */
import { createHmac } from "node:crypto";

/** How long a minted credential is valid, in seconds (OD4-5). */
export const TURN_TTL_SECONDS = 600;

/** One host's TURN settings, as `main.ts` read them. */
export interface TurnConfig {
  /** The public TURN name (UDP 3478; TLS 443 through the front proxy). */
  readonly host: string;
  /** The shared REST secret coturn holds as `static-auth-secret`. */
  readonly secret: string;
  /** Credential lifetime, seconds. */
  readonly ttlSeconds: number;
  /** coturn's `max-allocate-lifetime`, seconds (the reservation's tail). */
  readonly maxAllocateLifetimeSeconds: number;
  /** coturn's `max-bps`, bytes per second per allocation. */
  readonly maxBps: number;
  /** coturn's `user-quota`: allocations one credential may hold at once. */
  readonly userQuota: number;
}

/** What a mint hands back to the daemon (the `turn-result` grant fields). */
export interface TurnGrant {
  readonly username: string;
  readonly credential: string;
  readonly ttl: number;
  readonly urls: readonly string[];
}

/** `base64(HMAC-SHA1(secret, text))` — coturn's REST credential. */
export function turnCredentialOf(secret: string, text: string): string {
  return createHmac("sha1", secret).update(text).digest("base64");
}

/** The three URLs for one host: STUN, TURN over UDP, TURN over TLS on 443. */
export function turnUrlsOf(host: string): string[] {
  return [
    `stun:${host}:3478`,
    `turn:${host}:3478?transport=udp`,
    `turns:${host}:443?transport=tcp`,
  ];
}

/**
 * The worst-case bytes one credential can move (OD4-4): every allocation it may
 * hold (`userQuota`) at `maxBps`, for as long as it may keep refreshing (the
 * TTL) plus one last allocation lifetime. coturn enforces each factor, so this
 * is a ceiling, not an estimate.
 */
export function turnReservationBytes(config: TurnConfig): number {
  return (config.ttlSeconds + config.maxAllocateLifetimeSeconds) * config.maxBps * config.userQuota;
}

/** Mint one grant for `relayId` at `nowMs`. */
export function mintTurnGrant(config: TurnConfig, relayId: string, nowMs: number): TurnGrant {
  const expiry = Math.floor(nowMs / 1000) + config.ttlSeconds;
  const username = `${expiry}:${relayId}`;
  return {
    username,
    credential: turnCredentialOf(config.secret, username),
    ttl: config.ttlSeconds,
    urls: turnUrlsOf(config.host),
  };
}
