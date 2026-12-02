/**
 * The markers a test may use when the FAILURE is the operating system, not
 * tentacle (docs/feat/windows-platform-core.md D7). Native Windows is not a
 * supported platform yet, so a test that needs a POSIX binary as its own
 * fixture, that asserts POSIX permission bits, or that pins behaviour only a
 * POSIX kernel provides, is SKIPPED there instead of failing — otherwise the
 * real Windows red (the slices W3–W8 own) is buried in fixture noise.
 *
 * Deliberately narrow: a marker is only for a test that FAILED in the Windows
 * baseline with exactly that cause, and never for a test whose failure comes
 * from the SOURCE spawning `/bin/sh` (that is W3's red, and must stay visible).
 * `scripts/test/posix-only.test.ts` pins the count of each reason and refuses
 * any other win32 skip, so the count cannot grow quietly.
 *
 * `skipIf(false)` on POSIX: the macOS/Linux gate keeps its 3 opt-in skips.
 */
import { expect, test } from "bun:test";
import { statSync } from "node:fs";

/**
 * Why a test cannot run on native Windows.
 * - `bin`: the TEST spawns a POSIX tool as its fixture (`sleep`, `sh`, …), or
 *   runs a script that is POSIX by design and stays so (pod-side scripts,
 *   `scripts/install.sh`, whose Windows twin is W11).
 * - `mode`: it asserts a permission value, or relies on `chmod` to deny access
 *   (NTFS has no POSIX bits — W6 brings an ACL check and takes this count down).
 * - `os`: the behaviour pinned is the kernel's or the OS's, not tentacle's —
 *   kernel socket buffering pushing back on a large write, or a feature that
 *   exists only behind a `darwin` check. Windows is not merely untested here;
 *   it has no such behaviour to test.
 */
export type PosixOnlyReason = "bin" | "mode" | "os";

const onWindows = (): boolean => process.platform === "win32";

/** A whole test that cannot run on native Windows, for `reason`. */
export function posixOnly(reason: PosixOnlyReason) {
  if (reason !== "bin" && reason !== "mode" && reason !== "os") {
    // A further reason must be a compile error, never a silent new kind.
    throw new Error(`unknown posixOnly reason: ${String(reason)}`);
  }
  return test.skipIf(onWindows());
}

/**
 * The `(actual & 0o777) === expected` assertion on POSIX, and no assertion at
 * all on win32 — for a test where the mode is ONE of several properties and the
 * rest of it still has to run. `actual` may be a thunk: win32 cannot even `stat`
 * a socket file (EACCES), so the read itself has to stay on the POSIX side.
 */
export function expectPosixMode(actual: number | (() => number), expected: number): void {
  if (onWindows()) {
    return;
  }
  const mode = typeof actual === "function" ? actual() : actual;
  expect(mode & 0o777).toBe(expected);
}
