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

/*
 * Sentences more than one place says (docs/feat/notices-wording.md): one
 * definition, so the terminal and the phone cannot drift.
 */

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** A missing feature, here (audit writing rule 6, first template). */
export const unavailableHere = (what: string): string =>
  `${capital(what)} isn't available in this session`;

/** A missing feature because the other computer is older (rule 6, second template). */
export const needsNewer = (what: string): string =>
  `${capital(what)} needs a newer tentacle on that computer`;

/** An update kind this client does not know; `product` is what the person can update. */
export const unsupportedText = (product: "tentacle" | "the app"): string =>
  `Something new can't be shown here · update ${product}`;

/**
 * Another device switched auto-accept ON (notices-wording D12, amended
 * 2026-12-15): switching it OFF is no longer news, so this is `undefined` then
 * and a surface says nothing. `who` is already sanitized by the caller.
 */
export const autoAcceptNotice = (
  mode: "off" | "on" | "guarded",
  who: string | undefined,
): Notice | undefined =>
  mode === "off"
    ? undefined
    : info(
        `Auto-accept ${mode === "guarded" ? "guarded" : "on"} · from ${who?.trim() ? who : "another device"}`,
      );

/** The first line as shown: the WORD tells a warning from an info (the owner is colour-blind). */
export function noticeHeadline(n: Notice): string {
  return n.level === "warning" ? `Warning · ${n.text}` : n.text;
}

/** One plain string, for a sink that draws no rows (a relay's log). */
export function noticePlainText(n: Notice): string {
  return n.detail ? `${noticeHeadline(n)} — ${n.detail}` : noticeHeadline(n);
}
