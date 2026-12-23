/**
 * One `BrowserLink` per daemon (docs/feat/browser-inspect.md §1), built like
 * the MCP hub: it dials the host's hub lazily (`hub.sock`, or on win32 the pipe
 * its record names, behind its token), re-dials on demand, and reports
 * `status()` for a UI. The worker and `serve` share this one module; the
 * `browser_*` tools (B4) will call `call()`.
 */
import { spawn } from "node:child_process";
import { type Socket, createConnection } from "node:net";
import { redactText } from "@tentacle/agent";
import { BROWSER_LINK_VERSION, HUB_MAX_LINE_BYTES, HubEvent, type HubOp } from "@tentacle/browser";
import { addedOriginEntries } from "@tentacle/core";
import { type BrowserPausePort, type BrowserToolset, createBrowserToolset } from "@tentacle/tools";
import { ByteFramer } from "@tentacle/transport";
import { NO_EXTENSION_MESSAGE, hubEndpoint } from "./browser-host.ts";
import { requestAuth } from "./local-auth.ts";

/** Q6: start Chrome in the background (`open -g`), macOS only; detached, output ignored. */
export function launchChrome(): Promise<void> {
  const child = spawn("open", ["-g", "-a", "Google Chrome"], { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
  return Promise.resolve();
}

/**
 * The daemon's ONE browser toolset over its link (docs/feat/browser-inspect.md
 * B4): per-session masking keys and leases live here, so an agent rebuilt by
 * a settings change keeps them. The generic `redactText` runs last on every
 * text the tools return, whatever `tools.redactSecrets` says.
 */
export function browserToolsetOf(
  link: Pick<BrowserLink, "call">,
  launch: (() => Promise<void>) | undefined = process.platform === "darwin"
    ? launchChrome
    : undefined,
  /**
   * feat/browser-person-pause D8: the session's ONE pause, read late (the
   * desktop toolset's `browserPause()`); absent → the browser has no pause.
   */
  pause?: () => BrowserPausePort | undefined,
  /** `desktop.neverCaptureOrigins`: `browser_open`'s own gate (never-capture-origins). */
  neverCaptureOrigins?: readonly string[],
  /**
   * The extension's «Ferma» (R2-1): Esc's own `cancel(turnId)` of the session's
   * current turn, read late (the host is built after this toolset).
   */
  stopTurn?: (sessionId: string) => boolean,
): BrowserToolset {
  return createBrowserToolset({
    backend: { call: (op) => link.call(op), ...(launch !== undefined ? { launch } : {}) },
    textNet: (text) => redactText(text),
    ...(pause !== undefined ? { pause } : {}),
    ...(neverCaptureOrigins !== undefined ? { neverCaptureOrigins } : {}),
    ...(stopTurn !== undefined ? { stopTurn } : {}),
  });
}

/**
 * The extension's «Ferma» on this daemon (docs/feat/browser-asks-simplify.md
 * R2-1, R3-5): on the hub's `{event:"stop"}` the toolset stops the turn of each
 * session whose current turn used the browser (Esc's own call), and the hub
 * hears how many — so the person's press is never silently lost. Returns the
 * unsubscribe.
 */
export function wireBrowserStop(
  link: Pick<BrowserLink, "call" | "onEvent">,
  toolset: Pick<BrowserToolset, "stop">,
): () => void {
  return link.onEvent((event) => {
    if (event.event !== "stop") return;
    const cancelled = toolset.stop();
    // Best effort: a hub that went away meanwhile has nobody to tell.
    link.call({ op: "stop_report", cancelled }).catch(() => {});
  });
}

export type BrowserLinkStatus =
  | { readonly state: "idle" }
  | { readonly state: "connected" }
  | { readonly state: "unavailable"; readonly reason: string };

export interface BrowserLink {
  /** One op on the hub; rejects with the hub's / extension's message. */
  call(op: HubOp): Promise<unknown>;
  status(): BrowserLinkStatus;
  /** Hub events (`tab_closed`, `detached`, `chrome_closed`, `stop`). */
  onEvent(listener: (event: HubEvent) => void): () => void;
  dispose(): void;
}

/**
 * Can the browser tools act on a Chrome window right now (fix/desktop-browser-
 * routing D3)? `status()` short-circuits a live link; otherwise the hub itself
 * is dialled, raced against `timeoutMs` — `probeSocket` has no timeout, and a
 * hang must read as "not linked" (a hard ask), never as a refusal on a guess.
 */
export async function browserLinked(
  link: Pick<BrowserLink, "status">,
  probe: () => Promise<boolean>,
  timeoutMs = 300,
): Promise<boolean> {
  if (link.status().state === "connected") {
    return true;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    const answer = await Promise.race([probe().catch(() => false), late]);
    return answer === true;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface BrowserLinkOptions {
  readonly configDir: string;
  /** This daemon's id: one per process. */
  readonly daemonId: string;
  /**
   * `desktop.neverCaptureOrigins`, resolved (feat/never-capture-origins D1):
   * the person's own entries go in the hello, which drops the defaults the hub
   * already adds. Absent: the defaults alone.
   */
  readonly neverCaptureOrigins?: readonly string[];
  /** The dial (tests inject; default a unix-socket connect). */
  readonly dial?: (path: string) => Socket;
  readonly connectTimeoutMs?: number;
  /** Default this process's platform: it decides where (and how) the hub is reached. */
  readonly platform?: string;
}

interface Waiter {
  readonly resolve: (v: unknown) => void;
  readonly reject: (e: Error) => void;
}

export function createBrowserLink(options: BrowserLinkOptions): BrowserLink {
  const platform = options.platform ?? process.platform;
  const dial = options.dial ?? ((p: string) => createConnection(p));
  let socket: Socket | undefined;
  let connecting: Promise<Socket> | undefined;
  let state: BrowserLinkStatus = { state: "idle" };
  let nextId = 1;
  let disposed = false;
  const waiters = new Map<number, Waiter>();
  const listeners = new Set<(event: HubEvent) => void>();

  const failAll = (message: string): void => {
    for (const w of waiters.values()) w.reject(new Error(message));
    waiters.clear();
  };

  function connect(): Promise<Socket> {
    if (socket !== undefined && !socket.destroyed) return Promise.resolve(socket);
    if (connecting !== undefined) return connecting;
    const attempt = new Promise<Socket>((resolve, reject) => {
      // Resolved per connect: a restarted hub mints a new pipe name and token.
      const endpoint = hubEndpoint(options.configDir, platform);
      if (endpoint === null) {
        state = { state: "unavailable", reason: NO_EXTENSION_MESSAGE };
        reject(new Error(NO_EXTENSION_MESSAGE));
        return;
      }
      const s = dial(endpoint.kind === "socket" ? endpoint.path : endpoint.pipe);
      let ready = false;
      const fail = (reason: string): void => {
        state = { state: "unavailable", reason };
        s.destroy();
        if (!ready) reject(new Error(reason));
        else failAll(reason);
      };
      const timer = setTimeout(() => fail(NO_EXTENSION_MESSAGE), options.connectTimeoutMs ?? 5000);
      const framer = new ByteFramer(
        {
          onLine: (line) => {
            let m: Record<string, unknown>;
            try {
              m = JSON.parse(line) as Record<string, unknown>;
            } catch {
              return fail("the browser hub sent a malformed frame");
            }
            if (!ready) {
              clearTimeout(timer);
              if (m.ok !== true) {
                return fail(typeof m.error === "string" ? m.error : "the browser hub refused us");
              }
              ready = true;
              socket = s;
              state = { state: "connected" };
              return resolve(s);
            }
            if (typeof m.id === "number") {
              const w = waiters.get(m.id);
              if (w === undefined) return;
              waiters.delete(m.id);
              if (m.ok === true) w.resolve(m.result);
              else w.reject(new Error(typeof m.error === "string" ? m.error : "failed"));
              return;
            }
            const ev = HubEvent.safeParse(m);
            if (ev.success) for (const l of listeners) l(ev.data);
          },
          // A hub that speaks JSON only: a byte frame is a protocol violation.
          onBytes: () => fail("the browser hub sent a byte frame"),
          onViolation: () => fail("the browser hub sent an oversized frame"),
        },
        HUB_MAX_LINE_BYTES,
      );
      // The bytes reach the framer through `attach` when the hub is a pipe:
      // until the handshake proves it, its own listener owns them.
      if (endpoint.kind === "socket") {
        s.on("data", (d) => framer.push(new Uint8Array(d)));
      }
      s.on("error", () => {
        clearTimeout(timer);
        if (!ready) fail(NO_EXTENSION_MESSAGE);
      });
      s.on("close", () => {
        clearTimeout(timer);
        if (socket === s) socket = undefined;
        if (!ready) return fail(NO_EXTENSION_MESSAGE);
        failAll("the browser link closed");
        if (!disposed) state = { state: "idle" };
      });
      s.once("connect", () => {
        const hello = (): void => {
          // The person's OWN entries only: the hub adds the defaults itself, and
          // sending the resolved list pushed 500 own entries past the hello's cap
          // (`bad hello`, every browser tool dead — review round 2 #2).
          const origins = addedOriginEntries(options.neverCaptureOrigins ?? []);
          s.write(
            `${JSON.stringify({
              version: BROWSER_LINK_VERSION,
              daemonId: options.daemonId,
              ...(origins.length > 0 ? { neverCaptureOrigins: origins } : {}),
            })}\n`,
          );
        };
        if (endpoint.kind === "socket") {
          hello();
          return;
        }
        // win32: mutual proof before the hello, one wire shape per platform (D2).
        void requestAuth(s, { token: endpoint.token, kind: "hub" }).then((authed) => {
          if (authed === null) {
            fail(NO_EXTENSION_MESSAGE);
            return;
          }
          authed.attach((chunk) => framer.push(chunk));
          hello();
        });
      });
    });
    connecting = attempt.finally(() => {
      connecting = undefined;
    });
    return connecting;
  }

  return {
    async call(op) {
      if (disposed) throw new Error("the browser link is closed");
      const s = await connect();
      const id = nextId++;
      return new Promise<unknown>((resolve, reject) => {
        waiters.set(id, { resolve, reject });
        s.write(`${JSON.stringify({ id, ...op })}\n`);
      });
    },
    status: () => state,
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      failAll("the browser link is closed");
      socket?.destroy();
      socket = undefined;
    },
  };
}
