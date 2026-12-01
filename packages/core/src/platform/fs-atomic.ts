/**
 * The atomic-replace policy every §7 persistence write uses (temp + fsync +
 * rename), as pure functions (docs/feat/windows-persistence-fs.md, W7).
 *
 * On POSIX a `rename` over a file another process has open just works. On win32
 * it fails with `EPERM` while ANY handle on the target is open (a laptop
 * `list`/`load`, a daemon read, an antivirus or indexer scan), so the save
 * fails and the session is not persisted. A failed rename changes NOTHING (the
 * target keeps its bytes, the temp is still there) and the SAME rename succeeds
 * once the handle closes — so a bounded retry is a clean re-attempt.
 *
 * Node-free and `platform` as a PARAMETER (never a read of `process`), the same
 * contract as `paths.ts`, so `@tentacle/core` stays importable by the mobile app
 * and every row is testable on any host. POSIX is a single `rename` call with no
 * sleep: byte-for-byte today's behaviour.
 */

/** The one platform with sharing violations on rename. */
const WIN = "win32";

/**
 * Rename errors worth re-attempting on win32: libuv maps a sharing violation to
 * `EBUSY`, a read-only or ACL refusal to `EPERM`/`EACCES`. `ENOENT`/`EXDEV` are
 * real and never retried.
 */
const RETRYABLE = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * How long a replace keeps re-attempting on win32. 40× the worst case observed
 * natively (24 ms under a tight read loop in another process) and below the
 * session lock's 2 s wait, so a second writer is not timed out by our retry.
 */
export const RENAME_RETRY_BUDGET_MS = 1000;

/** The largest single sleep (a stuck holder costs ~10 sleeps, not 1 000). */
const BACKOFF_CAP_MS = 100;

/**
 * Is a failed `rename` with `code` worth another attempt on `platform`?
 * win32 only: a retryable `EPERM` on POSIX is a real permission error.
 */
export function renameRetryable(code: string, platform: string): boolean {
  return platform === WIN && RETRYABLE.has(code);
}

/**
 * The sleep before the `attempt`th re-attempt (1-based): 1, 2, 4, 8, 16, 32, 64,
 * then 100 ms each. Monotone, never above the cap.
 */
export function renameBackoffMs(attempt: number): number {
  if (!Number.isFinite(attempt) || attempt < 1) {
    return 1;
  }
  return Math.min(2 ** (Math.floor(attempt) - 1), BACKOFF_CAP_MS);
}
