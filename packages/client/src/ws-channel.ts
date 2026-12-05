/**
 * Adapts a WebSocket (Bun's or the browser's) to the transport's
 * `DuplexChannel`. `connectWebSocket` resolves once the socket is open, so the
 * caller can immediately `initialize`.
 */
import {
  type ByteCarrier,
  type CarrierFrame,
  type DuplexChannel,
  MAX_BYTES_FRAME,
  carrierFrameOf,
  checkBytesFrame,
} from "@tentacle/transport";
import { ChannelError } from "./link-machine.ts";

interface WebSocketLike {
  send(data: string | Uint8Array): void;
  close(): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  binaryType?: string;
}

/**
 * Adapts a WebSocket (Bun's, the browser's, React Native's) to the Noise
 * channel's raw `ByteCarrier` (E2E v2: binary frames,
 * docs/feat/noise-binary-carrier.md). Dumb on purpose: it hands up exactly
 * what the socket gave (`carrierFrameOf`) — bytes, or a text frame for the
 * Noise layer to diagnose — and closes on anything else (a `Blob`), never
 * `String(x)`.
 */
export class WebSocketCarrier implements ByteCarrier {
  private onMessage?: (frame: CarrierFrame) => void;
  private onClose?: () => void;
  private closed = false;

  constructor(private readonly ws: WebSocketLike) {
    // Bun's client defaults to "nodebuffer", a browser to "blob": pinned, so
    // binary arrives as an ArrayBuffer everywhere (RN's default already is).
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (event) => {
      if (this.closed) return;
      const frame = carrierFrameOf(event.data);
      if (frame === null) {
        // Not a frame this channel can carry: the carrier ends here, at once.
        this.ws.close();
        this.fireClose();
        return;
      }
      this.onMessage?.(frame);
    });
    ws.addEventListener("close", () => this.fireClose());
    ws.addEventListener("error", () => this.fireClose());
  }

  send(data: Uint8Array): void {
    if (!this.closed) {
      this.ws.send(data);
    }
  }
  close(): void {
    if (this.closed) {
      return;
    }
    this.ws.close();
  }
  setOnMessage(handler: (frame: CarrierFrame) => void): void {
    this.onMessage = handler;
  }
  setOnClose(handler: () => void): void {
    this.onClose = handler;
  }
  private fireClose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.onClose?.();
  }
}

export class WebSocketChannel implements DuplexChannel {
  private onMessage?: (data: string) => void;
  private onBytes?: (data: Uint8Array) => void;
  private onClose?: () => void;
  private closed = false;

  constructor(private readonly ws: WebSocketLike) {
    // Pinned, so a binary frame arrives as an ArrayBuffer on every runtime
    // (Bun's client defaults to "nodebuffer", a browser to "blob").
    ws.binaryType = "arraybuffer";
    ws.addEventListener("message", (event) => {
      if (this.closed) return;
      // BF3: a binary frame is a byte frame, never `String(data)`.
      const frame = carrierFrameOf(event.data);
      if (frame === null) {
        this.ws.close();
        this.fireClose();
        return;
      }
      if (typeof frame === "string") {
        this.onMessage?.(frame);
        return;
      }
      if (frame.length === 0 || frame.length > MAX_BYTES_FRAME || !this.onBytes) {
        // Off-cap, empty, or nobody owns bytes (D4): close, never a silent drop.
        this.ws.close();
        this.fireClose();
        return;
      }
      this.onBytes(frame);
    });
    ws.addEventListener("close", () => this.fireClose());
    ws.addEventListener("error", () => this.fireClose());
  }

  send(data: string): void {
    if (!this.closed) {
      this.ws.send(data);
    }
  }
  sendBytes(data: Uint8Array): void {
    checkBytesFrame(data);
    if (!this.closed) {
      this.ws.send(data); // Bun copies it into its socket buffer
    }
  }
  close(): void {
    if (this.closed) {
      return;
    }
    this.ws.close();
  }
  setOnMessage(handler: (data: string) => void): void {
    this.onMessage = handler;
  }
  setOnBytes(handler: (data: Uint8Array) => void): void {
    this.onBytes = handler;
  }
  setOnClose(handler: () => void): void {
    this.onClose = handler;
  }
  private fireClose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.onClose?.();
  }
}

/**
 * Server-TLS trust for a `wss://` daemon (docs/feat/client-tls-trust.md).
 * Bun's WebSocket client verifies against the system CAs only, so a
 * self-signed / private-CA daemon needs one of these, per connection:
 * `ca` — the PEM of the CA (or the self-signed cert) that signed the daemon's
 * server cert; verification stays fully on. `rejectUnauthorized: false` —
 * skip verification; a dev-only escape hatch. This is the same per-call `tls`
 * object the k8s pod path composes (`k8s/kube-auth.ts`); the `init` of a Bun
 * `new WebSocket(url, init)` honours it. NOTE: `disableTlsCerts` does NOT
 * work on the WS client — it is a fetch-only knob.
 */
export interface TlsOptions {
  readonly ca?: string;
  readonly rejectUnauthorized?: boolean;
}

export interface ConnectOptions {
  /** Bearer token; sent as an `Authorization` header (Bun) and `?token=` fallback. */
  readonly token?: string;
  /** Trust a daemon whose cert is not in the system store (see `TlsOptions`). */
  readonly tls?: TlsOptions;
}

type OpenableSocket = WebSocketLike & {
  addEventListener(type: "open", cb: () => void): void;
  addEventListener(type: "close", cb: (event: { code?: number }) => void): void;
  addEventListener(type: "error", cb: (event: unknown) => void): void;
};

/** The socket constructor (Bun's / the browser's), injectable for tests. */
export type WebSocketCtor = new (url: string, init?: unknown) => unknown;

/**
 * The upgrade URL and init for a token and a TLS trust: an `Authorization`
 * header (Bun supports a headers option), `?token=` for clients that cannot
 * set headers, and the `tls` object, coexisting in the same init.
 */
function socketTarget(
  url: string,
  token: string | undefined,
  tls?: TlsOptions,
): { target: string; init?: unknown } {
  let target = url;
  const init: { headers?: Record<string, string>; tls?: TlsOptions } = {};
  if (token) {
    const u = new URL(url);
    if (!u.searchParams.has("token")) {
      u.searchParams.set("token", token);
    }
    target = u.toString();
    init.headers = { Authorization: `Bearer ${token}` };
  }
  if (tls) {
    init.tls = tls;
  }
  return init.headers === undefined && init.tls === undefined ? { target } : { target, init };
}

function openSocket(
  url: string,
  token: string | undefined,
  tls: TlsOptions | undefined,
  Ctor: WebSocketCtor,
): OpenableSocket {
  const { target, init } = socketTarget(url, token, tls);
  return (init === undefined ? new Ctor(target) : new Ctor(target, init)) as OpenableSocket;
}

/** Open a WebSocket to the daemon and resolve a ready channel. */
export function connectWebSocket(
  url: string,
  options: ConnectOptions = {},
): Promise<WebSocketChannel> {
  const ws = openSocket(url, options.token, options.tls, WebSocket as unknown as WebSocketCtor);
  return new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(new WebSocketChannel(ws)));
    ws.addEventListener("error", () => reject(new Error(`failed to connect to ${url}`)));
  });
}

/**
 * Classify an upgrade that closed before `open`, its code normalised by
 * `upgradeFailureOf`: every non-101 answer
 * (401, a proxy's 502, …) is 1002 and an unreachable host 1006
 * (docs/feat/client-reattach-frontends.md, Experiment Q8), so a 1002 is told
 * apart by `probeStatus`: the HTTP status of a plain GET to the same URL (the
 * daemon answers 401 to a bad token, 426 to a good one), `null` when the probe
 * failed — never terminal on a guess. A 1015 is a failed TLS handshake.
 */
/** A pre-open failure in canonical form (see `upgradeFailureOf`). */
export interface UpgradeFailure {
  /** 1002 = the upgrade was refused, 1015 = the TLS handshake failed, else as closed. */
  readonly code: number;
  /** The refusing HTTP status when the socket said it; `null` = unknown (probe it). */
  readonly status: number | null;
  /** Why the TLS handshake failed, when the socket said it. */
  readonly tlsDetail?: string;
}

/**
 * Normalise what Bun reports for an upgrade that failed before `open`
 * (docs/library-bugs.md, Bun 1.4.5 WebSocket upgrade failure). Bun 1.4.3
 * closes a refused upgrade 1002 and a failed TLS handshake 1015. Bun 1.4.5
 * closes every pre-open failure 1006 with an empty reason; only the `error`
 * event's message says why (`… failed: Expected 101 status code: 401`,
 * `… failed: TLS handshake failed: self signed certificate`). Both map to the
 * same codes here, so the classification and the CLI's close-1015 hint hold
 * on either runtime.
 */
export function upgradeFailureOf(
  closeCode: number,
  errorMessage: string | undefined,
): UpgradeFailure {
  const message = errorMessage ?? "";
  const refused = /Expected 101 status code(?::\s*(\d{3})\b)?/.exec(message);
  if (refused !== null || closeCode === 1002) {
    const status = refused?.[1] === undefined ? null : Number(refused[1]);
    return { code: 1002, status };
  }
  const tls = /TLS handshake failed(?::\s*(.+))?/.exec(message);
  if (tls !== null || closeCode === 1015) {
    const detail = tls?.[1]?.trim();
    return detail ? { code: 1015, status: null, tlsDetail: detail } : { code: 1015, status: null };
  }
  return { code: closeCode, status: null };
}

export function classifyUpgradeFailure(
  closeCode: number,
  probeStatus: number | null,
  tlsDetail?: string,
): ChannelError {
  if (closeCode === 1002) {
    if (probeStatus === 401) {
      return new ChannelError("unauthorized", "the daemon answered 401 to the token", closeCode);
    }
    return new ChannelError(
      "rejected",
      probeStatus === null
        ? "the daemon refused the upgrade"
        : `the daemon refused the upgrade (HTTP ${probeStatus})`,
      closeCode,
    );
  }
  if (closeCode === 1015) {
    // Bun closes a `wss://` upgrade whose TLS handshake failed with 1015: an
    // untrusted cert (self-signed / private CA / wrong CA), or a daemon that
    // does not serve TLS at all (docs/feat/client-tls-trust.md). Still
    // transient: a redial may meet a rotated cert.
    const why = tlsDetail === undefined ? "" : `: ${tlsDetail}`;
    return new ChannelError(
      "unreachable",
      `TLS handshake failed${why} (close 1015): the daemon's certificate is not trusted, or it does not serve TLS`,
      closeCode,
    );
  }
  return new ChannelError("unreachable", `cannot reach the daemon (close ${closeCode})`, closeCode);
}

export interface ChannelFactoryDeps {
  readonly WebSocket?: WebSocketCtor;
  /**
   * The classifying GET (see `webSocketChannelFactory`): `init` carries the
   * token header AND the TLS trust, because the probe must complete the
   * handshake to read the daemon's 401 (a `wss://` GET fails its own handshake
   * without `tls`, which would misclassify a bad token as `rejected`).
   */
  readonly fetch?: (
    url: string,
    init: { headers: Record<string, string>; tls?: TlsOptions },
  ) => Promise<{
    readonly status: number;
  }>;
}

/**
 * A `RemoteClient` channel factory for a daemon's WebSocket URL: each call
 * dials once and resolves an open channel, or rejects with a `ChannelError`
 * (`unauthorized` is terminal, see `classifyUpgradeFailure`).
 */
export function webSocketChannelFactory(
  url: string,
  options: ConnectOptions = {},
  deps: ChannelFactoryDeps = {},
): () => Promise<WebSocketChannel> {
  return dialWith(url, options, deps, (ws) => new WebSocketChannel(ws));
}

/**
 * `webSocketChannelFactory` for the Noise channel's raw carrier: the same dial,
 * upgrade classification and TLS trust, resolving a `WebSocketCarrier` (E2E v2,
 * docs/feat/noise-binary-carrier.md). What `secureChannelFactory` dials.
 */
export function webSocketCarrierFactory(
  url: string,
  options: ConnectOptions = {},
  deps: ChannelFactoryDeps = {},
): () => Promise<WebSocketCarrier> {
  return dialWith(url, options, deps, (ws) => new WebSocketCarrier(ws));
}

/** One dial per call; `wrap` adapts the open socket (text channel or byte carrier). */
function dialWith<T>(
  url: string,
  options: ConnectOptions,
  deps: ChannelFactoryDeps,
  wrap: (ws: OpenableSocket) => T,
): () => Promise<T> {
  const Ctor = deps.WebSocket ?? (WebSocket as unknown as WebSocketCtor);
  const probe = async (): Promise<number | null> => {
    const { target } = socketTarget(url, options.token);
    const doFetch = deps.fetch ?? fetch;
    try {
      // The probe must complete the TLS handshake to read the daemon's 401, so
      // it carries the same `tls` trust as the socket (without it a `wss://`
      // GET fails its own handshake → a bad token would be misclassified).
      const res = await doFetch(target.replace(/^ws/, "http"), {
        headers: options.token ? { Authorization: `Bearer ${options.token}` } : {},
        ...(options.tls ? { tls: options.tls } : {}),
      });
      return res.status;
    } catch {
      return null;
    }
  };
  return () =>
    new Promise((resolve, reject) => {
      let opened = false;
      const ws = openSocket(url, options.token, options.tls, Ctor);
      ws.addEventListener("open", () => {
        opened = true;
        resolve(wrap(ws));
      });
      // Bun 1.4.5 says why an upgrade failed only in the `error` event that
      // precedes the close (see `upgradeFailureOf`).
      let errorMessage: string | undefined;
      ws.addEventListener("error", (event) => {
        const message = (event as { message?: unknown } | null)?.message;
        if (typeof message === "string") {
          errorMessage = message;
        }
      });
      ws.addEventListener("close", (event) => {
        if (opened) {
          return; // the channel's own close path
        }
        const closed = typeof event.code === "number" ? event.code : 1006;
        const failure = upgradeFailureOf(closed, errorMessage);
        if (failure.code !== 1002) {
          reject(classifyUpgradeFailure(failure.code, null, failure.tlsDetail));
          return;
        }
        if (failure.status !== null) {
          reject(classifyUpgradeFailure(1002, failure.status));
          return;
        }
        void probe().then((status) => reject(classifyUpgradeFailure(1002, status)));
      });
    });
}
