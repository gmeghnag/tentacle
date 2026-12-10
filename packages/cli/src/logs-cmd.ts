/**
 * `tentacle logs` — read (and follow) a session without a TUI or a shell
 * redirect (docs/feat/logs-cmd.md, sub-task 1 `logs-tail`). The DECIDING lives
 * in `log-events.ts` (pure); this module finds the file (the laptop store, then
 * this project's `serve` store, then the other projects), reads it strictly
 * with `parseLogFile`, and prints.
 *
 * Read-only, by construction: it never takes the session's lock, never writes,
 * never sets anything aside (AGENTS §7). A writer either appends whole lines or
 * replaces the file atomically (`session-log-store.ts`), and `parseLogFile`
 * ignores a torn last line — so an unlocked read is safe, and a real corruption
 * is REFUSED loudly (exit 1, the parser's reason, the path), never half-shown.
 *
 * Owner Q4: `-f` with no daemon follows the FILE — committed events only (no
 * asks, no streaming deltas, said on stderr), at a 1 s poll, resuming by entry
 * id. Sub-task 2 adds `-f` over `connect` (the daemon's watcher); this file
 * keeps the fallback it is for a session no daemon is serving.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { isValidSessionId, projectKey } from "@tentacle/agent";
import {
  type ConnectOptions,
  type TlsOptions,
  UNKNOWN_WATCH_HINT,
  closeWatch,
  openWatch,
  pollWatch,
  webSocketChannelFactory,
} from "@tentacle/client";
import { acceptsResumeWord, isFullSessionId } from "@tentacle/core";
import {
  LogSessionStore,
  type ParsedLogFile,
  entriesThrough,
  parseLogFile,
  parseSidecar,
  parseStateFile,
} from "@tentacle/daemon";
import {
  type KnownLogEntry,
  KnownLogEntrySchema,
  PROTOCOL_VERSION,
  type SessionListResult,
  type WatchCategory,
} from "@tentacle/protocol";
import { type DuplexChannel, RpcPeer } from "@tentacle/transport";
import {
  type AllSessionsOutcome,
  type SessionPageFetch,
  listAllSessions,
  planConnectResume,
} from "./connect-resume.ts";
import type { EngineHost } from "./engine-host.ts";
import { findPodBinary, podDaemonCommand } from "./engine-runtime.ts";
import { EXIT } from "./exit-code.ts";
import { USAGE } from "./flags.ts";
import { keptDir, readKept } from "./kept-index.ts";
import type { KeptEntry } from "./kept.ts";
import {
  LOG_FOLLOW_INTERVAL_MS,
  type LogCategory,
  type LogEvent,
  type LogSummary,
  eventsOf,
  filterEvents,
  formatEvent,
  formatSummary,
  jsonLine,
  summarize,
  takeLast,
  updateEvents,
} from "./log-events.ts";
import { type RunCandidate, type RunPick, pickRun } from "./logs-run.ts";
import { lockHolder } from "./pod-resident.ts";
import { tildePath } from "./pod-stderr-log.ts";
import { laptopProc, readOwner } from "./run-state.ts";
import { relayLogPath, runDirFor } from "./run-state.ts";
import { type Message, type Voice, msg, splitWhat } from "./say.ts";
import { expandRefInStores } from "./session-projects.ts";
import { untrustedText } from "./untrusted-text.ts";
import { formatUsage, usageReport } from "./usage-report.ts";
import { CLIENT_INFO } from "./version.ts";

export interface LogsOptions {
  /** A full session uid; absent = the newest session of this project. */
  readonly uid?: string;
  readonly tail: number;
  readonly only?: readonly LogCategory[];
  readonly json: boolean;
  readonly summary: boolean;
  /** `--usage`: the per-round token table + totals instead of the event stream (docs/feat/token-usage-log.md). */
  readonly usage?: boolean;
  readonly follow: boolean;
  /**
   * `--connect <url>`: follow a `serve` daemon's session LIVE (`session/watch`)
   * instead of the file. Needs `follow`: a one-shot read of a remote session is
   * `logs --tail` on that host's store, not a dial.
   */
  readonly connect?: string;
  readonly token?: string;
  readonly tls?: TlsOptions;
}

export interface LogsDeps {
  /** `<configDir>`. */
  readonly configDir: string;
  /** The launch directory (its `projectKey` names both stores). */
  readonly cwd: string;
  /** STDOUT: data only (events, the summary). */
  readonly out: (text: string) => void;
  /** STDERR: prose (which file, what the fallback cannot show, refusals). */
  readonly err: (text: string) => void;
  /** The ONE voice (docs/feat/cli-voice-subcommands.md OD1). */
  readonly say: Voice;
  /** `-f`'s poll interval sleep (a test drives it without waiting). */
  readonly sleep?: (ms: number) => Promise<void>;
  /** `-f` stops when aborted (Ctrl+C). */
  readonly signal?: AbortSignal;
  /**
   * Test seam: the daemon dial for `--connect` (`webSocketChannelFactory` in a
   * real run). A test hands it a channel pair and never opens a socket.
   */
  readonly dial?: (url: string, options: ConnectOptions) => () => Promise<DuplexChannel>;
  /**
   * Test seam: the engine host of a detached run (`logs -f <run-name>`), built
   * in a real run from the kept index's locator.
   */
  readonly hostFor?: (entry: KeptEntry) => EngineHost;
}

/** One readable log: where it is and what it holds. */
interface LogRead {
  readonly dir: string;
  readonly file: string;
  readonly parsed: ParsedLogFile;
  /** The entries this read shows: the current segment's, cut at the sidecar's head. */
  readonly entries: readonly KnownLogEntry[];
  /** Segments dropped from the projection (an older compaction/reset). */
  readonly olderSegments: number;
}

/** A candidate file's outcome, before the strict entry parse. */
type Candidate =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly file: string; readonly reason: string }
  | {
      readonly kind: "read";
      readonly dir: string;
      readonly file: string;
      readonly log: string;
      readonly state: string | null;
    };

/** The index of the segment holding `head`'s entry (-1: none holds it). */
function segmentIndexOf(
  parsed: ParsedLogFile,
  head: { readonly seq: number; readonly id: string },
): number {
  for (let s = parsed.segments.length - 1; s >= 0; s--) {
    const segment = parsed.segments[s];
    if (segment === undefined) continue;
    if (segment.entries.some((entry) => entry.id === head.id && entry.seq === head.seq)) {
      return s;
    }
  }
  return -1;
}

/** One candidate file read without a lock (`readRaw` writes nothing). */
async function candidate(dir: string, uid: string): Promise<Candidate> {
  const raw = await new LogSessionStore(dir).readRaw(uid);
  switch (raw.status) {
    case "absent":
      return { kind: "absent" };
    case "unreadable":
      return { kind: "unreadable", file: raw.file, reason: raw.reason };
    case "ok":
      return {
        kind: "read",
        dir,
        file: new LogSessionStore(dir).file(uid),
        log: raw.log,
        state: raw.state,
      };
  }
}

/**
 * The entries to show of a parsed file: a `serve` copy names the entry its
 * state file was captured at (`logHead`), and everything after it is what a
 * crash left uncommitted — never shown. No sidecar (a laptop copy), or one this
 * build cannot read, falls back to the log's current segment.
 */
function readableEntries(
  parsed: ParsedLogFile,
  state: string | null,
  uid: string,
  file: string,
  err: (text: string) => void,
  say: Voice,
): { entries: readonly KnownLogEntry[]; olderSegments: number } {
  const current = parsed.segments[parsed.segments.length - 1];
  const whole = { entries: current?.entries ?? [], olderSegments: parsed.segments.length - 1 };
  if (state === null) {
    return whole;
  }
  const sidecar = parseStateFile(state, uid);
  if (!sidecar.ok) {
    // Loud, and still read-only: the state file is another version's or torn,
    // so the log is shown as it is rather than refused (it parsed strictly).
    err(
      say.info(
        "logs.segment",
        `Showing the log's current segment · ${untrustedText(sidecar.reason)} (${tildePath(file)})`,
      ),
    );
    return whole;
  }
  if (sidecar.value.kind === "marker") {
    // An ownership marker (docs/feat/remote-access-u0b.md design 6): a laptop's
    // `logHead` is stale as soon as the laptop appends, and a daemon marker
    // carries no captured state at all — the current segment, no notice.
    return whole;
  }
  const through = entriesThrough(parsed, sidecar.value.sidecar.logHead);
  const at = segmentIndexOf(parsed, sidecar.value.sidecar.logHead);
  if (through === null || at < 0) {
    // A crash mid-rewrite leaves no such entry: the last segment is the lineage.
    return whole;
  }
  return { entries: through, olderSegments: at };
}

/** Parse a candidate strictly, or say why it cannot be shown. */
function parseCandidate(
  read: Extract<Candidate, { kind: "read" }>,
  uid: string,
  err: (text: string) => void,
  say: Voice,
): LogRead | { readonly reason: string } {
  const parsed = parseLogFile(read.log, uid);
  if (!parsed.ok) {
    return { reason: parsed.reason };
  }
  const { entries, olderSegments } = readableEntries(parsed, read.state, uid, read.file, err, say);
  return { dir: read.dir, file: read.file, parsed, entries, olderSegments };
}

/** Every project directory under `root` (`<root>/<projectKey>/`), sorted. */
async function projectDirs(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => join(root, entry.name))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Where a session's log may be, in the order the design fixed: this project's
 * laptop store, this project's `serve` store, then every other project's
 * (laptop and `serve`), newest-first by name. Laptop only — a pod stores
 * nothing (AGENTS §7).
 */
async function candidateDirs(configDir: string, cwd: string): Promise<string[]> {
  const key = projectKey(cwd);
  const sessions = join(configDir, "sessions");
  const daemon = join(configDir, "daemon");
  const others = async (root: string): Promise<string[]> =>
    (await projectDirs(root)).filter((dir) => dir !== join(root, key));
  return [
    join(sessions, key),
    join(daemon, key),
    ...(await others(sessions)),
    ...(await others(daemon)),
  ];
}

/** The newest session id in a directory tree of stores, or none. */
async function newestSession(dirs: readonly string[]): Promise<string | undefined> {
  let best: { readonly id: string; readonly updatedAt: number } | undefined;
  for (const dir of dirs) {
    const { records } = await new LogSessionStore(dir).list();
    for (const record of records) {
      if (!best || record.updatedAt > best.updatedAt) {
        best = { id: record.id, updatedAt: record.updatedAt };
      }
    }
  }
  return best?.id;
}

/** The 8-character id of a session, for prose (the full uid goes only inside a command). */
const shortId = (uid: string): string => uid.slice(0, 8);

/** An argument that is neither a session id nor a resume word: a usage error (exit 2). */
function badId(word: string): Message {
  return msg.error("logs.bad_id", {
    what: `${JSON.stringify(word)} is not a valid session id`,
    usage: USAGE.logs,
    exit: EXIT.usage,
  });
}

type Resolution =
  | { readonly ok: true; readonly read: LogRead; readonly uid: string }
  | { readonly ok: false; readonly message: Message };

/** Find and parse the session's log (the explicit uid, or the newest of this project). */
async function resolve(deps: LogsDeps, uid: string | undefined): Promise<Resolution> {
  if (uid !== undefined && !isValidSessionId(uid) && !acceptsResumeWord(uid)) {
    return { ok: false, message: badId(uid) };
  }
  const dirs = await candidateDirs(deps.configDir, deps.cwd);
  // docs/feat/session-short-id.md: a session-id PREFIX is expanded HERE, over
  // this project's two stores first (a local match wins outright), then the
  // others — so everything below searches for a full id.
  let wanted = uid;
  if (uid !== undefined && !isFullSessionId(uid)) {
    for (const tier of [dirs.slice(0, 2), dirs.slice(2)]) {
      const hit = await expandRefInStores(
        tier.map((dir) => new LogSessionStore(dir)),
        uid,
      );
      if (hit === null) continue;
      if (hit.kind === "ambiguous") {
        return {
          ok: false,
          message: msg.error("resume.ambiguous", { ...splitWhat(hit.text), exit: EXIT.failed }),
        };
      }
      wanted = hit.id;
      break;
    }
  }
  let unreadable: { readonly file: string; readonly reason: string } | undefined;
  const chosen = wanted ?? (await newestSession(dirs.slice(0, 2)));
  if (chosen === undefined) {
    return {
      ok: false,
      message: msg.error("logs.no_session", {
        what: `No session yet in ${tildePath(deps.cwd)}`,
        exit: EXIT.failed,
      }),
    };
  }
  // An explicit uid searches everywhere; a chosen one is in those two stores.
  const search = wanted !== undefined ? dirs : dirs.slice(0, 2);
  for (const dir of search) {
    const found = await candidate(dir, chosen);
    if (found.kind === "unreadable") {
      unreadable ??= { file: found.file, reason: found.reason };
      continue;
    }
    if (found.kind === "absent") {
      continue;
    }
    const parsed = parseCandidate(found, chosen, deps.err, deps.say);
    if ("reason" in parsed) {
      unreadable ??= { file: found.file, reason: parsed.reason };
      continue;
    }
    return { ok: true, read: parsed, uid: chosen };
  }
  if (unreadable !== undefined) {
    // Loud and exact: the reason and the file, never a half-shown log.
    return {
      ok: false,
      message: msg.error("logs.no_session", {
        what: `Couldn't read session ${shortId(chosen)}`,
        why: `${untrustedText(unreadable.reason)} (${tildePath(unreadable.file)})`,
        exit: EXIT.failed,
      }),
    };
  }
  return {
    ok: false,
    message: msg.error("logs.no_session", {
      what:
        wanted !== undefined
          ? `No session ${shortId(wanted)}`
          : `No session yet in ${tildePath(deps.cwd)}`,
      exit: EXIT.failed,
    }),
  };
}

/** The events of one read, after `--only` and `--tail` (`tail` < 0 keeps everything). */
export function eventsOfRead(
  read: Pick<LogRead, "entries">,
  uid: string,
  only: readonly LogCategory[] | undefined,
  tail: number,
): LogEvent[] {
  const events = filterEvents(eventsOf(read.entries, uid), only);
  return tail < 0 ? events : takeLast(events, tail);
}

/**
 * The detached run whose record names this session, and where its free-text
 * logs are (owner Q6: `--summary` prints their PATHS, never merges them). The
 * record is the laptop's kept index — WHERE to look comes from it, never from a
 * workload (AGENTS §7).
 */
function runFor(
  configDir: string,
  uid: string,
): { readonly name: string; readonly logs: readonly string[] } | undefined {
  const index = readKept(join(configDir, "kept"));
  for (const { entry } of index.entries) {
    if (entry.sessionId !== uid) {
      continue;
    }
    const dir = runDirFor(configDir, entry);
    return { name: entry.name, logs: [join(dir, "daemon.log"), relayLogPath(dir)] };
  }
  return undefined;
}

/** `--summary` for a read: the entries' facts, plus a run's log paths when one names it. */
async function summaryOf(deps: LogsDeps, read: LogRead, uid: string): Promise<LogSummary> {
  const run = runFor(deps.configDir, uid);
  return summarize(read.entries, eventsOf(read.entries, uid), {
    session: uid,
    file: read.file,
    project: read.parsed.header.cwd,
    model: read.parsed.header.model,
    olderSegments: read.olderSegments,
    ...(run !== undefined ? { run } : {}),
  });
}

/** Print one batch of events in the chosen format. */
function printEvents(deps: LogsDeps, events: readonly LogEvent[], json: boolean): void {
  for (const event of events) {
    deps.out(json ? `${jsonLine(event)}\n` : `${formatEvent(event)}\n`);
  }
}

/** The last entry id of the entries shown: where the next poll resumes. */
function lastEntryId(read: LogRead): string | undefined {
  return read.entries.at(-1)?.id;
}

/**
 * `-f`'s file fallback (owner Q4): print the first batch, then re-read the file
 * every {@link LOG_FOLLOW_INTERVAL_MS} and print what is new, resuming by entry
 * id. Committed events only — a live ask or a streaming delta is not in a file
 * — which is said once, on stderr.
 */
async function follow(
  deps: LogsDeps,
  first: LogRead,
  uid: string,
  opts: LogsOptions,
): Promise<number> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  // Read through a function: `aborted` changes while we await, so it must never
  // be narrowed from an earlier check (a loop that only checked once would run
  // forever after the first sleep).
  const stopped = (): boolean => deps.signal?.aborted === true;
  printEvents(deps, eventsOfRead(first, uid, opts.only, opts.tail), opts.json);
  deps.err(
    deps.say.info(
      "logs.following",
      "Following the file · committed events only, no asks or streaming text (those need a daemon)",
    ),
  );
  let last = lastEntryId(first);
  for (;;) {
    if (stopped()) {
      return 0;
    }
    await sleep(LOG_FOLLOW_INTERVAL_MS);
    if (stopped()) {
      return 0;
    }
    const again = await resolve(deps, uid);
    if (!again.ok) {
      deps.err(`${again.message}`);
      continue; // a rewrite in progress is not the end of the stream
    }
    const entries = again.read.entries;
    const at = last === undefined ? -1 : entries.findIndex((entry) => entry.id === last);
    if (at < 0 && last !== undefined) {
      // The id is gone: the file was rewritten (a compaction's new segment).
      // Say so, then show the new segment's events (its ids are new: no repeat).
      deps.err(
        deps.say.info(
          "logs.segment",
          `The log was rewritten · showing the new segment (${tildePath(again.read.file)})`,
        ),
      );
    }
    // Resume by entry id: `at < 0` means the id is gone (rewritten), so the
    // whole current segment is new to us; `last === undefined` had nothing yet.
    const fresh = at >= 0 ? entries.slice(at + 1) : entries;
    const events = filterEvents(eventsOf(fresh, uid), opts.only);
    if (events.length > 0) {
      printEvents(deps, events, opts.json);
    }
    last = lastEntryId(again.read) ?? last;
  }
}

/**
 * `-f` over a daemon (docs/feat/logs-cmd.md sub-task 2): a READ-ONLY watch
 * (`session/watch`), polled one batch at a time, printed in the same vocabulary
 * as the file half. What it can show the file half cannot: streaming text, the
 * asks (and their answers), and a turn that ends with an error.
 *
 * Whatever happens, it leaves the daemon as it found it: `unwatch` on the way
 * out (Ctrl+C, a close, an error), no session open, no turn touched. An exit
 * code says what a script must know: 0 the session ended or the user stopped,
 * 1 the watch is gone / the daemon is too old / the transport failed, 2 the
 * queue overflowed so badly the daemon ended the watch.
 */
async function followDaemon(
  deps: LogsDeps,
  uid: string,
  opts: LogsOptions,
  url: string,
): Promise<number> {
  const dial = deps.dial ?? webSocketChannelFactory;
  let channel: DuplexChannel;
  try {
    channel = await dial(url, {
      ...(opts.token !== undefined ? { token: opts.token } : {}),
      ...(opts.tls !== undefined ? { tls: opts.tls } : {}),
    })();
  } catch (error) {
    deps.err(
      deps.say.error("logs.unreachable", {
        what: `Couldn't reach ${url}`,
        why: untrustedText(errorText(error)),
        exit: EXIT.failed,
      }),
    );
    return EXIT.failed;
  }
  return watchChannel(deps, uid, opts, channel, `on ${url}`);
}

/**
 * The follower over an ALREADY dialled channel — a `serve` daemon's WebSocket
 * (`followDaemon`) or a detached run's pod, over the exec bridge an `attach`
 * opens (`followRun`). One code path: what differs between the two is only how
 * the bytes get there.
 */
async function watchChannel(
  deps: LogsDeps,
  word: string,
  opts: LogsOptions,
  channel: DuplexChannel,
  where: string,
): Promise<number> {
  let uid = word;
  const peer = new RpcPeer(channel, {
    onNotification: () => {},
    onRequest: async (method) => {
      // A daemon asks a CLIENT for the model and for hook trust; a follower
      // serves neither (it never attaches, so nothing should reach here).
      throw new Error(`logs does not serve ${method}`);
    },
  });
  let watching: string | undefined;
  const stop = (): void => {
    peer.close();
  };
  try {
    await peer.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
      clientInfo: CLIENT_INFO,
    });
    // docs/feat/session-short-id.md: a session-id PREFIX is resolved over the
    // daemon's OWN list, on this peer, and before anything names a session.
    const target = await expandUidOnPeer(peer, uid);
    if (target.kind === "error") {
      deps.err(
        deps.say.error("logs.refused", {
          what: `Couldn't watch session ${shortId(uid)}`,
          why: target.error,
          exit: EXIT.failed,
        }),
      );
      return EXIT.failed;
    }
    uid = target.id;
    const opened = await openWatch(peer, uid, opts.only as readonly WatchCategory[] | undefined);
    watching = opened.watchId;
    deps.err(
      deps.say.info(
        "logs.following",
        `Watching ${shortId(uid)} ${where} · live asks, streaming text and turn ends`,
      ),
    );
    // The state the watch began at: a running turn, and every ask already
    // pending — printed BEFORE anything else, so an ask raised just before the
    // follower arrived is never missed (owner Q3's whole point).
    const now = (): number => Date.now();
    for (const ask of opened.state.pending) {
      printEvents(deps, updateEvents(ask, uid, now()), opts.json);
    }
    if (opened.state.running) {
      deps.err(deps.say.info("logs.turn_running", "A turn is running"));
    }
    return await pollLoop(deps, peer, opened.watchId, uid, opts);
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal !== undefined) {
      deps.err(
        deps.say.error("logs.refused", {
          what: `Couldn't watch session ${shortId(uid)}`,
          why: refusal,
          exit: EXIT.failed,
        }),
      );
      return EXIT.failed;
    }
    deps.err(
      deps.say.error("logs.refused", {
        what: `Couldn't watch session ${shortId(uid)}`,
        why: untrustedText(errorText(error)),
        exit: EXIT.failed,
      }),
    );
    return EXIT.failed;
  } finally {
    if (watching !== undefined) {
      // Release the watcher whatever ended the loop (a Ctrl+C included): the
      // daemon's queue and its timer go away now, not at some reaper.
      await closeWatch(peer, watching).catch(() => undefined);
    }
    stop();
  }
}

/** The poll loop: one `watch_next` at a time until the watch ends or the user stops it. */
async function pollLoop(
  deps: LogsDeps,
  peer: RpcPeer,
  watchId: string,
  uid: string,
  opts: LogsOptions,
): Promise<number> {
  const stopped = (): boolean => deps.signal?.aborted === true;
  for (;;) {
    if (stopped()) {
      return 0; // Ctrl+C is a normal way to stop following
    }
    let poll: Awaited<ReturnType<typeof pollWatch>>;
    try {
      poll = await pollWatch(peer, watchId, {
        ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
      });
    } catch (error) {
      // Ctrl+C while a batch was held: the peer aborts the request (a
      // `$/cancelRequest` to the daemon, a local cancel here). A normal stop.
      if (stopped()) {
        return 0;
      }
      throw error;
    }
    if (poll.lost > 0) {
      // Never silent (owner Q3): the queue dropped this many before it could be
      // read, so the follower says so and goes on.
      printEvents(
        deps,
        [{ v: 1, ts: Date.now(), session: uid, type: "lost", count: poll.lost }],
        opts.json,
      );
    }
    const events = poll.updates.flatMap((update) => updateEvents(update, uid, Date.now()));
    printEvents(deps, filterEvents(events, opts.only), opts.json);
    for (const kind of poll.unknown) {
      deps.err(
        deps.say.warning("logs.unsupported_update", {
          what: `Unsupported ${kind.mandatory ? "mandatory " : ""}update ${untrustedText(kind.type)}`,
        }),
      );
      if (kind.mandatory) {
        // A mandatory kind this build cannot act on means the daemon is newer:
        // say so and stop, rather than show a stream with a hole in it.
        deps.err(
          deps.say.error("logs.daemon_newer", {
            what: "The daemon is newer than this tentacle",
            next: "tentacle update",
            exit: EXIT.failed,
          }),
        );
        return EXIT.failed;
      }
    }
    if (poll.ended !== undefined) {
      return endOfWatch(deps, poll.ended, uid, opts);
    }
  }
}

/** The last word of a watch: why it stopped, and the exit code a script reads. */
function endOfWatch(
  deps: LogsDeps,
  ended: "closed" | "overflow" | "evicted",
  uid: string,
  opts: LogsOptions,
): number {
  if (ended === "closed") {
    // The session ended: `closed` already rode the batch (its own line), so this
    // is the prose a person needs and a normal stop (exit 0).
    deps.err(deps.say.info("logs.closed", `Session ${shortId(uid)} closed`));
    return 0;
  }
  if (ended === "overflow") {
    deps.err(
      deps.say.error("logs.overflow", {
        what: "The watch overflowed",
        why: "even asks and turn ends could not be queued · the stream is incomplete",
        exit: EXIT.failed,
      }),
    );
    return EXIT.failed;
  }
  deps.err(
    deps.say.error("logs.evicted", {
      what: "The watch was evicted",
      why: MAX_WATCHERS_TEXT,
      exit: EXIT.failed,
    }),
  );
  return EXIT.failed;
}

/** Why a watcher stops when too many are open on one session (the daemon's cap). */
const MAX_WATCHERS_TEXT = "too many watchers on this session";

/** A daemon refusal the CLI can word exactly, or `undefined` (a transport error). */
function refusalOf(error: unknown): string | undefined {
  const code = (error as { code?: number }).code;
  const message = errorText(error);
  if (code === -32601) {
    return "this daemon is too old for `logs -f` (no session/watch): use `logs --tail`";
  }
  if (code === -32003) {
    return `${message} — nothing live to follow; \`logs --tail\` reads a daemon host's stored log`;
  }
  if (code === -32018) {
    return `${message} — ${UNKNOWN_WATCH_HINT}`;
  }
  return undefined;
}

/** An error's message, never a stack (a daemon's prose is untrusted text too). */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * `--tail` over `--connect`: read the daemon's committed log through
 * `session/log`, which a WATCHING connection may call without an `open` (so
 * `--tail` never attaches). Starts the same read-only watch, pages the log,
 * prints the same events as the file half, and releases the watch.
 */
async function readDaemon(
  deps: LogsDeps,
  word: string,
  opts: LogsOptions,
  url: string,
): Promise<number> {
  let uid = word;
  const dial = deps.dial ?? webSocketChannelFactory;
  let channel: DuplexChannel;
  try {
    channel = await dial(url, {
      ...(opts.token !== undefined ? { token: opts.token } : {}),
      ...(opts.tls !== undefined ? { tls: opts.tls } : {}),
    })();
  } catch (error) {
    deps.err(
      deps.say.error("logs.unreachable", {
        what: `Couldn't reach ${url}`,
        why: untrustedText(errorText(error)),
        exit: EXIT.failed,
      }),
    );
    return EXIT.failed;
  }
  const peer = new RpcPeer(channel, {
    onNotification: () => {},
    onRequest: async (method) => {
      throw new Error(`logs does not serve ${method}`);
    },
  });
  let watching: string | undefined;
  try {
    await peer.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { streaming: true },
      clientInfo: CLIENT_INFO,
    });
    // docs/feat/session-short-id.md: a session-id PREFIX is resolved over the
    // daemon's OWN list, on this peer, and before anything names a session.
    const target = await expandUidOnPeer(peer, uid);
    if (target.kind === "error") {
      deps.err(
        deps.say.error("logs.refused", {
          what: `Couldn't read session ${shortId(uid)}`,
          why: target.error,
          exit: EXIT.failed,
        }),
      );
      return EXIT.failed;
    }
    uid = target.id;
    // A watch is how this connection earns the right to `session/log` (the
    // daemon's rule): it attaches nothing, so `--tail` stays read-only.
    const opened = await openWatch(peer, uid, opts.only as readonly WatchCategory[] | undefined);
    watching = opened.watchId;
    const entries = await readLog(peer, uid);
    deps.err(
      deps.say.info(
        "logs.following",
        `Reading ${shortId(uid)} on ${url} · the daemon's committed log`,
      ),
    );
    printEvents(deps, eventsOfRead({ entries }, uid, opts.only, opts.tail), opts.json);
    return 0;
  } catch (error) {
    const refusal = refusalOf(error);
    deps.err(
      deps.say.error("logs.refused", {
        what: `Couldn't read session ${shortId(uid)}`,
        why: refusal ?? untrustedText(errorText(error)),
        exit: EXIT.failed,
      }),
    );
    return EXIT.failed;
  } finally {
    if (watching !== undefined) {
      await closeWatch(peer, watching).catch(() => undefined);
    }
    peer.close();
  }
}

/** How many pages of `session/log` a `--tail` read follows before it stops (a bound, not a limit). */
const LOG_PAGES_MAX = 200;

/**
 * `--connect`: a session-id PREFIX resolved over the daemon's OWN list (every
 * page of `session/list`, on the same peer) — a `serve` daemon is trusted for
 * its own ids (AGENTS §7). A full id names the session outright and sends NO
 * list, so a daemon without `session/list` still serves `logs <full id>`.
 */
async function expandUidOnPeer(
  peer: RpcPeer,
  uid: string,
): Promise<
  { readonly kind: "id"; readonly id: string } | { readonly kind: "error"; readonly error: string }
> {
  if (isFullSessionId(uid)) return { kind: "id", id: uid };
  const page: SessionPageFetch = async (cursor) =>
    (await peer.request(
      "session/list",
      cursor === undefined ? {} : { cursor },
    )) as SessionListResult;
  let all: AllSessionsOutcome;
  try {
    all = { ok: true, sessions: await listAllSessions(page) };
  } catch (error) {
    all = { ok: false, error };
  }
  // The same plan `connect --resume` uses: one → full id, several → the
  // candidates, none → the refusal. A `logs` id is an id, never a pick.
  const plan = planConnectResume(
    { id: uid, resume: false, latest: false, tty: false },
    undefined,
    all,
  );
  switch (plan.kind) {
    case "open":
      return { kind: "id", id: plan.id };
    case "error":
      return { kind: "error", error: plan.message };
    default:
      return { kind: "error", error: `no session matches "${uid}" on this daemon` };
  }
}
/** Every entry of a session's committed log, page by page (the current segment). */
async function readLog(peer: RpcPeer, uid: string): Promise<readonly KnownLogEntry[]> {
  const entries: KnownLogEntry[] = [];
  let after: { seq: number; id: string } | undefined;
  for (let page = 0; page < LOG_PAGES_MAX; page++) {
    const result = (await peer.request("session/log", {
      sessionId: uid,
      ...(after !== undefined ? { after } : {}),
    })) as {
      entries: { seq: number; id: string; type: string }[];
      more: boolean;
      rebased?: boolean;
    };
    if (result.rebased === true) {
      // The daemon restarted its log (`after` is gone): this page starts at its
      // `base`, so what it returned replaces what we hold.
      entries.length = 0;
    }
    for (const raw of result.entries) {
      const parsed = KnownLogEntrySchema.safeParse(raw);
      if (parsed.success) {
        entries.push(parsed.data);
      }
      // A kind this build does not know is dropped, never half-applied (the
      // same rule the client's log reader follows).
    }
    const last = result.entries.at(-1);
    if (!result.more || last === undefined) {
      break;
    }
    after = { seq: last.seq, id: last.id };
  }
  return entries;
}

/** The picked RUN of `pickRun` (a kept entry, a session, and whether it is live). */
type RunFound = Extract<RunPick, { kind: "run" }>;

/**
 * `-f <run-name>` for a detached run (docs/feat/logs-cmd.md sub-task 3): a
 * RELAY or a TUI of the run holds its lock, so its pod's resident daemon is
 * live and can be dialled through the SAME engine exec bridge a joining
 * `attach` opens (`engine-runtime.ts`'s `openExec(podDaemonCommand)`).
 *
 * Deliberately not a client: this opens NO session, attaches nothing, takes no
 * model link, asks no broker anything, saves nothing and arms no exit net — the
 * workload is not ours to touch. A watcher on that connection is invisible to
 * `session/list.attached` and to the relay's "in use" read (the plan's
 * precondition 1), which is what lets a follower run beside the run's TUIs.
 */
async function followRun(deps: LogsDeps, run: RunFound, opts: LogsOptions): Promise<number> {
  if (!run.live) {
    // Nothing holds the run: its pod daemon went with the relay, so there is
    // no live stream to dial. The laptop copy the relay kept IS the session.
    deps.err(
      deps.say.info(
        "logs.following",
        `Run ${untrustedText(run.entry.name)} has ended · following its saved log`,
      ),
    );
    return followFile(deps, run.sessionId, opts);
  }
  const uid = run.sessionId;
  deps.err(
    deps.say.info(
      "logs.following",
      `Run ${untrustedText(run.entry.name)} (${run.entry.engine}) · session ${shortId(uid)}`,
    ),
  );
  const hostFor = deps.hostFor;
  if (hostFor === undefined) {
    deps.err(
      deps.say.error("logs.no_engine", {
        what: "Can't dial a detached run",
        why: "no engine access in this build",
        exit: EXIT.failed,
      }),
    );
    return EXIT.failed;
  }
  let host: EngineHost;
  try {
    host = hostFor(run.entry);
  } catch (error) {
    deps.err(
      deps.say.error("logs.unreachable", {
        what: `Couldn't reach ${untrustedText(run.entry.name)}`,
        why: untrustedText(errorText(error)),
        exit: EXIT.failed,
      }),
    );
    return EXIT.failed;
  }
  // The reconnect preflight (`attach`'s): a gone/unauthorized workload is said
  // in the engine's own words, never an exec storm against a dead pod.
  const verdict = await host.dialVerdict(run.entry.name).catch((error: unknown) => {
    deps.err(
      deps.say.error("logs.unreachable", {
        what: `Couldn't reach ${untrustedText(run.entry.name)}`,
        why: untrustedText(errorText(error)),
        exit: EXIT.failed,
      }),
    );
    return null;
  });
  if (verdict !== null) {
    deps.err(
      deps.say.error("logs.unreachable", {
        what: `Couldn't reach ${untrustedText(run.entry.name)}`,
        why: untrustedText(verdict.message),
        exit: EXIT.failed,
      }),
    );
    return EXIT.failed;
  }
  // The bridge the resident lives behind, exactly as `attach` opens it
  // (`podDaemonCommand`: `serve --bridge --model-proxy` in the pod). The
  // binary's path inside the pod is found the way `attach` finds it (the ONE
  // placement probe, read-only: docs/fix/inject-bin-dir-probe.md Q2), since
  // `run` may have picked the install dir itself; `--bin-dir`'s path when the
  // probe cannot tell.
  const binPath = await findPodBinary(host, run.entry.name, {
    ...(host.defaultContainer !== undefined ? { container: host.defaultContainer } : {}),
    ...(run.entry.binDir !== undefined ? { binDir: run.entry.binDir } : {}),
    configDir: deps.configDir,
  });
  let channel: DuplexChannel;
  try {
    channel = host.openExec({
      name: run.entry.name,
      // The container `run` targeted in this workload (k8s: the agent one;
      // docker: none), never a name read off pod-supplied metadata.
      ...(host.defaultContainer !== undefined ? { container: host.defaultContainer } : {}),
      command: podDaemonCommand(binPath),
    });
  } catch (error) {
    deps.err(
      deps.say.error("logs.unreachable", {
        what: `Couldn't exec into ${untrustedText(run.entry.name)}`,
        why: untrustedText(errorText(error)),
        exit: EXIT.failed,
      }),
    );
    return EXIT.failed;
  }
  return watchChannel(deps, uid, opts, channel, `in ${untrustedText(run.entry.name)}`);
}

/** `-f` on the laptop copy of a session (the file half), looking the session up by uid. */
async function followFile(deps: LogsDeps, uid: string, opts: LogsOptions): Promise<number> {
  const found = await resolve(deps, uid);
  if (!found.ok) {
    deps.err(deps.say.render(found.message));
    return found.message.level === "error" ? found.message.exit : EXIT.failed;
  }
  deps.err(deps.say.info("logs.file", tildePath(found.read.file)));
  return follow(deps, found.read, found.uid, opts);
}

/** The kept-index candidates of `name`, each with its run dir's record and lock (read, never taken). */
function runCandidates(configDir: string, name: string): RunCandidate[] {
  return readKept(keptDir(configDir))
    .entries.filter(({ entry }) => entry.name === name)
    .map(({ entry }) => {
      const dir = runDirFor(configDir, entry);
      return {
        entry,
        owner: readOwner(dir),
        holderAlive: lockHolder(dir, laptopProc) !== null,
      };
    });
}

/**
 * What a `logs` WORD names: a detached run of this laptop's kept index, or a
 * session id. A word is tried as a run first (a run name is what a person
 * types, and it cannot collide with a uid: `isValidSessionId` admits one, but a
 * run is matched only against the index's own names).
 */
function resolveWord(
  deps: LogsDeps,
  word: string,
):
  | { readonly kind: "run"; readonly run: RunFound }
  | { readonly kind: "session"; readonly uid: string }
  | { readonly kind: "refuse"; readonly message: Message } {
  const picked = pickRun(word, runCandidates(deps.configDir, word));
  switch (picked.kind) {
    case "run":
      return { kind: "run", run: picked };
    case "ambiguous":
      return {
        kind: "refuse",
        message: msg.error("logs.run_refused", {
          what: `${untrustedText(word)} names a run at ${picked.places.map((place) => untrustedText(place)).join(", ")}, none of them live`,
          why: "say which with attach, or read its log by session id",
          next: "tentacle ps",
          exit: EXIT.failed,
        }),
      };
    case "no-session":
      return {
        kind: "refuse",
        message: msg.error("logs.run_refused", {
          what: `Run ${untrustedText(word)} has no session yet`,
          next: "tentacle ps",
          exit: EXIT.failed,
        }),
      };
    case "absent":
      return { kind: "session", uid: word };
  }
}

export async function logsCommand(opts: LogsOptions, deps: LogsDeps): Promise<number> {
  // `--connect`: the daemon side (sub-task 2). It needs a uid — a remote
  // `newest` would be another project's newest, a guess — and never touches this
  // laptop's stores.
  if (opts.connect !== undefined) {
    if (opts.uid === undefined) {
      deps.err(
        deps.say.error("logs.needs_id", {
          what: "--connect needs a session id",
          why: "tentacle ps on that host lists them",
          usage: USAGE.logs,
          exit: EXIT.usage,
        }),
      );
      return EXIT.usage;
    }
    if (!isValidSessionId(opts.uid) && !acceptsResumeWord(opts.uid)) {
      deps.err(deps.say.render(badId(opts.uid)));
      return EXIT.usage;
    }
    if (opts.summary || opts.usage === true) {
      // A summary / a usage table are a FILE's facts (its path, its kept
      // segments, the rounds it recorded): a remote read has neither, so say
      // what to run instead.
      deps.err(
        deps.say.error("logs.file_only", {
          what: `${opts.summary ? "--summary" : "--usage"} reads this laptop's log file`,
          why: "for a daemon session, run it on that host",
          usage: USAGE.logs,
          exit: EXIT.usage,
        }),
      );
      return EXIT.usage;
    }
    return opts.follow
      ? followDaemon(deps, opts.uid, opts, opts.connect)
      : readDaemon(deps, opts.uid, opts, opts.connect);
  }
  // A WORD may be a detached RUN's name (sub-task 3) or a session id. A run is
  // tried first: it is what a person types, and `--tail` for a detached run IS
  // its laptop copy (the relay keeps it saved), so one selector serves both
  // halves — `-f` dials the run's pod, `--tail` reads the file it saved.
  let uid = opts.uid;
  if (uid !== undefined) {
    const word = resolveWord(deps, uid);
    if (word.kind === "refuse") {
      deps.err(deps.say.render(word.message));
      return EXIT.failed;
    }
    if (word.kind === "run") {
      if (opts.follow) {
        return followRun(deps, word.run, opts);
      }
      uid = word.run.sessionId;
    }
  }
  const found = await resolve(deps, uid);
  if (!found.ok) {
    deps.err(deps.say.render(found.message));
    return found.message.level === "error" ? found.message.exit : EXIT.failed;
  }
  // Which file was read is a `logs` fact the person must never have to guess.
  deps.err(deps.say.info("logs.file", tildePath(found.read.file)));
  if (found.read.olderSegments > 0) {
    deps.err(
      deps.say.info(
        "logs.older_segments",
        `${found.read.olderSegments} older segment${found.read.olderSegments === 1 ? "" : "s"} not shown · a compaction or a context reset`,
      ),
    );
  }
  if (opts.summary) {
    const summary = await summaryOf(deps, found.read, found.uid);
    deps.out(opts.json ? `${jsonLine(summary)}\n` : formatSummary(summary));
    return 0;
  }
  if (opts.usage === true) {
    // docs/feat/token-usage-log.md: what each model round cost, in the order it ran.
    const report = usageReport(found.read.entries);
    if (!opts.json && report.rows.length === 0) {
      // F9: nothing on stdout (no table), a fact on stderr, exit 0.
      deps.err(deps.say.info("logs.no_usage", "No token usage recorded"));
      return 0;
    }
    deps.out(opts.json ? `${jsonLine(report)}\n` : formatUsage(report));
    return 0;
  }
  if (opts.follow) {
    return follow(deps, found.read, found.uid, opts);
  }
  printEvents(deps, eventsOfRead(found.read, found.uid, opts.only, opts.tail), opts.json);
  return 0;
}
