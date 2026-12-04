import { spawnSync } from "node:child_process";
/**
 * `tentacle ps` — the sessions, daemons and kept workloads of this Mac
 * (docs/feat/tentacle-ps.md, tentacle-ps-sections.md): a thin IO shell over
 * `ps-view.ts` (every row and every string) and `tui-presence.ts` (the
 * terminals). A live daemon is ASKED for `session/list` (a read: it attaches
 * nothing and moves no TTL clock), a kept run's session row is read from its
 * laptop files (`relayRow`). Only the plain view asks an engine (`verifyKept`).
 * Everything is asked IN PARALLEL, each inside one bound, so a hung daemon or
 * engine costs the whole listing its bound and nothing else; a daemon's channel
 * is CLOSED on the way out, or its socket would outlive `ps`.
 */
import { ChannelError, type ConnectOptions, webSocketChannelFactory } from "@tentacle/client";
import { type DaemonRecord, processAlive, readDaemonRecordsReport } from "@tentacle/daemon";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  PROTOCOL_VERSION,
  type SessionListEntry,
  type SessionListResult,
} from "@tentacle/protocol";
import { type DuplexChannel, RpcError, RpcPeer } from "@tentacle/transport";
import { listRecordNames, readRecord } from "./connect-store.ts";
import { DEFAULT_STALE_AFTER_MS } from "./discovery.ts";
import { type KeptDeps, relayRow, verifyKept } from "./kept-cmd.ts";
import { keptDir, readKept } from "./kept-index.ts";
import type { KeptEntry } from "./kept.ts";
import type { ProcOf } from "./pod-resident.ts";
import { type PairedComputer, connectHint, hintable } from "./ps-how.ts";
import { renderDaemonsOnly, renderPsOverview } from "./ps-table.ts";
import {
  type DaemonFact,
  type DaemonFault,
  type PsFacts,
  type PsSession,
  type RunFact,
  liveSessions,
  psRows,
  renderDaemonQuiet,
  renderDaemonVerbose,
  renderPsQuiet,
  renderPsTable,
  renderPsVerbose,
  shortIds,
  unlistedNotes,
} from "./ps-view.ts";
import { laptopProc } from "./run-state.ts";
import { classifyDaemonRecord } from "./serve-pick.ts";
import { readPresence } from "./tui-presence.ts";
import { untrustedText } from "./untrusted-text.ts";
import { CLIENT_INFO } from "./version.ts";

/** One daemon's whole exchange (dial, `initialize`, every page) is bounded (OD5). */
export const PS_DAEMON_TIMEOUT_MS = 1_500;
/** Plain `ps`'s bound on one engine (build + `describe`); `--workloads` allows more. */
export const PS_ENGINE_TIMEOUT_MS = 1_500;
/** A listing this long is pathological; stop rather than page forever. */
const MAX_LIST_PAGES = 50;

/** How a channel is opened: the WebSocket factory by default, a fake in tests. */
export type PsDial = (url: string, options?: ConnectOptions) => () => Promise<DuplexChannel>;

export interface PsDeps {
  /** `<configDir>`: the daemon records and the terminals live under it. */
  readonly configDir: string;
  /** `<configDir>/kept`: the kept index (a detached run's laptop files). */
  readonly keptDir?: string;
  /**
   * How plain `ps` asks an engine about a kept workload (`verifyKept`);
   * `timeoutMs` defaults to `PS_ENGINE_TIMEOUT_MS`.
   */
  readonly workloads: Pick<KeptDeps, "hostFor" | "kubeconfig" | "timeoutMs">;
  /** STDOUT: the data only — the tables, the short ids, the blocks. */
  readonly out: (text: string) => void;
  /** STDERR: the notes (an unreachable engine, a broken record, a cut listing). */
  readonly err: (text: string) => void;
  readonly now: () => number;
  readonly home: string;
  readonly dim: (text: string) => string;
  readonly procOf?: ProcOf;
  readonly timeoutMs?: number;
  readonly dial?: PsDial;
  readonly alive?: (pid: number) => boolean;
  /** pid → tty of the live terminals (default: one `ps -o pid=,tty=`). */
  readonly ttysOf?: (pids: readonly number[]) => ReadonlyMap<number, string>;
}

/** The bound fired: the daemon took the connection and then never answered. */
class DaemonTimeout extends Error {}

/**
 * `bounded` (kept-cmd) with an error a caller can RECOGNISE — a timeout is
 * `not responding`, not a failure with a sentence. Same one bound around the
 * whole exchange (dial + initialize + every page): a hung daemon costs 1.5 s.
 */
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DaemonTimeout(`no answer within ${ms / 1000}s`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Why one daemon's list is missing, from what the exchange threw. */
function faultOf(error: unknown): DaemonFault {
  if (error instanceof DaemonTimeout) {
    return { kind: "not_responding" };
  }
  if (error instanceof ChannelError && error.kind === "unauthorized") {
    return { kind: "needs_token" };
  }
  if (error instanceof RpcError && error.code === DomainErrorCode.VersionMismatch) {
    return { kind: "other_version" };
  }
  if (error instanceof RpcError && error.code === JsonRpcErrorCode.MethodNotFound) {
    return { kind: "too_old" };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { kind: "failed", reason: message };
}

/** One live daemon, asked for its sessions. Never throws, never blocks past the bound. */
async function listOne(
  record: DaemonRecord,
  deps: Pick<PsDeps, "timeoutMs" | "dial">,
): Promise<DaemonFact> {
  const classified = classifyDaemonRecord(record);
  if (classified.kind === "refused") {
    return {
      kind: "fault",
      record,
      fault: classified.reason === "tls" ? { kind: "tls" } : { kind: "needs_token" },
    };
  }
  const pages: SessionListEntry[] = [];
  let channel: DuplexChannel | undefined;
  let peer: RpcPeer | undefined;
  // The socket must go whatever happened: a WebSocket left open keeps the
  // process alive past `ps`'s answer (the T4 assertion).
  const release = (): void => {
    try {
      peer?.close();
    } catch {
      // Already closed: nothing to release.
    }
    try {
      void channel?.close();
    } catch {
      // Same.
    }
  };
  const exchange = async (): Promise<"cut" | "done"> => {
    channel = await (deps.dial ?? webSocketChannelFactory)(classified.url)();
    peer = new RpcPeer(channel, {
      onNotification: () => {},
      onRequest: async (method) => {
        // `ps` serves no client-side method: it never attaches.
        throw new Error(`ps does not serve ${method}`);
      },
    });
    await peer.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
      clientInfo: CLIENT_INFO,
    });
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const result = (await peer.request(
        "session/list",
        cursor === undefined ? {} : { cursor },
      )) as SessionListResult;
      pages.push(...result.sessions);
      const next = result.cursor;
      if (next === undefined || next === "" || result.sessions.length === 0) {
        return "done";
      }
      cursor = next;
    }
    return "cut";
  };
  try {
    const outcome = await withTimeout(exchange(), deps.timeoutMs ?? PS_DAEMON_TIMEOUT_MS);
    release();
    return { kind: "listed", record, entries: pages, ...(outcome === "cut" ? { cut: true } : {}) };
  } catch (error) {
    release();
    // Pages that arrived before the bound fired are still rows (never a silent loss).
    if (pages.length > 0) {
      return { kind: "listed", record, entries: pages, cut: true };
    }
    return { kind: "fault", record, fault: faultOf(error) };
  }
}

/**
 * The bounded, read-only `session/list` of one daemon (`ps` and `daemon stop`
 * both ask): `listed` or the fault that says why not. Never throws.
 */
export async function listDaemonSessions(
  record: DaemonRecord,
  deps: Pick<PsDeps, "timeoutMs" | "dial"> = {},
): Promise<DaemonFact> {
  return listOne(record, deps);
}

/** A kept run as `ps` shows it: its laptop record, or nothing (never dialled). */
function runFactOf(entry: KeptEntry, deps: PsDeps, now: number): RunFact | undefined {
  const relay = relayRow(
    entry,
    {
      dir: deps.keptDir ?? keptDir(deps.configDir),
      ...(deps.procOf ? { procOf: deps.procOf } : {}),
    },
    now,
  );
  if (relay === undefined) {
    return undefined;
  }
  return {
    name: entry.name,
    engine: entry.engine,
    state: relay.text,
    attached: relay.attached ?? [],
    live: relay.pid !== undefined,
    ...(relay.sessionId !== undefined ? { sessionId: relay.sessionId } : {}),
  };
}

/**
 * Every fact `ps` and the `connect` hint are built from, asked in parallel and
 * bounded (docs/feat/ps-how-to-reach.md D7). `withWorkloads`: also ask the engines
 * about the kept workloads (plain `ps` only).
 */
export async function gatherPsFacts(
  deps: PsDeps,
  withWorkloads: boolean,
): Promise<{
  readonly facts: PsFacts;
  readonly kept: Awaited<ReturnType<typeof verifyKept>> | undefined;
  readonly now: number;
}> {
  const now = deps.now();
  const procOf = deps.procOf ?? laptopProc;
  const alive = deps.alive ?? processAlive;
  const daemonRead = readDaemonRecordsReport(deps.configDir, {
    alive,
    freshWithinMs: DEFAULT_STALE_AFTER_MS,
  });
  const presence = readPresence(deps.configDir, procOf);
  const dir = deps.keptDir ?? keptDir(deps.configDir);
  const index = readKept(dir);
  const runs: RunFact[] = [];
  for (const { entry } of index.entries) {
    const run = runFactOf(entry, deps, now);
    if (run !== undefined) {
      runs.push(run);
    }
  }
  const [daemons, kept] = await Promise.all([
    Promise.all(daemonRead.records.map((record) => listOne(record, deps))),
    withWorkloads
      ? verifyKept(
          index.entries.map(({ entry }) => entry),
          { all: false },
          {
            ...deps.workloads,
            timeoutMs: deps.workloads.timeoutMs ?? PS_ENGINE_TIMEOUT_MS,
            dir,
            now: () => now,
            procOf,
          },
        )
      : undefined,
  ]);
  let ttys: ReadonlyMap<number, string> = new Map();
  try {
    ttys = (deps.ttysOf ?? ttysOfPids)(presence.live.map((p) => p.pid));
  } catch {
    // No tty is shown: `pid N` alone, never a failed `ps`.
  }
  const facts: PsFacts = {
    daemons,
    presence: presence.live,
    runs,
    kept: index.entries.map(({ entry }) => ({ name: entry.name, engine: entry.engine })),
    ttys,
    computers: pairedComputers(deps.configDir),
    problems: [
      ...daemonRead.problems.map(
        (p) => `daemon record ${untrustedText(p.path)}: ${untrustedText(p.reason)} — not read`,
      ),
      ...presence.problems.map(
        (p) => `terminal record ${untrustedText(p.path)}: ${untrustedText(p.reason)} — not read`,
      ),
      ...index.problems.map((problem) => `kept index: ${untrustedText(problem)} — left untouched`),
    ],
  };
  return { facts, kept, now };
}

/** The laptop's paired computers (an unreadable record is skipped: `connect` names it). */
function pairedComputers(configDir: string): PairedComputer[] {
  const out: PairedComputer[] = [];
  for (const name of listRecordNames(configDir)) {
    const read = readRecord(configDir, name);
    if (read.ok) {
      out.push({ name: read.record.name, addresses: read.record.addresses });
    }
  }
  return out;
}

/**
 * pid → tty, from ONE `ps -o pid=,tty= -p …` (`LC_ALL=C`): `??`/`?` and any
 * failure mean no tty. Never throws, never touches the network.
 */
export function ttysOfPids(pids: readonly number[]): Map<number, string> {
  const out = new Map<number, string>();
  if (pids.length === 0) {
    return out;
  }
  try {
    const result = spawnSync("ps", ["-o", "pid=,tty=", "-p", pids.join(",")], {
      env: { ...process.env, LC_ALL: "C" },
      encoding: "utf8",
    });
    for (const line of (result.stdout ?? "").split("\n")) {
      const [pid, tty] = line.trim().split(/\s+/);
      if (pid !== undefined && tty !== undefined && !/^\?+$/.test(tty) && tty !== "-") {
        out.set(Number(pid), tty);
      }
    }
  } catch {
    // Same: no tty.
  }
  return out;
}

/**
 * What the attach hint says for an `arg` that is no paired computer: the
 * command that works for a session id or a folder (docs/feat/ps-how-to-reach.md
 * D6), or `undefined` (nothing matches, or the gather failed). Dials daemons
 * only for an id- or path-shaped argument, inside the same bound as `ps`.
 */
/**
 * The live sessions `attach <id>` may resolve to, and their short ids: `ps`'s own
 * gather, bounded and read-only (it never attaches). `attach` asks this only for
 * an id-shaped argument (`needsSessions`).
 */
export async function liveSessionIndex(
  deps: PsDeps,
): Promise<{ sessions: readonly PsSession[]; shorts: ReadonlyMap<string, string> }> {
  const { facts, now } = await gatherPsFacts(deps, false);
  const view = psRows(facts, now, deps.home);
  return { sessions: liveSessions(view), shorts: shortIds(view) };
}

export async function explainConnectTarget(
  arg: string,
  deps: PsDeps & { readonly cwd: string },
): Promise<string | undefined> {
  if (!hintable(arg)) {
    return undefined;
  }
  try {
    const { facts, now } = await gatherPsFacts(deps, false);
    const view = psRows(facts, now, deps.home);
    return connectHint(arg, {
      sessions: liveSessions(view),
      shorts: shortIds(view),
      daemons: view.daemons.map((daemon) => daemon.opener),
      home: deps.home,
      cwd: deps.cwd,
    });
  } catch {
    return undefined;
  }
}

/**
 * `tentacle ps [--sessions|--daemons] [-v|--verbose] [-q|--quiet]`: the live
 * things of this Mac — open TUIs (presence files), running daemons with the
 * sessions they serve (asked in parallel, bounded) and kept workloads (their
 * laptop files; plain `ps` also asks the engines, in parallel with the daemons).
 * `--sessions` is the flat scripting view of every live session. Exit 0 with
 * notes (a listing is informational); a broken record is named, never fatal.
 */
export async function psSessionsCommand(
  options: {
    readonly only?: "sessions" | "daemons" | undefined;
    readonly verbose?: boolean;
    readonly quiet?: boolean;
    /** `-o wide`: the table also shows PID, PORT, AGE and HOST. */
    readonly wide?: boolean;
  },
  deps: PsDeps,
): Promise<number> {
  const plain = options.only === undefined && !options.quiet && !options.verbose;
  const { facts, kept, now } = await gatherPsFacts(deps, plain);
  const view = psRows(facts, now, deps.home);
  const wide = options.wide === true;
  const lines =
    kept !== undefined
      ? renderPsOverview(view, now, deps.home, kept, { wide, dim: deps.dim })
      : options.only === "daemons"
        ? options.quiet
          ? renderDaemonQuiet(view.daemons)
          : options.verbose
            ? renderDaemonVerbose(view, deps.home)
            : renderDaemonsOnly(view, now, deps.home, wide)
        : options.quiet
          ? renderPsQuiet(view)
          : options.verbose
            ? renderPsVerbose(view, deps.home)
            : renderPsTable(view, deps.home);
  // Nothing to show: a table keeps its header (`docker ps`), `-v`/`-q` print nothing.
  if (lines.length > 0) {
    deps.out(`${lines.join("\n")}\n`);
  }
  // `--sessions` and `-q` print no row for a daemon that did not list: say so.
  const hidesFaults =
    !plain && options.only !== "daemons" && (options.quiet === true || !options.verbose);
  const unlisted = hidesFaults ? unlistedNotes(view.daemons) : [];
  // The engine notes first: they sit under WORKLOADS.
  for (const note of [...(kept?.notes ?? []), ...view.notes, ...unlisted]) {
    deps.err(`${deps.dim(note)}\n`);
  }
  return 0;
}
