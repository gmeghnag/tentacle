/**
 * Harness lines on the phone: ONE quiet voice, grouped
 * (docs/feat/mobile-harness-notices.md S1, look per docs/fix/notice-typed.md) —
 * the TUI's rule (`packages/tui/src/harness-group.ts`) over the mobile `Row`.
 *
 * A "harness line" is anything the machine says about the session itself — a
 * reply cut at the output limit, a repair, an empty turn, "Can't compact…" — as
 * opposed to the model's own text. Every one carries the same `○`
 * (`NOTICE_GLYPH`); a warning says the WORD through `noticeHeadline` (the owner
 * is colour-blind). Consecutive lines are ONE block, no blank row between.
 *
 * The DECISIONS are here, pure and React-free (AGENTS §7): `TranscriptRow` only
 * maps them to text and padding. `test/transcript-parity.test.ts` pins the two
 * frontends by running the SAME fixtures through both.
 *
 * One difference from the TUI, deliberate and the owner's choice (Q5): the phone
 * folds reasoning into step cells, and a cell the layout HIDES draws nothing at
 * all — so it is transparent here too. The block is computed over what the eye
 * sees, not over the raw array.
 */
import { type Notice, info, warning } from "@tentacle/core";
import type { NoticeRow, Row } from "./transcript-rows.ts";

/** One harness line's drawn shape: whether it joins the row above. */
export interface NoticeLook {
  /** No blank row above: this line continues the block the one above opened. */
  readonly joined: boolean;
}

/** Whether `row` is a harness line: a notice, as opposed to any other row kind. */
export function isHarness(row: Row | undefined): row is NoticeRow {
  return row !== undefined && row.kind === "notice";
}

/** A notice row read back as the typed `Notice` both frontends draw from. */
export function noticeOfRow(row: NoticeRow): Notice {
  return (row.level === "warn" ? warning : info)(row.text, row.detail);
}

/** An INFO line longer than this is cut until tapped (D5). */
export const NOTICE_INFO_LINES = 2;

/**
 * Characters a footnote line is taken to hold. Deliberately BELOW any phone's
 * real width: erring high on the line count only makes a line that already fits
 * tappable, while erring low would let a long one through uncut.
 */
const CLAMP_COLUMNS = 32;

/** Whether this line is drawn cut to `maxLines` until tapped: a long INFO one; a warning never. */
export function noticeClamp(notice: Pick<Notice, "level" | "text">, maxLines: number): boolean {
  if (notice.level === "warning") {
    return false;
  }
  const lines = notice.text
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / CLAMP_COLUMNS)), 0);
  return lines > maxLines;
}

/** Whether these two rows are drawn as ONE block (no blank row between them). */
export function joinsPrevious(prev: Row | undefined, row: Row): boolean {
  return isHarness(prev) && isHarness(row);
}

/**
 * How each harness row draws, by row key (only harness rows are present: any
 * other row has no look at all and draws as it does today).
 *
 * `cells` is `stepLayout`'s map (`tool-steps.ts`): a row it HIDES — reasoning
 * folded into a step or into the live Thinking footer — is transparent, both as
 * a result (it draws nothing) and as a predecessor (it must not break a block
 * the person cannot see breaking).
 */
export function noticeLooks(
  rows: readonly Row[],
  cells?: ReadonlyMap<string, { readonly kind: string }>,
): ReadonlyMap<string, NoticeLook> {
  const looks = new Map<string, NoticeLook>();
  let prev: Row | undefined;
  for (const row of rows) {
    if (cells?.get(row.key)?.kind === "hidden") {
      continue;
    }
    if (isHarness(row)) {
      looks.set(row.key, { joined: joinsPrevious(prev, row) });
    }
    prev = row;
  }
  return looks;
}
