/**
 * The evidence of a red attempt (docs/fix/e2e-flaky-flows.md Step 0). Right
 * after a flow fails — before the next attempt terminates the app — the
 * harness keeps what was on screen, the view hierarchy and the app's own log
 * in the attempt's directory. Best-effort: each capture is bounded, a failed
 * one is written to `failure-capture-error.txt`, and nothing here changes the
 * attempt's outcome. A passing attempt never calls it.
 */
import { join } from "node:path";

/** One bounded child: `stdoutPath` gets its stdout; killed after `timeoutMs`. */
export type CaptureRun = (
  argv: readonly string[],
  opts: { readonly stdoutPath: string; readonly stderrPath: string; readonly timeoutMs: number },
) => Promise<{ readonly code: number | null; readonly timedOut: boolean }>;

export interface CaptureDeps {
  readonly run: CaptureRun;
  /** The app's own log (`appLogText`); "" when unreadable. */
  readonly appLog: () => Promise<string>;
  readonly write: (path: string, text: string) => Promise<void>;
}

/** Each capture's bound: a wedged driver must not stall the run. */
export const CAPTURE_TIMEOUT_MS = 30_000;

/** The app log is kept as its last lines: the failure is at the end. */
export const APP_LOG_TAIL_LINES = 400;

export const FAILURE_FILES = {
  screen: "failure-screen.png",
  hierarchy: "failure-hierarchy.json",
  appLog: "failure-app.log",
  error: "failure-capture-error.txt",
} as const;

/** The last `lines` lines of `text`. */
export function tailLines(text: string, lines: number): string {
  const all = text.split("\n");
  return all.slice(Math.max(0, all.length - lines)).join("\n");
}

/**
 * Capture the three files into `outDir`; returns the capture errors (also
 * written to `failure-capture-error.txt` when there is any). Never throws.
 */
export async function captureFailure(
  udid: string,
  outDir: string,
  deps: CaptureDeps,
): Promise<readonly string[]> {
  const errors: string[] = [];
  const bounded = async (what: string, argv: readonly string[], stdoutPath: string) => {
    try {
      const { code, timedOut } = await deps.run(argv, {
        stdoutPath,
        stderrPath: join(outDir, `failure-${what}.err.log`),
        timeoutMs: CAPTURE_TIMEOUT_MS,
      });
      if (timedOut) {
        errors.push(`${what}: killed after ${CAPTURE_TIMEOUT_MS / 1000} s`);
      } else if (code !== 0) {
        errors.push(`${what}: exit ${code}`);
      }
    } catch (error) {
      errors.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  await bounded(
    "screen",
    ["xcrun", "simctl", "io", udid, "screenshot", join(outDir, FAILURE_FILES.screen)],
    join(outDir, "failure-screen.out.log"),
  );
  await bounded(
    "hierarchy",
    ["maestro", "--device", udid, "hierarchy"],
    join(outDir, FAILURE_FILES.hierarchy),
  );
  try {
    const log = await deps.appLog();
    if (log.trim() === "") {
      errors.push("app log: empty or unreadable");
    } else {
      await deps.write(join(outDir, FAILURE_FILES.appLog), tailLines(log, APP_LOG_TAIL_LINES));
    }
  } catch (error) {
    errors.push(`app log: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (errors.length > 0) {
    await deps.write(join(outDir, FAILURE_FILES.error), `${errors.join("\n")}\n`).catch(() => {});
  }
  return errors;
}
