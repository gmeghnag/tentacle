/**
 * docs/fix/shell-inner-timeout.md: a command's own `timeout N …` is good hygiene
 * and stays allowed, but when N is not shorter than the shell call's limit the
 * tool kills the command first and the model only sees a generic «killed» note.
 * This module finds the inner `timeout` so the note can name it.
 *
 * Pure (the tool only renders). It counts `timeout` statements that STAND ALONE
 * (start of the command, `;`, `&&`, `||` or a newline before them) with a literal
 * duration and a command to run. `timeout $T x`, `echo timeout 160` and
 * `docker run i timeout 160 x` are left alone. UX, not security: `sh -c 'timeout
 * 160 x'` gets through, and that is fine (as in sleep-guard.ts).
 */

/** Seconds per unit suffix (a bare number is seconds). */
const UNIT_S: Record<string, number> = { "": 1, s: 1, m: 60, h: 3600, d: 86400 };

/**
 * A standalone `timeout` statement: optional flags (`--foreground`,
 * `--preserve-status`, `-k DUR`, `-s SIG`), a literal duration (group 1 = the
 * token as written, 2 = number, 3 = unit), then at least one command word.
 * Zero-width lookbehind on the separators, as sleep-guard.ts.
 */
const STANDALONE_TIMEOUT =
  /(?<=^|;|&&|\|\||\n)[^\S\n]*timeout(?:[^\S\n]+(?:--foreground|--preserve-status|-k[^\S\n]+[0-9.]+[smhd]?|-s[^\S\n]+\S+))*[^\S\n]+(([0-9]+(?:\.[0-9]+)?)([smhd]?))[^\S\n]+[^\s;&|]/gm;

interface InnerTimeout {
  readonly token: string;
  readonly seconds: number;
}

/** The standalone `timeout` statement with the largest literal duration, if any. */
function longestInnerTimeout(command: string): InnerTimeout | undefined {
  let best: InnerTimeout | undefined;
  for (const match of command.matchAll(STANDALONE_TIMEOUT)) {
    const amount = Number(match[2]);
    const seconds = amount * (UNIT_S[match[3] ?? ""] ?? 1);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      continue;
    }
    if (best === undefined || seconds > best.seconds) {
      best = { token: match[1] ?? "", seconds };
    }
  }
  return best;
}

/** The largest literal `timeout` duration (seconds) among standalone statements; 0 if none. */
export function innerTimeoutSeconds(command: string): number {
  return longestInnerTimeout(command)?.seconds ?? 0;
}

/**
 * The sentence appended to a killed note when the command's own `timeout` is not
 * shorter than the call's limit; `undefined` otherwise.
 */
export function innerTimeoutWarning(command: string, limitS: number): string | undefined {
  const inner = longestInnerTimeout(command);
  if (inner === undefined || inner.seconds < limitS) {
    return undefined;
  }
  return `[warning: your \`timeout ${inner.token}\` is longer than this call's limit (${limitS} s) — set the tool's \`timeout\` to ≥ ${Math.ceil(inner.seconds) + 10}]`;
}
