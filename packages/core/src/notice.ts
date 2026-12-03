/**
 * A SYSTEM line — tentacle speaking, never the model (docs/fix/notice-typed.md).
 *
 * One definition for both frontends: the caller says the level (it is never
 * guessed from the text), and the word «Warning» is written HERE only, so it
 * cannot be mistyped, baked into a headline, or differ between TUI and phone.
 */
export type NoticeLevel = "info" | "warning";

export interface Notice {
  readonly level: NoticeLevel;
  /** The headline: what happened. Plain text: no glyph, no «Warning ·», no «⚠». */
  readonly text: string;
  /** The reason: shown under `⎿`, always in full. */
  readonly detail?: string;
}

/** Tentacle speaking; the model is `●`. */
export const NOTICE_GLYPH = "○";
/** The same connector as the tool group's. */
export const NOTICE_CONNECTOR = "⎿";

const notice = (level: NoticeLevel, text: string, detail?: string): Notice =>
  detail === undefined ? { level, text } : { level, text, detail };

export const info = (text: string, detail?: string): Notice => notice("info", text, detail);

export const warning = (text: string, detail?: string): Notice => notice("warning", text, detail);

/** The first line as shown: the WORD tells a warning from an info (the owner is colour-blind). */
export function noticeHeadline(n: Notice): string {
  return n.level === "warning" ? `Warning · ${n.text}` : n.text;
}

/** One plain string, for a sink that draws no rows (a relay's log). */
export function noticePlainText(n: Notice): string {
  return n.detail ? `${noticeHeadline(n)} — ${n.detail}` : noticeHeadline(n);
}
