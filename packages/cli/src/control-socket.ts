/**
 * A detached run's control socket (docs/feat/detached-handover.md): the
 * relay listens, an `attach` dials, to hand the run's session over. Laptop
 * only, 0600 in the 0700 run dir: no pod input reaches it. It carries exactly
 * two ops, never the session protocol (that stays on the one RPC path):
 *
 * - `prepare{sessionId}`: the relay freezes its policy and disarms its exit
 *   net, and stops counting an idle exit. The attacher then opens the session.
 * - `commit`: irrevocable; the relay's last save is done before the ack.
 *
 * The connection is the lease: closed before `commit`, the hand-over aborts
 * (a SIGKILLed peer closes it within milliseconds). Frames are newline JSON,
 * capped at 4 KiB, versioned and strictly parsed; the IO is thin `node:net`.
 *
 * win32 (docs/feat/windows-local-ipc.md): there is no 0600 on a named pipe, so
 * the socket is a random pipe name (`pipeName`) and every peer must first prove
 * it holds the token in `<runDir>/control.token` (`local-auth.ts`). POSIX keeps
 * the file mode and the wire byte-for-byte. A third op, `stop`, asks a relay to
 * take its own stop path (on win32 SIGTERM is TerminateProcess: no save, no
 * exit net).
 */
import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Server, type Socket, createConnection, createServer } from "node:net";
import { join } from "node:path";
import { acceptAuth, requestAuth } from "./local-auth.ts";
import { endpointAuth, isPipePath, pipeName } from "./local-endpoint.ts";
import { type ProcOf, lockHolder, procStat, residentStop } from "./pod-resident.ts";
import { readOwner } from "./run-state.ts";

export const CONTROL_SCHEMA_VERSION = 1;
/** A frame is never longer: a peer that sends more is cut off. */
export const CONTROL_MAX_BYTES = 4096;
/** macOS `sun_path` is 104 bytes, the terminating NUL included. */
const SUN_PATH_MAX = 103;
/** The frame separator, as a byte: the reader works on bytes (a pipe frame is UTF-8). */
const NEWLINE = 0x0a;

export type ControlRequest =
  | { readonly op: "prepare"; readonly sessionId: string }
  | { readonly op: "commit" }
  /** Take the relay's own stop path (cancel the turn, save, the exit net's rules). */
  | { readonly op: "stop" };

export type ControlRefusal =
  /** The relay's exit plan is final. */
  | "leaving"
  /** Another attacher is mid-hand-over. */
  | "busy"
  /** Already committed: join as a plain client. */
  | "handed_over"
  /** Not this run's session. */
  | "session"
  /** Another control schema. */
  | "version"
  /** The relay is stopping. */
  | "stopped"
  /** Not a frame of this protocol, or out of order. */
  | "invalid";
const REFUSALS: readonly string[] = [
  "leaving",
  "busy",
  "handed_over",
  "session",
  "version",
  "stopped",
  "invalid",
] satisfies readonly ControlRefusal[];

export type ControlReply =
  | {
      readonly ok: true;
      readonly appVersion?: string;
      /** `prepare`: the relay's current turn, the one the attacher adopts. */
      readonly turnId?: string;
      /** `commit`: a job's exit no turn has flushed; the TUI's to wake on. */
      readonly wakePending?: boolean;
    }
  | { readonly ok: false; readonly reason: ControlRefusal };

export type ControlParse =
  | { readonly ok: true; readonly request: ControlRequest }
  | { readonly ok: false; readonly reason: "version" | "invalid" };

function object(text: string): Record<string, unknown> | null {
  if (Buffer.byteLength(text) > CONTROL_MAX_BYTES) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** One request frame, strict. Pure. */
export function parseControl(line: string): ControlParse {
  const r = object(line);
  if (r === null || typeof r.schemaVersion !== "number") {
    return { ok: false, reason: "invalid" };
  }
  if (r.schemaVersion !== CONTROL_SCHEMA_VERSION) {
    return { ok: false, reason: "version" };
  }
  if (r.op === "prepare" && typeof r.sessionId === "string" && r.sessionId !== "") {
    return { ok: true, request: { op: "prepare", sessionId: r.sessionId } };
  }
  if (r.op === "commit") {
    return { ok: true, request: { op: "commit" } };
  }
  if (r.op === "stop") {
    return { ok: true, request: { op: "stop" } };
  }
  return { ok: false, reason: "invalid" };
}

/** One reply frame, strict; `null` when it is not one. Pure. */
export function parseReply(line: string): ControlReply | null {
  const r = object(line);
  if (r === null || r.schemaVersion !== CONTROL_SCHEMA_VERSION) {
    return null;
  }
  if (r.ok === true) {
    return {
      ok: true,
      // No `autoAccept`: the run's bit is the laptop's owner.json, never a
      // second carrier (docs/fix/detach-live.md B1).
      ...(typeof r.appVersion === "string" ? { appVersion: r.appVersion } : {}),
      ...(typeof r.turnId === "string" ? { turnId: r.turnId } : {}),
      ...(typeof r.wakePending === "boolean" ? { wakePending: r.wakePending } : {}),
    };
  }
  if (r.ok === false && typeof r.reason === "string" && REFUSALS.includes(r.reason)) {
    return { ok: false, reason: r.reason as ControlRefusal };
  }
  return null;
}

const frame = (value: object): string =>
  `${JSON.stringify({ schemaVersion: CONTROL_SCHEMA_VERSION, ...value })}\n`;

/**
 * Where the run's control socket lives: `<runDir>/control.sock`, or, when that
 * path is too long for a unix socket, `<tmp>/tentacle-<uid>/<stem>.sock` in a
 * dir that is ours and 0700 (made so if absent). `null`: no safe place, so no
 * socket (an `attach` then gets S2's refusal).
 */
export function controlSocketPath(
  runDir: string,
  stem: string,
  env: { readonly tmp: string; readonly uid: number; readonly platform?: string },
): string | null {
  // win32: no `sun_path` to fit, and no file mode to guard it — a random pipe
  // name, recorded in `owner.json` for the attacher (a name derived from the
  // run dir could be created first by another user: a squat, and our listen
  // then fails).
  if (endpointAuth(env.platform ?? process.platform) === "token") {
    return pipeName("control");
  }
  const inRun = join(runDir, "control.sock");
  if (Buffer.byteLength(inRun) <= SUN_PATH_MAX) {
    return inRun;
  }
  const dir = join(env.tmp, `tentacle-${env.uid}`);
  const path = join(dir, `${stem}.sock`);
  if (Buffer.byteLength(path) > SUN_PATH_MAX) {
    return null;
  }
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch {
    // Exists (or cannot be made: the check below says no).
  }
  try {
    // A real dir (not a link), private, and ours: nobody else can bind or dial there.
    const st = lstatSync(dir);
    const ours = st.uid === env.uid && env.uid === (process.getuid?.() ?? env.uid);
    return st.isDirectory() && (st.mode & 0o777) === 0o700 && ours ? path : null;
  } catch {
    return null;
  }
}

/** `<runDir>/control.token`: the secret an attacher must prove (win32 only, D5). */
export function controlTokenPath(runDir: string): string {
  return join(runDir, "control.token");
}

/**
 * Write the run's token: user-private where modes exist (0600; on win32 a mode
 * is a no-op and the file inherits the config dir's ACL, the same trust as the
 * session logs beside it — docs/feat/windows-local-ipc.md D5).
 */
export function writeControlToken(runDir: string, token: string): void {
  writeFileSync(controlTokenPath(runDir), `${token}\n`, { mode: 0o600 });
}

/** The run's token; `undefined` when it is absent or unreadable (no dial then, never an unauthenticated one). */
export function readControlToken(runDir: string): string | undefined {
  try {
    const token = readFileSync(controlTokenPath(runDir), "utf8").trim();
    return token === "" ? undefined : token;
  } catch {
    return undefined;
  }
}

/**
 * Split a byte stream into newline frames; a frame over the cap closes the
 * socket. Returns the consumer, so a connection that starts with the token
 * handshake can hand its buffered remainder straight to it (`local-auth.ts`).
 */
function frameReader(socket: Socket, onLine: (line: string) => void): (chunk: Uint8Array) => void {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer =
      buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([new Uint8Array(buffer), chunk]);
    for (let at = buffer.indexOf(NEWLINE); at >= 0; at = buffer.indexOf(NEWLINE)) {
      const line = buffer.subarray(0, at).toString("utf8");
      buffer = buffer.subarray(at + 1);
      onLine(line);
    }
    if (buffer.length > CONTROL_MAX_BYTES) {
      socket.destroy();
    }
  };
}

/** One accepted connection, as the relay sees it. */
export interface ControlPeer {
  close(): void;
}

export interface ControlHandlers {
  /** Answer one request (in order, one at a time per connection). */
  onRequest(request: ControlRequest, peer: ControlPeer): Promise<ControlReply>;
  /** The connection went away (or was closed). */
  onClose(peer: ControlPeer): void;
}

export interface ControlServer {
  /** Stop listening, drop every connection, unlink the socket file. */
  close(): void;
}

/** What a win32 control server needs beyond its handlers (POSIX passes none). */
export interface ControlServerOptions {
  /** The secret every peer must prove before a frame is parsed. */
  readonly token?: string;
  /** The file the token was read from: unlinked on `close()` (never left behind). */
  readonly tokenFile?: string;
}

/**
 * Listen on `path` (unlinked first, then 0600, the resident's pattern). A pipe
 * path has neither: no unlink, no chmod — the token is the guard there.
 */
export async function serveControl(
  path: string,
  handlers: ControlHandlers,
  options: ControlServerOptions = {},
): Promise<ControlServer> {
  const pipe = isPipePath(path);
  if (!pipe) {
    rmSync(path, { force: true });
  }
  const open = new Set<Socket>();
  const server: Server = createServer((socket) => {
    open.add(socket);
    const peer: ControlPeer = { close: () => socket.destroy() };
    let queue = Promise.resolve();
    socket.on("error", () => {});
    socket.on("close", () => {
      open.delete(socket);
      handlers.onClose(peer);
    });
    const feed = frameReader(socket, (line) => {
      queue = queue.then(async () => {
        const parsed = parseControl(line);
        const reply: ControlReply = parsed.ok
          ? await handlers
              .onRequest(parsed.request, peer)
              .catch((): ControlReply => ({ ok: false, reason: "invalid" }))
          : { ok: false, reason: parsed.reason };
        if (!socket.destroyed) {
          socket.write(frame(reply));
        }
      });
    });
    if (options.token === undefined) {
      socket.on("data", feed);
      return;
    }
    // The peer proves itself first: nothing is parsed before that (a stranger's
    // frame is never answered, never queued).
    void acceptAuth(socket, { token: options.token, kind: "control" }).then((authed) => {
      if (authed !== null) {
        authed.attach(feed);
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  if (!pipe) {
    chmodSync(path, 0o600);
  }
  return {
    close: () => {
      for (const socket of open) socket.destroy();
      server.close();
      if (!pipe) {
        rmSync(path, { force: true });
      }
      if (options.tokenFile !== undefined) {
        rmSync(options.tokenFile, { force: true });
      }
    },
  };
}

/** The attacher's end of one connection. */
export interface ControlConn {
  /** One request; rejects when the connection closes first or the reply is unreadable. */
  send(request: ControlRequest, timeoutMs?: number): Promise<ControlReply>;
  /** Resolves when the connection is gone. */
  readonly closed: Promise<void>;
  close(): void;
}

/** What a win32 attacher needs (POSIX passes none). */
export interface ControlDialOptions {
  /** The secret the peer must prove: no token, no dial (never unauthenticated). */
  readonly token?: string;
}

/**
 * Dial `path`; `null` when nothing listens there (`ENOENT`, `ECONNREFUSED`, …) or
 * — with a token — when the peer could not prove it holds it (a squatter on a
 * stale pipe name names no hub, and gets nothing from us but a nonce).
 */
export function dialControl(
  path: string,
  options: ControlDialOptions = {},
): Promise<ControlConn | null> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    const waiting: ((line: string | null) => void)[] = [];
    let gone = false;
    let markClosed = (): void => {};
    const closed = new Promise<void>((r) => {
      markClosed = r;
    });
    socket.once("error", () => {
      if (!gone) resolve(null);
    });
    socket.on("close", () => {
      gone = true;
      markClosed();
      for (const w of waiting.splice(0)) w(null);
    });
    socket.once("connect", () => {
      socket.on("error", () => {});
      const feed = frameReader(socket, (line) => waiting.shift()?.(line));
      const conn: ControlConn = {
        closed,
        close: () => socket.destroy(),
        send: (request, timeoutMs = 15_000) =>
          new Promise<ControlReply>((ok, fail) => {
            if (gone) {
              fail(new Error("the control connection is closed"));
              return;
            }
            const timer = setTimeout(() => {
              const i = waiting.indexOf(answer);
              if (i >= 0) waiting.splice(i, 1);
              fail(new Error(`no answer within ${timeoutMs / 1000}s`));
            }, timeoutMs);
            const answer = (line: string | null): void => {
              clearTimeout(timer);
              const reply = line === null ? null : parseReply(line);
              if (reply === null) {
                fail(
                  new Error(
                    line === null ? "the control connection closed" : "an unreadable reply",
                  ),
                );
                return;
              }
              ok(reply);
            };
            waiting.push(answer);
            socket.write(frame(request));
          }),
      };
      if (options.token === undefined) {
        socket.on("data", feed);
        resolve(conn);
        return;
      }
      void requestAuth(socket, { token: options.token, kind: "control" }).then((authed) => {
        if (authed === null) {
          resolve(null); // not ours: the same answer as nothing listening
          return;
        }
        authed.attach(feed);
        resolve(conn);
      });
    });
  });
}

/** Does `pid` still run? (`kill(pid, 0)`; EPERM means it does, and is not ours.) */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
}

/** The IO `stopDetachedRun` uses; the defaults are the real ones (tests inject). */
export interface StopDeps {
  /** The POSIX stop (default `residentStop`): SIGTERM, unchanged. */
  readonly graceful?: (runDir: string, graceMs: number, procOf: ProcOf) => Promise<boolean>;
  readonly dial?: (path: string, options?: ControlDialOptions) => Promise<ControlConn | null>;
  readonly kill?: (pid: number) => void;
  readonly alive?: (pid: number) => boolean;
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * Stop the relay that holds `runDir`: a graceful stop where the OS has one,
 * and — on win32, where `process.kill(pid, "SIGTERM")` is TerminateProcess and
 * the relay's own path (cancel the turn, save, the exit net's decision) never
 * runs — the authenticated control `stop` op first, then the kill only past
 * `graceMs` (docs/feat/windows-local-ipc.md D4). A relay killed past the grace
 * is a SIGKILL: §7's rules then apply — the workload stays, the record says
 * `not saved — workload kept`.
 *
 * Resolves whether a relay was running. POSIX is `residentStop`, unchanged.
 */
export async function stopDetachedRun(
  runDir: string,
  graceMs = 5000,
  procOf: ProcOf = procStat,
  platform: string = process.platform,
  deps: StopDeps = {},
): Promise<boolean> {
  if (endpointAuth(platform) === "file-mode") {
    return (deps.graceful ?? residentStop)(runDir, graceMs, procOf);
  }
  // The target is the LOCK's holder, as in `residentStop`: after a hand-over
  // `owner.json` is the TUI's while the relay keeps the lock and drains.
  const holder = lockHolder(runDir, procOf);
  if (holder === null || holder.pid === process.pid) {
    return false;
  }
  const { pid } = holder;
  const alive = deps.alive ?? running;
  // No token, no dial: a run whose token is gone is never stopped unauthenticated.
  const token = readControlToken(runDir);
  if (token !== undefined) {
    // The record only names the address (a TUI's record carries it on).
    const read = readOwner(runDir);
    const recorded = read.kind === "owner" ? read.owner.control : undefined;
    const address = recorded ?? join(runDir, "control.sock");
    const conn = await (deps.dial ?? dialControl)(address, { token }).catch(() => null);
    if (conn !== null) {
      await conn.send({ op: "stop" }).catch(() => null);
      conn.close();
    }
  }
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = Date.now() + graceMs;
  while (alive(pid) && Date.now() < deadline) {
    await sleep(50);
  }
  if (alive(pid)) {
    (deps.kill ?? ((p: number) => process.kill(p)))(pid);
  }
  return true;
}
