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
import { EXIT } from "./exit-code.ts";
import { projectRecordOf } from "./pair.ts";
import { listDaemonSessions } from "./ps-cmd.ts";
import { type DaemonFact, faultState } from "./ps-view.ts";
import { type Voice, createVoice } from "./say.ts";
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

/**
 * What a stop would CUT, from the one bounded `session/list` ask: a running,
 * unarchived turn, or — a fault — a turn state nobody could read. An unknown
 * state is NOT "no turn running": a fault (`not_responding`, `needs_token` on a
 * loopback `--token` daemon, `too_old`) is exactly when a live turn would be cut
 * with nobody asked, so it is confirmed like a running one, and `--yes` is the
 * way to cut it knowingly.
 */
export type TurnAtRisk =
  | { readonly kind: "none" }
  | { readonly kind: "running"; readonly sessionId: string }
  /** The list failed: the turn state is unknown, and `why` says why (one line). */
  | { readonly kind: "unknown"; readonly why: string };

export function turnAtRisk(fact: DaemonFact): TurnAtRisk {
  if (fact.kind !== "listed") {
    return { kind: "unknown", why: faultState(fact.fault) };
  }
  const first = fact.entries.find((entry) => entry.running && !entry.archived);
  return first === undefined ? { kind: "none" } : { kind: "running", sessionId: first.sessionId };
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
  /** The voice of the `err` lines (docs/feat/cli-voice.md). Default: no colour. */
  readonly voice?: Voice;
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
  const say = deps.voice ?? createVoice({ colour: false });
  const refuse = (why: string, exit: 1 | 2 | 130 = 1, next?: string): number => {
    deps.err(
      say.error(exit === EXIT.interrupted ? "confirm.declined" : "daemon.stop_failed", {
        what: "Couldn't stop the daemon",
        why,
        ...(next === undefined ? {} : { next }),
        exit,
      }),
    );
    return exit;
  };
  if (platform === "win32") {
    // SIGTERM is not wired there: a kill would skip the session writes (§7).
    return refuse("not available on Windows yet");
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
    deps.err(say.info("daemon.none", `No tentacle daemon runs for ${untrustedText(deps.cwd)}`));
    return 0;
  }
  if (plan.kind === "refused") {
    return refuse(untrustedText(plan.text));
  }
  const { record } = plan;
  // A running turn is CUT by a stop and only closed at the next start: confirm it.
  // An unreadable turn state is confirmed the same way (never assumed empty).
  const list = deps.list ?? ((r: DaemonRecord) => listDaemonSessions(r, deps));
  const risk = turnAtRisk(await list(record));
  if (risk.kind !== "none" && options.yes !== true) {
    const why =
      risk.kind === "running"
        ? `a turn is running on session ${untrustedText(risk.sessionId)}`
        : `cannot tell whether a turn is running (${risk.why})`;
    if (deps.ask === undefined) {
      return refuse(
        `${why} — a cut turn is closed at the next start`,
        EXIT.usage,
        "tentacle daemon stop --yes",
      );
    }
    const answer = await deps.ask(
      "stop it anyway? the running turn is cut and closed at the next start [y/N] ",
    );
    if (!isYes(answer)) {
      return refuse("you declined: nothing was signalled", EXIT.interrupted);
    }
  }
  const kill = deps.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));
  try {
    kill(record.pid, "SIGTERM");
  } catch (error) {
    // ESRCH: it went between the record read and the signal — that is a stop.
    if ((error as { code?: unknown }).code !== "ESRCH") {
      return refuse(
        `could not signal pid ${record.pid}: ${untrustedText((error as Error).message)}`,
      );
    }
  }
  // ONE signal: the daemon stops cleanly, then the pid disappears.
  const deadline = now() + (deps.timeoutMs ?? DAEMON_STOP_WAIT_MS);
  while (alive(record.pid) && now() < deadline) {
    await sleep(POLL_MS);
  }
  if (alive(record.pid)) {
    deps.err(
      say.error("daemon.stop_failed", {
        what: `The daemon is still stopping (pid ${record.pid})`,
        why: "its session writes may be landing",
        next: "tentacle ps",
        exit: 1,
      }),
    );
    return 1;
  }
  deps.out(
    `stopped daemon pid ${record.pid} — its sessions are kept and reload at the next start\n`,
  );
  return 0;
}
