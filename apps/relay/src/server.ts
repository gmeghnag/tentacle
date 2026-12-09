/**
 * The relay service's sockets (docs/feat/mobile-relay.md R2). Everything here is
 * transport only: parse a frame, hand it to `RelayCore`, apply what it decided,
 * splice two legs. Every DECISION (register, newest-wins, hold, expiry, limits)
 * is in `relay-core.ts`, pure and unit-tested — this file must stay thin enough
 * that reading it teaches you nothing about policy (AGENTS §7).
 *
 * Routes:
 *   `/v1/daemon`     a daemon's CONTROL socket: `hello` → `ready`, `ping` → `pong`
 *   `/v1/accept`     the data leg for a stream the relay announced
 *   `/d/<id>/e2e`    a phone's leg (any Origin: the relay authorises nobody)
 *   `/w/<rv>`        the web mailbox (docs/feat/web-relay-mailbox.md): a
 *                    browser's receiver leg (`GET` + upgrade, it only listens)
 *                    and a phone's sealed deposit (`POST`, exactly
 *                    `WEB_MAILBOX_SEALED_CHARS` of base64url), forwarded at
 *                    once and never stored; policy in `mailbox-core.ts`
 *   `/healthz`      200 + the version, and no counters (deploy smoke test)
 *   anything else    404
 *
 * Counters are never on those routes: `statusPort` opens a SECOND listener, on
 * loopback only, answering `/__status` (docs/feat/relay-status.md).
 *
 * **The relay is not trusted** (AGENTS §7): it holds no key, verifies no peer and
 * authorises nothing. The daemon's Noise responder authenticates every stream, so
 * all this service can ever hand anyone is a socket.
 *
 * Shape (Owner Q3): one control socket per daemon, one data socket per phone
 * stream — no multiplexing, so backpressure, close and size limits are per stream
 * (R0(a) proved frames splice 1:1 and a close cascades). Bun's own per-leg
 * backpressure ceiling is a last-resort backstop: the relay ACCOUNTS every leg's
 * buffered bytes itself (`buffer-budget.ts`) and closes a stream before the total
 * can reach the unit's `MemoryMax` (fix/relay-resource-bounds D1-D5).
 */
import {
  RELAY_CLOSE_UNREGISTERED,
  RELAY_CONTROL_LIMITS,
  RELAY_PROTOCOL_VERSION,
  RelayDaemonFrameSchema,
  type RelayFeature,
  type RelayLiveActivityFrame,
  type RelayPushFrame,
  type RelayToDaemonFrame,
  WEB_MAILBOX_CLOSE_TAKEN,
  WEB_MAILBOX_SEALED_CHARS,
  isInboundFrameTooLarge,
  isRelayId,
  isWebRendezvous,
} from "@tentacle/protocol";
import type { ApnsClient } from "./apns-client.ts";
import { type ApnsJwtSource, apnsPayloadBytesOf, liveActivityPayloadOf } from "./apns.ts";
import { BufferBudget } from "./buffer-budget.ts";
import { clientIpOf, limiterKeyOf } from "./client-ip.ts";
import { createLogLimiter } from "./log-limit.ts";
import {
  MailboxCore,
  type MailboxDepositRefusal,
  type MailboxOpenRefusal,
} from "./mailbox-core.ts";
import {
  RELAY_CLOSE_REFUSED,
  RELAY_LIMITS,
  RelayCore,
  type RelayEffect,
  type RelayLimits,
} from "./relay-core.ts";
import { RELAY_COUNTERS, counterOfLogLine } from "./relay-counters.ts";
import { startStatusListener } from "./status-listener.ts";
import { createMinuteStats } from "./status.ts";
import { type TurnConfig, mintTurnGrant, turnReservationBytes } from "./turn-credentials.ts";

/** The relay's default bind: loopback, because Caddy terminates TLS in front of it (R7). */
export const DEFAULT_RELAY_HOST = "127.0.0.1";
/** The port the R7 systemd unit and Caddy site block use. */
export const DEFAULT_RELAY_PORT = 4100;
/** How often the held-dial sweep runs (pure in the core; this is only the tick). */
export const DEFAULT_SWEEP_MS = 250;
/** How long a leg silent this long is closed (the `serve` policy, `ws-server.ts`). */
export const DEFAULT_RELAY_IDLE_TIMEOUT_SEC = 60;

export interface RelayServerOptions {
  readonly host?: string;
  readonly port?: number;
  /** Abuse-limit overrides (`--max-dials-per-minute`, or a test shortening one). */
  readonly limits?: Partial<RelayLimits>;
  /** Injectable clock and token source, as the core takes them (tests own both). */
  readonly now?: () => number;
  readonly mintToken?: () => string;
  /** One line per event — id prefixes only, never a secret, a payload or a full token. */
  readonly onLog?: (line: string) => void;
  readonly sweepMs?: number;
  readonly idleTimeoutSec?: number;
  /**
   * Read `X-Forwarded-For` from a LOOPBACK peer and key the limits on the real
   * client (`client-ip.ts`, H3). Off by default: without it the relay behaves
   * exactly as it did and the header is not read at all.
   */
  readonly trustProxy?: boolean;
  /**
   * The APNs delivery path, present only when the relay started with a readable
   * APNs key (docs/feat/mobile-push.md Design 4, C1). Absent = the relay announces
   * no `"push"` feature and refuses a `push` frame, so an unconfigured relay can
   * never accept a push it would silently drop (F4).
   */
  readonly apns?:
    | {
        readonly client: ApnsClient;
        readonly jwtSource: ApnsJwtSource;
        readonly topic: string;
      }
    | undefined;
  /**
   * Which features to announce, overriding the "everything the APNs path can do"
   * default. A DEPLOY knob: it is how the relay is rolled out in two steps (push
   * first, Live Activities once Apple's console is ready — task 18's D4a), so no
   * daemon is invited to send a frame the deployed relay would not carry. `undefined`
   * = announce every feature the APNs path enables (the usual case).
   */
  readonly features?: readonly RelayFeature[];
  /**
   * The loopback-only status listener's port (`0` = ephemeral). Off when absent;
   * a port that cannot be bound is one `status-off` line, never a failed start.
   */
  readonly statusPort?: number;
  /**
   * TURN credential minting (docs/feat/live-lv4.md), present only when the relay
   * started with a TURN host and a readable secret. Absent = no `"turn"` feature
   * and a `turn` frame is answered `unavailable` (never a close).
   */
  readonly turn?: TurnConfig | undefined;
}

export interface RunningRelay {
  readonly url: string;
  readonly port: number;
  /** The status listener's port, `undefined` when it is off or could not bind. */
  readonly statusPort: number | undefined;
  /** Run one sweep now (a test drives time instead of waiting for a tick). */
  sweep(): void;
  /** The core, for a test's assertions about state (never for the wire). */
  readonly core: RelayCore;
  /** The web mailbox's core, likewise for a test's assertions only. */
  readonly mailbox: MailboxCore;
  stop(): void;
}

/** Where a request path lands — pure, so the routing table is pinned without a socket. */
export type RelayRoute =
  | { readonly kind: "health" }
  | { readonly kind: "control" }
  | { readonly kind: "accept" }
  | { readonly kind: "phone"; readonly id: string }
  | { readonly kind: "mailbox"; readonly rv: string }
  | { readonly kind: "notfound" };

/** The phone route's frozen shape (an installed app dials it: never change it). */
/** A peer queueing more than this when its stream is dropped is not reading: cut it, don't flush it. */
const PEER_FLUSH_MAX_BYTES = 256 * 1024;
const PHONE_PREFIX = "/d/";
const PHONE_SUFFIX = "/e2e";
const MAILBOX_PREFIX = "/w/";
/** The status a refused deposit answers (the phone maps 404/410 → "scan again", 429 → "full"). */
const DEPOSIT_STATUS: Record<MailboxDepositRefusal, number> = {
  unknown: 404,
  spent: 410,
  rate: 429,
};
/** The close a refused receiver gets: a reused `rv` is `taken`, a flood the dial-refusal code. */
const RECEIVER_CLOSE: Record<MailboxOpenRefusal, number> = {
  taken: WEB_MAILBOX_CLOSE_TAKEN,
  spent: WEB_MAILBOX_CLOSE_TAKEN,
  rate: RELAY_CLOSE_REFUSED,
  busy: RELAY_CLOSE_REFUSED,
};
/** Bun refuses a larger body before any handler: the only body the relay reads is a 2795-char deposit. */
export const RELAY_MAX_REQUEST_BODY_BYTES = 16 * 1024;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Resolve a request path to a route. `/d/<id>/e2e` is matched EXACTLY (a deeper
 * path is a 404, not a phone): the shape is frozen across relay versions because
 * an app installed today dials it (F13).
 */
export function relayRoute(pathname: string): RelayRoute {
  if (pathname === "/healthz") {
    return { kind: "health" };
  }
  if (pathname === "/v1/daemon") {
    return { kind: "control" };
  }
  if (pathname === "/v1/accept") {
    return { kind: "accept" };
  }
  if (pathname.startsWith(PHONE_PREFIX) && pathname.endsWith(PHONE_SUFFIX)) {
    const id = pathname.slice(PHONE_PREFIX.length, -PHONE_SUFFIX.length);
    if (isRelayId(id)) {
      return { kind: "phone", id };
    }
  }
  if (pathname.startsWith(MAILBOX_PREFIX)) {
    const rv = pathname.slice(MAILBOX_PREFIX.length);
    if (isWebRendezvous(rv)) {
      return { kind: "mailbox", rv };
    }
  }
  return { kind: "notfound" };
}

/**
 * The socket options: `serve`'s keepalive and payload policy, with the per-leg
 * outbound ceiling from the relay's OWN limits (`buffer-budget.ts`).
 *
 * `backpressureLimit` is deliberately ABOVE the budgeted per-leg cap
 * (`limit * 5 / 4`): Bun closing a leg is a LAST-RESORT backstop for accounting
 * that failed, and a tie would race the budget's own `4429` close — the stream
 * close the design owns (D1). Bun's limit is a hard byte ceiling either way, so
 * an unaccounted leg still cannot grow past 1.25× the cap.
 */
export function relaySocketOptions(
  options: Pick<RelayServerOptions, "idleTimeoutSec" | "limits">,
): {
  backpressureLimit: number;
  closeOnBackpressureLimit: true;
  idleTimeout: number;
  sendPings: true;
  maxPayloadLength: number;
  perMessageDeflate: false;
} {
  return {
    backpressureLimit: nativeBackpressureLimit(options.limits?.legBufferBytes),
    closeOnBackpressureLimit: true,
    idleTimeout: options.idleTimeoutSec ?? DEFAULT_RELAY_IDLE_TIMEOUT_SEC,
    sendPings: true,
    // H1: WITHOUT this, Bun allocates a frame (16 MiB by default) BEFORE any
    // handler runs, so every app-level size check below runs too late to save
    // the memory — ~32 parallel 16 MiB frames reach `MemoryMax=512M`
    // (`relay.service`) and the OOM kill drops every daemon and stream, with no
    // authentication needed. 96 KiB is above the largest legitimate frame (a
    // raw Noise message ≤ 65 535 B, +1 version byte in the handshake; a legacy
    // v1 `t1:` text frame ≤ ~87.4 Ki chars), so nothing real is cut. It bounds
    // binary messages too, whole or fragmented (docs/feat/noise-binary-carrier.md).
    maxPayloadLength: RELAY_CONTROL_LIMITS.maxFrameChars,
    // Pinned, not left to the default: a compression bomb is the one way a
    // bounded payload can still expand, and nothing here compresses.
    perMessageDeflate: false,
  };
}

/** Bun's own per-leg ceiling: the budget's cap, plus a quarter of margin (a backstop). */
export function nativeBackpressureLimit(legBufferBytes = RELAY_LIMITS.legBufferBytes): number {
  return Math.floor((legBufferBytes * 5) / 4);
}

/** The 8-character prefix a log line may carry (a token or id is never logged whole). */
export function logPrefix(value: string): string {
  return value.slice(0, 8);
}

/**
 * An APNs `reason`, bounded for the log (L1): Apple's real reasons are one short
 * word (`BadDeviceToken`, `ExpiredProviderToken`, …), and the outcome's own
 * reasons (`timeout`, …) have the same shape. Anything outside a 64-character
 * `[A-Za-z0-9_.:-]` word is logged as `other` — a reason is remote input, and a
 * log line must not be able to grow, or to carry a newline, at Apple's choice.
 */
export function loggableApnsReason(reason: string): string {
  return /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(reason) ? reason : "other";
}

type Role = "control" | "accept" | "phone" | "mailbox";

interface SocketData {
  /** The core's opaque handle for this socket (it never sees a Bun socket). */
  readonly key: string;
  readonly role: Role;
  /**
   * The peer address as the relay saw it — the rate-limit key only. Untrusted by
   * definition (it is sent to the daemon as `open.ip` and used nowhere else).
   */
  readonly ip: string;
  /** The phone's target id / the accept leg's stream token, once known. */
  id?: string;
  /** A mailbox receiver's rendezvous (never logged). */
  rv?: string;
  token?: string;
  /** Closed by the relay itself, so `close` does not read it as a peer drop. */
  done?: boolean;
}

/** The bits of Bun's server socket this file touches. */
interface RelaySocket {
  readonly data: SocketData;
  send(data: DataFrame): number;
  close(code?: number, reason?: string): void;
  /**
   * Drop the connection at once, discarding what is queued: no close handshake.
   * `close()` is graceful and FLUSHES the queued bytes first, so the memory a
   * budget just released stays held until the peer reads or `idleTimeout` fires.
   */
  terminate(): void;
  /** Bytes queued for this leg that the peer has not taken yet (Bun's own figure). */
  getBufferedAmount(): number;
}

/**
 * A data-leg frame, forwarded opaquely as it came: binary (E2E v2's raw Noise
 * messages) AND text (a v1 `t1:` pair until it updates) — permanently, so the
 * relay never interprets a data frame nor needs a redeploy for a channel change
 * (docs/feat/noise-binary-carrier.md §4).
 */
type DataFrame = string | Uint8Array;

/** A frame's size: characters of text, bytes of binary (what Bun's `maxPayloadLength` counts). */
const sizeOf = (frame: DataFrame): number =>
  typeof frame === "string" ? frame.length : frame.byteLength;

interface PeerAddressable {
  requestIP(req: Request): { readonly address: string } | null;
}

/** A phone's buffered pre-accept frames and their total size (`sizeOf`). */
interface Buffered {
  readonly frames: DataFrame[];
  chars: number;
}

export function startRelay(options: RelayServerOptions = {}): RunningRelay {
  // The limiter shares the relay's clock, so a test that drives time also
  // drives the log window (and the real relay uses `Date.now` throughout).
  const logLimiter = createLogLimiter(options.now === undefined ? {} : { now: options.now });
  // Every event line goes through the limiter (M4): the first ones of each kind
  // per window always pass, the rest are counted and reported by `flush` on the
  // sweep tick. Without it a refusal flood fills the journal, and journald's own
  // rate limit then drops lines without choosing — `ready` ones included.
  const onLog = options.onLog ?? (() => {});
  const stats = createMinuteStats({
    now: options.now ?? (() => Date.now()),
    counters: RELAY_COUNTERS,
  });
  const log = (line: string): void => {
    // Counted BEFORE the limiter: what the journal drops is still counted.
    const counter = counterOfLogLine(line);
    if (counter !== undefined) {
      stats.add(counter);
    }
    if (logLimiter.admit(line)) {
      onLog(line);
    }
  };
  const core = new RelayCore({
    ...(options.now ? { now: options.now } : {}),
    ...(options.mintToken ? { mintToken: options.mintToken } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
    // `"push"` / `"liveactivity"` are announced only when the delivery path
    // exists: a daemon sends such a frame only to a relay that said so (C1).
    // `"turn"` likewise only when a TURN host and secret were configured.
    features: [
      ...(options.features ?? (options.apns === undefined ? [] : ["push", "liveactivity"])).filter(
        (feature) => feature !== "turn",
      ),
      ...(options.turn === undefined ? [] : (["turn"] as const)),
    ],
    ...(options.turn === undefined
      ? {}
      : { turnReservationBytes: turnReservationBytes(options.turn) }),
  });

  // The web mailbox's policy: no payload ever enters it (docs/feat/web-relay-mailbox.md §3).
  const mailbox = new MailboxCore({
    ...(options.now ? { now: options.now } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
  });

  // The operator's numbers in ONE place: the core charges dials, ids and sockets,
  // the budget charges BYTES (fix/relay-resource-bounds D3).
  const limits: RelayLimits = { ...RELAY_LIMITS, ...options.limits };
  const budget = new BufferBudget({
    legBytes: limits.legBufferBytes,
    clientBytes: limits.clientBufferBytes,
    globalBytes: limits.globalBufferBytes,
  });

  let counter = 0;
  const sockets = new Map<string, RelaySocket>();
  /** A phone's early frames, waiting for the daemon's accept leg. */
  const buffered = new Map<string, Buffered>();
  /** The two legs of a spliced stream, both ways. */
  const peers = new Map<string, string>();

  const send = (target: string, frame: RelayToDaemonFrame): void => {
    const socket = sockets.get(target);
    if (socket === undefined || socket.data.done) {
      return;
    }
    socket.send(JSON.stringify(frame));
  };

  const apply = (effects: readonly RelayEffect[]): void => {
    for (const effect of effects) {
      if (effect.kind === "send") {
        send(effect.target, effect.frame);
      } else {
        closeSocket(effect.target, effect.code);
      }
    }
  };

  /**
   * Close one leg. `hard` DROPS it (`terminate`) instead of closing it: see
   * `dropStream` for when that is the honest close.
   */
  const closeSocket = (key: string, code?: number, hard = false): void => {
    const socket = sockets.get(key);
    if (socket === undefined) {
      sockets.delete(key);
      buffered.delete(key);
      return;
    }
    socket.data.done = true;
    if (hard) {
      socket.terminate();
      return;
    }
    socket.close(code);
  };

  /** Close both legs of a stream (the peer map is symmetric). */
  const closeBoth = (key: string, code?: number): void => {
    const peer = peers.get(key);
    peers.delete(key);
    if (peer !== undefined) {
      peers.delete(peer);
    }
    closeSocket(key, code);
    if (peer !== undefined) {
      closeSocket(peer, code);
    }
  };

  /**
   * Drop a stream whose reader stopped reading (fix/relay-resource-bounds D1).
   *
   * The leg the budget picked is TERMINATED, not closed. Bun's `close()` is
   * graceful: it flushes the leg's whole queued buffer before the close frame,
   * so a stuck peer pins exactly the bytes the budget just stopped accounting —
   * at the per-leg cap per stream, for up to `idleTimeout`, and an attacker who
   * keeps its own leg from reading turns that into RSS past `MemoryMax=512M`
   * (the failure this change exists to prevent). The leg it names never reads
   * its close code anyway. Its PEER is closed gracefully `4429`: it is a live
   * reader, and a flushed close is what tells it to detach and resync (F18).
   */
  const dropStream = (key: string, code: number): void => {
    const peer = peers.get(key);
    peers.delete(key);
    if (peer !== undefined) {
      peers.delete(peer);
    }
    closeSocket(key, code, true);
    if (peer !== undefined) {
      // A live reader holds ~0 bytes, so it still gets the flushed close. A peer
      // that ALSO stopped reading would pin its own queue past the close the same
      // way (an attacker owns both ends), so it is cut too.
      const queued = sockets.get(peer)?.getBufferedAmount() ?? 0;
      closeSocket(peer, code, queued > PEER_FLUSH_MAX_BYTES);
    }
  };

  const splice = (a: string, b: string): void => {
    peers.set(a, b);
    peers.set(b, a);
  };

  /** Hand one frame to the other leg, counting its payload bytes. */
  const relayFrame = (socket: RelaySocket, frame: DataFrame): void => {
    socket.send(frame);
    stats.add("bytesRelayed", Buffer.byteLength(frame));
    chargeBuffer(socket);
  };

  /**
   * Record a leg's outbound buffer and close its stream when a budget is crossed
   * (D1: accounted budgets + a clean close, never an app-level queue). The bytes
   * are charged to the leg's OWN limiter key (D4): they belong to the reader that
   * is not reading.
   */
  const chargeBuffer = (socket: RelaySocket): void => {
    if (socket.data.done) {
      // `close` already released it: a late observation must not resurrect it.
      return;
    }
    const verdict = budget.observe(socket.data.key, socket.data.ip, socket.getBufferedAmount());
    if (verdict.ok) {
      return;
    }
    // Its stream goes, both legs, `4429`: the phone detaches and resyncs (F18),
    // and no client interprets the code — it is the dial-refusal one already. The
    // leg that stopped reading is CUT (`dropStream`), the other closed cleanly.
    log(`buffer-close ${verdict.scope} ${logPrefix(socket.data.key)}`);
    dropStream(verdict.close, RELAY_CLOSE_REFUSED);
  };

  /** The live gauges: recorded into the current minute, and returned for the body. */
  const sample = () => {
    const gauges = {
      registeredDaemons: core.registeredCount,
      deviceLegs: core.heldCount + core.streamCount,
      // `peers` is symmetric: two entries per spliced stream.
      splicedPairs: peers.size / 2,
      // What the legs have queued outbound, summed: the relay's own memory bound.
      bufferedBytes: budget.totalBytes,
    };
    for (const [name, value] of Object.entries(gauges)) {
      stats.set(name, value);
    }
    return gauges;
  };

  /** Forward one frame to the other leg, or buffer it (a phone whose daemon has not accepted yet). */
  const forward = (from: string, frame: DataFrame): void => {
    const peer = peers.get(from);
    if (peer !== undefined) {
      const socket = sockets.get(peer);
      if (socket !== undefined && !socket.data.done) {
        relayFrame(socket, frame);
      }
      return;
    }
    const held = buffered.get(from);
    if (held === undefined) {
      return;
    }
    held.chars += sizeOf(frame);
    if (held.chars > RELAY_CONTROL_LIMITS.preAcceptBytes) {
      // More than a Noise message 1 before the daemon even accepted: not a peer
      // worth holding a socket for. Closing is the only honest answer.
      log(`phone-oversize-drop ${logPrefix(from)}`);
      closeSocket(from, RELAY_CLOSE_UNREGISTERED);
      buffered.delete(from);
      core.phoneClosed(from);
      return;
    }
    held.frames.push(frame);
  };

  /** Give a waiting phone its accept leg: splice, then flush what it sent early. */
  const join = (acceptKey: string, phoneKey: string): void => {
    splice(acceptKey, phoneKey);
    const held = buffered.get(phoneKey);
    buffered.delete(phoneKey);
    const accept = sockets.get(acceptKey);
    if (held === undefined || accept === undefined) {
      return;
    }
    for (const frame of held.frames) {
      relayFrame(accept, frame);
    }
  };

  /**
   * A phone's deposit (`POST /w/<rv>`): exactly one sealed text of
   * `WEB_MAILBOX_SEALED_CHARS` base64url, checked on its declared length BEFORE
   * the body is read and again after; the core decides on `{ip, rv}` alone, and
   * the text goes to the live receiver as ONE frame, budget-charged like any
   * leg's. Nothing is stored and nothing of the body is logged.
   */
  const deposit = async (req: Request, rv: string, ip: string): Promise<Response> => {
    const declared = req.headers.get("content-length");
    if (declared === null) {
      return new Response("length required", { status: 411 });
    }
    if (declared !== String(WEB_MAILBOX_SEALED_CHARS)) {
      log("mailbox-refused size");
      return new Response("wrong size", { status: 413 });
    }
    let body: string;
    try {
      body = await req.text();
    } catch {
      return new Response("bad body", { status: 400 });
    }
    if (body.length !== WEB_MAILBOX_SEALED_CHARS || !BASE64URL_RE.test(body)) {
      log("mailbox-refused body");
      return new Response("bad body", { status: 400 });
    }
    const decision = mailbox.deposit({ ip, rv });
    if (!decision.ok) {
      log(`mailbox-refused ${decision.reason}`);
      return new Response(decision.reason, { status: DEPOSIT_STATUS[decision.reason] });
    }
    const socket = sockets.get(decision.deliver);
    if (socket === undefined || socket.data.done) {
      // The receiver is closing (its `close` has not run yet): as good as spent.
      log("mailbox-refused spent");
      return new Response("spent", { status: 410 });
    }
    relayFrame(socket, body);
    log("mailbox-deposit");
    if (decision.last) {
      closeSocket(decision.deliver, 1000);
    }
    return new Response(null, { status: 204 });
  };

  const server = Bun.serve<SocketData>({
    hostname: options.host ?? DEFAULT_RELAY_HOST,
    port: options.port ?? DEFAULT_RELAY_PORT,
    // The relay reads one body, a 2795-char deposit: anything larger is refused
    // by Bun before a handler allocates it.
    maxRequestBodySize: RELAY_MAX_REQUEST_BODY_BYTES,
    fetch(req, srv) {
      const route = relayRoute(new URL(req.url).pathname);
      if (route.kind === "health") {
        // No counters: a public endpoint must not tell a stranger how big the
        // relay's registry is.
        return Response.json({ ok: true, v: RELAY_PROTOCOL_VERSION });
      }
      if (route.kind === "notfound") {
        return new Response("not found", { status: 404 });
      }
      counter += 1;
      const key = `s${counter}`;
      // H3: behind the loopback proxy the direct peer is always 127.0.0.1, so
      // the per-IP limits collapsed into ONE bucket. `clientIpOf` takes the real
      // client from `X-Forwarded-For` — only from a loopback peer, only when
      // opted in, and only the right-most untrusted hop — and `limiterKeyOf`
      // collapses an IPv6 client to its /64 (M3: 2^64 buckets was no limit).
      const ip = limiterKeyOf(
        clientIpOf({
          peer: (srv as unknown as PeerAddressable).requestIP(req)?.address ?? "",
          forwardedFor: req.headers.get("x-forwarded-for"),
          trustProxy: options.trustProxy === true,
        }),
      );
      if (route.kind === "mailbox" && req.method === "POST") {
        return deposit(req, route.rv, ip);
      }
      if (route.kind === "mailbox" && req.method !== "GET") {
        return new Response("method not allowed", { status: 405, headers: { allow: "GET, POST" } });
      }
      const role: Role =
        route.kind === "phone"
          ? "phone"
          : route.kind === "accept"
            ? "accept"
            : route.kind === "mailbox"
              ? "mailbox"
              : "control";
      const data: SocketData = {
        key,
        role,
        ip,
        ...(route.kind === "phone" ? { id: route.id } : {}),
        ...(route.kind === "mailbox" ? { rv: route.rv } : {}),
      };
      if (srv.upgrade(req, { data })) {
        return undefined;
      }
      return new Response("expected a websocket upgrade", { status: 426 });
    },
    websocket: {
      ...relaySocketOptions(options),
      /**
       * The peer took what was queued: re-read the leg, so a drained buffer leaves
       * the totals at once instead of waiting for the 250 ms sweep.
       */
      drain(ws) {
        chargeBuffer(ws as unknown as RelaySocket);
      },
      open(ws) {
        sockets.set(ws.data.key, ws as unknown as RelaySocket);
        if (ws.data.role === "mailbox") {
          // A browser's receiver leg: decided by the mailbox core, never logged with its `rv`.
          const decision = mailbox.open({
            socket: ws.data.key,
            ip: ws.data.ip,
            rv: ws.data.rv ?? "",
          });
          if (!decision.ok) {
            log(`mailbox-refused ${decision.reason}`);
            closeSocket(ws.data.key, RECEIVER_CLOSE[decision.reason]);
            return;
          }
          log("mailbox-open");
          return;
        }
        if (ws.data.role !== "phone") {
          // H2: a `/v1/daemon` or `/v1/accept` socket is admitted here, before
          // it has said anything, and settles when it does (`hello` / `accept`)
          // or dies at `RELAY_PREAUTH_MS`. Past `pendingPerIp` it is refused —
          // a stranger with a loop must not take the fd, nor a slot a real
          // daemon could have used.
          const admitted = core.admitPending({ socket: ws.data.key, ip: ws.data.ip });
          if (!admitted.ok) {
            log(`pending-refused ${logPrefix(ws.data.key)}`);
            closeSocket(ws.data.key, RELAY_CLOSE_REFUSED);
            return;
          }
        }
        if (ws.data.role === "phone") {
          const ip = ws.data.ip;
          const id = ws.data.id ?? "";
          buffered.set(ws.data.key, { frames: [], chars: 0 });
          const decision = core.dial({ socket: ws.data.key, ip, id });
          if (!decision.ok) {
            log(`dial-refused ${decision.reason} ${logPrefix(id)}`);
            buffered.delete(ws.data.key);
            // NOT `core.phoneClosed`: a refused dial never took a slot, so
            // returning one here would free a slot another phone holds.
            closeSocket(ws.data.key, RELAY_CLOSE_REFUSED);
            return;
          }
          if (decision.state === "held") {
            log(`dial-held ${logPrefix(id)}`);
          } else {
            // L1: the stream token's prefix is NOT logged. It correlates
            // nothing once the 10 s expiry has passed, and it is a secret-shaped
            // value in a long-lived log; the id prefix is what an operator needs.
            log(`dial-open ${logPrefix(id)}`);
          }
          apply(decision.effects);
        }
      },
      message(ws, message) {
        const key = ws.data.key;
        if (ws.data.role === "mailbox") {
          // A receiver only listens: anything it says is a client bug.
          log("mailbox-refused talk");
          closeSocket(key, 1003);
          return;
        }
        // Binary is forwarded as the same bytes (a view, no copy, no decode).
        const frame: DataFrame =
          typeof message === "string"
            ? message
            : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
        if (ws.data.role === "control") {
          if (typeof frame !== "string") {
            // The control socket carries JSON text frames only: binary is not guessed at.
            log(`binary-frame ${logPrefix(key)}`);
            closeBoth(key, 1003);
            return;
          }
          onControl(ws as unknown as RelaySocket, frame);
          return;
        }
        if (ws.data.role === "accept") {
          onAcceptLeg(key, frame);
          return;
        }
        if (sizeOf(frame) > RELAY_CONTROL_LIMITS.maxFrameChars) {
          // A legit frame never reaches this (Bun's `maxPayloadLength` refuses it
          // first; a Noise frame is ≤ 65 536 B, a v1 one ~87.4 Ki chars): past
          // it, both legs go, and the phone resyncs on its next dial.
          log(`frame-oversize ${logPrefix(key)}`);
          closeBoth(key, RELAY_CLOSE_UNREGISTERED);
          return;
        }
        forward(key, frame);
      },
      close(ws) {
        const key = ws.data.key;
        // Its bytes leave the leg, its client and the totals in one place: every
        // leg close funnels through here.
        budget.release(key);
        sockets.delete(key);
        buffered.delete(key);
        if (ws.data.role === "control") {
          core.controlClosed(key);
          return;
        }
        if (ws.data.role === "mailbox") {
          // Any close spends the mailbox: one receiver EVER per `rv`.
          mailbox.receiverClosed(key);
          return;
        }
        const peer = peers.get(key);
        peers.delete(key);
        if (peer !== undefined) {
          peers.delete(peer);
          closeSocket(peer);
        }
        if (ws.data.role === "phone") {
          core.phoneClosed(key);
        } else if (ws.data.token !== undefined) {
          core.streamClosed(ws.data.token);
        } else {
          // An accept leg that never carried a token: it was only pre-auth.
          core.pendingClosed(key);
        }
      },
    },
  });

  /** A control socket's frame: `hello` (register), `ping` (liveness), nothing else. */
  function onControl(ws: RelaySocket, text: string): void {
    const key = ws.data.key;
    if (isInboundFrameTooLarge(text)) {
      // The DECODE guard (R1): the string is already allocated, so this bounds
      // the parse, not the memory. A daemon leg never legitimately reaches it.
      log(`control-oversize ${logPrefix(key)}`);
      closeSocket(key, 1009);
      return;
    }
    const parsed = parseFrame(text);
    if (parsed === undefined) {
      log(`control-malformed ${logPrefix(key)}`);
      closeSocket(key, 1008);
      return;
    }
    if (parsed.t === "ping") {
      const registered = core.idOfControl(key) !== undefined;
      if (!registered) {
        // M1: nothing but `hello` before `ready`. A pre-`ready` ping used to be
        // answered, which let an unauthenticated socket accumulate pongs in its
        // backpressure buffer and (with the pre-auth gap, H2) keep itself alive.
        log(`control-unexpected ${logPrefix(key)} ping`);
        closeSocket(key, 1008);
        return;
      }
      const effects = core.ping({ socket: key });
      if (effects.some((effect) => effect.kind === "close")) {
        stats.add("refusedPing");
      }
      apply(effects);
      return;
    }
    if (parsed.t === "push") {
      onPush(ws, parsed);
      return;
    }
    if (parsed.t === "liveactivity") {
      onLiveActivity(ws, parsed);
      return;
    }
    if (parsed.t === "turn") {
      onTurn(ws, parsed.n);
      return;
    }
    if (parsed.t !== "hello") {
      // `accept` belongs on `/v1/accept` (which carries no other frame): a frame
      // on the wrong socket is a client bug, and closing names it.
      log(`control-unexpected ${logPrefix(key)} ${parsed.t}`);
      closeSocket(key, 1008);
      return;
    }
    const decision = core.hello({
      socket: key,
      ip: ws.data.ip,
      v: parsed.v,
      secret: parsed.secret,
    });
    if (!decision.ok) {
      log(`hello-refused ${logPrefix(key)}`);
      apply(decision.effects);
      return;
    }
    log(`ready ${logPrefix(decision.id ?? "")}`);
    apply(decision.effects);
  }

  /**
   * A daemon's `push`: the core decides whether this socket may push (it must be
   * registered) and whether the caps allow it; this delivers it through the APNs
   * client and answers `push-result` with the same `n`.
   *
   * The answer goes to the socket that asked, always — including after a
   * delivery that outlived the socket (a send on a closed socket is dropped by
   * `send`, which is why a late answer cannot resurrect it). Pushes run
   * CONCURRENTLY: one slow APNs request must not delay the next, and several are
   * in flight at once by design (`n` correlates them).
   */
  /**
   * A daemon's `turn` (docs/feat/live-lv4.md): the core decides whether this id
   * may mint now (registered, rate, daily byte budget); this mints with the
   * secret it alone holds and answers `turn-result` with the same `n`. The line
   * carries an id prefix only — never the username, credential or secret.
   */
  function onTurn(ws: RelaySocket, n: number): void {
    const key = ws.data.key;
    const decision = core.turn({ socket: key, n });
    if (!decision.ok) {
      log(`turn-refused ${logPrefix(key)} ${decision.status} ${decision.reason}`);
      apply(decision.effects);
      return;
    }
    const turn = options.turn;
    if (turn === undefined) {
      // Unreachable (the core refuses without the feature), kept honest.
      apply([core.turnResult(key, { n, status: "unavailable" })]);
      return;
    }
    const grant = mintTurnGrant(turn, decision.id, (options.now ?? Date.now)());
    log(`turn-minted ${logPrefix(decision.id)}`);
    send(key, {
      t: "turn-result",
      n,
      status: "ok",
      username: grant.username,
      credential: grant.credential,
      ttl: grant.ttl,
      urls: [...grant.urls],
    });
  }

  function onPush(ws: RelaySocket, frame: RelayPushFrame): void {
    const key = ws.data.key;
    let payloadBytes: number;
    try {
      // The body is built HERE so the 4096-byte bound is checked before the core
      // records anything: an oversized push is refused, never truncated.
      payloadBytes = apnsPayloadBytesOf(frame.payload);
    } catch {
      log(`push-rejected ${logPrefix(key)} payload`);
      apply([core.pushResult(key, { n: frame.n, status: "rejected", reason: "payload" })]);
      return;
    }
    const decision = core.push({ socket: key, ...frame, payloadBytes });
    if (!decision.ok) {
      log(`push-refused ${logPrefix(key)} ${decision.status} ${decision.reason}`);
      apply(decision.effects);
      return;
    }
    const apns = options.apns;
    if (apns === undefined) {
      // Unreachable (the core refuses a push without the feature), kept honest.
      apply([core.pushResult(key, { n: frame.n, status: "unavailable", reason: "no-push" })]);
      return;
    }
    void apns.client.send(decision.request).then((outcome) => {
      // No key, no JWT and no payload in this line: the token is an 8-char prefix.
      // The reason is Apple's own word, BOUNDED here (`^[A-Za-z]{1,64}$`) because
      // a reason is remote input and the log is long-lived (L1): anything else
      // is logged as `other`, never at its own length.
      log(
        `push ${logPrefix(decision.request.token)} ${outcome.status}${
          outcome.reason === undefined ? "" : ` ${loggableApnsReason(outcome.reason)}`
        }`,
      );
      apply([
        core.pushResult(key, {
          n: decision.request.n,
          status: outcome.status,
          ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
        }),
      ]);
    });
  }

  /**
   * A daemon's `liveactivity` frame (docs/feat/mobile-live-activity.md L4): the
   * core decides whether this socket may push an activity and at what priority;
   * this delivers it through the APNs client and answers `push-result` with the
   * same `n` — the SAME answer vocabulary as a push, so a daemon audits both the
   * same way.
   *
   * The body's size is measured HERE, before the core records anything, exactly
   * as a push's is: an oversized activity is refused, never truncated. Runs
   * concurrently with every other push for the same reason.
   */
  function onLiveActivity(ws: RelaySocket, frame: RelayLiveActivityFrame): void {
    const key = ws.data.key;
    let payloadBytes: number;
    try {
      payloadBytes = new TextEncoder().encode(liveActivityPayloadOf(frame.la, Date.now())).length;
    } catch {
      // An unbounded date or a missing content-state: refused, never sent.
      log(`liveactivity-rejected ${logPrefix(key)} payload`);
      apply([core.pushResult(key, { n: frame.n, status: "rejected", reason: "payload" })]);
      return;
    }
    const decision = core.liveActivity({ socket: key, ...frame, payloadBytes });
    if (!decision.ok) {
      log(`liveactivity-refused ${logPrefix(key)} ${decision.status} ${decision.reason}`);
      apply(decision.effects);
      return;
    }
    const apns = options.apns;
    if (apns === undefined) {
      // Unreachable (the core refuses without the feature), kept honest.
      apply([
        core.pushResult(key, { n: frame.n, status: "unavailable", reason: "no-liveactivity" }),
      ]);
      return;
    }
    void apns.client.sendLiveActivity(decision.request).then((outcome) => {
      // No token beyond 8 chars and no payload: an activity's `content-state` is
      // sealed content-adjacent bytes, so logging it would archive them (L5's
      // canary rule, as for a push).
      log(
        `liveactivity ${logPrefix(decision.request.token)} ${outcome.status}${
          outcome.reason === undefined ? "" : ` ${loggableApnsReason(outcome.reason)}`
        }`,
      );
      apply([
        core.pushResult(key, {
          n: decision.request.n,
          status: outcome.status,
          ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
        }),
      ]);
    });
  }

  /** The accept leg's first frame is the token; after that the socket is raw. */
  function onAcceptLeg(key: string, frame: DataFrame): void {
    if (peers.has(key)) {
      if (sizeOf(frame) > RELAY_CONTROL_LIMITS.maxFrameChars) {
        log(`frame-oversize ${logPrefix(key)}`);
        closeBoth(key, RELAY_CLOSE_UNREGISTERED);
        return;
      }
      forward(key, frame);
      return;
    }
    if (typeof frame !== "string") {
      // Before its token the accept leg carries the JSON `accept` frame only.
      log(`binary-frame ${logPrefix(key)}`);
      closeBoth(key, 1003);
      return;
    }
    const text = frame;
    if (isInboundFrameTooLarge(text)) {
      log(`accept-oversize ${logPrefix(key)}`);
      closeSocket(key, 1009);
      return;
    }
    const parsed = parseFrame(text);
    if (parsed === undefined || parsed.t !== "accept") {
      log(`accept-malformed ${logPrefix(key)}`);
      closeSocket(key, 1008);
      return;
    }
    const decision = core.accept({ socket: key, token: parsed.stream, v: parsed.v });
    if (!decision.ok) {
      // L1: `accept-refused` echoed a prefix the ATTACKER chose, on every guess.
      log(`accept-refused ${decision.reason}`);
      if (decision.reason === "expired") {
        // The stream expired unaccepted: its phone is closed `4404` too, so the
        // app retries another address instead of waiting out its idle timeout.
        apply(decision.effects);
      }
      closeSocket(key, RELAY_CLOSE_UNREGISTERED);
      return;
    }
    const socket = sockets.get(key);
    if (socket !== undefined) {
      socket.data.token = decision.token;
    }
    log(`accept ${logPrefix(decision.id)}`);
    join(key, decision.phone);
  }

  const sweep = (): void => {
    apply(core.sweep());
    for (const expired of mailbox.sweep()) {
      log("mailbox-expired");
      closeSocket(expired.socket, expired.code);
    }
    // Re-read every leg still holding bytes: a buffer that drained to 0 without a
    // `drain` handler leaves a stale-high figure, and this rides the existing tick.
    for (const key of budget.legsWithBytes()) {
      const socket = sockets.get(key);
      if (socket !== undefined) {
        chargeBuffer(socket);
      }
    }
    // What the log limiter hid is never silent: one line per kind, per window.
    for (const line of logLimiter.flush()) {
      log(line);
    }
    sample();
  };

  const timer = setInterval(sweep, options.sweepMs ?? DEFAULT_SWEEP_MS);
  // Never hold the process open for the tick alone.
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref(): void }).unref();
  }

  /** `/__status`: aggregate numbers only — no id, address, token or name. */
  const statusBody = () => {
    // Sampled first, so the history carries what `now` says.
    const gauges = sample();
    const { uptimeSeconds, totals, lastMinute, history } = stats.snapshot();
    const { rss, heapUsed } = process.memoryUsage();
    return {
      service: "relay",
      uptimeSeconds,
      memory: { rssBytes: rss, heapUsedBytes: heapUsed },
      now: gauges,
      totals,
      lastMinute,
      history,
    };
  };
  const status =
    options.statusPort === undefined
      ? undefined
      : startStatusListener({ port: options.statusPort, body: statusBody, log });

  return {
    url: `ws://${options.host ?? DEFAULT_RELAY_HOST}:${server.port}`,
    port: server.port,
    statusPort: status?.port,
    core,
    mailbox,
    sweep,
    stop() {
      clearInterval(timer);
      status?.stop();
      options.apns?.client.close();
      server.stop(true);
    },
  };
}

/** Parse one control frame, or `undefined` (a malformed frame is a close, never a guess). */
function parseFrame(text: string) {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = RelayDaemonFrameSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** The limits a flag may override, for `main.ts`'s `--help` and its validation. */
export const RELAY_LIMIT_FLAGS = [
  "max-dials-per-minute",
  "max-streams-per-ip",
  "max-streams-per-id",
  "max-ids",
  "max-ids-per-ip",
  "max-hellos-per-minute",
  "max-pushes-per-minute",
  "max-pushes-per-token-per-minute",
  "max-buffer-mib",
  "max-turn-mints-per-minute",
  "max-turn-gb-per-day",
] as const;

export type RelayLimitFlag = (typeof RELAY_LIMIT_FLAGS)[number];

/** Map one limit flag onto the core's limits (pure: the parse validates, this applies). */
export function limitsFromFlags(
  flags: Partial<Record<RelayLimitFlag, number>>,
): Partial<RelayLimits> {
  const limits: { -readonly [K in keyof RelayLimits]?: number } = {};
  if (flags["max-dials-per-minute"] !== undefined) {
    limits.dialsPerMinutePerIp = flags["max-dials-per-minute"];
  }
  if (flags["max-streams-per-ip"] !== undefined) {
    limits.concurrentPerIp = flags["max-streams-per-ip"];
  }
  if (flags["max-streams-per-id"] !== undefined) {
    limits.streamsPerId = flags["max-streams-per-id"];
  }
  if (flags["max-ids"] !== undefined) {
    limits.registeredIds = flags["max-ids"];
  }
  if (flags["max-ids-per-ip"] !== undefined) {
    limits.registeredPerIp = flags["max-ids-per-ip"];
  }
  if (flags["max-hellos-per-minute"] !== undefined) {
    limits.hellosPerMinutePerIp = flags["max-hellos-per-minute"];
  }
  if (flags["max-pushes-per-minute"] !== undefined) {
    limits.pushesPerMinutePerId = flags["max-pushes-per-minute"];
  }
  if (flags["max-pushes-per-token-per-minute"] !== undefined) {
    limits.pushesPerMinutePerToken = flags["max-pushes-per-token-per-minute"];
  }
  if (flags["max-buffer-mib"] !== undefined) {
    // The one flag in MiB, because it is the only one an operator reasons about in
    // megabytes: the total the relay may have queued across every leg.
    limits.globalBufferBytes = flags["max-buffer-mib"] * 1024 * 1024;
  }
  if (flags["max-turn-mints-per-minute"] !== undefined) {
    limits.turnMintsPerMinutePerId = flags["max-turn-mints-per-minute"];
  }
  if (flags["max-turn-gb-per-day"] !== undefined) {
    // In GB (10^9), as the infra repo's `env.turn.sh` states the budget.
    limits.turnBytesPerDayPerId = flags["max-turn-gb-per-day"] * 1_000_000_000;
  }
  return limits;
}
