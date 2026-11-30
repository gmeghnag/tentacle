/**
 * A child that is only "some process": alive for a while, or already gone.
 *
 * Tests used `sleep N` / `true` for that, which native Windows does not have
 * (`Executable not found in $PATH: "sleep"`). These argv use the runtime
 * running the test — absolute, so `PATH` plays no part — and `-e`, so no
 * fixture file is needed. The child keeps the meaning of the POSIX tool: a live
 * pid (`sleeperArgv`) or a dead one (`exitingArgv`).
 *
 * Not for a test whose POINT is the POSIX tool (a shell script, `mkfifo`, …):
 * those stay behind `posixOnly("bin")` in `posix-only.ts`.
 */
import { type ChildProcess, spawn } from "node:child_process";

/** argv of a child that stays alive for `seconds`, then exits 0. */
export function sleeperArgv(seconds: number): string[] {
  return [process.execPath, "-e", `setTimeout(() => {}, ${Math.round(seconds * 1000)})`];
}

/** argv of a child that exits 0 immediately. */
export function exitingArgv(): string[] {
  return [process.execPath, "-e", ""];
}

/** `spawn` of a live child for `seconds`, stdio ignored — the `sleep N` shape. */
export function spawnSleeper(seconds: number): ChildProcess {
  const argv = sleeperArgv(seconds);
  return spawn(argv[0] ?? process.execPath, argv.slice(1), { stdio: "ignore" });
}
