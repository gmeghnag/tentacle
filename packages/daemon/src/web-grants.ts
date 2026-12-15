/**
 * Daemon-side web grants (docs/feat/web-grant-core.md §1, the web client S2):
 * the short-lived, scoped admissions a paired phone issues for ONE browser key
 * on ONE daemon-hosted session (docs/eval/web-client.md D1/D4).
 *
 * Pure and MEMORY ONLY (owner Q2): nothing is written to disk, so a daemon
 * restart ends every grant (fail closed, nothing to sweep). The clock is
 * injected. The store only decides liveness; closing sockets is the
 * `DeviceAuthority` poll's job, and "may this issuer mint / is this key a
 * registry key / is the session daemon-hosted" are the caller's checks (S3).
 */
import { randomBytes } from "node:crypto";
import { samePqId } from "@tentacle/transport/noise";

/** The daemon's absolute cap on a grant's lifetime (owner Q2). */
export const WEB_GRANT_MAX_TTL_MS = 24 * 60 * 60 * 1000;
/** The default lifetime when the issuer names none (owner Q2: 8 h). */
export const WEB_GRANT_DEFAULT_TTL_MS = 8 * 60 * 60 * 1000;
/** A grant with no live connection for this long ends (owner Q2: 30 min idle). */
export const WEB_GRANT_IDLE_MS = 30 * 60 * 1000;
/** Live grants one issuing phone may hold at once (eval D4 step 5). */
export const WEB_GRANTS_PER_ISSUER = 4;

export type WebGrantScope = "chat" | "read";

export interface WebGrant {
  readonly id: string;
  readonly issuerDeviceId: string;
  /** The browser's X25519 static public key (the Noise IK initiator's). */
  readonly browserKey: Uint8Array;
  /** The browser's ML-DSA-65 fingerprint, pinned like a device's (O6). */
  readonly browserPqId: Uint8Array;
  readonly sessionId: string;
  readonly scope: WebGrantScope;
  readonly label: string;
  /** The origin the browser card claimed (S3, shown in the phone's list); absent on a direct S2 issue. */
  readonly origin?: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  /**
   * The browser's turns follow this session's auto-accept, like the user's own
   * computer (docs/feat/web-grant-auto-accept.md). MUTABLE: the issuing phone
   * may switch it, and it is read LIVE at each permission evaluation.
   */
  autoAccept: boolean;
  /** When the live-connection count last dropped to 0 (or the issue); `undefined` while one is live. */
  idleSince: number | undefined;
}

export interface WebGrantInput {
  readonly issuerDeviceId: string;
  readonly browserKey: Uint8Array;
  readonly browserPqId: Uint8Array;
  readonly sessionId: string;
  readonly scope: WebGrantScope;
  readonly label: string;
  /** The browser card's origin (display only; the phone judged it). */
  readonly origin?: string;
  /** Default `WEB_GRANT_DEFAULT_TTL_MS`; must be `> 0` and `≤ WEB_GRANT_MAX_TTL_MS`. */
  readonly ttlMs?: number;
  /** Absent = false (the fail-closed default). `read` scope never carries it. */
  readonly autoAccept?: boolean;
}

export type WebGrantIssue =
  | { readonly ok: true; readonly grant: WebGrant }
  | { readonly ok: false; readonly reason: "ttl" | "issuer-cap" | "duplicate-key" };

/** Why a grant is not live (`status`); an unknown id reads as `revoked`. */
export type WebGrantStatus = "live" | "revoked" | "expired" | "idle";

function keyOf(key: Uint8Array): string {
  return Buffer.from(key).toString("hex");
}

export interface WebGrantStoreOptions {
  readonly now?: () => number;
  /** Injectable for tests; default 16 random bytes, hex. */
  readonly newId?: () => string;
}

export class WebGrantStore {
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly grants = new Map<string, WebGrant>();
  /** Live connections per grant id (the idle clock's input). */
  private readonly connections = new Map<string, number>();

  constructor(options: WebGrantStoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? (() => randomBytes(16).toString("hex"));
  }

  issue(input: WebGrantInput): WebGrantIssue {
    const now = this.now();
    const ttl = input.ttlMs ?? WEB_GRANT_DEFAULT_TTL_MS;
    if (!Number.isFinite(ttl) || ttl <= 0 || ttl > WEB_GRANT_MAX_TTL_MS) {
      return { ok: false, reason: "ttl" };
    }
    const wanted = keyOf(input.browserKey);
    let mine = 0;
    for (const grant of this.grants.values()) {
      if (this.statusOf(grant, now) !== "live") continue;
      // A key holds at most one grant: a second never replaces the first.
      if (keyOf(grant.browserKey) === wanted) return { ok: false, reason: "duplicate-key" };
      if (grant.issuerDeviceId === input.issuerDeviceId) mine += 1;
    }
    if (mine >= WEB_GRANTS_PER_ISSUER) {
      return { ok: false, reason: "issuer-cap" };
    }
    this.sweep(now);
    const grant: WebGrant = {
      id: this.newId(),
      issuerDeviceId: input.issuerDeviceId,
      browserKey: Uint8Array.from(input.browserKey),
      browserPqId: Uint8Array.from(input.browserPqId),
      sessionId: input.sessionId,
      scope: input.scope,
      label: input.label,
      ...(input.origin !== undefined ? { origin: input.origin } : {}),
      issuedAt: now,
      expiresAt: now + ttl,
      idleSince: now,
      autoAccept: input.autoAccept === true,
    };
    this.grants.set(grant.id, grant);
    return { ok: true, grant };
  }

  /**
   * The LIVE grant for this browser key, `"pq-mismatch"` when a live grant
   * holds the key with another ML-DSA fingerprint, else `undefined`.
   * Side-effect free (the Noise responder calls it on every message 1).
   */
  match(
    key: Uint8Array,
    pqId: Uint8Array,
    now: number = this.now(),
  ): WebGrant | "pq-mismatch" | undefined {
    const wanted = keyOf(key);
    for (const grant of this.grants.values()) {
      if (keyOf(grant.browserKey) !== wanted || this.statusOf(grant, now) !== "live") continue;
      return samePqId(grant.browserPqId, pqId) ? grant : "pq-mismatch";
    }
    return undefined;
  }

  get(id: string): WebGrant | undefined {
    return this.grants.get(id);
  }

  status(id: string, now: number = this.now()): WebGrantStatus {
    const grant = this.grants.get(id);
    return grant === undefined ? "revoked" : this.statusOf(grant, now);
  }

  revoke(id: string): boolean {
    return this.grants.delete(id);
  }

  /**
   * Switch a LIVE grant's auto-accept (`"unknown"` otherwise: absent, revoked,
   * expired or idle). The caller checks the issuer and the scope.
   */
  setAutoAccept(id: string, on: boolean): "ok" | "unknown" {
    const grant = this.grants.get(id);
    if (grant === undefined || this.statusOf(grant, this.now()) !== "live") return "unknown";
    grant.autoAccept = on;
    return "ok";
  }

  /** Every grant this phone issued (its revoke revokes them, eval D1). Returns the ids. */
  revokeIssuer(deviceId: string): string[] {
    const ids: string[] = [];
    for (const grant of this.grants.values()) {
      if (grant.issuerDeviceId === deviceId) ids.push(grant.id);
    }
    for (const id of ids) this.grants.delete(id);
    return ids;
  }

  clear(): void {
    this.grants.clear();
  }

  /** Ids past `expiresAt`, or idle `≥ WEB_GRANT_IDLE_MS` with no live connection. */
  expired(now: number = this.now()): string[] {
    const ids: string[] = [];
    for (const grant of this.grants.values()) {
      if (this.statusOf(grant, now) !== "live") ids.push(grant.id);
    }
    return ids;
  }

  /** Drop every grant that is no longer live; returns the ids dropped. */
  sweep(now: number = this.now()): string[] {
    const ids = this.expired(now);
    for (const id of ids) this.grants.delete(id);
    return ids;
  }

  /** A connection under this grant opened: the idle clock stops. */
  connected(id: string): void {
    this.connections.set(id, (this.connections.get(id) ?? 0) + 1);
    const grant = this.grants.get(id);
    if (grant) grant.idleSince = undefined;
  }

  /** A connection under this grant closed: the idle clock starts at the last one. */
  disconnected(id: string): void {
    const left = (this.connections.get(id) ?? 0) - 1;
    if (left > 0) {
      this.connections.set(id, left);
      return;
    }
    this.connections.delete(id);
    const grant = this.grants.get(id);
    if (grant) grant.idleSince = this.now();
  }

  /** The LIVE grants, as copies (S3's `device/web_grants`), in issue order. */
  list(now: number = this.now()): WebGrant[] {
    const out: WebGrant[] = [];
    for (const grant of this.grants.values()) {
      if (this.statusOf(grant, now) !== "live") continue;
      out.push({
        ...grant,
        browserKey: Uint8Array.from(grant.browserKey),
        browserPqId: Uint8Array.from(grant.browserPqId),
      });
    }
    return out;
  }

  /** Does a connection under this grant live right now? */
  isConnected(id: string): boolean {
    return (this.connections.get(id) ?? 0) > 0;
  }

  /** Every grant held, live or not yet swept (tests). */
  size(): number {
    return this.grants.size;
  }

  private statusOf(grant: WebGrant, now: number): WebGrantStatus {
    if (now >= grant.expiresAt) return "expired";
    if (grant.idleSince !== undefined && now - grant.idleSince >= WEB_GRANT_IDLE_MS) return "idle";
    return "live";
  }
}
