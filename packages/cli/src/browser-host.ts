/**
 * The browser host = the HUB (docs/feat/browser-inspect.md §1). Chrome spawns
 * it (native messaging, F5) and it lives while the extension's port lives; it
 * listens on `<configDir>/browser/hub.sock` (0600, dir 0700) and every
 * tentacle daemon on this Mac dials it as a client. It carries only browser
 * ops and events, never session frames, and it is the ONE arbiter of tab
 * ownership (§6): an op naming a tab the session does not own is refused HERE.
 *
 *   daemon ──newline JSON {id, op…}──▶ hub ──native frame {id, op…}──▶ extension
 *   daemon ◀─{id, ok, result|error}── hub ◀─native frame {id, ok…}──── extension
 *
 * The extension's own events (`tab_closed`, `detached`, `handover`) arrive on
 * the same stream; the hub applies the ownership effect and broadcasts.
 */
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { type Server, type Socket, createConnection, createServer } from "node:net";
import { join } from "node:path";
import {
  BROWSER_LINK_VERSION,
  type ClaimedBy,
  HUB_MAX_LINE_BYTES,
  HubEvent,
  HubHello,
  HubOp,
  NativeDecoder,
  NetEvent,
  type NetRecord,
  NetRing,
  Ownership,
  browserExtensionIds,
  encodeNative,
} from "@tentacle/browser";
import { ByteFramer } from "@tentacle/transport";
import { acceptAuth, requestAuth } from "./local-auth.ts";
import { endpointAuth, newToken, pipeName } from "./local-endpoint.ts";

/** macOS `sun_path` is 104 bytes, the terminating NUL included. */
const SUN_PATH_MAX = 103;
/** The hub record's own on-disk version (`<configDir>/browser/hub.json`). */
const HUB_RECORD_VERSION = 1;
export const CHROME_CLOSED_MESSAGE =
  "Chrome closed during the action — it may or may not have happened";
export { NO_EXTENSION_MESSAGE } from "@tentacle/browser";
export const VERSION_MESSAGE = "browser link version mismatch — run `tentacle browser install`";

export function browserDir(configDir: string): string {
  return join(configDir, "browser");
}
export function hubSocketPath(configDir: string): string {
  return join(browserDir(configDir), "hub.sock");
}

export function hubRecordPath(configDir: string): string {
  return join(browserDir(configDir), "hub.json");
}

/**
 * Where the hub answers. POSIX: `<configDir>/browser/hub.sock`, guarded by its
 * file mode. win32: a random named pipe (a pipe has no mode and its default
 * DACL lets Everyone read), guarded by a token, both recorded for our own
 * daemons in `hub.json` (docs/feat/windows-local-ipc.md D1/D3).
 */
export type HubEndpoint =
  | { readonly kind: "socket"; readonly path: string }
  | { readonly kind: "pipe"; readonly pipe: string; readonly token: string };

/** The recorded win32 endpoint; `null` when there is none, or it is unreadable. */
export function readHubRecord(configDir: string): HubEndpoint | null {
  let text: string;
  try {
    text = readFileSync(hubRecordPath(configDir), "utf8");
  } catch {
    return null; // no record: no hub (a retry happens on the next connect)
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null; // a half-written record reads as "no hub", never as a dial
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const r = parsed as Record<string, unknown>;
  if (
    r.schemaVersion !== HUB_RECORD_VERSION ||
    typeof r.pipe !== "string" ||
    r.pipe === "" ||
    typeof r.token !== "string" ||
    r.token === ""
  ) {
    return null;
  }
  return { kind: "pipe", pipe: r.pipe, token: r.token };
}

/** Write the record atomically (temp + rename): a reader never sees half a JSON. */
export function writeHubRecord(
  configDir: string,
  endpoint: Extract<HubEndpoint, { kind: "pipe" }>,
): void {
  const target = hubRecordPath(configDir);
  const temp = `${target}.${process.pid}.tmp`;
  writeFileSync(
    temp,
    `${JSON.stringify(
      { schemaVersion: HUB_RECORD_VERSION, pipe: endpoint.pipe, token: endpoint.token },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  renameSync(temp, target);
}

/** The hub's endpoint on this platform; `null`: a win32 host with no record yet. */
export function hubEndpoint(
  configDir: string,
  platform: string = process.platform,
): HubEndpoint | null {
  return endpointAuth(platform) === "token"
    ? readHubRecord(configDir)
    : { kind: "socket", path: hubSocketPath(configDir) };
}

/**
 * The origin Chrome passes as argv[1] (F5): only our extension may spawn us —
 * the key-pinned dev copy or the Chrome Web Store copy (`browserExtensionIds`).
 */
export function originAllowed(
  argv1: string | undefined,
  extensionIds: readonly string[] = browserExtensionIds(),
): boolean {
  return extensionIds.some((id) => argv1 === `chrome-extension://${id}/`);
}

/** True when something answers on `path` (a live hub). */
export function probeSocket(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createConnection(path);
    s.once("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.once("error", () => resolve(false));
  });
}

/**
 * True when the pipe answers behind its token: a squatter on a stale name, or a
 * hub whose record was replaced, proves nothing and is not a live hub.
 */
export function probePipe(endpoint: Extract<HubEndpoint, { kind: "pipe" }>): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createConnection(endpoint.pipe);
    s.once("error", () => resolve(false));
    s.once("connect", () => {
      void requestAuth(s, { token: endpoint.token, kind: "hub" }).then((authed) => {
        if (authed === null) {
          resolve(false);
          return;
        }
        s.destroy();
        resolve(true);
      });
    });
  });
}

/** Does a live hub answer where this platform keeps it? (`browser status`, the host's start.) */
export function probeHub(configDir: string, platform: string = process.platform): Promise<boolean> {
  const endpoint = hubEndpoint(configDir, platform);
  if (endpoint === null) return Promise.resolve(false);
  return endpoint.kind === "socket" ? probeSocket(endpoint.path) : probePipe(endpoint);
}

interface Pending {
  readonly conn: Conn;
  readonly reqId: number;
  readonly op: HubOp;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface Conn {
  readonly socket: Socket;
  daemonId: string | undefined;
}

export interface HubOptions {
  readonly configDir: string;
  /** Host → Chrome bytes (stdout). */
  readonly toChrome: (bytes: Uint8Array) => void;
  /** An op the extension never answers fails after this (default 30 s). */
  readonly opTimeoutMs?: number;
  readonly littleEndian?: boolean;
  /** Default this process's platform: it decides how the hub is guarded. */
  readonly platform?: string;
  /** win32 (tests on POSIX too): mint the endpoint instead of `pipeName` + `newToken`. */
  readonly mint?: () => Extract<HubEndpoint, { kind: "pipe" }>;
}

export interface Hub {
  /** Bind the socket. `false` when a LIVE hub already owns it (second profile). */
  start(): Promise<boolean>;
  /** Bytes from Chrome (stdin). */
  fromChrome(chunk: Uint8Array): void;
  /** Chrome's stdin ended: fail every pending op, tell the daemons, shut down. */
  chromeClosed(): Promise<void>;
  stop(): Promise<void>;
  readonly ownership: Ownership;
}

export function createHub(options: HubOptions): Hub {
  const platform = options.platform ?? process.platform;
  /** win32: the pipe has no mode, so every peer proves the record's token first. */
  const piped = endpointAuth(platform) === "token";
  /** What `start()` bound to; `null` until then. */
  let bound: HubEndpoint | null = null;
  const timeoutMs = options.opTimeoutMs ?? 30_000;
  const ownership = new Ownership();
  // Traced traffic per tab (2 000 entries / 8 MiB each): pulled by the owner
  // with `net list|get`, never broadcast — it is page data (D1).
  const rings = new Map<number, NetRing<Omit<NetRecord, "seq">>>();
  const conns = new Set<Conn>();
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let server: Server | undefined;
  let closed = false;

  const send = (conn: Conn, value: unknown): void => {
    if (!conn.socket.destroyed) conn.socket.write(`${JSON.stringify(value)}\n`);
  };
  const broadcast = (event: HubEvent): void => {
    for (const c of conns) if (c.daemonId !== undefined) send(c, event);
  };
  const toExt = (value: unknown): boolean => {
    try {
      options.toChrome(encodeNative(value, options.littleEndian));
      return true;
    } catch {
      return false;
    }
  };
  const settle = (id: number, reply: Record<string, unknown>): void => {
    const p = pending.get(id);
    if (p === undefined) return;
    pending.delete(id);
    clearTimeout(p.timer);
    send(p.conn, { id: p.reqId, ...reply });
  };

  const decoder = new NativeDecoder(
    {
      onMessage: (msg) => onExtension(msg),
      onViolation: () => void hubApi.chromeClosed(),
    },
    options.littleEndian,
  );

  function onExtension(msg: unknown): void {
    if (typeof msg !== "object" || msg === null) return;
    const m = msg as Record<string, unknown>;
    if (typeof m.id === "number") {
      const p = pending.get(m.id);
      if (p === undefined) return;
      if (m.ok === true) {
        // The tab the extension opened for this session is the session's now.
        let result = m.result;
        if (p.op.op === "open" && typeof result === "object" && result !== null) {
          const tab = (result as { tab?: unknown }).tab;
          if (typeof tab === "number") ownership.addTab(p.op.sessionUid, tab);
        }
        // §5: the first action on a handed-over tab asks. A probe carries the
        // hub's fact; a done action spends it (the tool asked before acting).
        if (p.op.op === "click" || p.op.op === "type") {
          if (p.op.probe === true && typeof result === "object" && result !== null) {
            result = { ...result, handedOver: ownership.isHandedOver(p.op.tab) };
          } else if (p.op.probe !== true) {
            ownership.markActed(p.op.tab);
          }
        }
        settle(m.id, { ok: true, result });
      } else {
        settle(m.id, { ok: false, error: typeof m.error === "string" ? m.error : "failed" });
      }
      return;
    }
    if (m.event === "handover" && typeof m.sessionUid === "string" && typeof m.tab === "number") {
      ownership.addTab(m.sessionUid, m.tab, true);
      return;
    }
    if (m.event === "net") {
      const net = NetEvent.safeParse(m);
      if (!net.success) return;
      let ring = rings.get(net.data.tab);
      if (ring === undefined) {
        ring = new NetRing();
        rings.set(net.data.tab, ring);
      }
      const item = { tier: net.data.tier, entry: net.data.entry };
      ring.push(item, JSON.stringify(item.entry).length);
      return;
    }
    const ev = HubEvent.safeParse(m);
    if (!ev.success) return;
    if (ev.data.event === "tab_closed") {
      ownership.dropTab(ev.data.tab);
      rings.delete(ev.data.tab);
    }
    broadcast(ev.data);
  }

  /** `net list|get`: answered from the ring, after the ownership check. */
  function fromRing(op: Extract<HubOp, { op: "net" }>): Record<string, unknown> {
    const ring = rings.get(op.tab);
    if (op.action === "get") {
      const hit = op.seq === undefined ? undefined : ring?.get(op.seq);
      if (hit === undefined) {
        return {
          ok: false,
          error: `no network entry #${op.seq ?? "?"} (evicted or never recorded)`,
        };
      }
      return { ok: true, result: { seq: hit.seq, ...hit.item } };
    }
    const page = ring?.list(op.cursor ?? 0, op.limit ?? 100);
    return {
      ok: true,
      result: {
        entries: (page?.entries ?? []).map((e) => ({ seq: e.seq, ...e.item })),
        next: page?.next ?? op.cursor ?? 0,
        dropped: page?.dropped ?? 0,
      },
    };
  }

  function onOp(conn: Conn, reqId: number, op: HubOp): void {
    const daemonId = conn.daemonId;
    if (daemonId === undefined) return;
    const c: ClaimedBy = { daemonId, sessionUid: op.sessionUid };
    const refused = refusal(c, op);
    if (refused !== undefined) {
      send(conn, { id: reqId, ok: false, error: refused });
      return;
    }
    if (op.op === "net" && (op.action === "list" || op.action === "get")) {
      send(conn, { id: reqId, ...fromRing(op) });
      return;
    }
    // The extension supplies titles/origins; the hub says which tabs are ours.
    const extra = op.op === "tabs" ? { tabs: ownership.tabsOf(op.sessionUid) } : {};
    forward(conn, reqId, op, extra);
  }

  /** The ownership verdict on an op: a message, or undefined = go ahead. */
  function refusal(c: ClaimedBy, op: HubOp): string | undefined {
    if (op.op === "claim") {
      const r = ownership.claim(c);
      return r.ok ? undefined : r.error;
    }
    if (op.op === "release") {
      return ownership.release(c) ? undefined : "this session does not hold the browser";
    }
    if ("tab" in op && op.tab !== undefined) {
      const r = ownership.check(c, op.tab);
      return r.ok ? undefined : r.error;
    }
    return ownership.holds(c) ? undefined : "this session does not hold the browser";
  }

  function forward(conn: Conn, reqId: number, op: HubOp, extra: Record<string, unknown>): void {
    const id = nextId++;
    const timer = setTimeout(() => {
      settle(id, { ok: false, error: "the browser did not answer in time" });
    }, timeoutMs);
    pending.set(id, { conn, reqId, op, timer });
    if (!toExt({ id, ...op, ...extra })) {
      settle(id, { ok: false, error: "the request is too large for Chrome (over 1 MB)" });
    }
  }

  function serveConn(socket: Socket): (chunk: Uint8Array) => void {
    const conn: Conn = { socket, daemonId: undefined };
    conns.add(conn);
    const framer = new ByteFramer(
      {
        onLine: (line) => {
          let value: unknown;
          try {
            value = JSON.parse(line);
          } catch {
            return socket.destroy();
          }
          if (conn.daemonId === undefined) {
            const hello = HubHello.safeParse(value);
            const v = (value as { version?: unknown } | null)?.version;
            if (!hello.success) {
              send(conn, {
                ok: false,
                error: v === BROWSER_LINK_VERSION ? "bad hello" : VERSION_MESSAGE,
              });
              return void socket.end();
            }
            conn.daemonId = hello.data.daemonId;
            return send(conn, { ok: true });
          }
          const { id, ...rest } = (value ?? {}) as { id?: unknown };
          const op = HubOp.safeParse(rest);
          if (typeof id !== "number" || !op.success) return socket.destroy();
          onOp(conn, id, op.data);
        },
        onBytes: () => socket.destroy(),
        onViolation: () => socket.destroy(),
      },
      HUB_MAX_LINE_BYTES,
    );
    socket.on("error", () => {});
    socket.on("close", () => {
      conns.delete(conn);
      for (const [id, p] of pending) {
        if (p.conn === conn) {
          clearTimeout(p.timer);
          pending.delete(id);
        }
      }
      if (conn.daemonId !== undefined) {
        for (const sessionUid of ownership.releaseDaemon(conn.daemonId)) {
          toExt({ op: "release", sessionUid });
        }
      }
    });
    return (chunk) => framer.push(chunk);
  }

  /**
   * One connection: on win32 nothing is parsed until the peer proved it holds
   * the token — a rogue client could drive the browser, a rogue hub could feed
   * forged page content to the model, so both directions are guarded.
   */
  function onConnection(socket: Socket): void {
    if (!piped) {
      const feed = serveConn(socket);
      socket.on("data", feed);
      return;
    }
    const endpoint = bound;
    if (endpoint === null || endpoint.kind !== "pipe") {
      socket.destroy();
      return;
    }
    void acceptAuth(socket, { token: endpoint.token, kind: "hub" }).then((authed) => {
      if (authed === null) {
        return; // not ours: destroyed, and no frame was ever parsed
      }
      const feed = serveConn(socket);
      authed.attach(feed);
    });
  }

  /** Bind the endpoint (a socket, or a fresh pipe + token on win32); false = a live hub. */
  async function bind(): Promise<boolean> {
    const dir = browserDir(options.configDir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    if (piped) {
      // A LIVE hub (the one its record names) owns this browser: another Chrome
      // profile exits here, as it does on POSIX.
      const live = readHubRecord(options.configDir);
      if (live !== null && live.kind === "pipe" && (await probePipe(live))) return false;
      const minted = options.mint?.() ?? {
        kind: "pipe" as const,
        pipe: pipeName("hub"),
        token: newToken(),
      };
      writeHubRecord(options.configDir, minted);
      const s = createServer(onConnection);
      server = s;
      // EADDRINUSE throws: a live pipe name cannot be listened twice.
      await new Promise<void>((resolve, reject) => {
        s.once("error", reject);
        s.listen(minted.pipe, () => resolve());
      });
      // Two hosts can both find no live hub and both mint: the later record
      // wins, and the loser closes so exactly one hub is reachable.
      const now = readHubRecord(options.configDir);
      if (now === null || now.kind !== "pipe" || now.pipe !== minted.pipe) {
        await new Promise<void>((resolve) => s.close(() => resolve()));
        server = undefined;
        return false;
      }
      bound = minted;
      return true;
    }
    const sock = hubSocketPath(options.configDir);
    if (sock.length > SUN_PATH_MAX) {
      throw new Error(`hub socket path is too long (${sock.length} > ${SUN_PATH_MAX}): ${sock}`);
    }
    if (lstatSync(sock, { throwIfNoEntry: false }) !== undefined) {
      if (await probeSocket(sock)) return false;
      rmSync(sock, { force: true });
    }
    const s = createServer(onConnection);
    server = s;
    await new Promise<void>((resolve, reject) => {
      s.once("error", reject);
      s.listen(sock, () => resolve());
    });
    chmodSync(sock, 0o600);
    bound = { kind: "socket", path: sock };
    return true;
  }

  const hubApi: Hub = {
    ownership,
    start: bind,
    fromChrome(chunk) {
      decoder.push(chunk);
    },
    async chromeClosed() {
      if (closed) return;
      for (const id of [...pending.keys()]) settle(id, { ok: false, error: CHROME_CLOSED_MESSAGE });
      broadcast({ event: "chrome_closed" });
      ownership.reset();
      rings.clear();
      await hubApi.stop();
    },
    async stop() {
      closed = true;
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
      const s = server;
      server = undefined;
      for (const c of conns) c.socket.end();
      const at = bound;
      bound = null;
      if (s !== undefined) {
        await new Promise<void>((resolve) => s.close(() => resolve()));
        if (at !== null && at.kind === "socket") {
          rmSync(at.path, { force: true });
        } else if (at !== null && at.kind === "pipe") {
          // Only OUR record: a hub that took the name over keeps its own.
          const now = readHubRecord(options.configDir);
          if (now !== null && now.kind === "pipe" && now.pipe === at.pipe) {
            rmSync(hubRecordPath(options.configDir), { force: true });
          }
        }
      }
    },
  };
  return hubApi;
}

/**
 * `tentacle __browser-host` (spawned by Chrome through the wrapper). Returns
 * the exit code; a second host (another profile) finds a live hub and exits.
 */
export async function browserHostMain(
  argv1: string | undefined,
  configDir: string,
  io: {
    readonly stdin: AsyncIterable<Uint8Array>;
    readonly stdout: (bytes: Uint8Array) => void;
    readonly err: (text: string) => void;
  },
  extensionIds: readonly string[] = browserExtensionIds(),
): Promise<number> {
  if (!originAllowed(argv1, extensionIds)) {
    io.err("browser host: refusing an unexpected caller origin\n");
    return 1;
  }
  const hub = createHub({ configDir, toChrome: io.stdout });
  if (!(await hub.start())) {
    io.err("browser host: another Chrome profile already holds the hub\n");
    return 1;
  }
  for await (const chunk of io.stdin) hub.fromChrome(chunk);
  // stdin EOF = Chrome quit (U6).
  await hub.chromeClosed();
  return 0;
}
