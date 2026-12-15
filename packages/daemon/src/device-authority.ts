/**
 * Who may open a device connection, one instance per `serve` daemon
 * (docs/feat/device-pairing.md 9b) — the authority the `ws-server`'s `/e2e`
 * route asks, over the 9a store.
 *
 * Two jobs, deliberately separated:
 *
 * - `authorize(key)` is the Noise responder's gate: CHEAP and SIDE-EFFECT FREE
 *   (it runs on every message 1, replays included — P2). Before deciding it
 *   STATS the store and reloads on any change, so a revoke is honoured on the
 *   very next handshake, not at the next tick (F8). A known key is a device; an
 *   unknown key is a pairing-only connection, but only while a real pairing
 *   window is open (a fresh read: a phone that scans in the first second must
 *   not be refused, F1); anything else is denied.
 * - a POLL (default 1 s, injectable) that CLOSES sockets: the devices a revoke
 *   removed, and — after `devices reset` — every device, whose identities are
 *   gone anyway. `fs.watch` would be an accelerator only; it is not used,
 *   because it has no guarantee of delivery and the poll is what the contract
 *   promises ("within one tick").
 *
 * The verdict carries the reassembly cap (P1): a paired device gets the
 * responder's default, an admitted stranger a small one, because a pairing
 * connection should never be able to make the daemon buffer 32 MiB.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { samePqId } from "@tentacle/transport/noise";
import {
  ADOPTED_DIR,
  type DeviceIdentity,
  type DeviceProjectRef,
  type LiveClock,
  PQ_IDENTITY_FILENAME,
  deviceIdOf,
  hasLivePairing,
  readAdoptions,
  readIdentity,
  readRegistry,
} from "./device-store.ts";
import type { WebGrantScope, WebGrantStatus, WebGrantStore } from "./web-grants.ts";

/** A pairing connection's reassembly cap: 64 KiB, far below a device's 32 MiB (P1). */
export const PAIRING_MAX_MESSAGE_BYTES = 64 * 1024;
/** A paired device gets the responder's own default (an ordinary client). */
export const DEVICE_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
/**
 * A web grant's browser (docs/feat/web-grant-core.md §2): 1 MiB — enough for
 * any chat message, and S2 has no blob upload (the attachments slice revisits it).
 */
export const WEB_MAX_MESSAGE_BYTES = 1024 * 1024;
/** The `live`-map key prefix of a web grant's connections (a device id is bare hex). */
export const WEB_LIVE_PREFIX = "web:";
/** How often the poll looks for a changed store. */
export const DEVICE_POLL_INTERVAL_MS = 1_000;

/** An ALLOW: the two roles a device-route connection can have. */
export type DeviceAllow =
  | {
      readonly kind: "device";
      readonly id: string;
      /**
       * The registry entry's name (docs/fix/auto-accept-news-device.md): the
       * device that switched auto-accept on is NAMED from here, never from what
       * the client declared. Validated at pairing, unique per project.
       */
      readonly name: string;
      readonly allow: true;
      readonly maxMessageBytes: number;
      /**
       * A LEGACY entry no project has adopted yet (docs/feat/mobile-projects.md
       * §3): the route must `adoptLegacy` on the RESOLVE — and close the socket,
       * before any `Connection` exists, if another project won it.
       */
      readonly adopt?: true;
    }
  | { readonly kind: "pairing"; readonly allow: true; readonly maxMessageBytes: number }
  /** A browser key a LIVE web grant admits: one session, one scope (web client S2). */
  | {
      readonly kind: "web";
      readonly grantId: string;
      readonly sessionId: string;
      readonly scope: WebGrantScope;
      readonly allow: true;
      readonly maxMessageBytes: number;
    };

/** What `authorize` decided. `false` is the deny the responder turns into message 2. */
export type DeviceVerdict = DeviceAllow | false;

/** A live connection the authority may close (the ws-server's per-device entry). */
export interface DeviceClose {
  close(): void;
}

export interface DeviceAuthorityTimer {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const systemTimer: DeviceAuthorityTimer = {
  setInterval: (fn, ms) => {
    const handle = setInterval(fn, ms);
    // The poll is a housekeeping timer, never a reason to keep the process
    // alive: `serve`'s own listener decides that, and an un-unref'd interval
    // makes `bun test` (and a stopped daemon's caller) wait forever.
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export interface DeviceAuthorityOptions {
  /** The computer's config dir (`<configDir>/devices/` is the store). */
  readonly configDir: string;
  /**
   * The project THIS serve is (docs/feat/mobile-projects.md §2): `key` =
   * `projectKey(cwd)`. Required — there is no computer-wide mode: a device opens
   * a serve only if its entry is of this project (or a legacy entry this project
   * adopted, §3), and a stranger pairs only on a window of this project.
   */
  readonly project: DeviceProjectRef;
  /** Injectable for tests; default the process timers. */
  readonly timers?: DeviceAuthorityTimer;
  readonly pollIntervalMs?: number;
  /** Injectable clock (expiries are read against it only: F24). */
  readonly now?: () => number;
  /** Injectable pid liveness (a window whose `pair` died is not usable, F2). */
  readonly alive?: (pid: number) => boolean;
  /** Operator lines: `device-revoked <id8> closed=<n>`, `device-store-unreadable …`. */
  readonly onAudit?: (line: string) => void;
  /**
   * Called from the poll with the ids that left the registry (a revoke, or every
   * previous id on `devices reset`), independent of live sockets — `serve` drops
   * their sensor data here (docs/feat/mobile-sensors-daemon-store.md D6). Never
   * called for a broken store.
   */
  readonly onDevicesRemoved?: (ids: readonly string[]) => void;
  /**
   * The serve's web grants (docs/feat/web-grant-core.md §2), memory only. A
   * key one LIVE grant holds is admitted as `web`; the poll closes its
   * connections when the grant ends. Absent → no browser is ever admitted.
   */
  readonly webGrants?: WebGrantStore;
}

/** What a phone asks for in `device/web_grant`, decoded (the issuer is added from the principal). */
export interface WebGrantRequest {
  readonly browserKey: Uint8Array;
  readonly browserPqId: Uint8Array;
  readonly sessionId: string;
  readonly scope: WebGrantScope;
  readonly label: string;
  readonly origin: string;
  readonly ttlMs: number;
  /** Absent = false; a `read` scope refuses it (`auto-accept-scope`). */
  readonly autoAccept?: boolean;
}

export type WebGrantIssueOutcome =
  | {
      readonly ok: true;
      readonly grantId: string;
      readonly expiresAt: number;
      /** What the store STORED, echoed so a version skew is never a silent drop. */
      readonly autoAccept: boolean;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "ttl"
        | "issuer-cap"
        | "duplicate-key"
        | "registry-key"
        | "unavailable"
        | "auto-accept-scope";
    };

/** One `device/web_grants` row, minus the session title (the connection adds it). */
export interface WebGrantListing {
  readonly grantId: string;
  readonly label: string;
  readonly origin: string;
  readonly sessionId: string;
  readonly scope: WebGrantScope;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly connected: boolean;
  readonly mine: boolean;
  /** The live flag (docs/feat/web-grant-auto-accept.md). */
  readonly autoAccept: boolean;
}

/**
 * The phone's grant API a `Connection` reaches (S3). `serve`'s device route
 * passes its `DeviceAuthority`; the plain route, pod daemons and the worker
 * never do, so there the methods answer `MethodNotFound`.
 */
export interface WebGrantIssuer {
  issueWebGrant(issuerId: string, input: WebGrantRequest): WebGrantIssueOutcome;
  listWebGrants(callerId: string): WebGrantListing[];
  revokeWebGrant(grantId: string): boolean;
  /**
   * Switch one live grant's auto-accept. ON only by the issuing phone; OFF by
   * any device of the project (it only removes power). A `read` grant refuses
   * ON.
   */
  setWebGrantAutoAccept(
    callerId: string,
    grantId: string,
    on: boolean,
  ): "ok" | "unknown" | "not-issuer" | "scope";
  /** The single read the session makes: live AND flagged. */
  webGrantAutoAccept(grantId: string): boolean;
}

/** The grant id of a `web:<id>` live key, or `undefined` for a device id. */
function webGrantIdOf(liveKey: string): string | undefined {
  return liveKey.startsWith(WEB_LIVE_PREFIX) ? liveKey.slice(WEB_LIVE_PREFIX.length) : undefined;
}

interface Snapshot {
  /**
   * The ids valid HERE: entries of this project, and legacy entries this project
   * adopted. What `knows` and the revoke poll count (`wantsReachability`
   * counts these AND `adoptable`).
   */
  readonly devices: ReadonlySet<string>;
  /**
   * Each listed entry's name, by id, for `devices` AND `adoptable`
   * (docs/fix/auto-accept-news-device.md): what an `auto_accept` update names
   * as `by`. Validated single lines, unique per project.
   */
  readonly names: ReadonlyMap<string, string>;
  /**
   * Each listed entry's ML-DSA-65 fingerprint (registry v3, O6), by id, for
   * `devices` AND `adoptable`; `undefined` = a v1/v2 entry, "re-pair needed".
   */
  readonly pqIds: ReadonlyMap<string, Uint8Array | undefined>;
  /**
   * Legacy entries NO project has adopted yet: admitted as `device` with
   * `adopt: true` (the route binds them on the resolve). Counted by
   * `wantsReachability` (every serve dials the relay until one adopts it —
   * else a relay-only phone is never adopted, review round 1 F1), NOT by
   * `knows`.
   */
  readonly adoptable: ReadonlySet<string>;
  readonly identity: DeviceIdentity | undefined;
  /** The computer key's id: a change means every phone's pin is now wrong (F11). */
  readonly identityId: string | undefined;
  /** The store could not be read: everyone is denied until it can be (F14). */
  readonly broken: boolean;
}

/** A public key's device id (an identity is addressable the same way a device is). */
function idOf(identity: DeviceIdentity | undefined): string | undefined {
  return identity === undefined ? undefined : deviceIdOf(identity.publicKey);
}

const EMPTY: Snapshot = {
  devices: new Set(),
  names: new Map(),
  pqIds: new Map(),
  adoptable: new Set(),
  identity: undefined,
  identityId: undefined,
  broken: false,
};

/** Why a key was refused (the audit line's reason). */
export type DeviceRefusalReason = "revoked" | "unknown" | "mismatch" | "unavailable";
export interface DeviceRefusal {
  readonly id: string;
  readonly reason: DeviceRefusalReason;
}
/** Bound of the revoked-id set and of the refusal rate-limit map. */
const REFUSAL_CAP = 256;
/** One refusal line per id+reason per this long. */
const REFUSAL_REPEAT_MS = 60_000;

export class DeviceAuthority {
  private readonly store: string;
  /** This serve's project (§2): the scope of every verdict. */
  readonly project: DeviceProjectRef;
  private readonly timer: DeviceAuthorityTimer;
  private readonly now: () => number;
  /** `hasLivePairing`'s injected half: pid liveness (the clock is read per call). */
  private readonly clock: Omit<LiveClock, "now">;
  private readonly onAudit: ((line: string) => void) | undefined;
  private readonly onDevicesRemoved: ((ids: readonly string[]) => void) | undefined;
  private readonly webGrants: WebGrantStore | undefined;
  private readonly pollHandle: unknown;
  /** Every live connection, by device id (a device may hold several). */
  private readonly live = new Map<string, Set<DeviceClose>>();
  private stopped = false;
  /** What the last successful read said — the poll's "did anything change" base. */
  private snapshot: Snapshot = EMPTY;
  /** Ids listed since their last removal: what `onDevicesRemoved` may hold data for. */
  private readonly held = new Set<string>();
  /** Ids that left, waiting for the next poll to report them. */
  private readonly removed = new Set<string>();
  /**
   * Ids that left the registry during THIS process's lifetime, newest last
   * (cap 256, oldest dropped): what tells `revoked` from `unknown` in the
   * refusal line. In memory only: after a restart a revoked key reads `unknown`.
   */
  private readonly revokedIds = new Set<string>();
  /** `<id8> <reason>` -> last line time, for the refusal rate limit (bounded). */
  private readonly refusalSeen = new Map<string, number>();
  /** A read failure is worth ONE line per fault, not one per handshake (F14). */
  private readonly reported = new Set<"registry" | "identity">();
  /** One audit line per refused entry and reason (a replayed message 1 must not flood the log). */
  private readonly deniedReported = new Set<string>();

  constructor(options: DeviceAuthorityOptions) {
    this.store = options.configDir;
    this.project = { key: options.project.key, cwd: options.project.cwd };
    this.timer = options.timers ?? systemTimer;
    this.now = options.now ?? Date.now;
    this.clock = options.alive ? { alive: options.alive } : {};
    this.onAudit = options.onAudit;
    this.onDevicesRemoved = options.onDevicesRemoved;
    this.webGrants = options.webGrants;
    // Read once at construction: the static key must exist before any handshake,
    // and a broken store is reported before the first client rather than after.
    const initial = this.read();
    if (initial !== undefined) {
      this.adopt(initial);
    }
    const period = options.pollIntervalMs ?? DEVICE_POLL_INTERVAL_MS;
    this.pollHandle = this.timer.setInterval(() => this.poll(), period);
  }

  /** The static KEY new handshakes get, or `undefined` when the store cannot say. */
  staticKey(): Uint8Array | undefined {
    return this.snapshot.identity?.privateKey;
  }

  /** The identity itself (`name` is what `device/pair`'s result reports). */
  identity(): DeviceIdentity | undefined {
    return this.snapshot.identity;
  }

  /**
   * The Noise responder's verdict for `remoteStatic` and `remotePqId` (the
   * fingerprint of the ML-DSA-65 key message 1 carried, E2E v4). Side-effect
   * free: it reads the store, decides, and writes nothing (P2) — no `seen/`, no
   * sweep, no audit of a SUCCESS (the route does that on the resolve, where a
   * handshake really completed). A known key is admitted only with the
   * fingerprint its entry pinned (O6): an entry with none (v1/v2) is denied as
   * `device-needs-repair`, a different one as `device-pq-mismatch` — one
   * operator line each.
   */
  authorize(remoteStatic: Uint8Array, remotePqId: Uint8Array): DeviceVerdict {
    if (this.stopped) {
      return false;
    }
    this.refreshIfChanged();
    const snapshot = this.snapshot;
    if (snapshot.broken || snapshot.identity === undefined) {
      return false;
    }
    const id = deviceIdOf(remoteStatic);
    if (snapshot.devices.has(id) || snapshot.adoptable.has(id)) {
      const pinned = snapshot.pqIds.get(id);
      const refusal =
        pinned === undefined
          ? "device-needs-repair"
          : samePqId(pinned, remotePqId)
            ? undefined
            : "device-pq-mismatch";
      if (refusal !== undefined) {
        // Never a device: at most what a stranger may do (pair, while a window
        // of this project is open — the human's SAS then decides).
        if (this.hasWindow()) {
          return { kind: "pairing", allow: true, maxMessageBytes: PAIRING_MAX_MESSAGE_BYTES };
        }
        this.auditDenyOnce(refusal, id);
        return false;
      }
    }
    if (snapshot.devices.has(id)) {
      return {
        kind: "device",
        id,
        name: snapshot.names.get(id) ?? "",
        allow: true,
        maxMessageBytes: DEVICE_MAX_MESSAGE_BYTES,
      };
    }
    if (snapshot.adoptable.has(id)) {
      // A legacy key no project holds yet (§3). Nothing is WRITTEN here (P1):
      // the route adopts on the resolve, where a handshake really completed.
      return {
        kind: "device",
        id,
        name: snapshot.names.get(id) ?? "",
        allow: true,
        maxMessageBytes: DEVICE_MAX_MESSAGE_BYTES,
        adopt: true,
      };
    }
    // A web grant's browser key (§2): AFTER the registry (a registry key is
    // always a device, never a grant), BEFORE the pairing fallback. A key a
    // live grant holds with another ML-DSA fp is denied, never downgraded to
    // pairing (orchestrator decision 6). Still side-effect free: `match`
    // writes nothing; the deny line is the existing once-per-key audit.
    const web = this.webGrants?.match(remoteStatic, remotePqId, this.now());
    if (web === "pq-mismatch") {
      this.auditDenyOnce("web-pq-mismatch", id);
      return false;
    }
    // Its issuer must still be a device HERE: a phone a revoke removed takes
    // its grants with it on the very next handshake, not at the next tick.
    if (web !== undefined && snapshot.devices.has(web.issuerDeviceId)) {
      return {
        kind: "web",
        grantId: web.id,
        sessionId: web.sessionId,
        scope: web.scope,
        allow: true,
        maxMessageBytes: WEB_MAX_MESSAGE_BYTES,
      };
    }
    // An entry of ANOTHER project falls through: to this serve it is an
    // unknown key (pairing-only while a window of this project is open).
    // Registering a device is a SINGLE-use code plus the human's `y` (9c); until
    // then an unknown key may do exactly one thing: pair.
    if (this.hasWindow()) {
      return { kind: "pairing", allow: true, maxMessageBytes: PAIRING_MAX_MESSAGE_BYTES };
    }
    return false;
  }

  /**
   * Why `authorize` just refused `remoteStatic`: for ONE audit line, never a
   * decision. Read-only (no store write, no audit); the id is derived from the
   * key, so it works even when the store is broken. `revoked` is known only for
   * a key that left the registry while this process ran.
   */
  refusalOf(remoteStatic: Uint8Array): DeviceRefusal {
    const id = deviceIdOf(remoteStatic);
    const snapshot = this.snapshot;
    if (this.stopped || snapshot.broken || snapshot.identity === undefined) {
      return { id, reason: "unavailable" };
    }
    if (snapshot.devices.has(id) || snapshot.adoptable.has(id)) {
      return { id, reason: "mismatch" };
    }
    return { id, reason: this.revokedIds.has(id) ? "revoked" : "unknown" };
  }

  /** The refusal line `device-refused <id8> <reason>`, once per id+reason per minute. */
  auditRefusal(refusal: DeviceRefusal): void {
    const key = `${refusal.id.slice(0, 8)} ${refusal.reason}`;
    const at = this.now();
    const last = this.refusalSeen.get(key);
    if (last !== undefined && at - last < REFUSAL_REPEAT_MS) {
      return;
    }
    this.refusalSeen.delete(key);
    this.refusalSeen.set(key, at);
    if (this.refusalSeen.size > REFUSAL_CAP) {
      const oldest = this.refusalSeen.keys().next().value;
      if (oldest !== undefined) this.refusalSeen.delete(oldest);
    }
    this.onAudit?.(`device-refused ${key}`);
  }

  /** How many refusal keys the rate limit holds (a test's bound check). */
  refusalTrackedCount(): number {
    return this.refusalSeen.size;
  }

  /**
   * Does anything want this daemon REACHABLE right now — a paired device, or an
   * open pairing window? The mobile relay link dials out only while this is true
   * (docs/feat/mobile-relay.md R4, Owner Q1: a user who never pairs never
   * contacts the relay).
   *
   * READ-ONLY and side-effect free, like `authorize`: it re-reads the store
   * (a device paired a second ago counts immediately) and writes nothing — no
   * `seen/`, no audit. A broken store answers `false`: with nothing readable
   * there is nobody to be reachable for, and the link must not stay dialled out
   * on a guess.
   */
  wantsReachability(): boolean {
    if (this.stopped) {
      return false;
    }
    this.refreshIfChanged();
    if (this.snapshot.broken) {
      return false;
    }
    // An unadopted legacy entry counts too (review round 1 F1): today's phone
    // may reach its computer ONLY through the relay (cellular, or the old
    // direct port is gone), and adoption needs a completed handshake — so every
    // serve stays reachable for it until one project adopts it (Q3).
    return this.snapshot.devices.size > 0 || this.snapshot.adoptable.size > 0 || this.hasWindow();
  }

  /**
   * This computer's own name: the pairing identity's (`tentacle pair --name`,
   * else `hostname()`), the same name the phone shows for it. What a loopback
   * TUI's auto-accept flip is named by (`docs/fix/auto-accept-news-device.md`).
   * `undefined` when the identity is unreadable — the caller falls back.
   */
  computerName(): string | undefined {
    this.refreshIfChanged();
    return this.snapshot.identity?.name;
  }

  /**
   * Does the authority's snapshot list this device right now? The push-time
   * check (docs/feat/mobile-push.md F14): a device a revoke removed is not
   * pushed to, even if a daemon re-wrote its registration in a race. Read-only
   * and side-effect free, like `authorize` (a fresh read, so a revoke counts
   * at once).
   */
  knows(id: string): boolean {
    if (this.stopped) {
      return false;
    }
    this.refreshIfChanged();
    return !this.snapshot.broken && this.snapshot.devices.has(id);
  }

  /** Track a live connection so a revoke can close it. Returns the inverse of `unregister`. */
  register(id: string, close: DeviceClose): void {
    const set = this.live.get(id);
    if (set?.has(close)) {
      return;
    }
    // A web grant's connection also stops its idle clock (§2).
    const grant = webGrantIdOf(id);
    if (grant !== undefined) this.webGrants?.connected(grant);
    if (set) {
      set.add(close);
      return;
    }
    this.live.set(id, new Set([close]));
  }

  /** The connection is gone (closed by the peer, the server or a revoke). */
  unregister(id: string, close: DeviceClose): void {
    this.forget(id, close);
    const set = this.live.get(id);
    if (!set) {
      return;
    }
    set.delete(close);
    if (set.size === 0) {
      this.live.delete(id);
    }
  }

  /**
   * Revoke one web grant and close its connections NOW, not at the next tick
   * (the API the phone's revoke, S3/S6, calls). Returns whether it existed.
   */
  revokeWebGrant(grantId: string): boolean {
    const existed = this.webGrants?.revoke(grantId) ?? false;
    this.closeWeb(`${WEB_LIVE_PREFIX}${grantId}`, "revoked");
    return existed;
  }

  /**
   * Mint a grant for `issuerId` (docs/feat/web-grant-pairing.md §3). The
   * issuer is the CALLING connection's device principal, never a parameter.
   * A key in this project's registry (or adoptable) is refused: `authorize`
   * checks the registry first, so such a grant would never admit anyone.
   * Audits ids only — never keys, labels or origins.
   */
  issueWebGrant(issuerId: string, input: WebGrantRequest): WebGrantIssueOutcome {
    if (this.webGrants === undefined) {
      return { ok: false, reason: "unavailable" };
    }
    this.refreshIfChanged();
    const id = deviceIdOf(input.browserKey);
    if (this.snapshot.devices.has(id) || this.snapshot.adoptable.has(id)) {
      return { ok: false, reason: "registry-key" };
    }
    // A read grant starts no turn, so it never carries the flag (decision 4).
    if (input.autoAccept === true && input.scope === "read") {
      return { ok: false, reason: "auto-accept-scope" };
    }
    const issued = this.webGrants.issue({ ...input, issuerDeviceId: issuerId });
    if (!issued.ok) {
      return issued;
    }
    const grant = issued.grant;
    const hours = Math.round(((grant.expiresAt - grant.issuedAt) / 3_600_000) * 10) / 10;
    this.onAudit?.(
      `web-grant ${grant.id.slice(0, 8)} by ${issuerId.slice(0, 8)} scope=${grant.scope} ttl=${hours}h`,
    );
    return {
      ok: true,
      grantId: grant.id,
      expiresAt: grant.expiresAt,
      autoAccept: grant.autoAccept,
    };
  }

  /** The LIVE grants on this daemon, `mine` = issued by `callerId` (decision 2: list spans the daemon). */
  listWebGrants(callerId: string): WebGrantListing[] {
    const store = this.webGrants;
    if (store === undefined) {
      return [];
    }
    return store.list(this.now()).map((grant) => ({
      grantId: grant.id,
      label: grant.label,
      origin: grant.origin ?? "unknown",
      sessionId: grant.sessionId,
      scope: grant.scope,
      issuedAt: grant.issuedAt,
      expiresAt: grant.expiresAt,
      connected: store.isConnected(grant.id),
      mine: grant.issuerDeviceId === callerId,
      autoAccept: grant.autoAccept,
    }));
  }

  /**
   * Switch one live grant's auto-accept (docs/feat/web-grant-auto-accept.md).
   * ON requires the issuing phone; OFF is allowed to any device of the project
   * (removing power is never a risk, same reach as revoke). A `read` grant
   * refuses every switch.
   */
  setWebGrantAutoAccept(
    callerId: string,
    grantId: string,
    on: boolean,
  ): "ok" | "unknown" | "not-issuer" | "scope" {
    const store = this.webGrants;
    const grant = store?.get(grantId);
    if (
      store === undefined ||
      grant === undefined ||
      store.status(grantId, this.now()) !== "live"
    ) {
      return "unknown";
    }
    if (grant.scope === "read") return "scope";
    if (on && grant.issuerDeviceId !== callerId) return "not-issuer";
    return store.setAutoAccept(grantId, on);
  }

  /**
   * The ONE read the session makes (docs/feat/web-grant-auto-accept.md): the
   * grant is live AND flagged. Read live on every permission evaluation, so a
   * switch-off, revoke or expiry applies to the next ask.
   */
  webGrantAutoAccept(grantId: string): boolean {
    const store = this.webGrants;
    if (store === undefined) return false;
    const grant = store.get(grantId);
    if (grant === undefined || store.status(grantId, this.now()) !== "live") return false;
    return grant.autoAccept === true;
  }

  /** The config dir this authority reads (`<configDir>/devices/`), for the route's `seen/`. */
  get configDir(): string {
    return this.store;
  }

  /** Live connections across every device (tests and the audit line). */
  liveCount(): number {
    let total = 0;
    for (const set of this.live.values()) total += set.size;
    return total;
  }

  stop(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.timer.clearInterval(this.pollHandle);
    this.live.clear();
  }

  // -------------------------------------------------------------------------
  // internals
  // -------------------------------------------------------------------------

  /**
   * Re-read the store when its files changed since the last read. `authorize`
   * and the poll both go through this, so `authorize` alone honours a revoke
   * (F8) and the poll adds only the closing of live sockets.
   */
  private refreshIfChanged(): void {
    const next = this.read();
    if (next === undefined) {
      return; // unchanged
    }
    this.adopt(next);
  }

  /**
   * Replace the snapshot and note who left. Done HERE, not in the poll: any
   * reader (`authorize`, `knows`, `wantsReachability`) may be the first to see
   * a change, and the poll would then find nothing to diff (S2 D6). A reset
   * drops everyone; a broken store drops nobody (F14) and forgets nobody.
   */
  private adopt(next: Snapshot): void {
    const reset = next.identityId !== this.snapshot.identityId;
    this.snapshot = next;
    for (const id of this.held) {
      if (reset || !(next.broken || next.devices.has(id) || next.adoptable.has(id))) {
        this.held.delete(id);
        this.removed.add(id);
        this.revokedIds.delete(id);
        this.revokedIds.add(id);
        if (this.revokedIds.size > REFUSAL_CAP) {
          const oldest = this.revokedIds.values().next().value;
          if (oldest !== undefined) this.revokedIds.delete(oldest);
        }
      }
    }
    for (const id of [...next.devices, ...next.adoptable]) {
      this.held.add(id);
    }
  }

  /** The current store, or `undefined` when nothing changed since the last read. */
  private read(): Snapshot | undefined {
    const stamp = this.storeStamp();
    if (stamp !== undefined && stamp === this.stamp) {
      return undefined;
    }
    this.stamp = stamp;
    const registry = readRegistry(this.store);
    const identity = readIdentity(this.store);
    // No identity (or no `identity-pq.json`, O3) = every device denied.
    const identityValue = identity.ok ? identity.identity : undefined;
    if (!identity.ok) {
      // Its own line, once: a fresh computer (nothing to do — `serve` creates
      // it) reads differently from a damaged file the human must fix (F26). A
      // missing `identity-pq.json` names `tentacle pair` (O3).
      this.reportOnce("identity", identity.path, identity.reason);
    }
    if (!registry.ok) {
      this.reportOnce("registry", registry.path, registry.reason);
      // An unreadable or unknown-version registry is NEVER rewritten here: the
      // human fixes it or runs `devices reset` (F14).
      return {
        devices: new Set(),
        names: new Map(),
        pqIds: new Map(),
        adoptable: new Set(),
        identity: identityValue,
        identityId: idOf(identityValue),
        broken: true,
      };
    }
    // The scope (§2): mine, legacy adopted by me, legacy adoptable — and
    // nothing else. An unreadable adoption record counts as "bound elsewhere"
    // (F16): it can only deny.
    const mine = this.project.key;
    const adoptions = readAdoptions(this.store);
    const devices = new Set<string>();
    const adoptable = new Set<string>();
    const names = new Map<string, string>();
    const pqIds = new Map<string, Uint8Array | undefined>();
    for (const device of registry.registry.devices) {
      pqIds.set(device.id, device.pqId);
      names.set(device.id, device.name);
      if (device.project !== undefined) {
        if (device.project.key === mine) devices.add(device.id);
        continue;
      }
      const adoption = adoptions.get(device.id);
      if (adoption === undefined) {
        adoptable.add(device.id);
      } else if (adoption.kind === "bound" && adoption.project.key === mine) {
        devices.add(device.id);
      }
    }
    return {
      devices,
      names,
      pqIds,
      adoptable,
      identity: identityValue,
      identityId: idOf(identityValue),
      broken: false,
    };
  }

  private auditDenyOnce(
    what: "device-needs-repair" | "device-pq-mismatch" | "web-pq-mismatch",
    id: string,
  ): void {
    const key = `${what} ${id}`;
    if (this.deniedReported.has(key)) {
      return;
    }
    this.deniedReported.add(key);
    this.onAudit?.(`${what} ${id.slice(0, 8)}`);
  }

  /** A change stamp for the two files that decide access (cheap: two stats). */
  private stamp: string | undefined;

  private storeStamp(): string | undefined {
    // Deliberately filesystem stats, not contents: a revoke must be visible
    // before the next handshake, and reading+parsing the registry on every
    // authorize would be work a replayed message 1 could multiply.
    const parts: string[] = [];
    // The adoption DIRECTORY too (§3): its mtime moves when a record is created
    // or removed, so an adoption by another serve is seen on the next handshake.
    for (const name of ["registry.json", "identity.json", PQ_IDENTITY_FILENAME, ADOPTED_DIR]) {
      try {
        const s = statSync(join(this.store, "devices", name));
        parts.push(`${s.mtimeMs}:${s.size}`);
      } catch {
        parts.push("-");
      }
    }
    return parts.join("|");
  }

  private reportOnce(what: "registry" | "identity", path: string, reason: string): void {
    if (this.reported.has(what)) {
      return;
    }
    this.reported.add(what);
    this.onAudit?.(`device-store-unreadable ${path}: ${reason}`);
  }

  /** Is a pairing window open right now? A FRESH, side-effect-free read (P2). */
  private hasWindow(): boolean {
    return (
      // The time is read HERE, never captured: a window's expiry is judged
      // against the clock at this call (F24), and `alive` must reach the read.
      // Only a window OF THIS PROJECT (§2, F12): another folder's `pair` admits
      // nobody here.
      hasLivePairing(this.store, {
        ...this.clock,
        now: this.now(),
        project: this.project.key,
      }) !== undefined
    );
  }

  /**
   * One poll tick: re-read the store, then close what may no longer live. A
   * connection whose device is gone (a revoke) and — this falls out of the
   * same rule — every device connection after `devices reset`, whose registry
   * is empty. `closed=<n>` is what the operator's line reports.
   */
  private poll(): void {
    if (this.stopped) {
      return;
    }
    const previousIdentity = this.snapshot.identityId;
    this.refreshIfChanged();
    const { devices, adoptable, broken, identityId } = this.snapshot;
    // `devices reset`: the computer's key changed, so every phone's pinned key
    // is now wrong and every live connection is worthless — all of them go
    // (F11), whatever the registry still lists (this does not depend on the
    // CLI emptying it first).
    const reset = identityId !== previousIdentity;
    // A removed device's data must not outlive its pairing (S2 D6) — whether or
    // not it has a live socket, and whoever read the change first (`adopt`).
    const gone = [...this.removed];
    if (gone.length > 0) {
      this.removed.clear();
      try {
        this.onDevicesRemoved?.(gone);
      } catch {
        // A throwing subscriber must never stop the sockets from closing.
      }
    }
    // Web grants (§2), the same tick: a removed phone's grants go with it, a
    // reset ends them all; then every `web:` connection whose grant is no
    // longer live closes; then the dead grants are dropped.
    if (this.webGrants !== undefined) {
      if (reset) this.webGrants.clear();
      for (const id of gone) this.webGrants.revokeIssuer(id);
    }
    let closed = 0;
    for (const [id, set] of [...this.live]) {
      const grant = webGrantIdOf(id);
      if (grant !== undefined) {
        const status = this.webStatus(grant);
        if (status !== "live") closed += this.closeWeb(id, status);
        continue;
      }
      // A broken store keeps today's connections (F14 says deny, not kill):
      // the sockets already authenticated, and dropping them would end turns
      // over a file the human is about to fix.
      // `adoptable`: a legacy socket mid-adoption (its record is being written).
      // Once ANOTHER project adopts it, it is in neither set and closes here (F11).
      if (!reset && (broken || devices.has(id) || adoptable.has(id))) {
        continue;
      }
      const entries = [...set];
      this.live.delete(id);
      closed += entries.length;
      // The line goes out BEFORE the sockets are closed: `close()` runs the
      // ws-server's teardown synchronously enough to unregister this very
      // entry, and an audit line must not depend on that ordering.
      this.onAudit?.(
        reset
          ? `device-reset ${id.slice(0, 8)} closed=${entries.length}`
          : `device-revoked ${id.slice(0, 8)} closed=${entries.length}`,
      );
      for (const connection of entries) {
        connection.close();
      }
    }
    this.webGrants?.sweep(this.now());
    if (closed === 0) {
      return;
    }
  }

  /**
   * A web grant's liveness as the AUTHORITY sees it: the store's verdict, and
   * "issuer-gone" when its phone is no longer a device here (a broken store
   * keeps today's connections, F14 — the grant itself still expires).
   */
  private webStatus(grantId: string): WebGrantStatus | "issuer-gone" {
    const store = this.webGrants;
    if (store === undefined) return "revoked";
    const status = store.status(grantId, this.now());
    if (status !== "live") return status;
    const grant = store.get(grantId);
    if (
      grant !== undefined &&
      !this.snapshot.broken &&
      !this.snapshot.devices.has(grant.issuerDeviceId)
    ) {
      store.revoke(grantId);
      return "issuer-gone";
    }
    return "live";
  }

  /** Close every connection under one `web:<id>` key, audit line first. Returns how many. */
  private closeWeb(liveKey: string, reason: string): number {
    const set = this.live.get(liveKey);
    if (set === undefined) return 0;
    const entries = [...set];
    this.live.delete(liveKey);
    const grant = webGrantIdOf(liveKey);
    if (grant !== undefined) {
      for (const _ of entries) this.webGrants?.disconnected(grant);
    }
    this.onAudit?.(
      `web-grant-ended ${(grant ?? "").slice(0, 8)} reason=${reason} closed=${entries.length}`,
    );
    for (const connection of entries) {
      connection.close();
    }
    return entries.length;
  }

  /** A web connection leaving the live map stops counting toward its grant (the idle clock). */
  private forget(liveKey: string, close: DeviceClose): void {
    const grant = webGrantIdOf(liveKey);
    if (grant !== undefined && this.live.get(liveKey)?.has(close)) {
      this.webGrants?.disconnected(grant);
    }
  }
}
