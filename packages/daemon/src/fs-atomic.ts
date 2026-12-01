/**
 * The effect half of the atomic-replace policy (docs/feat/windows-persistence-fs.md,
 * W7): `rename` the temp over the final file, re-attempting on win32 while the
 * target is held open by someone else's handle.
 *
 * The policy itself (which codes, which schedule, the budget) is pure and lives
 * in `@tentacle/core` (`platform/fs-atomic.ts`); this is the fs call and the
 * timer. Every §7 persistence replace goes through here: the session log's
 * rewrite, its state sidecar, an aside, a blob and an artifact manifest. POSIX
 * is one `rename` call with no sleep — byte-for-byte the previous behaviour.
 *
 * A failed rename changes nothing on win32 (the target keeps its bytes, the temp
 * stays), so a retry is a clean re-attempt; on exhaustion the LAST error is
 * rethrown unchanged, so `describeFsError`/`StateWriteError` messages stay the
 * same and the caller's catch still removes the temp.
 */
import { rename as fsRename } from "node:fs/promises";
import { RENAME_RETRY_BUDGET_MS, renameBackoffMs, renameRetryable } from "@tentacle/core";

/**
 * The one retry budget a LOCK HOLD's renames share (docs/feat/windows-persistence-fs.md
 * F8): one hold can replace several files (a fork's log and its sidecar, an aside
 * and the rewrite it precedes, a log and the sidecar that names it), so a held
 * target must cost the budget in TOTAL — otherwise a hold of N renames stalls a
 * second writer of the same uid for N × budget, past its `lockWaitMs` (2 s).
 * Take one with `renameHold()` when the lock is taken, pass it to every
 * `renameReplacing` the hold makes.
 */
export interface RenameHold {
  /** The `now()` value past which no further attempt is started. */
  readonly deadline: number;
}

/** Start a hold's shared budget (default: the real clock, `RENAME_RETRY_BUDGET_MS`). */
export function renameHold(
  now: () => number = Date.now,
  budgetMs: number = RENAME_RETRY_BUDGET_MS,
): RenameHold {
  return { deadline: now() + budgetMs };
}

/** The seams: defaults are the real platform, `fs.rename`, a timer and the clock. */
export interface RenameDeps {
  readonly platform: string;
  readonly rename: (from: string, to: string) => Promise<void>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** The lock hold's shared budget; absent = this one rename gets its own. */
  readonly hold?: RenameHold;
}

const DEFAULTS: RenameDeps = {
  platform: process.platform,
  rename: async (from, to) => {
    await fsRename(from, to);
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

/**
 * Replace `to` with `from` atomically, retrying a win32 sharing violation
 * within `RENAME_RETRY_BUDGET_MS`. The last error is rethrown as it came.
 */
export async function renameReplacing(
  from: string,
  to: string,
  deps: Partial<RenameDeps> = {},
): Promise<void> {
  const platform = deps.platform ?? DEFAULTS.platform;
  const rename = deps.rename ?? DEFAULTS.rename;
  const sleep = deps.sleep ?? DEFAULTS.sleep;
  const now = deps.now ?? DEFAULTS.now;
  // One hold = one budget: its later renames inherit an earlier one's spending.
  const stop = deps.hold?.deadline ?? now() + RENAME_RETRY_BUDGET_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code !== "string" || !renameRetryable(code, platform)) {
        throw error;
      }
      const delay = renameBackoffMs(attempt);
      // No sleep past the budget: a held target costs at most the budget, then
      // the same loud error (the caller keeps the old file and retries later).
      if (now() + delay > stop) {
        throw error;
      }
      await sleep(delay);
    }
  }
}
