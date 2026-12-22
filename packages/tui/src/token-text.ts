/**
 * The input's ATTACHMENT TOKENS, as text (feat/tui-inline-attachment).
 *
 * A token is ONE private-use code unit in the editor buffer (`U+E000`–`U+F8FF`):
 * the editor already edits code units, so a token is atomic for the cursor,
 * Backspace, Delete and selection without any span bookkeeping there. Its
 * visible form is a display expansion — `[Screenshot 17.09.08.png]` — exactly
 * as a TAB is a display expansion in `input-view.ts`.
 *
 * This module is pure: which markers exist, how they expand, and which markers
 * left a buffer. The labels themselves are `attach-draft.ts`'s (a chip's short
 * name); the rendering is `input-view.ts`'s.
 */

/** First/last private-use code point a token marker may use (BMP PUA). */
export const TOKEN_FIRST = 0xe000;
export const TOKEN_LAST = 0xf8ff;

/** Marker char → short label (without brackets). */
export type TokenLabels = ReadonlyMap<string, string>;

/**
 * The markers that are LIVE — the ones the editor itself assigned to an
 * attachment. Any other private-use char is plain text (a Nerd Font / Powerline
 * glyph in copied output), never a token. A `Map` of labels and a `Set` both
 * satisfy this, which is why the editor can take either.
 */
export type TokenLookup = {
  has(token: string): boolean;
};

/** One expanded token's display span `[start, end)`, brackets included. */
export interface TokenSpan {
  readonly start: number;
  readonly end: number;
  readonly token: string;
}

export interface TokenText {
  /** The buffer with every known marker expanded to `[label]`. */
  readonly text: string;
  /** Atomic display spans, in order (never overlapping). */
  readonly spans: readonly TokenSpan[];
  /** Raw UTF-16 boundary → display UTF-16 boundary (length `value.length + 1`). */
  readonly toDisplay: readonly number[];
}

/** True for a token marker (a BMP private-use code point). */
export function isTokenChar(ch: string | undefined): boolean {
  if (ch === undefined || ch.length !== 1) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return code >= TOKEN_FIRST && code <= TOKEN_LAST;
}

/**
 * The `index`-th marker (0-based). A session-wide counter uses this, so the
 * modulo only matters after 6400 attachments in one TUI — the per-message cap
 * is five, and a wrap would still be a valid marker.
 */
export function tokenChar(index: number): string {
  const span = TOKEN_LAST - TOKEN_FIRST + 1;
  return String.fromCharCode(TOKEN_FIRST + (index % span));
}

/**
 * Every LIVE marker in `value`, in order (duplicates included). With no
 * `live` lookup this is the raw alphabet scan (the low-level building block);
 * callers that mean "attachment tokens" pass the live markers, so a pasted
 * private-use glyph is never mistaken for one.
 */
export function tokenChars(value: string, live?: TokenLookup): string[] {
  const found: string[] = [];
  for (const ch of value) {
    if (isTokenChar(ch) && (live === undefined || live.has(ch))) {
      found.push(ch);
    }
  }
  return found;
}

/**
 * Markers present in `before` and gone (or fewer) in `after` — what an edit
 * removed. Count-based, so a marker that moved is not reported and a duplicate
 * that lost one occurrence is.
 */
export function removedTokenMarkers(before: string, after: string, live?: TokenLookup): string[] {
  const remaining = new Map<string, number>();
  for (const ch of tokenChars(after, live)) {
    remaining.set(ch, (remaining.get(ch) ?? 0) + 1);
  }
  const removed: string[] = [];
  for (const ch of tokenChars(before, live)) {
    const left = remaining.get(ch) ?? 0;
    if (left > 0) {
      remaining.set(ch, left - 1);
    } else {
      removed.push(ch);
    }
  }
  return removed;
}

/**
 * Expand the markers of `value` to `[label]` and describe the result: the atomic
 * spans (a wrap must never split one) and the raw→display boundary map (the
 * cursor and selection live in raw offsets, the renderer in display offsets).
 *
 * A private-use char with no label is PLAIN TEXT and is kept — only the
 * markers the editor assigned are tokens (a pasted Nerd Font / Powerline glyph
 * must reach the screen and the model intact). `unknown: "drop"` remains for a
 * caller that explicitly wants unlabelled markers removed.
 */
export function expandTokenText(
  value: string,
  labels: TokenLabels,
  options: { readonly unknown?: "drop" | "keep" } = {},
): TokenText {
  const unknown = options.unknown ?? "keep";
  let text = "";
  const spans: TokenSpan[] = [];
  const toDisplay = new Array<number>(value.length + 1);
  let i = 0;
  while (i < value.length) {
    toDisplay[i] = text.length;
    const ch = String.fromCodePoint(value.codePointAt(i) ?? 0);
    const label = ch.length === 1 ? labels.get(ch) : undefined;
    if (label !== undefined) {
      const start = text.length;
      text += `[${label}]`;
      spans.push({ start, end: text.length, token: ch });
      i += 1;
      toDisplay[i] = text.length;
      continue;
    }
    if (ch.length === 1 && isTokenChar(ch) && unknown === "drop") {
      i += 1;
      toDisplay[i] = text.length;
      continue;
    }
    text += ch;
    i += ch.length;
    if (ch.length === 2) {
      // A cursor between the halves of a surrogate pair has no display cell of
      // its own; both raw boundaries map to the same display boundary.
      toDisplay[i - 1] = text.length;
    }
    toDisplay[i] = text.length;
  }
  toDisplay[value.length] = text.length;
  return { text, spans, toDisplay };
}
