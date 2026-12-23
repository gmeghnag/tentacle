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
  BROWSER_NEVER_ORIGINS_DEFAULTS,
  type ClaimedBy,
  HUB_MAX_LINE_BYTES,
  HubEvent,
  HubHello,
  HubOp,
  NEVER_PAGE_MESSAGE,
  NativeDecoder,
  NetEvent,
  type NetRecord,
  NetRing,
  type NeverOriginPattern as OriginPattern,
  Ownership,
  type SessionHubOp,
  type StopResult,
  browserExtensionIds,
  encodeNative,
  neverOrigin,
  neverTrafficUrl,
  originOf,
  trafficOriginOf,
} from "@tentacle/browser";
import { originPatternsOf } from "@tentacle/core";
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
export const VERSION_MESSAGE = "browser link version mismatch — run `tentacle browser setup`";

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
  readonly op: SessionHubOp;
  readonly timer: ReturnType<typeof setTimeout>;
  /** The tab the op names, when it names one (a page check needs it again). */
  readonly tab?: number;
  /** The reply is held until a second page check passes (a disclosing op). */
  postCheck?: true;
}

interface PageCheck {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly answer: (url: string | null, failed: boolean) => void;
}

interface Conn {
  readonly socket: Socket;
  daemonId: string | undefined;
  /** This daemon's own origins, added to the defaults (feat/never-capture-origins). */
  neverCaptureOrigins?: readonly OriginPattern[];
}

/** What the page check says: the tab's URL, `null` (the tab closed), or failed. */
const CHECK_FAILED = "could not check which page this tab shows — try again";

/** The ops whose pre-check gates the tab they name (D4: through `tabs`, no new op). */
const PRE_CHECKED: ReadonlySet<string> = new Set([
  "read",
  "shot",
  "click",
  "type",
  "scroll",
  "console",
  "body",
]);

/** The ops whose REPLY is dropped if the page turned into a vault meanwhile. */
const POST_CHECKED: ReadonlySet<string> = new Set(["read", "shot", "console", "body"]);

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
  /**
   * How long a «Ferma» waits for every connected daemon's `stop_report`
   * before the extension hears the result anyway (default 1 s, R3-5).
   */
  readonly stopWaitMs?: number;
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
  /**
   * The vault requestIds per tab, with the URLs that named them (D6, review round
   * 1 finding 3): remembered when the entry is RECORDED, so the later event that
   * carries only the id stays withheld after its naming entry is evicted. Cleared
   * with the ring.
   */
  const vaultIds = new Map<number, Map<string, readonly string[]>>();
  const conns = new Set<Conn>();
  const pending = new Map<number, Pending>();
  /** In-flight page checks (`tabs` with `check: true`), by the id we sent Chrome. */
  const checks = new Map<number, PageCheck>();
  let nextId = 1;
  let server: Server | undefined;
  let closed = false;

  const send = (conn: Conn, value: unknown): void => {
    if (!conn.socket.destroyed) conn.socket.write(`${JSON.stringify(value)}\n`);
  };
  const broadcast = (event: HubEvent): void => {
    for (const c of conns) if (c.daemonId !== undefined) send(c, event);
  };
  /**
   * The «Ferma» in flight (R3-5): the daemons it went to, those that answered,
   * and the turns they stopped. One at a time: a second press starts over.
   */
  let stopRound:
    | {
        readonly daemons: Set<Conn>;
        readonly reported: Set<Conn>;
        cancelled: number;
        readonly timer: ReturnType<typeof setTimeout>;
      }
    | undefined;
  const stopWaitMs = options.stopWaitMs ?? 1_000;
  /** The extension hears how the «Ferma» went: every daemon reported, or the wait ran out. */
  const stopDone = (): void => {
    const round = stopRound;
    if (round === undefined) return;
    stopRound = undefined;
    clearTimeout(round.timer);
    const result: StopResult = {
      event: "stop_result",
      cancelled: round.cancelled,
      daemons: round.daemons.size,
      reported: round.reported.size,
    };
    toExt(result);
  };
  /** «Ferma» from the extension: every connected daemon is told, and counted. */
  const stopPressed = (): void => {
    if (stopRound !== undefined) stopDone();
    const daemons = new Set([...conns].filter((c) => c.daemonId !== undefined));
    stopRound = {
      daemons,
      reported: new Set(),
      cancelled: 0,
      timer: setTimeout(stopDone, stopWaitMs),
    };
    broadcast({ event: "stop" });
    if (daemons.size === 0) stopDone();
  };
  /** A daemon's `stop_report`: counted once, and only for the round it was told of. */
  const reported = (conn: Conn, cancelled: number): void => {
    const round = stopRound;
    if (round === undefined || !round.daemons.has(conn) || round.reported.has(conn)) return;
    round.reported.add(conn);
    round.cancelled += cancelled;
    if (round.reported.size === round.daemons.size) stopDone();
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
    if (typeof m.id === "number" && checks.has(m.id)) {
      const check = checks.get(m.id);
      if (check === undefined) return;
      checks.delete(m.id);
      clearTimeout(check.timer);
      if (m.ok !== true) {
        check.answer(null, true);
        return;
      }
      const result = m.result;
      const list =
        typeof result === "object" && result !== null
          ? (result as Record<string, unknown>).tabs
          : undefined;
      if (!Array.isArray(list)) {
        check.answer(null, true);
        return;
      }
      const row = list[0];
      if (row === undefined) {
        // the tab just closed
        check.answer(null, false);
        return;
      }
      if (typeof row !== "object" || row === null) {
        check.answer(null, true);
        return;
      }
      const url = (row as Record<string, unknown>).url;
      check.answer(typeof url === "string" ? url : null, false);
      return;
    }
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
        // A disclosing op: the page may have become a vault while the reply was
        // in flight — hold the bytes until a second check agrees (D4).
        if (p.postCheck === true) {
          clearTimeout(p.timer);
          const tab = p.tab;
          if (tab === undefined) {
            // A held reply with no tab cannot be checked: never hand it over.
            pending.delete(m.id);
            send(p.conn, { id: p.reqId, ok: false, error: CHECK_FAILED });
            return;
          }
          const heldId = m.id;
          requestPage(p.conn, p.op.sessionUid, tab, (url, failed) => {
            if (p.conn.socket.destroyed) return;
            if (failed || (url !== null && neverOrigin(url, patternsOf(p.conn)))) {
              pending.delete(heldId);
              send(p.conn, {
                id: p.reqId,
                ok: false,
                error: failed ? CHECK_FAILED : NEVER_PAGE_MESSAGE,
              });
              return;
            }
            settle(heldId, { ok: true, result });
          });
          return;
        }
        settle(m.id, { ok: true, result: redactReply(result, patternsOf(p.conn)) });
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
      // Remember the id with the URLs it carried: this entry may be evicted
      // before the event that has only the id arrives (raw set-cookie, frame).
      const id = requestIdOf(item);
      // Only the ORIGINS are kept, never the URLs: a page chooses its own URLs
      // and the match reads nothing else (review round 3).
      const urls = urlsOf(item.entry)
        .map(trafficOriginOf)
        .filter((o) => o !== "");
      if (id !== "") {
        const seen = vaultIds.get(net.data.tab) ?? new Map<string, readonly string[]>();
        // ADD to what this id already named, never replace it: CDP's next event
        // for the same id (`responseReceived`'s bare `response.url`, a redirect)
        // carries a different URL, and a vault named only in the earlier one
        // must not be forgotten (review round 2 #1).
        const known = seen.get(id) ?? [];
        const merged = [...new Set([...known, ...urls])];
        if (merged.length > 0 || !seen.has(id)) seen.set(id, merged);
        // Bounded in count (and in bytes: origins only, see above): a tab traced
        // for hours must not grow a map forever. The oldest id goes first.
        if (seen.size > 20_000) {
          const oldest = seen.keys().next();
          if (!oldest.done) seen.delete(oldest.value);
        }
        vaultIds.set(net.data.tab, seen);
      }
      return;
    }
    const ev = HubEvent.safeParse(m);
    if (!ev.success) return;
    if (ev.data.event === "stop") {
      stopPressed();
      return;
    }
    if (ev.data.event === "tab_closed") {
      ownership.dropTab(ev.data.tab);
      rings.delete(ev.data.tab);
      vaultIds.delete(ev.data.tab);
    }
    broadcast(ev.data);
  }

  /** `net list|get`: answered from the ring, after the ownership check. */
  function fromRing(
    op: Extract<HubOp, { op: "net" }>,
    patterns: readonly OriginPattern[],
  ): Record<string, unknown> {
    const ring = rings.get(op.tab);
    const withheld = withheldRequestIds(op.tab, patterns);
    const isWithheld = (item: Omit<NetRecord, "seq">): boolean =>
      entryNever(item.entry, patterns) || withheld.has(requestIdOf(item));
    if (op.action === "get") {
      const hit = op.seq === undefined ? undefined : ring?.get(op.seq);
      if (hit === undefined) {
        return {
          ok: false,
          error: `no network entry #${op.seq ?? "?"} (evicted or never recorded)`,
        };
      }
      if (isWithheld(hit.item)) {
        return { ok: false, error: NEVER_PAGE_MESSAGE };
      }
      return { ok: true, result: { seq: hit.seq, ...hit.item } };
    }
    const page = ring?.list(op.cursor ?? 0, op.limit ?? 100);
    const kept = (page?.entries ?? []).filter((e) => !isWithheld(e.item));
    return {
      ok: true,
      result: {
        entries: kept.map((e) => ({ seq: e.seq, ...e.item })),
        next: page?.next ?? op.cursor ?? 0,
        dropped: page?.dropped ?? 0,
        withheld: (page?.entries ?? []).length - kept.length,
      },
    };
  }

  /**
   * The requestIds of the vault traffic in a ring (feat/never-capture-origins D6):
   * a CORS/ExtraInfo event carries no URL, so it is withheld through the id its
   * matching sibling named. Decided at read time: arrival order does not matter,
   * and an id whose naming entry was evicted is remembered (review round 1 #3).
   */
  function withheldRequestIds(tab: number, patterns: readonly OriginPattern[]): Set<string> {
    const ids = new Set<string>();
    const ring = rings.get(tab);
    if (ring !== undefined) {
      for (const e of ring.list(0, 2000).entries) {
        if (!entryNever(e.item.entry, patterns)) continue;
        const id = requestIdOf(e.item);
        if (id !== "") ids.add(id);
      }
    }
    for (const [id, urls] of vaultIds.get(tab) ?? []) {
      if (urls.some((url) => neverTrafficUrl(url, patterns))) ids.add(id);
    }
    return ids;
  }

  /** One ring entry on a matching origin: any URL it carries (D6's five places). */
  function urlsOf(entry: Record<string, unknown>): string[] {
    const params =
      typeof entry.params === "object" && entry.params !== null
        ? (entry.params as Record<string, unknown>)
        : {};
    const nested = (key: string): unknown =>
      typeof params[key] === "object" && params[key] !== null
        ? (params[key] as Record<string, unknown>).url
        : undefined;
    return [
      entry.url,
      nested("request"),
      nested("response"),
      params.documentURL,
      params.url,
    ].filter((u): u is string => typeof u === "string" && u !== "");
  }

  function entryNever(entry: Record<string, unknown>, patterns: readonly OriginPattern[]): boolean {
    if (patterns.length === 0) return false;
    // `wss://vault…` names the same site (review round 1, finding 2).
    return urlsOf(entry).some((url) => neverTrafficUrl(url, patterns));
  }

  function requestIdOf(item: Omit<NetRecord, "seq">): string {
    const params = item.entry.params;
    const id =
      typeof params === "object" && params !== null
        ? (params as Record<string, unknown>).requestId
        : undefined;
    return typeof id === "string" ? id : "";
  }

  function onOp(conn: Conn, reqId: number, op: HubOp): void {
    const daemonId = conn.daemonId;
    if (daemonId === undefined) return;
    // A daemon's answer to a «Ferma»: the hub's own, it names no session.
    if (op.op === "stop_report") {
      reported(conn, op.cancelled);
      send(conn, { id: reqId, ok: true, result: {} });
      return;
    }
    const c: ClaimedBy = { daemonId, sessionUid: op.sessionUid };
    const refused = refusal(c, op);
    if (refused !== undefined) {
      send(conn, { id: reqId, ok: false, error: refused });
      return;
    }
    const patterns = patternsOf(conn);
    // 2. `open`: the URL it goes to is known here — match it before any frame,
    // so a vault is never even asked of Chrome.
    if (op.op === "open") {
      if (neverOrigin(op.url, patterns)) {
        send(conn, { id: reqId, ok: false, error: NEVER_PAGE_MESSAGE });
        return;
      }
      forwardOp(conn, reqId, op, patterns);
      return;
    }
    // 3. The pre-check: what page does this tab show RIGHT NOW?
    const tab = "tab" in op && typeof op.tab === "number" ? op.tab : undefined;
    const gated = op.op === "net" ? op.action !== "stop" : PRE_CHECKED.has(op.op);
    if (tab !== undefined && gated && patterns.length > 0) {
      preCheck(conn, reqId, op, tab, patterns);
      return;
    }
    forwardOp(conn, reqId, op, patterns);
  }

  /** This connection's list: the defaults, then whatever its hello added. */
  function patternsOf(conn: Conn): readonly OriginPattern[] {
    return conn.neverCaptureOrigins ?? originPatternsOf(BROWSER_NEVER_ORIGINS_DEFAULTS);
  }

  /** Ask Chrome for one tab's live URL, through the `tabs` op every copy has (D4). */
  function requestPage(
    conn: Conn,
    sessionUid: string,
    tab: number,
    answer: (url: string | null, failed: boolean) => void,
  ): void {
    const id = nextId++;
    const timer = setTimeout(() => {
      checks.delete(id);
      answer(null, true);
    }, timeoutMs);
    checks.set(id, { timer, answer });
    if (!toExt({ id, op: "tabs", sessionUid, tabs: [tab], check: true })) {
      clearTimeout(timer);
      checks.delete(id);
      answer(null, true);
    }
  }

  /**
   * The page check, then the op. An empty answer (the tab just closed) forwards
   * it: the extension's own wording is the honest one. Ownership is re-checked
   * after the wait — the tab may have been taken back meanwhile.
   */
  function preCheck(
    conn: Conn,
    reqId: number,
    op: SessionHubOp,
    tab: number,
    patterns: readonly OriginPattern[],
  ): void {
    requestPage(conn, op.sessionUid, tab, (url, failed) => {
      const daemonId = conn.daemonId;
      if (conn.socket.destroyed || daemonId === undefined) return;
      const again = refusal({ daemonId, sessionUid: op.sessionUid }, op);
      if (again !== undefined) {
        send(conn, { id: reqId, ok: false, error: again });
        return;
      }
      if (failed) {
        send(conn, { id: reqId, ok: false, error: CHECK_FAILED });
        return;
      }
      if (url !== null && neverOrigin(url, patterns)) {
        send(conn, { id: reqId, ok: false, error: NEVER_PAGE_MESSAGE });
        return;
      }
      forwardOp(conn, reqId, op, patterns);
    });
  }

  function forwardOp(
    conn: Conn,
    reqId: number,
    op: SessionHubOp,
    patterns: readonly OriginPattern[],
  ): void {
    if (op.op === "body") {
      // `body` needs no round trip: the ring already knows whose requestId it is.
      const ring = rings.get(op.tab);
      const entries = ring?.list(0, 2000).entries ?? [];
      const withheld = withheldRequestIds(op.tab, patterns);
      const own = entries.find((e) => requestIdOf(e.item) === op.requestId);
      if (
        withheld.has(op.requestId) ||
        (own !== undefined && entryNever(own.item.entry, patterns))
      ) {
        send(conn, { id: reqId, ok: false, error: NEVER_PAGE_MESSAGE });
        return;
      }
    }
    if (op.op === "net" && (op.action === "list" || op.action === "get")) {
      send(conn, { id: reqId, ...fromRing(op, patterns) });
      return;
    }
    // The extension supplies titles/origins; the hub says which tabs are ours.
    const extra = op.op === "tabs" ? { tabs: ownership.tabsOf(op.sessionUid) } : {};
    const post =
      POST_CHECKED.has(op.op) || ((op.op === "click" || op.op === "type") && op.probe === true);
    forward(conn, reqId, op, extra, post);
  }

  /**
   * An act that already ran (or `open` / `tabs`) is never reported as refused:
   * its reply is redacted instead — a URL on a never-capture origin becomes the
   * origin only, and its title stops naming the page (D5).
   */
  function redactReply(result: unknown, patterns: readonly OriginPattern[]): unknown {
    if (typeof result !== "object" || result === null) return result;
    const redact = (value: unknown): unknown => {
      if (typeof value !== "object" || value === null) return value;
      const row = { ...(value as Record<string, unknown>) };
      const url = row.url;
      if (typeof url === "string" && url !== "" && neverOrigin(url, patterns)) {
        row.url = originOf(url);
        row.title = "(never captured)";
      }
      return row;
    };
    const out = redact(result) as Record<string, unknown>;
    for (const key of ["tabs", "outcomes"]) {
      const list = out[key];
      if (Array.isArray(list)) out[key] = list.map(redact);
    }
    return out;
  }

  /** The ownership verdict on an op: a message, or undefined = go ahead. */
  function refusal(c: ClaimedBy, op: SessionHubOp): string | undefined {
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

  function forward(
    conn: Conn,
    reqId: number,
    op: SessionHubOp,
    extra: Record<string, unknown>,
    postCheck = false,
  ): void {
    const id = nextId++;
    const timer = setTimeout(() => {
      settle(id, { ok: false, error: "the browser did not answer in time" });
    }, timeoutMs);
    pending.set(id, {
      conn,
      reqId,
      op,
      timer,
      ...("tab" in op && typeof op.tab === "number" ? { tab: op.tab } : {}),
      ...(postCheck ? { postCheck: true as const } : {}),
    });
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
            conn.neverCaptureOrigins = originPatternsOf([
              ...BROWSER_NEVER_ORIGINS_DEFAULTS,
              ...(hello.data.neverCaptureOrigins ?? []),
            ]);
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
      vaultIds.clear();
      await hubApi.stop();
    },
    async stop() {
      closed = true;
      if (stopRound !== undefined) clearTimeout(stopRound.timer);
      stopRound = undefined;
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
