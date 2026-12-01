/**
 * `tentacle daemon stop [--path <dir>]` (docs/feat/tentacle-ps.md Design 6, OD7):
 * stop THIS project's daemon cleanly — one SIGTERM, which `serve` answers by
 * stopping its server, letting its session writes land and releasing the store
 * lock. NEVER a second signal: the second exits at once and skips those writes
 * (`main.ts`'s shutdown).
 *
 * Safety before any signal: the pid must be PROVEN to be the daemon — a fresh
 * record of this project (heartbeat) AND the pid the store `.lock` names.
 * Otherwise a stranger that inherited a pid is never signalled. A running turn
 * is confirmed first, because it is cut and only closed at the next start.
 *
 * The deciding is `stopPlan` (pure); this file is the IO around it.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import {
  DAEMONS_DIR,
  type DaemonRecord,
  processAlive,
  readDaemonRecordsReport,
} from "@tentacle/daemon";
import { DEFAULT_STALE_AFTER_MS } from "./discovery.ts";
import { projectRecordOf } from "./pair.ts";
import { listDaemonSessions } from "./ps-cmd.ts";
import type { DaemonFact } from "./ps-view.ts";
import { lockHolderOf } from "./serve-start.ts";
import { daemonStoreDir } from "./serve.ts";
import { untrustedText } from "./untrusted-text.ts";
import { isYes } from "./workspace-mount.ts";

/** How long a clean stop may take before we report and give up (never re-signal). */
export const DAEMON_STOP_WAIT_MS = 15_000;
const POLL_MS = 100;

/** One live daemon's record, with the heartbeat signal beside it. */
export interface StopCandidate {
  readonly record: DaemonRecord;
  /** The record's mtime is within the freshness window: the daemon is really there. */
  readonly fresh: boolean;
}

export type StopPlan =
  /** Nothing to stop: no live daemon of this folder. */
  | { readonly kind: "none"; readonly where: string }
  /** A daemon is there, but not proven: no signal is sent. */
  | { readonly kind: "refused"; readonly text: string }
  | { readonly kind: "stop"; readonly record: DaemonRecord };

/**
 * Which daemon (if any) `daemon stop` may signal. Pure: every fact is given.
 * `refused` is not a failure of the command — it is the safety property: an
 * unproven pid (stale record, or a store lock held by another pid) is never
 * signalled, so a reused pid costs a refusal, never the wrong process.
 */
export function stopPlan(input: {
  readonly candidates: readonly StopCandidate[];
  readonly cwd: string;
  readonly lockHolder: number | undefined;
  readonly alive: (pid: number) => boolean;
}): StopPlan {
  const live = input.candidates.filter((candidate) => input.alive(candidate.record.pid));
  // The SAME pick a hop makes (`projectRecordOf`: same `projectKey`, newest first).
  const picked = projectRecordOf(
    live.map((candidate) => candidate.record),
    input.cwd,
  );
  if (picked === undefined) {
    return { kind: "none", where: input.cwd };
  }
  let fresh = false;
  for (const candidate of live) {
    if (candidate.record.pid === picked.pid) {
      fresh = candidate.fresh;
    }
  }
  if (!fresh) {
    return {
      kind: "refused",
      text: `won't signal pid ${picked.pid}: its record is stale (no heartbeat) — not proven to be the daemon`,
    };
  }
  if (input.lockHolder !== picked.pid) {
    const held =
      input.lockHolder === undefined
        ? "nobody holds its store lock"
        : `the store lock is held by pid ${input.lockHolder}`;
    return {
      kind: "refused",
      text: `won't signal pid ${picked.pid}: not proven to be the daemon (${held})`,
    };
  }
  return { kind: "stop", record: picked };
}

/** The record's heartbeat: its file's mtime within `withinMs`. */
function isFresh(configDir: string, record: DaemonRecord, now: number, withinMs: number): boolean {
  try {
    const { mtimeMs } = statSync(join(configDir, DAEMONS_DIR, `${record.pid}.json`));
    return now - mtimeMs <= withinMs;
  } catch {
    return false;
  }
}

export interface DaemonStopDeps {
  readonly configDir: string;
  /** The folder `--path` named, or the cwd: the project whose daemon is stopped. */
  readonly cwd: string;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly dim: (text: string) => string;
  readonly now?: () => number;
  readonly alive?: (pid: number) => boolean;
  /** Default `process.kill`; injected in tests (exactly one call, never two). */
  readonly kill?: (pid: number, signal: NodeJS.Signals) => void;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Present = interactive: the running-turn confirmation. Absent = no terminal. */
  readonly ask?: (prompt: string) => Promise<string>;
  readonly platform?: string;
  readonly timeoutMs?: number;
  /** Default `lockHolderOf(daemonStoreDir(...))`. */
  readonly lockHolder?: () => number | undefined;
  /** Default: this configDir's live records, each with its heartbeat. */
  readonly candidates?: () => readonly StopCandidate[];
  /** Default `listDaemonSessions`: the bounded `session/list` ask (one bound). */
  readonly list?: (record: DaemonRecord) => Promise<DaemonFact>;
}

function recordPath(configDir: string, pid: number): string {
  return join(configDir, DAEMONS_DIR, `${pid}.json`);
}

/**
 * Stop this folder's daemon. Exit 0: a daemon was stopped (or none ran — nothing
 * to do); exit 1: refused (unproven pid, a running turn nobody confirmed,
 * Windows) or still stopping past the wait.
 */
export async function daemonStopCommand(
  options: { readonly yes?: boolean },
  deps: DaemonStopDeps,
): Promise<number> {
  const platform = deps.platform ?? process.platform;
  if (platform === "win32") {
    // SIGTERM is not wired there: a kill would skip the session writes (§7).
    deps.err("[daemon stop] not available on Windows yet\n");
    return 1;
  }
  const now = deps.now ?? Date.now;
  const alive = deps.alive ?? processAlive;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const candidates =
    deps.candidates ??
    (() => {
      const stamp = now();
      return [...readDaemonRecordsReport(deps.configDir, { alive }).records].map((record) => ({
        record,
        fresh: isFresh(deps.configDir, record, stamp, DEFAULT_STALE_AFTER_MS),
      }));
    });
  const plan = stopPlan({
    candidates: candidates(),
    cwd: deps.cwd,
    lockHolder: (deps.lockHolder ?? (() => lockHolderOf(daemonStoreDir(deps))))(),
    alive,
  });
  if (plan.kind === "none") {
    deps.err(`[daemon stop] no tentacle daemon runs for ${untrustedText(deps.cwd)}\n`);
    return 0;
  }
  if (plan.kind === "refused") {
    deps.err(`[daemon stop] ${untrustedText(plan.text)}\n`);
    return 1;
  }
  const { record } = plan;
  // A running turn is CUT by a stop and only closed at the next start: confirm it.
  const fact = await (deps.list ?? ((r: DaemonRecord) => listDaemonSessions(r, deps)))(record);
  const running =
    fact.kind === "listed" ? fact.entries.filter((entry) => entry.running && !entry.archived) : [];
  if (running.length > 0) {
    const first = running[0];
    if (first === undefined) {
      // Unreachable: `running.length > 0`.
    } else if (options.yes !== true) {
      if (deps.ask === undefined) {
        deps.err(
          `[daemon stop] refused: a turn is running on session ${untrustedText(first.sessionId)} — pass --yes to cut it (it is closed at the next start)\n`,
        );
        return 1;
      }
      const answer = await deps.ask(
        "stop it anyway? the running turn is cut and closed at the next start [y/N] ",
      );
      if (!isYes(answer)) {
        deps.err("[daemon stop] refused: nothing was signalled\n");
        return 1;
      }
    }
  }
  const kill = deps.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));
  try {
    kill(record.pid, "SIGTERM");
  } catch (error) {
    // ESRCH: it went between the record read and the signal — that is a stop.
    if ((error as { code?: unknown }).code !== "ESRCH") {
      deps.err(
        `[daemon stop] could not signal pid ${record.pid}: ${untrustedText((error as Error).message)}\n`,
      );
      return 1;
    }
  }
  // ONE signal: the daemon stops cleanly, then the pid disappears.
  const deadline = now() + (deps.timeoutMs ?? DAEMON_STOP_WAIT_MS);
  while (alive(record.pid) && now() < deadline) {
    await sleep(POLL_MS);
  }
  if (alive(record.pid)) {
    deps.err(
      `[daemon stop] still stopping (pid ${record.pid}): its session writes may be landing — check: tentacle ps\n`,
    );
    return 1;
  }
  deps.out(
    `stopped daemon pid ${record.pid} — its sessions are kept and reload at the next start\n`,
  );
  return 0;
}
