/**
 * A per-simulator lock for LOCAL e2e runs (docs/fix/e2e-local-sim-lock.md).
 * Two drivers on one simulator (install, simctl, Maestro) corrupt each other,
 * so a run takes `<home>/.tentacle-e2e/local/<udid>.lock/` (mkdir = atomic)
 * for every udid it drives. Fail fast: a busy simulator is a message, not a
 * wait. A holder that died on this host (same hostname, pid gone) is taken over.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname as osHostname } from "node:os";
import { join } from "node:path";
import { lockOwner } from "./remote-plan.ts";

export type SimLockResult = { ok: true; release(): void } | { ok: false; message: string };

export interface SimLockOptions {
  /** Home directory (the test env guard points HOME at a temp dir). */
  readonly home: string;
  readonly pid?: number;
  readonly hostname?: string;
  readonly runId?: number;
  readonly now?: () => Date;
  readonly isAlive?: (pid: number) => boolean;
}

/** Android has no simulator; a shard child's parent holds its udid; no udid, no lock. */
export function shouldLock(run: {
  android: boolean;
  shardOf: string | undefined;
  udids: readonly string[];
}): boolean {
  return !run.android && run.shardOf === undefined && run.udids.length > 0;
}

export function lockPath(home: string, udid: string): string {
  return join(home, ".tentacle-e2e", "local", `${udid}.lock`);
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, we just may not signal it.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function readOwner(dir: string): string | undefined {
  try {
    return readFileSync(join(dir, "owner"), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

function field(owner: string, key: string): string | undefined {
  return owner.match(new RegExp(`(?:^| )${key}=(\\S+)`))?.[1];
}

export function acquireSimLocks(udids: readonly string[], opts: SimLockOptions): SimLockResult {
  const pid = opts.pid ?? process.pid;
  const host = opts.hostname ?? osHostname();
  const isAlive = opts.isAlive ?? processAlive;
  const ownerLine = lockOwner({
    hostname: host,
    pid,
    runId: opts.runId ?? Date.now(),
    at: (opts.now ?? (() => new Date()))(),
  });
  const taken: string[] = [];

  const release = (): void => {
    for (const dir of taken.splice(0)) {
      // Only our own: a takeover by someone else must survive our late release.
      const owner = readOwner(dir);
      if (
        owner !== undefined &&
        field(owner, "pid") === String(pid) &&
        field(owner, "host") === host
      ) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  };
  const busy = (udid: string, dir: string, holder: string): SimLockResult => {
    release();
    return {
      ok: false,
      message: `e2e:mobile: simulator ${udid} is in use by ${holder}\n  if no gate is running, remove it: rm -rf ${dir}`,
    };
  };

  for (const udid of [...new Set(udids)].sort()) {
    const dir = lockPath(opts.home, udid);
    for (let attempt = 0; ; attempt++) {
      try {
        mkdirSync(join(opts.home, ".tentacle-e2e", "local"), { recursive: true });
        mkdirSync(dir);
        writeFileSync(join(dir, "owner"), `${ownerLine}\n`);
        taken.push(dir);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          release();
          return {
            ok: false,
            message: `e2e:mobile: cannot lock simulator ${udid} (${dir}): ${error instanceof Error ? error.message : String(error)}`,
          };
        }
        const holder = readOwner(dir);
        if (holder === undefined) return busy(udid, dir, "unknown");
        const holderPid = Number(field(holder, "pid"));
        const stale =
          field(holder, "host") === host && Number.isInteger(holderPid) && !isAlive(holderPid);
        if (!stale || attempt > 0) return busy(udid, dir, holder);
        rmSync(dir, { recursive: true, force: true });
        console.error(`e2e:mobile: stale lock from pid ${holderPid} taken over (${udid})`);
      }
    }
  }
  return { ok: true, release };
}
