/**
 * How a plain `serve` ends on a signal (docs/fix/daemon-records-stale.md): the
 * first one stops it cleanly — record removed, session writes landed, store lock
 * released — and any later one exits at once (a hung disk must not trap the
 * user). SIGHUP is included: unhandled, closing the terminal kills the process
 * with no cleanup at all (D2).
 *
 * WHICH signals is the platform's answer (`stopSignals`, docs/feat/windows-signals.md
 * D1/D3): POSIX INT/TERM/HUP, win32 INT/HUP/BREAK. Without the SIGBREAK listener
 * a Ctrl+Break killed the daemon with its record left behind and the store lock
 * never released; SIGTERM is left out on win32 (nothing ever raises it).
 */

import { SIGNAL_EXIT_CODE, type StopSignal, stopSignals } from "@tentacle/core";
import { holdSignalExit } from "@tentacle/exec";

/** One of the signals `serve` can be stopped by (the platform's row decides). */
export type ServeStopSignal = StopSignal;

/** The signals this `serve` listens to on `platform`. */
export function serveStopSignals(platform: string): readonly ServeStopSignal[] {
  return stopSignals(platform);
}

export type ShutdownStep = { readonly kind: "stop" } | { readonly kind: "exit"; code: number };

/** What one more handled signal means, given whether a stop is already under way. */
export function shutdownStep(
  state: { readonly stopping: boolean },
  signal: ServeStopSignal,
): ShutdownStep {
  return state.stopping ? { kind: "exit", code: SIGNAL_EXIT_CODE[signal] } : { kind: "stop" };
}

/** The part of `process` the wiring uses (injected by tests). */
export type SignalHost = Pick<NodeJS.Process, "on" | "off" | "exit">;

/**
 * Listen for the stop signals of `platform` (`serveStopSignals`). `done`
 * resolves once `stop` has settled, either way. `dispose` removes exactly these
 * listeners — the host may own others.
 *
 * On a win32 console close the graceful `stop()` may outlive the OS's
 * `CONSOLE_CLOSE_BUDGET_MS`; that is the same as a second signal today (the
 * record's stale sweep covers it) — stated, not designed around.
 */
export function awaitServeShutdown(
  host: SignalHost,
  stop: () => Promise<void>,
  platform: string = process.platform,
): { readonly done: Promise<void>; dispose(): void } {
  const state = { stopping: false };
  const listeners: [ServeStopSignal, () => void][] = [];
  // These signals are ours until `dispose`: the shell-job net must not exit
  // under the stop (it would leave published apps up and writes unsaved).
  const release = holdSignalExit();
  const done = new Promise<void>((resolve) => {
    for (const signal of serveStopSignals(platform)) {
      const listener = (): void => {
        const step = shutdownStep(state, signal);
        if (step.kind === "exit") {
          host.exit(step.code);
          return;
        }
        state.stopping = true;
        void stop().then(resolve, () => resolve());
      };
      listeners.push([signal, listener]);
      host.on(signal, listener);
    }
  });
  return {
    done,
    dispose: () => {
      for (const [signal, listener] of listeners) {
        host.off(signal, listener);
      }
      release();
    },
  };
}
