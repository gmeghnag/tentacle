/**
 * The transport seam: every engine connection is a `ByteDuplex` handed out by a
 * `Dialer`. HTTP, the exec hijack and the stdout/stderr demux are written only
 * against this interface, so a unix socket, TCP(+TLS) and — slice A2 — an
 * `ssh … docker system dial-stdio` child's stdio are three dialers of ONE code
 * path. Nothing above this file knows which one it is riding.
 *
 * `socketDialer` is the `Bun.connect` implementation (unix, Windows named pipe
 * and tcp/TLS). Probed behaviour it is built on (docs/feat/docker-engine-client.md,
 * Execution): `write` may accept fewer bytes than given (always 0 before the TLS
 * handshake) → the rest is queued and flushed on `drain`; `shutdown()` sends a FIN
 * and keeps reading (half-close) over TCP, TLS and unix; a TLS verification failure
 * arrives in `handshake(…, false, error)` after `Bun.connect` has resolved — so
 * a TLS dial resolves only after a successful handshake. A NAMED PIPE has no
 * half-close (no FIN), and what `shutdown()` does on a Bun pipe client is not
 * probed yet (docs/feat/windows-containers, load-bearing assumption) — so its
 * `end()` only flushes, never shuts down, and `close()` is the peer's EOF.
 */
import { statSync } from "node:fs";
import type { Socket } from "bun";
import type { EngineEndpoint } from "./engine-endpoint.ts";

export interface ByteDuplex {
  /** Never partial from the caller's view: the dialer queues what the kernel did not take. */
  write(bytes: Uint8Array): void;
  /** Bytes queued but not yet handed to the kernel (backpressure). */
  readonly buffered: number;
  /** Bytes arriving before a handler is set are held, then flushed to it. */
  setOnData(fn: (bytes: Uint8Array) => void): void;
  /** The queue drained (`buffered` went back to 0). */
  setOnDrain(fn: () => void): void;
  /** The peer finished (FIN) or the link failed; fires once (late handlers still get it). */
  setOnEnd(fn: (error?: Error) => void): void;
  /** Write-side half-close (FIN) once the queue is flushed; reading continues. */
  end(): void;
  /** Close both directions now (queued bytes are dropped); idempotent; fires onEnd once. */
  close(): void;
}

export type Dialer = (signal?: AbortSignal) => Promise<ByteDuplex>;

export type SocketEndpoint = Extract<EngineEndpoint, { kind: "unix" | "npipe" | "tcp" }>;

export interface SocketDialerOptions {
  /** Give up connecting (incl. the TLS handshake) after this long. Default 10 s. */
  readonly connectTimeoutMs?: number;
  /** TCP keepalive initial delay; dead TCP links are detected by the kernel. Default 30 s. */
  readonly keepAliveMs?: number;
  /**
   * The host platform (`process.platform`): it decides two MESSAGES only — a
   * win32 `unix` dial gives `ECONNREFUSED` for a plain file. Absent → the POSIX row.
   * (Linux refuses a plain file too: on POSIX the dialer reads the file type.)
   */
  readonly platform?: string;
}

export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_KEEPALIVE_MS = 30_000;

function where(ep: SocketEndpoint): string {
  return ep.kind === "tcp" ? `${ep.host}:${ep.port}` : ep.path;
}

/** The `cert.pem` hint: an engine that wants a client certificate, said once. */
function certHint(ep: SocketEndpoint, dir: string | undefined): string {
  return `${where(ep)} (${ep.source}) closed the TLS connection without responding — if it requires a client certificate, provide cert.pem/key.pem${dir ? ` in ${dir}` : ""}`;
}

/** What the caller found out about a failed endpoint, beyond the error itself. */
export interface DialFacts {
  /** A `unix` path exists and is not a socket (Linux refuses such a dial). */
  readonly notSocket?: boolean;
}

/**
 * Whether a refused `unix` path is known not to be a socket. Follows links, and
 * claims nothing when the path cannot be read. Never on a win32 host, whose
 * `stat` cannot tell a socket file from a plain one.
 */
function dialFacts(ep: SocketEndpoint, error: unknown): DialFacts {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (ep.kind !== "unix" || code !== "ECONNREFUSED" || process.platform === "win32") {
    return {};
  }
  try {
    return { notSocket: !statSync(ep.path).isSocket() };
  } catch {
    return {};
  }
}

/**
 * Translate a dial/handshake failure into an actionable message naming the endpoint.
 * `platform` only picks the WORDING (a win32 unix dial to a plain file is refused,
 * not unsupported), never the rule; a `notSocket` fact overrides a `unix` code.
 */
export function dialError(
  ep: SocketEndpoint,
  error: unknown,
  platform?: string,
  facts: DialFacts = {},
): Error {
  const err = error as { code?: unknown; message?: unknown } | undefined;
  const code = typeof err?.code === "string" ? err.code : "";
  const detail = typeof err?.message === "string" ? err.message : String(error);
  const at = `${where(ep)} (${ep.source})`;
  // A mTLS rejection can arrive as an ERROR rather than a clean close (Bun on
  // win32: `…TLSV1_ALERT_CERTIFICATE_REQUIRED`), so the hint follows the code
  // and the message too — on every OS.
  if (ep.kind === "tcp" && /CERTIFICATE_REQUIRED/i.test(`${code} ${detail}`)) {
    return new Error(
      `${certHint(ep, ep.tls?.dir)} (${code || detail}) — check cert.pem/key.pem${ep.tls?.dir ? ` in ${ep.tls.dir}` : ""}`,
    );
  }
  if (ep.kind === "npipe") {
    switch (code) {
      case "ENOENT":
      case "ENOTDIR":
        return new Error(
          `no engine pipe at ${at} — is Docker Desktop running / \`podman machine start\`?`,
        );
      case "EACCES":
      case "EPERM":
        return new Error(
          `permission denied on the engine pipe ${at} — is your user in the \`docker-users\` group?`,
        );
      case "EBUSY":
        return new Error(`the engine pipe ${at} is busy — retry`);
    }
    return new Error(
      `cannot connect to the Docker engine at ${at}: ${code ? `${code}: ` : ""}${detail}`,
    );
  }
  if (ep.kind === "unix") {
    switch (facts.notSocket === true ? "ENOTSOCK" : code) {
      case "ENOENT":
        return new Error(
          `Docker engine socket not found at ${at} — is Docker Desktop running / \`podman machine start\`?`,
        );
      case "ECONNREFUSED":
        return new Error(
          platform === "win32"
            ? `nothing is listening on ${at} (or it is not a socket) — the engine is not running`
            : `nothing is listening on ${at} — the engine is not running${ep.path.includes("podman") ? " (start it with `podman machine start`)" : ""}`,
        );
      case "ENOTSOCK":
        return new Error(`${at} is not a socket — check the Docker host / context endpoint`);
      case "EACCES":
      case "EPERM":
        return new Error(
          `permission denied on ${at} — on Linux add your user to the \`docker\` group (root-equivalent) or use rootless Docker/Podman`,
        );
    }
  }
  if (ep.kind === "tcp") {
    if (/CERT|SELF_SIGNED|TLS|SSL|ISSUER|ALTNAME|HOSTNAME|VERIFY/.test(code)) {
      const dir = ep.tls?.dir;
      return new Error(
        `TLS verification of ${at} failed (${code}: ${detail}) — check ca.pem${dir ? ` in ${dir}` : ""} / the context's TLS material`,
      );
    }
    switch (code) {
      case "ECONNREFUSED":
        return new Error(`connection refused by ${at} — is the engine listening there?`);
      case "ENOTFOUND":
      case "EAI_AGAIN":
      case "EAI_NONAME":
      case "DNSException":
        return new Error(`cannot resolve ${ep.host} (${ep.source}): ${detail}`);
      case "ETIMEDOUT":
        return new Error(`timed out connecting to ${at}`);
      case "ECONNRESET":
        return new Error(`connection reset by ${at}${ep.tls ? " during the TLS handshake" : ""}`);
    }
  }
  return new Error(
    `cannot connect to the Docker engine at ${at}: ${code ? `${code}: ` : ""}${detail}`,
  );
}

/** The mTLS handshake's context: what decides whether a close/error IS the refusal. */
export interface MtlsContext {
  /** The endpoint asked for TLS. */
  readonly useTls: boolean;
  /** The endpoint carries a client certificate (then a refusal is not ours to explain). */
  readonly hasClientCert: boolean;
  /** Bytes the engine sent before the close: the refusal is silent. */
  readonly received: number;
  readonly dir?: string | undefined;
}

/**
 * The client-certificate refusal's hint, or `undefined` when this close/error is
 * something else. Two shapes reach us: POSIX reports a CLEAN close before any
 * byte, while Bun on win32 reports the TLS alert as an ERROR
 * (`…TLSV1_ALERT_CERTIFICATE_REQUIRED`) — the reason the hint used to be lost
 * there (docs/feat/windows-containers OD11). Both are accepted now.
 */
export function mtlsHint(
  ep: SocketEndpoint,
  error: Error | undefined,
  at: MtlsContext,
): Error | undefined {
  if (at.useTls && !at.hasClientCert && at.received === 0 && isCertRefusal(error)) {
    return new Error(certHint(ep, at.dir));
  }
  return undefined;
}

const isCertRefusal = (error: Error | undefined): boolean =>
  error === undefined ||
  /CERTIFICATE_REQUIRED/i.test(
    `${String((error as { code?: unknown }).code ?? "")} ${error.message}`,
  );

/** A `ByteDuplex` over one `Bun.connect` socket. */
class SocketDuplex implements ByteDuplex {
  socket: Socket<undefined> | undefined;
  /** Bytes received so far (an mTLS rejection shows up as a close before any). */
  received = 0;
  /**
   * `end()` may send a FIN and keep reading. False on a Windows named pipe,
   * which has no half-close: there `shutdown()` could be a FULL close that also
   * drops the read side, so it is never called (the plan's conservative cure).
   */
  private readonly canHalfClose: boolean;
  private readonly pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private endRequested = false;
  private shutDown = false;
  private closed = false;
  private ended = false;
  private endError: Error | undefined;
  private held: Uint8Array[] = [];
  private onData: ((bytes: Uint8Array) => void) | undefined;
  private onDrain: (() => void) | undefined;
  private onEnd: ((error?: Error) => void) | undefined;

  constructor(canHalfClose = true) {
    this.canHalfClose = canHalfClose;
  }

  get buffered(): number {
    return this.pendingBytes;
  }

  write(bytes: Uint8Array): void {
    if (this.closed || this.endRequested || bytes.length === 0) {
      return;
    }
    if (this.socket === undefined || this.pending.length > 0) {
      this.enqueue(bytes);
      return;
    }
    const n = this.socket.write(bytes);
    if (n < bytes.length) {
      this.enqueue(bytes.subarray(Math.max(n, 0)));
    }
  }

  private enqueue(bytes: Uint8Array): void {
    this.pending.push(bytes);
    this.pendingBytes += bytes.length;
  }

  /** Hand queued bytes to the socket (on `drain`, and once connected). */
  flush(): void {
    const socket = this.socket;
    if (socket === undefined || this.closed) {
      return;
    }
    while (this.pending.length > 0) {
      const head = this.pending[0] as Uint8Array;
      const n = Math.max(socket.write(head), 0);
      this.pendingBytes -= n;
      if (n < head.length) {
        this.pending[0] = head.subarray(n);
        return; // the next `drain` resumes
      }
      this.pending.shift();
    }
    this.maybeShutdown();
    this.onDrain?.();
  }

  private maybeShutdown(): void {
    if (!this.canHalfClose) {
      return; // a named pipe never gets a FIN: `close()` is the peer's EOF
    }
    if (this.endRequested && !this.shutDown && this.pending.length === 0 && this.socket) {
      this.shutDown = true;
      this.socket.shutdown();
    }
  }

  setOnData(fn: (bytes: Uint8Array) => void): void {
    this.onData = fn;
    const held = this.held;
    this.held = [];
    for (const bytes of held) {
      fn(bytes);
    }
  }

  setOnDrain(fn: () => void): void {
    this.onDrain = fn;
  }

  setOnEnd(fn: (error?: Error) => void): void {
    this.onEnd = fn;
    if (this.ended) {
      fn(this.endError);
    }
  }

  end(): void {
    if (this.closed || this.endRequested) {
      return;
    }
    this.endRequested = true;
    if (!this.canHalfClose) {
      this.flush(); // deliver what is queued; reading continues until close()
      return;
    }
    this.maybeShutdown();
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.pending.length = 0;
    this.pendingBytes = 0;
    try {
      this.socket?.end();
    } catch {
      // already gone
    }
    this.fireEnd();
  }

  /** Socket events → the duplex. */
  data(bytes: Uint8Array): void {
    this.received += bytes.length;
    if (this.closed) {
      return;
    }
    if (this.onData) {
      this.onData(bytes);
    } else {
      this.held.push(new Uint8Array(bytes)); // Bun reuses the buffer
    }
  }

  fireEnd(error?: Error): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    this.endError = error;
    this.onEnd?.(error);
  }

  /** Abandon a socket that never became usable (timeout / abort / failed handshake). */
  abandon(): void {
    this.closed = true;
    try {
      this.socket?.terminate();
    } catch {
      // already gone
    }
  }
}

/**
 * `Bun.connect` dialer for unix and tcp(/TLS) endpoints. Resolves once the
 * socket is usable (after the TLS handshake for TLS); rejects with `dialError`.
 */
export function socketDialer(ep: SocketEndpoint, options: SocketDialerOptions = {}): Dialer {
  const timeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const keepAliveMs = options.keepAliveMs ?? DEFAULT_KEEPALIVE_MS;
  const platform = options.platform;
  const tls = ep.kind === "tcp" ? ep.tls : undefined;
  const useTls = tls !== undefined;
  const verify = ep.kind === "tcp" && !ep.insecure;
  const mtls = { useTls, hasClientCert: tls?.cert !== undefined, dir: tls?.dir };
  // Every failure is worded once: the endpoint, the platform's wording.
  const dialFail = (error: unknown): Error => dialError(ep, error, platform, dialFacts(ep, error));

  return (signal) =>
    new Promise<ByteDuplex>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("aborted", "AbortError"));
        return;
      }
      const duplex = new SocketDuplex(ep.kind !== "npipe");
      let settled = false;
      let usable = false;
      const timer = setTimeout(() => {
        fail(new Error(`timed out connecting to ${where(ep)} (${ep.source}) after ${timeoutMs}ms`));
      }, timeoutMs);
      const onAbort = (): void => fail(new DOMException("aborted", "AbortError"));
      const cleanup = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const fail = (error: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        duplex.abandon();
        reject(error);
      };
      const ready = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        usable = true;
        cleanup();
        duplex.flush();
        resolve(duplex);
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      const handlers = {
        open(socket: Socket<undefined>): void {
          duplex.socket = socket;
          if (settled && !usable) {
            socket.terminate(); // timed out / aborted while connecting
            return;
          }
          if (!useTls) {
            ready();
          }
        },
        handshake(socket: Socket<undefined>, success: boolean, error: Error | null): void {
          duplex.socket = socket;
          if (success || !verify) {
            ready();
          } else {
            fail(dialFail(error));
          }
        },
        data(_socket: Socket<undefined>, bytes: Uint8Array): void {
          duplex.data(bytes);
        },
        drain(): void {
          duplex.flush();
        },
        end(): void {
          duplex.fireEnd();
        },
        close(_socket: Socket<undefined>, error?: Error): void {
          if (!settled) {
            fail(
              dialFail(
                error ?? Object.assign(new Error("connection closed"), { code: "ECONNRESET" }),
              ),
            );
            return;
          }
          // mTLS: either a clean close before a single byte, or the ERROR Bun
          // raises for it on win32 (`…TLSV1_ALERT_CERTIFICATE_REQUIRED`).
          duplex.fireEnd(mtlsHint(ep, error, { ...mtls, received: duplex.received }) ?? error);
        },
        error(_socket: Socket<undefined>, error: Error): void {
          if (!settled) {
            fail(dialFail(error));
            return;
          }
          duplex.fireEnd(mtlsHint(ep, error, { ...mtls, received: duplex.received }) ?? error);
        },
        connectError(_socket: Socket<undefined>, error: Error): void {
          fail(dialFail(error));
        },
      };

      // A named pipe IS `unix` to Bun (`Bun.connect({unix: "\\.\pipe\\x"})` —
      // probe `bun-connect-pipe` PASS on the PC, docs/feat/windows-ci.md).
      const connectOptions =
        ep.kind === "unix" || ep.kind === "npipe"
          ? { unix: ep.path, socket: handlers }
          : {
              hostname: ep.host,
              port: ep.port,
              socket: handlers,
              ...(tls
                ? {
                    tls: {
                      ...(tls.ca !== undefined ? { ca: tls.ca } : {}),
                      ...(tls.cert !== undefined ? { cert: tls.cert } : {}),
                      ...(tls.key !== undefined ? { key: tls.key } : {}),
                      serverName: ep.host,
                      rejectUnauthorized: verify,
                    },
                  }
                : {}),
            };
      // `@types/bun` 1.1 types `tls` as boolean on connect; Bun ≥1.4 takes TLSOptions.
      Bun.connect(connectOptions as unknown as Parameters<typeof Bun.connect>[0]).then(
        (socket) => {
          if (settled && !usable) {
            socket.terminate(); // timed out / aborted while connecting
            return;
          }
          if (ep.kind === "tcp") {
            socket.setKeepAlive?.(true, keepAliveMs);
          }
        },
        (error: unknown) => fail(dialFail(error)),
      );
    });
}
