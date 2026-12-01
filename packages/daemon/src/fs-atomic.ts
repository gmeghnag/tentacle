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

/** The seams: defaults are the real platform, `fs.rename`, a timer and the clock. */
export interface RenameDeps {
  readonly platform: string;
  readonly rename: (from: string, to: string) => Promise<void>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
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
  const start = now();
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
      if (now() - start + delay > RENAME_RETRY_BUDGET_MS) {
        throw error;
      }
      await sleep(delay);
    }
  }
}
