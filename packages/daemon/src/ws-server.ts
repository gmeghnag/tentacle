/**
 * WebSocket binding for the daemon: a thin `Bun.serve` adapter that turns each
 * socket into a `DuplexChannel` feeding a `Connection`. Authentication (bearer
 * token, Origin allow-list) happens at the HTTP upgrade — rejected *before* the
 * socket opens. Binds loopback-only unless a token is configured.
 *
 * All the hard protocol logic lives in `Connection`/`RpcPeer`; this file only
 * bridges Bun's socket callbacks to the channel interface and enforces exposure.
 */
import { timingSafeEqual } from "node:crypto";
import {
  type CarrierFrame,
  MAX_BYTES_FRAME,
  carrierFrameOf,
  checkBytesFrame,
} from "@tentacle/transport";
import { Connection, type HooksTrustPrecheck } from "./connection.ts";
import { DEFAULT_MAX_FRAME_BYTES, acceptDevice } from "./device-accept.ts";
import type { DeviceAuthority } from "./device-authority.ts";
import { describePeer } from "./external/peer.ts";
import type { ExternalRoute } from "./external/route.ts";
import { type HandshakeLimitOptions, HandshakeLimiter } from "./handshake-limit.ts";
import type { SessionHost } from "./session-host.ts";
import { isLoopbackAddress } from "./setter-name.ts";

export interface WsServerOptions {
  readonly host: string;
  readonly port: number;
  readonly sessionHost: SessionHost;
  /** Bearer token required on the upgrade. Mandatory for a non-loopback bind. */
  readonly token?: string;
  /** If set, the `Origin` header must be one of these (blunts DNS-rebinding). */
  readonly allowedOrigins?: readonly string[];
  /** Serve `wss://` directly from this cert/key (PEM contents). */
  readonly tls?: { readonly cert: string; readonly key: string };
  readonly onError?: (error: Error) => void;
  /** One line per connection open/close/auth-failure, for the operator. */
  readonly onAudit?: (line: string) => void;
  /**
   * This computer's own name (`DeviceAuthority.computerName`, else `hostname()`):
   * what a LOOPBACK token client's auto-accept flip is named by. Absent → such a
   * peer falls back to the host it declared, as before.
   */
  readonly computerName?: () => string | undefined;
  /**
   * The peer's address as the socket reports it (a test names a LAN peer here:
   * a real one needs a second machine). Absent → `requestIP`.
   */
  readonly peerAddress?: (req: Request) => string | undefined;
  /** One wrong pairing code on this route's legs (the review budget; see `AcceptDeviceDeps`). */
  readonly onWrongPairingCode?: () => void;
  /**
   * Close a socket silent for this long (seconds, 1–960; default 60). Pings are
   * always on, so a healthy client's pong keeps it open however idle; a dead or
   * frozen peer is closed → its `Connection` detaches → the session's idle TTL
   * starts. Bun checks every 4 s: a silent peer goes at the first tick past it.
   */
  readonly idleTimeoutSec?: number;
  /** Max inbound frame size (bytes) accepted before parsing. */
  readonly maxFrameBytes?: number;
  /**
   * The host's own project-hooks answer, checked before the prompting client is
   * asked (docs/feat/serve-mcp.md S4). Every connection this server opens gets it.
   */
  readonly hooksTrustPrecheck?: HooksTrustPrecheck;
  /**
   * Bytes queued for one socket before the server CLOSES it (default 16 MiB).
   * Bun would otherwise drop frames silently and keep a frozen client's socket
   * open — a gap in its stream; closed, it detaches and resyncs on re-attach.
   * Bun's own close is not relied on (win32 ignores it): `WsEnd` closes the
   * socket (code 1013) on the first dropped frame (`send() === 0`).
   * Keep it well above a session's replay ring (`ringBytes`, 4 MiB): an attach
   * sends the replay in one synchronous burst. A heuristic margin, not a
   * bound — the ring never evicts past the snapshot cut, sizes are JSON string
   * lengths (not wire bytes), and each frame adds an envelope — so a burst over
   * the limit closes even a healthy client, and one that reconnects
   * automatically would loop (to revisit with `client-reattach`).
   */
  readonly backpressureLimit?: number;
  /**
   * The device side (docs/feat/device-pairing.md 9b). ABSENT on every daemon
   * that is not a `serve` on the user's own host (a pod's stdio daemon, the
   * in-process worker), and `/e2e` is then just another path on the plain
   * route (F21). When present:
   *
   * - `/e2e` is the DEVICE route: the Noise handshake IS the authentication,
   *   so it needs no token and accepts the `Origin` a phone always sends
   *   (decision 2/3). An unregistered key reaches at most a pairing-only
   *   connection, so the Origin exemption grants a web page nothing;
   * - a non-loopback bind without a token is allowed (the plain route then
   *   answers 401 to everyone: only paired devices get in, owner Q1);
   * - the upgrade is rate limited before any crypto (F6).
   */
  readonly devices?: DeviceRouteOptions;
  /**
   * The A2A route (docs/feat/a2a.md S9), asked FIRST on every request: a
   * response when it owns the path (`/a2a`, the public agent card), undefined
   * otherwise, so every other path behaves exactly as without it. It carries
   * its own caller tokens; the WebSocket token plays no part.
   */
  readonly a2a?: ExternalRoute;
  /**
   * The MCP route (docs/feat/serve-mcp-server.md M2): `/mcp`, asked right after
   * the A2A route on the same external entry, with its own caller tokens.
   */
  readonly mcp?: ExternalRoute;
}

/** What the device route needs from the caller (a `serve` daemon). */
export interface DeviceRouteOptions {
  /**
   * The store-backed authority — it also carries the config dir its store lives
   * in (`authority.configDir`), so the two cannot be wired to disagree.
   */
  readonly authority: DeviceAuthority;
  /** Overrides for the handshake limiter (tests shorten the burst). */
  readonly handshakeLimit?: HandshakeLimitOptions;
  /**
   * How often a pairing-only connection checks that its window is still open
   * (`PAIRING_CHECK_MS` by default, in `device-accept.ts`). A pairing connection
   * is closed at the window's expiry, and at once when `pair` cleans the window
   * up (F16/F2).
   */
  readonly pairingCheckMs?: number;
  /**
   * This serve's public id (docs/feat/mobile-projects.md §5, Owner Q5): the
   * device route also answers `/s/<serveId>/e2e`, and a `/s/<other>/e2e` is a
   * 404 BEFORE any upgrade — a stale direct address that now lands on another
   * project's serve reads "not here", never a Noise deny the phone would show
   * as "access removed". Absent = only the bare `/e2e`.
   */
  readonly serveId?: string;
}

/** The device route's path: a phone dials `<address>/e2e`. */
export const DEVICE_ROUTE = "/e2e";

/**
 * Which way the device route takes `pathname` (pure, so the 404 rule is tested
 * without a socket): `device` = this serve's route (`/e2e`, or `/s/<mine>/e2e`),
 * `elsewhere` = a serve-scoped path naming ANOTHER serve (404, no upgrade),
 * `none` = not a device path at all (the plain route decides).
 */
export function deviceRouteOf(
  pathname: string,
  serveId: string | undefined,
): "device" | "elsewhere" | "none" {
  if (pathname === DEVICE_ROUTE) {
    return "device";
  }
  const scoped = /^\/s\/([^/]+)\/e2e$/.exec(pathname);
  if (scoped === null) {
    return "none";
  }
  return serveId !== undefined && scoped[1] === serveId ? "device" : "elsewhere";
}
/** The bits of Bun's server socket the route touches (its `data` is our `SocketData`). */
interface WsSocket {
  readonly data: SocketData;
}

/** Bun's `Server` as far as the route needs it (the peer address for the limiter). */
interface PeerAddressable {
  requestIP(req: Request): { readonly address: string } | null;
}

// Conservative per-connection defaults; a never-answering or abusive client is
// bounded without getting in a real client's way. All overridable per server.
export const DEFAULT_WS_IDLE_TIMEOUT_SEC = 60;
const DEFAULT_BACKPRESSURE_LIMIT = 16 * 1024 * 1024; // Bun's own default
/**
 * Close code for a socket whose frame Bun dropped (`send() === 0`): "try again
 * later". Bun on win32 ignores `closeOnBackpressureLimit` (docs/library-bugs.md,
 * «Bun / win32 — closeOnBackpressureLimit is ignored»), so `WsEnd` closes itself.
 */
export const BACKPRESSURE_CLOSE_CODE = 1013;

/**
 * The socket-level options handed to `Bun.serve`'s `websocket` — pure, so the
 * keepalive/backpressure contract is pinned without a real socket.
 */
export function socketOptions(
  options: Pick<WsServerOptions, "backpressureLimit" | "idleTimeoutSec">,
): {
  backpressureLimit: number;
  closeOnBackpressureLimit: true;
  idleTimeout: number;
  sendPings: true;
} {
  return {
    // A client that stops reading (a frozen phone) must not get a silent gap
    // (Bun drops past the limit) nor stall the others (`send` never blocks):
    // close it → `Connection.close()` detaches → it resyncs when it returns.
    // Bun's close is honoured on macOS/Linux only; `WsEnd` closes on the
    // first dropped frame on every platform.
    backpressureLimit: options.backpressureLimit ?? DEFAULT_BACKPRESSURE_LIMIT,
    closeOnBackpressureLimit: true,
    // Explicit, not Bun's defaults (120 s, pings on): pings are what keep an
    // idle healthy client attached — with them off it would be closed too.
    idleTimeout: options.idleTimeoutSec ?? DEFAULT_WS_IDLE_TIMEOUT_SEC,
    sendPings: true,
  };
}

export interface RunningServer {
  readonly url: string;
  readonly port: number;
  /**
   * The `/e2e` route's handshake limiter — the SAME instance the device route
   * charges (docs/feat/mobile-relay.md F7), so a relay stream and a direct
   * handshake share one `maxConcurrent`. `undefined` when the device route is off
   * (no relaying daemon then either).
   */
  readonly limiter?: HandshakeLimiter;
  stop(): void;
}

type WsChannel = WsEnd<string, string>;
type WsByteCarrier = WsEnd<CarrierFrame, Uint8Array>;

interface SocketData {
  /** The plain route's text channel. */
  channel: WsChannel | null;
  /** The device route's byte carrier (the Noise responder's input). */
  carrier?: WsByteCarrier;
  /**
   * Which route upgraded this socket. Set at the upgrade, never inferred in
   * `open`: both routes reach the same Bun server, and a plain client must
   * keep getting today's `Connection` (a device route on a loopback bind must
   * not change how the local CLI connects).
   */
  route?: "plain" | "device";
  /**
   * This PLAIN route peer is on this computer (a loopback address): the upgrade
   * vouched for it, so its auto-accept flips are named by `computerName`
   * instead of the host it declared (docs/fix/auto-accept-news-device.md).
   */
  local?: boolean;
  /** The device route's teardown (unregister from the authority's live map). */
  release?: () => void;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(host);
}

/** Constant-time token comparison that also resists length leaks. */
export function tokensMatch(a: string, b: string): boolean {
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (ab.length !== bb.length) {
    return false;
  }
  return timingSafeEqual(ab, bb);
}

/**
 * Whether a connection's `Origin` is allowed. A browser always sends `Origin`;
 * native clients (the CLI's `WebSocket`) send none. With an allow-list, the
 * origin must be present and listed. WITHOUT one, any `Origin` is rejected — so
 * a web page cannot drive the daemon via a cross-site WebSocket (WS is exempt
 * from CORS), the CSRF / DNS-rebinding risk — while headerless native clients
 * still connect. This holds even on a loopback bind.
 */
export function originAllowed(origin: string | null, allowed?: readonly string[]): boolean {
  if (allowed && allowed.length > 0) {
    return origin !== null && allowed.includes(origin);
  }
  return origin === null;
}

function extractToken(req: Request): string | null {
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    return auth.slice("Bearer ".length);
  }
  try {
    return new URL(req.url).searchParams.get("token");
  } catch {
    return null;
  }
}

/**
 * One Bun server WebSocket as a channel: `WsEnd<string, string>` is the plain
 * route's text `DuplexChannel`; `WsEnd<CarrierFrame, Uint8Array>` the device
 * route's `ByteCarrier` (E2E v2: binary frames, docs/feat/noise-binary-carrier.md).
 * Exported so the plain route's byte frame (D4/D5) is testable off a socket.
 */
export class WsEnd<In, Out extends string | Uint8Array> {
  private onMessage?: (data: In) => void;
  private onBytes?: (data: Uint8Array) => void;
  private onClose?: () => void;
  private closed = false;
  private dropped = false;
  constructor(
    private readonly ws: {
      send(data: string | Uint8Array): number;
      close(code?: number, reason?: string): void;
    },
  ) {}

  send(data: Out): void {
    if (!this.closed && !this.dropped) {
      this.sent(this.ws.send(data));
    }
  }
  /** One byte frame out (BF3): Bun copies it into its own socket buffer. */
  sendBytes(data: Uint8Array): void {
    checkBytesFrame(data); // D5: the same sender check on every channel
    if (!this.closed && !this.dropped) {
      this.sent(this.ws.send(data));
    }
  }
  /**
   * `send() === 0` means Bun DROPPED the frame (past `backpressureLimit`): the
   * stream now has a gap. Bun on win32 then keeps the socket open
   * (`closeOnBackpressureLimit` ignored), so close it ourselves — deferred, as
   * `send` runs inside a session broadcast and a synchronous close could detach
   * the session mid-fan-out. `dropped` is set at once: nothing follows the gap.
   * `-1` (queued) is legal, e.g. an attach's replay burst.
   */
  private sent(result: number): void {
    if (result !== 0 || this.dropped || this.closed) {
      return;
    }
    this.dropped = true;
    queueMicrotask(() => {
      this.ws.close(BACKPRESSURE_CLOSE_CODE, "backpressure");
      this.fireClose();
    });
  }
  close(): void {
    if (this.closed) {
      return;
    }
    this.ws.close();
  }
  setOnMessage(handler: (data: In) => void): void {
    this.onMessage = handler;
  }
  setOnBytes(handler: (data: Uint8Array) => void): void {
    this.onBytes = handler;
  }
  setOnClose(handler: () => void): void {
    this.onClose = handler;
  }
  /** Feed an inbound frame (called by the server's `message` handler). */
  deliver(data: In): void {
    this.onMessage?.(data);
  }
  /**
   * Feed an inbound byte frame of the plain route: bounded, then delivered to
   * its one owner — or, with no owner (D4) or off-cap, the socket is closed.
   * Bun has already materialised the frame (pre-existing `maxPayloadLength`
   * debt), so this check is before any copy of ours.
   */
  deliverBytes(data: Uint8Array): void {
    if (this.closed) {
      return;
    }
    if (data.length === 0 || data.length > MAX_BYTES_FRAME || !this.onBytes) {
      this.ws.close();
      this.fireClose();
      return;
    }
    this.onBytes(data);
  }
  /** Was this socket closed by either side (a `Connection` built after it is an orphan)? */
  isClosed(): boolean {
    return this.closed;
  }
  /** Signal close (called by the server's `close` handler). */
  fireClose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.onClose?.();
  }
}

/**
 * Start the WebSocket daemon. Refuses a non-loopback bind without a token.
 * Returns a handle with the resolved URL and a `stop()`.
 */
export function startWsServer(options: WsServerOptions): RunningServer {
  // A non-loopback bind is allowed when the device route is on: the plain route
  // then admits nobody without the token (it is 401'd below), and a paired
  // device authenticates by its own key. Without that route, today's rule stands.
  if (!isLoopbackHost(options.host) && !options.token && !options.devices) {
    throw new Error(
      `refusing to bind ${options.host} without a token: a non-loopback listener requires --token (remote code execution risk)`,
    );
  }

  const authorize = (req: Request): boolean => {
    // A NON-LOOPBACK listener with the device route on and no token admits
    // nobody on the plain route: only a paired device gets in (owner Q1).
    // Answering 401 (rather than 426) is also what tells an OLD app to update
    // (F23: it has no `/e2e`). A loopback bind keeps today's rule exactly: the
    // local CLI connects over it, and tightening that would break every
    // existing local client for a gain it does not need (the loopback path is
    // not reachable from the network).
    if (devices && !options.token && !isLoopbackHost(options.host)) {
      return false;
    }
    if (options.token) {
      const provided = extractToken(req);
      if (!provided || !tokensMatch(provided, options.token)) {
        return false;
      }
    }
    // Default-deny any browser `Origin` (WS is exempt from CORS, so a visited
    // web page could otherwise drive a loopback daemon — CSRF / DNS-rebinding).
    // Native clients send no Origin and stay allowed; see `originAllowed`.
    if (!originAllowed(req.headers.get("origin"), options.allowedOrigins)) {
      return false;
    }
    return true;
  };

  const connections = new WeakMap<object, Connection>();
  // A pending device handshake, before it becomes a `Connection` (P2: nothing is
  // built or recorded until the responder RESOLVES, so a replayed message 1
  // leaves no trace).
  const pending = new WeakMap<object, () => void>();
  const devices = options.devices;
  const limiter = devices ? new HandshakeLimiter(devices.handshakeLimit) : undefined;

  /**
   * The device route's upgrade: rate limit, then upgrade. No token, no Origin
   * check — the Noise handshake authenticates, and an unregistered key gets at
   * most a pairing-only connection, so a web page gains nothing by reaching here.
   */
  const deviceUpgrade = (
    req: Request,
    srv: PeerAddressable & { upgrade(req: Request, o: { data: SocketData }): boolean },
  ): Response | undefined => {
    if (!devices || !limiter) {
      return undefined;
    }
    const address = srv.requestIP(req)?.address ?? "";
    if (!limiter.begin(address)) {
      options.onAudit?.(`e2e-rate-limited ${address}`);
      return new Response("too many handshakes", { status: 429 });
    }
    if (srv.upgrade(req, { data: { channel: null, route: "device" } })) {
      return undefined;
    }
    // Not a websocket after all: the handshake it was charged for never ran.
    limiter.end();
    return new Response("expected a websocket upgrade", { status: 426 });
  };

  const server = Bun.serve<SocketData>({
    hostname: options.host,
    port: options.port,
    ...(options.tls ? { tls: { cert: options.tls.cert, key: options.tls.key } } : {}),
    fetch(req, srv) {
      // The external callers' routes (one entry, `external/route.ts`), each
      // owning its own paths; anything they do not own falls through.
      for (const route of [options.a2a, options.mcp]) {
        const external = route?.handle(req, srv);
        if (external !== undefined) {
          return external;
        }
      }
      if (devices) {
        const route = deviceRouteOf(new URL(req.url).pathname, devices.serveId);
        if (route === "device") {
          return deviceUpgrade(req, srv);
        }
        if (route === "elsewhere") {
          // Before the limiter and before any crypto (P8): "not this serve".
          return new Response("no such daemon here", { status: 404 });
        }
      }
      if (!authorize(req)) {
        options.onAudit?.(`auth-failure ${new URL(req.url).pathname} ${describePeer(req, srv)}`);
        return new Response("unauthorized", { status: 401 });
      }
      // On THIS computer? Only then does the daemon vouch for the name a token
      // client's auto-accept flip carries (`docs/fix/auto-accept-news-device.md`).
      const local = isLoopbackAddress(
        (options.peerAddress ?? ((r) => srv.requestIP(r)?.address))(req) ?? "",
      );
      if (srv.upgrade(req, { data: { channel: null, route: "plain", local } })) {
        return undefined;
      }
      return new Response("expected a websocket upgrade", { status: 426 });
    },
    websocket: {
      ...socketOptions(options),
      open(ws) {
        if (devices && ws.data.route === "device") {
          const carrier: WsByteCarrier = new WsEnd(ws);
          ws.data.carrier = carrier;
          openDevice(ws, carrier, devices);
          return;
        }
        const channel: WsChannel = new WsEnd(ws);
        ws.data.channel = channel;
        const peerName = ws.data.local === true ? options.computerName?.() : undefined;
        connections.set(
          ws,
          new Connection(channel, options.sessionHost, options.onError, {
            maxFrameBytes: options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES,
            ...(peerName !== undefined ? { peerName } : {}),
            // feat/desktop-whole-pc D4: a turn it starts is «at this computer».
            local: ws.data.local === true,
            ...(options.hooksTrustPrecheck
              ? { hooksTrustPrecheck: options.hooksTrustPrecheck }
              : {}),
            // The laptop lists and disconnects browsers, never mints one
            // (docs/feat/devices-web-grants.md D1).
            ...(devices ? { webGrantAdmin: devices.authority } : {}),
          }),
        );
        options.onAudit?.("connection-open");
      },
      message(ws, message) {
        const carrier = ws.data.carrier;
        if (carrier) {
          // As received: bytes (a view over Bun's buffer) or a text frame, which
          // the Noise layer diagnoses (a v1 app) — never stringified here.
          const frame = carrierFrameOf(message);
          if (frame === null) carrier.close();
          else carrier.deliver(frame);
          return;
        }
        const channel = ws.data.channel;
        if (!channel) {
          return;
        }
        if (typeof message === "string") {
          channel.deliver(message);
          return;
        }
        // BF3: a binary frame is a byte frame, never a stringified one.
        const frame = carrierFrameOf(message);
        if (frame === null || typeof frame === "string") {
          channel.close();
          channel.fireClose();
          return;
        }
        channel.deliverBytes(frame);
      },
      close(ws) {
        // A pending handshake ends its limiter slot exactly once (a denied or
        // timed-out responder never reaches a `Connection`).
        pending.get(ws)?.();
        pending.delete(ws);
        ws.data.release?.();
        ws.data.channel?.fireClose();
        ws.data.carrier?.fireClose();
        connections.get(ws)?.close();
        options.onAudit?.("connection-close");
      },
    },
  });

  /**
   * A `/e2e` socket: the device path itself lives in `acceptDevice`
   * (docs/feat/mobile-relay.md R3), so the SAME code serves this route and the
   * mobile relay's accept leg. What stays here is exactly what is Bun-socket
   * specific: the pending map the `close` handler drains (a slot ends once,
   * however the handshake ends) and the `connections` map this file's `close`
   * handler closes.
   */
  function openDevice(ws: WsSocket, channel: WsByteCarrier, route: DeviceRouteOptions): void {
    // ONE once-guard for the slot: a socket that closes mid-handshake ends it at
    // the close, and the responder's own reject (the close reaching it) must not
    // end it a second time — `HandshakeLimiter.end` would then count a handshake
    // that is still running as finished, admitting more than `maxConcurrent`.
    let ended = false;
    const endSlot = (): void => {
      if (ended) return;
      ended = true;
      pending.delete(ws);
      limiter?.end();
    };
    // Registered BEFORE the handshake starts: a socket that closes mid-handshake
    // must still end its slot, and `acceptDevice`'s no-identity path settles
    // synchronously (it never starts one).
    let release: () => void = () => {};
    pending.set(ws, () => {
      release();
      endSlot();
    });
    const accepted = acceptDevice(channel, {
      authority: route.authority,
      sessionHost: options.sessionHost,
      isClosed: () => channel.isClosed(),
      ...(options.onError ? { onError: options.onError } : {}),
      ...(options.onAudit ? { onAudit: options.onAudit } : {}),
      ...(options.onWrongPairingCode ? { onWrongPairingCode: options.onWrongPairingCode } : {}),
      ...(options.maxFrameBytes !== undefined ? { maxFrameBytes: options.maxFrameBytes } : {}),
      ...(options.hooksTrustPrecheck ? { hooksTrustPrecheck: options.hooksTrustPrecheck } : {}),
      ...(route.pairingCheckMs !== undefined ? { pairingCheckMs: route.pairingCheckMs } : {}),
      onSettled: endSlot,
      onConnection: (connection) => connections.set(ws, connection),
    });
    release = accepted.release;
    ws.data.release = accepted.release;
  }

  const scheme = options.tls ? "wss" : "ws";
  return {
    url: `${scheme}://${options.host}:${server.port}`,
    port: server.port,
    ...(limiter ? { limiter } : {}),
    stop: () => server.stop(true),
  };
}
