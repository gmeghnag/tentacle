/**
 * B2 of docs/feat/shell-wait-and-usage.md: how many seconds a command spends in
 * a FOREGROUND `sleep`. The measured pathology (docs/eval/deepseek-efficiency.md)
 * was the agent waiting by polling: 908 `sleep` waits = 30.7 h asleep, 1510
 * `shell_output` polls. A `sleep` big enough to be a wait is refused with a
 * message naming the better tools, instead of silently costing the turn.
 *
 * Pure: the decision lives here (unit-tested), the tool only renders the refusal.
 * It counts `sleep N[s|m|h|d]` statements that STAND ALONE — preceded by the
 * start of the command, `;`, `&&`, `||` or a newline, followed by one of the same
 * or the end. Everything else is left alone:
 *
 * - `sleep 60 &` (a backgrounded sleep is the documented escape hatch);
 * - `alpine sleep 60`, `docker run … sleep 5` (the argument of another command);
 * - `for i in 1 2; do sleep 5; done` (a readiness loop is legitimate);
 * - `sleep $N`, `sleep "$d"` (not a literal, so not a known wait).
 *
 * This is UX, not security (D4): `sh -c 'sleep 60'` gets through, and that is fine.
 */

/** The threshold: a standalone foreground sleep totalling at least this is refused. */
export const SLEEP_GUARD_S = 30;

/** Seconds per unit suffix (`s` is the default, and a bare `sleep N` is seconds). */
const UNIT_S: Record<string, number> = { "": 1, s: 1, m: 60, h: 3600, d: 86400 };

/**
 * A standalone `sleep` statement. Zero-width on both ends (the separators stay
 * for the next statement, so `sleep 20; sleep 20` matches twice), and it allows
 * leading blanks after the separator (`; sleep 5`). The separators are `;`,
 * `&&`, `||` and a newline — never a lone `&` (`sleep 60 &` backgrounds it).
 */
const STANDALONE_SLEEP =
  /(?<=^|;|&&|\|\||\n)[^\S\n]*sleep[^\S\n]+([0-9]+(?:\.[0-9]+)?)([smhd]?)[^\S\n]*(?=$|;|&&|\|\||\n)/gm;

/** The seconds a command's standalone foreground `sleep` statements add up to. */
export function foregroundSleepSeconds(command: string): number {
  let total = 0;
  for (const match of command.matchAll(STANDALONE_SLEEP)) {
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) {
      continue;
    }
    total += amount * (UNIT_S[match[2] ?? ""] ?? 1);
  }
  return total;
}
