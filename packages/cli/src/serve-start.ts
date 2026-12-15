/**
 * RA4 (docs/feat/remote-access-ra4.md): when a `/remote-control` hop finds no
 * `tentacle daemon` for this folder, START one — detached, exactly as if the
 * person had typed `tentacle daemon` (owner Q2: it stays up afterwards) — and
 * wait for the daemon's own RECORD, which is the readiness signal: it is written
 * AFTER the server listens, with the real bound port (`serve.ts`).
 *
 * Nothing here elects a winner: the daemon's store lock does
 * (`acquireStoreLock`, one daemon per project, guarded take-over). Two laptops
 * that auto-start at once therefore spawn two processes, one loses the `wx`
 * lock and exits 1, and BOTH laptops keep waiting and then pick the winner's
 * record — from any pid, not only our own child's (OD3).
 *
 * The ONE kill is our own child that had not reached readiness
 * (`!exited()` at the deadline: an unreaped pid cannot have been reused, so no
 * start-time check is needed). Once it is ready the daemon is the user's, exactly
 * like a hand-started one: no exit net, never stopped by the TUI.
 *
 * Nothing is written to the terminal (Ink owns it, AGENTS §7): the daemon's
 * stdio goes to `<daemonStoreDir>/daemon.log`, both sinks on that one fd.
 */
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { type DaemonRecord, processAlive, readDaemonRecords } from "@tentacle/daemon";
import { type TentacleConfig, modelLabel } from "./config.ts";
import { DEFAULT_STALE_AFTER_MS } from "./discovery.ts";
import { selfCommand } from "./pod-resident.ts";
import { type DaemonPick, pickDaemon } from "./serve-pick.ts";
import { daemonStoreDir } from "./serve.ts";
import { errorText } from "./session-hop.ts";
import { untrustedText } from "./untrusted-text.ts";

/**
 * How long a start gets with NO progress (OD4, reversed by
 * docs/fix/remote-control-start.md): measured from the last log growth, never
 * from the spawn. Injectable.
 */
export const AUTO_START_NO_PROGRESS_MS = 60_000;

/** The wait's poll interval. Injectable. */
const AUTO_START_POLL_MS = 100;

/** How many of the log's last lines a refusal carries (the reason to act on). */
const LOG_TAIL_LINES = 10;

/** How many characters of the daemon's last log line the status row shows. */
const PROGRESS_LINE_MAX = 60;

/** A `DaemonPick` this hop may dial (RA3′'s dial, unchanged). */
export type DaemonFound = Extract<DaemonPick, { kind: "found" }>;

/**
 * `found` — a daemon appeared while we decided (dial it, say nothing more);
 * `started` — the project's daemon is ready (OUR child, or the one that won the
 * lock — `pid` is the RECORD's, because that is the daemon that serves);
 * `failed` — one refusal, already worded for the person.
 */
export type EnsureDaemonResult =
  | { readonly kind: "found"; readonly pick: DaemonFound }
  | {
      readonly kind: "started";
      readonly pick: DaemonFound;
      readonly pid: number;
      readonly logPath: string;
    }
  | { readonly kind: "failed"; readonly notice: string };

/** A spawned daemon, as the wait loop watches it (`RelayChild`'s shape + a pid to stop). */
export interface DaemonChild {
  readonly pid: number | undefined;
  exited(): boolean;
  kill(): void;
}

export interface SpawnDaemonInput {
  /** `[...selfCommand(), "daemon", …]` in production; a stand-in in a test. */
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** `<daemonStoreDir>/daemon.log` — the daemon-only state dir (OD5). */
  readonly logPath: string;
}

export interface EnsureDaemonDeps {
  /** Default `spawnDaemonProcess`. */
  readonly spawn?: (input: SpawnDaemonInput) => DaemonChild;
  /** The command that runs THIS tentacle again; default `selfCommand`. */
  readonly command?: () => readonly string[];
  /** The daemon records on this laptop (production reads them off the disk). */
  readonly records?: () => Promise<readonly DaemonRecord[]>;
  /** The pid `<daemonStoreDir>/.lock` names, if any (production reads the file). */
  readonly lockHolder?: (dir: string) => number | undefined;
  readonly alive?: (pid: number) => boolean;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** How long a start gets with NO log growth (default `AUTO_START_NO_PROGRESS_MS`). */
  readonly noProgressMs?: number;
  readonly pollMs?: number;
  /** The environment the child inherits (its token included). */
  readonly env?: NodeJS.ProcessEnv;
  /** The daemon log's size; production `statSync(path).size`, `0` when missing. */
  readonly logSize?: (path: string) => number;
}

/**
 * Start the daemon process: its own session, BOTH sinks on an append-only log
 * in the daemon state dir (never `inherit`: Ink owns the terminal, AGENTS §7),
 * `unref`'d so the TUI can quit while it finishes starting (FM 8).
 */
export function spawnDaemonProcess(input: SpawnDaemonInput): DaemonChild {
  let fd: number;
  try {
    mkdirSync(dirname(input.logPath), { recursive: true, mode: 0o700 });
    fd = openSync(input.logPath, "a", 0o600);
  } catch (error) {
    throw new Error(`cannot open ${input.logPath}: ${errorText(error, "unwritable")}`);
  }
  const [command, ...args] = input.argv;
  let exited = false;
  let pid: number | undefined;
  try {
    if (command === undefined) {
      throw new Error("no daemon command");
    }
    const child = spawn(command, args, {
      cwd: input.cwd,
      env: input.env,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", fd, fd],
    });
    pid = child.pid;
    const gone = (): void => {
      exited = true;
    };
    child.once("exit", gone);
    child.once("error", gone);
    child.unref();
  } finally {
    closeSync(fd);
  }
  const childPid = pid;
  return {
    pid: childPid,
    exited: () => exited,
    kill: () => {
      // Only our own, not-yet-ready child (the caller checks `!exited()`): a
      // SIGTERM, which the daemon stops on cleanly (`main.ts`'s shutdown).
      if (childPid !== undefined) {
        try {
          process.kill(childPid, "SIGTERM");
        } catch {
          // Already gone: nothing to stop.
        }
      }
    },
  };
}

/** The pid a lock file names, if any. Exported: `daemon stop` proves identity with it. */
export function lockHolderOf(dir: string): number | undefined {
  try {
    const pid = Number(readFileSync(join(dir, ".lock"), "utf8").trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** The daemon log's last lines, one safe line each (`run-state.ts`'s `logTail` pattern). */
function logTailOf(path: string): string[] {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .slice(-LOG_TAIL_LINES)
      .map((line) => untrustedText(line));
  } catch {
    return [];
  }
}

/** How the hop's single status row reports a start that is still working. */
export function startProgressLine(elapsedMs: number, lastLogLine?: string): string {
  // §7: a log line is a daemon's words — one line, no control characters, short.
  const detail = untrustedText(lastLogLine ?? "");
  const short =
    detail.length > PROGRESS_LINE_MAX ? `${detail.slice(0, PROGRESS_LINE_MAX - 1)}…` : detail;
  return `moving to the daemon — starting it (${Math.round(elapsedMs / 1000)} s${short === "" ? "" : ` · ${short}`})`;
}

/** The daemon log's size, `0` when it does not exist yet (FM 9). */
function logSizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** The daemon log's own last words: `HH:MM:SS notice text=…` carries them after `text=`. */
function lastLogLineOf(path: string): string | undefined {
  const tail = logTailOf(path);
  const line = tail[tail.length - 1];
  if (line === undefined) {
    return undefined;
  }
  const marker = "text=";
  const at = line.indexOf(marker);
  return at === -1 ? line : line.slice(at + marker.length);
}

/** What the started daemon gets as `--model`. `?? {}`: a partial test config. */
function daemonModel(
  config: TentacleConfig,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (Object.keys(config.providers ?? {}).length === 0) {
    return config.model;
  }
  // `TENTACLE_MODEL=<alias>` with a limit variable: the label is the server id
  // (the run is not quite the alias). `--model <id>` would go to the main
  // provider, and `--model <alias>` clears the limit variables, so the daemon
  // gets no flag and reads the same environment (review round 2, D4).
  const fromEnv = env.TENTACLE_MODEL;
  // A provider name chose the model (S3-A): the daemon gets the NAME, never the
  // id the server answered (it would look that id up on its own main provider).
  // Always passed, even with `TENTACLE_MODEL` exported: `--model` beats it on
  // the daemon as on this run (review 1.1). An id typed over a provider never
  // sets `namedProvider` (review 1.2).
  // Only when `--model` chose it: otherwise the daemon reads the same file,
  // profile and environment (key, limits) and lands on the same provider
  // (review round 2, 1).
  if (config.namedProvider !== undefined) {
    return config.namedByFlag === true ? config.namedProvider : undefined;
  }
  if (config.mainProvider !== undefined) {
    return config.mainProvider;
  }
  if (
    config.mainEntry === undefined &&
    fromEnv !== undefined &&
    fromEnv !== "" &&
    Object.hasOwn(config.models ?? {}, fromEnv) &&
    config.models[fromEnv]?.model === config.model
  ) {
    return undefined;
  }
  return modelLabel(config);
}

/**
 * The daemon this hop starts, or one honest refusal. TOTAL: every failure is a
 * `failed` notice (never a throw), because it is called from a build that must
 * leave the session where it was.
 */
export async function ensureDaemon(
  input: {
    readonly config: TentacleConfig;
    /**
     * Whether the daemon we START dials the relay (docs/feat/tui-detach.md D2):
     * `/detach` starts a LOCAL-ONLY one (`--no-relay`), `/remote-control` keeps
     * the default. A daemon already running is never touched — its own choice
     * stands (the owner's Decision 3), which is why this is the start's argv
     * only.
     */
    readonly relay?: boolean;
    /** The hop's single status row (§7: never the terminal): a start's progress. */
    readonly status?: (line: string) => void;
  },
  deps: EnsureDaemonDeps = {},
): Promise<EnsureDaemonResult> {
  const { config } = input;
  const env = deps.env ?? process.env;
  const alive = deps.alive ?? processAlive;
  const now = deps.now ?? Date.now;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const dir = daemonStoreDir(config);
  const logPath = join(dir, "daemon.log");
  const records =
    deps.records ??
    (() =>
      readDaemonRecords(config.configDir, {
        alive,
        freshWithinMs: DEFAULT_STALE_AFTER_MS,
      }));
  const heldBy = deps.lockHolder ?? lockHolderOf;
  const failed = (notice: string): EnsureDaemonResult => ({ kind: "failed", notice });
  const withTail = (header: string): string => {
    const tail = logTailOf(logPath);
    return tail.length === 0 ? header : [header, ...tail.map((line) => `  ${line}`)].join("\n");
  };
  const pickNow = async (): Promise<DaemonPick> =>
    pickDaemon({ records: await records(), cwd: config.cwd, alive });

  let child: DaemonChild;
  try {
    const command = (deps.command ?? selfCommand)();
    child = (deps.spawn ?? spawnDaemonProcess)({
      // No secret in argv (AGENTS §7): the profile/model are not secrets, and
      // the token, if any, is inherited through env (§7), never argv.
      argv: [
        ...command,
        "daemon",
        "--host",
        "127.0.0.1",
        "--port",
        "0",
        ...(config.profile !== undefined ? ["--profile", config.profile] : []),
        // A new-shape file: the alias, since a bare server id would be sent to the
        // main provider, which may be another server (docs/feat/model-providers.md
        // D4). An old one: the id, because `daemon --model <entry>` is refused.
        // An unknown model (empty id) of a new-shape file still names its provider.
        ...(daemonModel(config, env) !== undefined &&
        (config.model !== "" || (config.namedProvider ?? config.mainProvider) !== undefined)
          ? ["--model", daemonModel(config, env) ?? ""]
          : []),
        // D2: a detach's daemon is for THIS laptop's background work, not for a
        // phone: `--no-relay` wins over the config (`serve-relay.ts`).
        ...(input.relay === false ? ["--no-relay"] : []),
      ],
      cwd: config.cwd,
      // The record must land where THIS laptop reads it.
      env: { ...env, TENTACLE_CONFIG_DIR: config.configDir },
      logPath,
    });
  } catch (error) {
    return failed(
      `not moved: the daemon could not be started (${untrustedText(errorText(error, "no reason"))})`,
    );
  }

  // OD4 reversed (docs/fix/remote-control-start.md): progress is what buys more
  // time, so the baseline is read BEFORE the spawn (the log is append-only
  // across starts, OD5) and the window restarts at every growth.
  const noProgressMs = deps.noProgressMs ?? AUTO_START_NO_PROGRESS_MS;
  const pollMs = deps.pollMs ?? AUTO_START_POLL_MS;
  const sizeOf = deps.logSize ?? logSizeOf;
  const sizeNow = (): number => {
    try {
      return sizeOf(logPath);
    } catch {
      return 0; // FM 9: an unreadable log is no progress; the window decides.
    }
  };
  const startedAt = now();
  let lastProgressAt = startedAt;
  let lastSize = sizeNow();
  let lastLine: string | undefined;
  let lastStatusAt = startedAt;
  for (;;) {
    let pick: DaemonPick;
    try {
      pick = await pickNow();
    } catch (error) {
      return failed(
        `not moved: the daemon records could not be read (${untrustedText(errorText(error, "unreadable"))})`,
      );
    }
    if (pick.kind === "found") {
      // OD3: ANY pid — the lock's winner serves every laptop that raced.
      return { kind: "started", pick, pid: pick.record.pid, logPath };
    }
    if (pick.kind === "refused") {
      // A hand-started daemon (off loopback / TLS) owns the store: ours lost the
      // lock and exits on its own, so stopping it is not our call (FM 6).
      return failed(`not moved: ${pick.text}`);
    }
    if (child.exited()) {
      const holder = heldBy(dir);
      const anotherStarting = holder !== undefined && holder !== child.pid && alive(holder);
      if (!anotherStarting) {
        // FM 2: it died on its own (bad config, a bound port, a relay refusal) —
        // say so at once; the log's tail is the reason.
        return failed(withTail(`not moved: the daemon did not start (log: ${logPath})`));
      }
      // FM 3: another laptop's daemon is starting. Wait for ITS record.
    }
    const polledAt = now();
    const size = sizeNow();
    if (size > lastSize) {
      // Progress: the daemon is still working (a phase line, a peer's log).
      lastSize = size;
      lastProgressAt = polledAt;
      lastLine = lastLogLineOf(logPath);
      lastStatusAt = polledAt;
      input.status?.(startProgressLine(polledAt - startedAt, lastLine));
    } else if (polledAt - lastStatusAt >= 1000) {
      // Silent for a second (a slow phase that logged nothing yet): keep the
      // elapsed time moving on the ONE status row.
      lastStatusAt = polledAt;
      input.status?.(startProgressLine(polledAt - startedAt, lastLine));
    }
    if (polledAt - lastProgressAt >= noProgressMs) {
      break;
    }
    await sleep(pollMs);
  }
  if (!child.exited()) {
    // FM 5: our own unreaped child — a pid that cannot have been reused.
    child.kill();
    return failed(
      withTail(
        `not moved: the daemon did not become ready — no progress for ${Math.round(noProgressMs / 1000)} s — stopped it (log: ${logPath})`,
      ),
    );
  }
  // An exited child whose place another daemon took, and neither produced a
  // record within the deadline: the same honest line, without a false "stopped it".
  return failed(withTail(`not moved: the daemon did not start (log: ${logPath})`));
}
