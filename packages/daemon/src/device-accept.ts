import type { ByteCarrier, CarrierFrame } from "@tentacle/transport";
import {
  type AuthorizeVerdict,
  E2E_CHANNEL_VERSION,
  type NoiseError,
  noiseResponder,
  pqIdOf,
  systemRandom,
} from "@tentacle/transport/noise";
/**
 * The device path, independent of how the frames reach it
 * (docs/feat/mobile-relay.md R3): run the Noise responder on a
 * `ByteCarrier` (E2E v2: binary frames), and only once it RESOLVES build the (unchanged)
 * `Connection` on the resolved channel.
 *
 * It used to live inside `ws-server`'s `openDevice`, coupled to a Bun socket
 * only as an identity key: `pending.set(ws, …)`, `connections.set(ws, …)`,
 * `ws.data.release = …`. Nothing that authenticates or builds state ever
 * touched the socket, so every one of those is a caller-supplied hook here
 * (`onSettled`, `onConnection`, the returned `release`) and the direct `/e2e`
 * route behaves exactly as before — its own tests are the proof (AGENTS §9).
 * That is what makes the mobile relay "one more transport": its accept leg is
 * a `ByteCarrier` too, and no second authentication or session path exists
 * (§7 one session path).
 *
 * Everything the device route promises stays here: a replayed message 1 builds
 * nothing and records nothing (F4/P2), a revoke closes the live connection
 * through the authority's handle, a pairing connection lives only while a
 * pairing window does (F16), and a socket that closed between the confirm and
 * the build leaves no orphan `Connection` (F22).
 */
import { bunPq } from "@tentacle/transport/pq-bun";
import { Connection, type ConnectionPrincipal, type HooksTrustPrecheck } from "./connection.ts";
import {
  type DeviceAllow,
  type DeviceAuthority,
  type DeviceClose,
  type DeviceRefusal,
  WEB_LIVE_PREFIX,
} from "./device-authority.ts";
import { adoptLegacy, hasLivePairing, touchSeen } from "./device-store.ts";
import { PairHandler } from "./pairing-handler.ts";
import type { SessionHost } from "./session-host.ts";

/**
 * The principal an ALLOWED verdict becomes, fixed for the socket's life. A
 * device is NAMED from its registry entry, never from its `initialize` (a
 * `by` otherwise spoofable, docs/fix/auto-accept-news-device.md); `undefined`
 * is a pairing verdict, whose `PairHandler` is built per socket by the caller.
 */
export function principalOf(verdict: DeviceAllow): ConnectionPrincipal | undefined {
  if (verdict.kind === "device") {
    return {
      kind: "device",
      id: verdict.id,
      ...(verdict.name === "" ? {} : { name: verdict.name }),
    };
  }
  if (verdict.kind === "web") {
    return {
      kind: "web",
      grantId: verdict.grantId,
      sessionId: verdict.sessionId,
      scope: verdict.scope,
    };
  }
  return undefined;
}

/** How often a pairing-only connection checks its window is still open (a poll, not a deadline). */
export const PAIRING_CHECK_MS = 1_000;
/** Max inbound frame size accepted before parsing, unless the caller overrides it. */
export const DEFAULT_MAX_FRAME_BYTES = 8 * 1024 * 1024; // 8 MiB

export interface AcceptDeviceDeps {
  /** The authority the handshake asks over the device store. */
  readonly authority: DeviceAuthority;
  readonly sessionHost: SessionHost;
  /**
   * Has the channel already closed? The F22 race check: a channel closed
   * between the confirm and the build must not leave an attached `Connection`
   * (the channel's close handler already fired and will never call back).
   * Required, not optional: a caller that cannot answer would silently keep the
   * orphan this guards against.
   */
  readonly isClosed: () => boolean;
  readonly onError?: (error: Error) => void;
  /** One line per handshake outcome, for the operator. */
  readonly onAudit?: (line: string) => void;
  /**
   * One wrong pairing code (docs/feat/review-pairing-code.md): the review
   * computer's persistent budget. Forwarded to every `PairHandler` this call
   * builds; a normal daemon leaves it unset.
   */
  readonly onWrongPairingCode?: () => void;
  readonly maxFrameBytes?: number;
  /**
   * The host's own project-hooks answer, before the prompting client is asked
   * (docs/feat/serve-mcp.md S4): a phone turn asks the HOST's trust first.
   */
  readonly hooksTrustPrecheck?: HooksTrustPrecheck;
  /** How often a pairing-only connection re-checks its window (`PAIRING_CHECK_MS`). */
  readonly pairingCheckMs?: number;
  /**
   * This responder exists ONLY to pair (docs/feat/pair-offline.md OD1): a phone
   * that already holds a device entry is closed before any `Connection` exists,
   * so a `pair` with no daemon running can never serve a session. The `pairing`
   * principal's own method gate already refuses everything but
   * `device/pair` — this is the other half, for devices that never become
   * `pairing` at all.
   */
  readonly pairingOnly?: boolean;
  /**
   * The `PairHandler` of a leg this call admitted as a PAIRING connection, so a
   * caller that IS the whole computer at that moment (the pairing-only responder
   * `tentacle pair` runs offline) can let the answer reach the wire before its
   * teardown closes the leg: `PairHandler.answered()`. A daemon never sets it —
   * the daemon outlives the exchange.
   */
  readonly onPairingHandler?: (pair: PairHandler) => void;
  /**
   * Called EXACTLY once, when the handshake reached a terminal outcome — no
   * identity, resolved, or rejected — whether or not it was before or after the
   * channel closed. The caller's own bookkeeping (the `serve` route's pending
   * map and handshake-limiter slot) hangs here, so a socket that never answers
   * can never hold a slot forever.
   */
  readonly onSettled?: () => void;
  /**
   * The connection the handshake built, handed to the caller so it can close it
   * when its own transport goes away (the direct route's socket close does
   * that: `Connection.close()` is what detaches its sessions).
   */
  readonly onConnection?: (connection: Connection) => void;
}

/**
 * The audit line for a handshake violation. A version skew names both versions
 * and the side to update, so the operator reads "update the app" rather than a
 * bare violation (docs/feat/noise-binary-carrier.md §3). The remote version is
 * unauthenticated (an on-path party can forge it): a hint, never a decision.
 */
export function violationAudit(error: NoiseError): string {
  if (error.kind === "version-mismatch" && error.remoteVersion !== undefined) {
    const remote = error.remoteVersion;
    const hint = remote < E2E_CHANNEL_VERSION ? "update the app" : "update tentacle";
    return `e2e-version-mismatch remote=${remote} local=${E2E_CHANNEL_VERSION} (${hint})`;
  }
  return `e2e-violation ${error.kind}`;
}

/** The handle returned by `acceptDevice`. */
export interface DeviceAccept {
  /**
   * Teardown once the transport is gone: stop the pairing watcher and drop the
   * authority's handle, so a later revoke cannot touch this connection, and so
   * nothing (a timer included) outlives the transport. Safe to call at any time
   * and more than once: the work is idempotent, but it is not a latch — a call
   * made BEFORE the handshake resolves only does what exists at that moment,
   * and the F22 close-up at the build does the rest (R3 review 1).
   */
  release(): void;
}

/**
 * Accept one device connection on `channel`: the Noise handshake IS the
 * authentication (no token, no Origin check — a phone sends an Origin).
 */
export function acceptDevice(channel: ByteCarrier, deps: AcceptDeviceDeps): DeviceAccept {
  const { authority } = deps;
  const identity = authority.staticKey();
  // The whole identity, not just its private key: the pairing result names the
  // computer (`{ id, name }`), and the SAS is computed from its key.
  const computer = authority.identity();
  if (identity === undefined || computer === undefined) {
    // No usable identity (an unreadable store, F14/F26): nothing can be
    // authenticated, so the channel is closed rather than left half-open — and
    // the caller's slot goes back HERE, since no handshake will ever settle to
    // release it. Skipping this leaks a slot per dial and 429s every device
    // until a restart (production `maxConcurrent` is 32).
    deps.onAudit?.("e2e-no-identity");
    deps.onSettled?.();
    channel.close();
    return { release: () => {} };
  }
  let settled = false;
  // Every outcome ends the caller's bookkeeping EXACTLY once: an unanswered
  // channel must not hold a slot forever.
  const settle = (): void => {
    if (settled) return;
    settled = true;
    deps.onSettled?.();
  };
  // The verdict of the handshake that actually completed: `authorize` runs on
  // every message 1 and a revoke could land between the two calls, so the
  // decision is captured rather than asked for again.
  let admitted: DeviceAllow | undefined;
  let refused: DeviceRefusal | undefined;
  // Set only for a pairing connection: its window watcher's stopper.
  let stopWatcher: (() => void) | undefined;
  // The teardown's work is IDEMPOTENT (clearing an already-cleared stopper,
  // unregistering a handle the authority's set no longer holds), so it needs no
  // once-latch: a latch would be wrong here, because a `release()` that arrives
  // BEFORE the handshake resolves (the caller's socket `close` handler does
  // exactly that) would then swallow the later F22 close-up, and the handle the
  // build registers would be unregistered by nobody — the authority would keep
  // a dead handle for the process's life, and a pairing watcher would keep
  // auditing `pairing-closed` every tick (R3 review 1).
  let built: { connection: Connection; handle: DeviceClose; id?: string } | undefined;
  const teardown = (): void => {
    stopWatcher?.();
    stopWatcher = undefined;
    if (built?.id !== undefined) {
      authority.unregister(built.id, built.handle);
    }
    // The caller IS the connection's transport, and this is its one teardown
    // (docs/feat/mobile-push.md P7/F17): the relay leg's socket close calls
    // exactly this `release`, and the DIRECT route's socket close calls it via
    // the ws-server. Without closing here, a phone that goes away on the relay
    // path leaves its `Connection` open — its session keeps counting an
    // attachment that is gone, so `recheckAsks` never re-decides and a phone
    // locked mid-grace is never pushed to (F17 inverts). `Connection.close()`
    // is idempotent and drops every attachment, which is what `detach` needs.
    built?.connection.close();
  };
  // The computer's ML-DSA-65 public key is DERIVED from its seed (async, memoized
  // per seed — docs/feat/pq-identity.md O3), so frames that arrive meanwhile are
  // held, never dropped: a carrier has ONE handler and no buffer of its own.
  const held = holdFrames(channel);
  const seed = computer.pqSeed;
  computerPq(seed).then(
    (pq) => {
      noiseResponder(held, {
        staticKey: identity,
        random: systemRandom,
        // The computer's own ML-KEM: Bun's BoringSSL, never noble (O1/O4).
        kem: bunPq,
        // Its own ML-DSA-65 (E2E v4): the seed never leaves this process.
        identity: {
          publicKey: pq.publicKey,
          sign: (message, context) => bunPq.sigSign(seed, message, context),
        },
        verify: bunPq.sigVerify,
        authorize: (remoteStatic, remotePqId) => {
          const verdict = authority.authorize(remoteStatic, remotePqId);
          if (verdict !== false) admitted = verdict;
          else refused = authority.refusalOf(remoteStatic);
          return verdict as AuthorizeVerdict;
        },
        onViolation: (error) => deps.onAudit?.(violationAudit(error)),
      }).then(
        (secure) => {
          settle();
          const verdict = admitted;
          if (verdict === undefined) {
            // Resolved with no allow recorded: only a bug here could do that.
            channel.close();
            return;
          }
          // A pairing-only responder (docs/feat/pair-offline.md OD1) hosts no
          // sessions at all: a phone whose key the registry ALREADY holds — an
          // ordinary paired device, or one paired in an earlier window — is closed
          // here, before a `Connection` exists, so not one frame of its reaches the
          // session host. Mutation: drop this branch and `pair` (holding the store
          // lock, off the daemon's own path) answers a live device.
          if (verdict.kind === "device" && deps.pairingOnly === true) {
            deps.onAudit?.(`device-refused-pairing-only ${verdict.id.slice(0, 8)}`);
            channel.close();
            return;
          }
          // Nor a browser (docs/feat/web-grant-core.md §3): it hosts no session to grant.
          if (verdict.kind === "web" && deps.pairingOnly === true) {
            deps.onAudit?.(`web-refused-pairing-only ${verdict.grantId.slice(0, 8)}`);
            channel.close();
            return;
          }
          // A LEGACY key no project held when `authorize` ran (docs/feat/
          // mobile-projects.md §3): bind it to THIS project now that a handshake
          // really completed (P1: never in `authorize`). One winner computer-wide
          // (exclusive create); a loser — or a store that cannot record it — is
          // closed HERE, before a `Connection` exists, so not one frame of it is
          // ever dispatched. Its later dials are denied by `authorize` (the
          // snapshot now sees the record).
          if (verdict.kind === "device" && verdict.adopt === true) {
            const adopted = adoptLegacy(authority.configDir, verdict.id, authority.project);
            if (!adopted.ok) {
              deps.onAudit?.(
                adopted.reason === "elsewhere"
                  ? `legacy-device-bound-elsewhere ${verdict.id.slice(0, 8)} ${adopted.project?.key ?? "unreadable"}`
                  : `legacy-device-adopt-failed ${verdict.id.slice(0, 8)}`,
              );
              channel.close();
              return;
            }
            if (adopted.created) {
              deps.onAudit?.(
                `legacy-device-adopted ${verdict.id.slice(0, 8)} ${authority.project.key}`,
              );
            }
          }
          const mapped = principalOf(verdict);
          let principal: ConnectionPrincipal;
          if (mapped === undefined) {
            // The handler is per CONNECTION: its attempt cap (5 wrong codes)
            // belongs to the socket, and the key it registers is the one THIS
            // handshake authenticated (F18: `device/pair`'s params carry no key at
            // all).
            const pair = new PairHandler({
              configDir: authority.configDir,
              // The window, the claim and the result are THIS serve's project's
              // (docs/feat/mobile-projects.md §2/§4).
              project: authority.project,
              identity: computer,
              computerPqId: pq.pqId,
              remoteStatic: secure.remoteStatic,
              remotePqId: secure.remotePqId,
              ...(deps.onAudit ? { onAudit: deps.onAudit } : {}),
              ...(deps.onWrongPairingCode ? { onWrongCode: deps.onWrongPairingCode } : {}),
              close: () => channel.close(),
            });
            principal = { kind: "pairing", pair };
            // Handed out BEFORE any `device/pair` can arrive (`Connection` is built
            // below), so a teardown that owns this leg can wait for the answer
            // (docs/feat/pair-offline.md Review round 1).
            deps.onPairingHandler?.(pair);
          } else {
            principal = mapped;
          }
          // Built on the RESOLVED secure channel, exactly as the plain route builds
          // it on the raw socket: `Connection` is unchanged and never learns there
          // was a handshake (§7 one session path).
          const connection = new Connection(secure, deps.sessionHost, deps.onError, {
            maxFrameBytes: deps.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES,
            principal,
            // The phone's grant API (S3). Every device-route connection gets it;
            // `Connection` still refuses any principal but `device`.
            webGrants: authority,
            ...(deps.hooksTrustPrecheck ? { hooksTrustPrecheck: deps.hooksTrustPrecheck } : {}),
          });
          // ONE handle for this connection: the authority holds it for a revoke,
          // and every teardown path unregisters this same object, so a revoke's
          // later `unregister` can never touch a different connection.
          const handle: DeviceClose = {
            close: () => {
              connection.close();
              channel.close();
            },
          };
          built = {
            connection,
            handle,
            ...(verdict.kind === "device"
              ? { id: verdict.id }
              : verdict.kind === "web"
                ? { id: `${WEB_LIVE_PREFIX}${verdict.grantId}` }
                : {}),
          };
          deps.onConnection?.(connection);
          if (verdict.kind === "device") {
            authority.register(verdict.id, handle);
            touchSeen(authority.configDir, verdict.id);
            deps.onAudit?.(`device-open ${verdict.id.slice(0, 8)}`);
          } else if (verdict.kind === "web") {
            // Under `web:<grantId>` (never a registry id): the poll closes it
            // when the grant ends. No `touchSeen` — not a registry device.
            authority.register(`${WEB_LIVE_PREFIX}${verdict.grantId}`, handle);
            deps.onAudit?.(`web-open ${verdict.grantId.slice(0, 8)}`);
          } else {
            // A pairing connection lives only as long as a pairing window does
            // (F16): the check is a poll, so an expiry that `pair` failed to clean
            // up still closes it, and `pair`'s exit handler (which removes the
            // window) closes it within a check. `hasLivePairing` is the
            // side-effect-free read (9a Review N3), never `findPairing`.
            stopWatcher = watchPairingWindow(
              authority.configDir,
              authority.project.key,
              deps,
              handle,
              // A connection answering a claim it holds is never closed by the
              // watcher (F3): see `watchPairingWindow`.
              () => (principal.kind === "pairing" ? principal.pair.holdingClaim : false),
            );
            deps.onAudit?.("pairing-open");
          }
          // The channel closed between the confirm and this point (F22): the
          // channel's close already fired and will never call back, so the
          // connection must be closed here or it would stay attached forever.
          if (deps.isClosed()) {
            handle.close();
            teardown();
            return;
          }
        },
        (error: { kind?: string }) => {
          settle();
          if (error.kind === "denied" && refused !== undefined) {
            authority.auditRefusal(refused);
          } else {
            deps.onAudit?.(
              error.kind === "denied" ? "device-denied" : `e2e-violation ${String(error.kind)}`,
            );
          }
        },
      );
    },
    () => {
      // The key could not be derived from the seed (never expected: the seed
      // was validated on read). Nothing can be authenticated: as no identity.
      deps.onAudit?.("e2e-no-identity");
      settle();
      channel.close();
    },
  );
  return { release: teardown };
}

/** At most this many frames are held while the key is derived (a peer sends ONE message 1). */
const HELD_FRAMES_MAX = 4;

/**
 * A view of `channel` whose frames are queued until a handler is registered,
 * and whose close is replayed to a late close handler — so the handshake can
 * start a few milliseconds after the carrier opened without losing message 1.
 */
function holdFrames(channel: ByteCarrier): ByteCarrier {
  const queue: CarrierFrame[] = [];
  let onMessage: ((frame: CarrierFrame) => void) | undefined;
  let onClose: (() => void) | undefined;
  let closed = false;
  channel.setOnMessage((frame) => {
    if (onMessage !== undefined) {
      onMessage(frame);
    } else if (queue.length < HELD_FRAMES_MAX) {
      queue.push(frame);
    } else {
      channel.close();
    }
  });
  channel.setOnClose(() => {
    closed = true;
    onClose?.();
  });
  return {
    send: (data) => channel.send(data),
    close: () => channel.close(),
    setOnMessage(handler) {
      onMessage = handler;
      for (let frame = queue.shift(); frame !== undefined; frame = queue.shift()) {
        handler(frame);
      }
    },
    setOnClose(handler) {
      onClose = handler;
      if (closed) handler();
    },
  };
}

/** The ONE derived key, memoized per seed (a reset brings a new seed, hence a new entry). */
let derived: { readonly seed: string; readonly pq: Promise<ComputerPq> } | undefined;

interface ComputerPq {
  readonly publicKey: Uint8Array;
  /** `pqIdOf(publicKey)`: what the QR's `q=` and the SAS carry. */
  readonly pqId: Uint8Array;
}

/** The computer's ML-DSA-65 public key and fingerprint, derived once per seed (never stored). */
export function computerPq(seed: Uint8Array): Promise<ComputerPq> {
  const key = Array.from(seed, (b) => b.toString(16).padStart(2, "0")).join("");
  if (derived?.seed !== key) {
    const pq = bunPq.sigPublicKey(seed).then((publicKey) => ({
      publicKey,
      pqId: pqIdOf(publicKey),
    }));
    derived = { seed: key, pq };
    // A failed derivation is not memoized: the next dial tries again.
    pq.catch(() => {
      if (derived?.pq === pq) derived = undefined;
    });
  }
  return derived.pq;
}

/**
 * A pairing connection lives only while a pairing window does (F16/F2): poll the
 * store and close the connection when no usable window is left — the window
 * expired, or `pair` cleaned it up (Ctrl+C, its exit handler). `hasLivePairing`
 * is the side-effect-free read (9a Review N3); the OTHER window on a computer
 * with two `pair` windows keeps the connection open, which is right: any live
 * window may still be the one this peer scanned.
 *
 * It never closes a connection that is ANSWERING a claim it holds
 * (`holdingClaim`): `pair` writes the registry and THEN removes its window, so
 * the winning exchange's last moment is exactly a moment with no live window —
 * closing there would report "the connection closed" for a device that IS
 * registered, breaking F3. That connection is the handler's to end (registry
 * first, then the decision, then the expiry), and the next tick closes the
 * socket normally if nothing is left.
 *
 * Returns the stopper, called on every teardown path (so no timer outlives a
 * connection).
 */
function watchPairingWindow(
  configDir: string,
  project: string,
  deps: Pick<AcceptDeviceDeps, "onAudit" | "pairingCheckMs">,
  handle: DeviceClose,
  holdingClaim: () => boolean,
): () => void {
  const watcher = setInterval(() => {
    if (hasLivePairing(configDir, { project }) !== undefined) {
      return;
    }
    if (holdingClaim()) {
      return;
    }
    deps.onAudit?.("pairing-closed");
    handle.close();
  }, deps.pairingCheckMs ?? PAIRING_CHECK_MS);
  // Housekeeping, never a reason for the process to stay alive (`serve`'s
  // listener decides that; `bun test` must be able to exit).
  (watcher as { unref?: () => void }).unref?.();
  return () => clearInterval(watcher);
}
