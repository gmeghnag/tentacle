// One meaning per exit code (docs/fix/exit-codes.md). Pure: no I/O.
// 0 done (incl. nothing to do) · 1 a real failure · 2 the command line was
// wrong · 130 interrupted or declined (Ctrl+C, a «no», a cancelled picker).
// 129/143 (hang-up / terminate) live in `SIGNAL_EXIT_CODE` and are untouched.

export const EXIT = { ok: 0, failed: 1, usage: 2, interrupted: 130 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** The one-shot's exit: a Ctrl+C press is the fact (130), else 1 if it failed, else 0. */
export function oneshotExit(o: { readonly aborted: boolean; readonly failed: boolean }): ExitCode {
  if (o.aborted) {
    return EXIT.interrupted;
  }
  return o.failed ? EXIT.failed : EXIT.ok;
}
