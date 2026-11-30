/**
 * The platform's signal vocabulary, as a pure table (docs/feat/windows-signals.md
 * D1, slice W4): which signals end a tentacle process, and with which exit code.
 *
 * Two things differ on a native Windows host (`process.platform === "win32"`) and
 * both were assumed away:
 *
 *   - **SIGTERM cannot be raised there.** It can be listened to, but no console
 *     event and no other process ever delivers it, so a listener on it is dead
 *     code — and a TUI that relied on it never restored the terminal on a
 *     console close.
 *   - **Console close raises SIGHUP, and Ctrl+Break raises SIGBREAK** (Ctrl+C is
 *     SIGINT outside raw mode; inside the TUI it is the byte `0x03`, never a
 *     signal). Unhandled, a delivered signal ends the process WITHOUT running
 *     `exit` handlers — so every exit net (the `--rm` delete-on-exit child, the
 *     terminal restore) is skipped and the workload leaks. A listener that calls
 *     `process.exit` is what makes those nets run.
 *
 * Node-free and read-only: `platform` is a PARAMETER (never a read of
 * `process`), so this stays testable on any host and the win32 row is the only
 * new one. POSIX (`linux`, `darwin`, and WSL, which is `linux`) keeps
 * INT/TERM/HUP byte-for-byte as before.
 */

/** A signal that ends the process and must reach `process.exit` (so `exit` nets run). */
export type StopSignal = "SIGINT" | "SIGTERM" | "SIGHUP" | "SIGBREAK";

/**
 * The conventional `128 + signum` exit code per signal — what a shell reports for
 * a process killed by it. SIGBREAK is Windows' 21, so 149 (POSIX has no SIGBREAK).
 */
export const SIGNAL_EXIT_CODE: Record<StopSignal, number> = {
  SIGHUP: 129,
  SIGINT: 130,
  SIGTERM: 143,
  SIGBREAK: 149,
};

/** Is this a native Windows host? (WSL reports `linux`, so it takes the POSIX row.) */
const isWin = (platform: string): boolean => platform === "win32";

/**
 * The signals that end the process on `platform`. POSIX: INT/TERM/HUP. win32:
 * INT/HUP/BREAK — SIGTERM is left out (never raised: a listener would be dead
 * code) and SIGBREAK is never listened to on POSIX (no such signal).
 */
export function stopSignals(platform: string): readonly StopSignal[] {
  return isWin(platform) ? ["SIGINT", "SIGHUP", "SIGBREAK"] : ["SIGINT", "SIGTERM", "SIGHUP"];
}

/**
 * win32 console close: the OS's cap on the SIGHUP handler. Closing the window (or
 * a logoff) gives the process a few seconds to run its handler and then kills it
 * — a documented budget, not a timer we arm. A graceful stop that outlives it is
 * the same as a second signal (the stale-record sweep covers the rest).
 */
export const CONSOLE_CLOSE_BUDGET_MS = 5_000;
