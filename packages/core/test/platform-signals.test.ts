/**
 * The signal table (docs/feat/windows-signals.md D1, T1): one truth for the TUI
 * and `serve`, so the answer to "which signal ends this process on this host"
 * cannot be a per-package copy.
 *
 * A new module cannot be red on the property, so every assertion here was shown
 * failing by mutation instead (Execution: swap a row of `stopSignals`, of
 * `SIGNAL_EXIT_CODE`, see each test fail).
 */
import { describe, expect, test } from "bun:test";
import { CONSOLE_CLOSE_BUDGET_MS, SIGNAL_EXIT_CODE, stopSignals } from "../src/platform/signals.ts";

describe("stopSignals", () => {
  test("win32: Ctrl+C, console close, Ctrl+Break — and no SIGTERM", () => {
    // Mutation: add `"SIGTERM"` back to the win32 row → a listener no host ever
    // delivers, and the list no longer names what a console close actually raises.
    expect(stopSignals("win32")).toEqual(["SIGINT", "SIGHUP", "SIGBREAK"]);
  });

  test("POSIX (linux, darwin): Ctrl+C, SIGTERM, hang-up — SIGBREAK never", () => {
    // Mutation: give `linux` the win32 row → a `kill -TERM` no longer reaches
    // `process.exit`, so every exit net is skipped on the platform CI runs.
    for (const platform of ["linux", "darwin"]) {
      expect(stopSignals(platform)).toEqual(["SIGINT", "SIGTERM", "SIGHUP"]);
    }
  });

  test("an unknown platform takes the POSIX row (WSL reports `linux`)", () => {
    expect(stopSignals("freebsd")).toEqual(["SIGINT", "SIGTERM", "SIGHUP"]);
  });
});

describe("SIGNAL_EXIT_CODE", () => {
  test("every stop signal has 128 + signum", () => {
    // Mutation: 129 → 130 for SIGHUP (they are one digit apart) → red.
    expect(SIGNAL_EXIT_CODE).toEqual({
      SIGHUP: 129,
      SIGINT: 130,
      SIGTERM: 143,
      SIGBREAK: 149,
    });
  });

  test("every platform's stop signal has a code", () => {
    // Mutation: a `StopSignal` missing from the table → `undefined` here.
    for (const platform of ["linux", "darwin", "win32"]) {
      for (const signal of stopSignals(platform)) {
        expect(typeof SIGNAL_EXIT_CODE[signal]).toBe("number");
      }
    }
  });

  test("the console-close budget is the documented five seconds", () => {
    expect(CONSOLE_CLOSE_BUDGET_MS).toBe(5_000);
  });
});
