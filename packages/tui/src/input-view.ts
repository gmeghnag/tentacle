import stringWidth from "string-width";
import { glyphs } from "./glyphs.ts";
import { type TokenLabels, type TokenSpan, expandTokenText } from "./token-text.ts";

/**
 * Project a (possibly multi-line, possibly soft-wrapped) prompt buffer into the
 * fixed-height input box.
 *
 * The value is split on `\n` into logical lines, and each logical line is
 * soft-wrapped by display width into VISUAL rows (the renderer never lets Ink
 * wrap, because Ink would wrap each sibling `<Text>` of a row in its own
 * column and strand the cursor cell). The cursor offset is mapped to a visual
 * (row, col); when there are more rows than fit, a window is scrolled to keep
 * the cursor row visible. Pure, so the box's layout math and the renderer agree
 * exactly.
 */
export interface InputView {
  /** The visual rows currently visible in the box. */
  readonly lines: readonly string[];
  /** Absolute buffer offset of each visible row's first character. */
  readonly starts: readonly number[];
  /** Cursor position within `lines` (row relative to the window, col in UTF-16 units). */
  readonly cursorRow: number;
  readonly cursorCol: number;
  /** True when rows are hidden above / below the window (overflow indicators). */
  readonly moreAbove: boolean;
  readonly moreBelow: boolean;
  /** Total visual row count (for the box-height / layout calculation). */
  readonly totalLines: number;
  /** Index of the first visible visual row (0 when not windowed). */
  readonly windowStart: number;
}

/** Cells taken by the row prefix ("❯ " / "  " / "↑ " / "↓ "). */
export const INPUT_PREFIX_WIDTH = 2;

/** A TAB is DISPLAYED as this many spaces (the buffer keeps the `\t` byte). */
export const TAB_WIDTH = 4;

/** `text` as displayed: each TAB becomes `TAB_WIDTH` spaces (display only). */
export function expandTabs(text: string): string {
  return text.replaceAll("\t", " ".repeat(TAB_WIDTH));
}

/** A visual row: the half-open buffer span `[start, end)` (excluding any `\n`). */
interface VisualRow {
  readonly start: number;
  readonly end: number;
}

const segmenter = new Intl.Segmenter();

/**
 * A token label shortened to fit a narrow row: `Screenshot 17.09.08.png` →
 * `Screenshot…` (mockup A). The first word carries the meaning; a label with
 * no space is truncated instead. Whole graphemes only, and the result never
 * exceeds `maxCells`.
 */
function shortenTokenLabel(label: string, maxCells: number): string {
  if (maxCells < 1) return "";
  const firstWord = label.split(/\s+/u)[0] ?? label;
  const candidate = `${firstWord}…`;
  if (stringWidth(candidate) <= maxCells) return candidate;
  let out = "";
  let width = 0;
  for (const { segment } of segmenter.segment(label)) {
    const w = stringWidth(segment);
    if (width + w + 1 > maxCells) break; // + the ellipsis
    out += segment;
    width += w;
  }
  return `${out}…`;
}

/**
 * The labels to render at `width`: a token whose `[label]` is wider than the
 * row becomes its short form, so it is never split by Ink and the row count
 * measured here is the row count painted. `Infinity` (no wrapping) keeps every
 * full label.
 */
function fitTokenLabels(tokens: TokenLabels | undefined, width: number): TokenLabels | undefined {
  if (tokens === undefined || !Number.isFinite(width)) return tokens;
  const room = Math.max(1, width - INPUT_PREFIX_WIDTH);
  let fitted: Map<string, string> | undefined;
  for (const [token, label] of tokens) {
    if (stringWidth(`[${label}]`) <= room) continue;
    const short = shortenTokenLabel(label, Math.max(1, room - 2));
    if (short === label) continue;
    fitted ??= new Map(tokens);
    fitted.set(token, short);
  }
  return fitted ?? tokens;
}

/**
 * Soft-wrap `value` into visual rows for a box `width` cells wide (prefix
 * included; `Infinity` = no wrapping). A row holds at most `width - 2` cells and
 * a wide character is never split. Cursor-at-EOL on a row that is exactly full
 * goes to a fresh empty row below it (the block cursor needs a cell of its own).
 *
 * `atomic` spans (an attachment token's `[label]`) are laid out as ONE unit:
 * they are never broken, even though they are many display cells. A span wider
 * than the row is placed whole on its own row (the renderer truncates, the
 * buffer never splits).
 */
function wrapRows(
  value: string,
  cursor: number,
  width: number,
  atomic: readonly Pick<TokenSpan, "start" | "end">[] = [],
): VisualRow[] {
  const room = Number.isFinite(width)
    ? Math.max(1, width - INPUT_PREFIX_WIDTH)
    : Number.POSITIVE_INFINITY;
  const rows: VisualRow[] = [];
  let base = 0;
  for (const line of value.split("\n")) {
    let rowStart = 0;
    let rowWidth = 0;
    if (Number.isFinite(room)) {
      const segments = [...segmenter.segment(line)];
      const spans = atomic
        .filter((s) => s.start >= base && s.end <= base + line.length)
        .map((s) => ({ start: s.start - base, end: s.end - base }));
      let spanAt = 0;
      for (let s = 0; s < segments.length; s++) {
        const { segment, index } = segments[s] ?? { segment: "", index: 0 };
        while (spanAt < spans.length && (spans[spanAt]?.end ?? 0) <= index) spanAt++;
        const span = spans[spanAt];
        if (span !== undefined && span.start === index) {
          const w = stringWidth(line.slice(span.start, span.end));
          if (rowWidth + w > room && index > rowStart) {
            rows.push({ start: base + rowStart, end: base + index });
            rowStart = index;
            rowWidth = 0;
          }
          rowWidth += w;
          while (s + 1 < segments.length && (segments[s + 1]?.index ?? 0) < span.end) s++;
          continue;
        }
        if (span !== undefined && index > span.start && index < span.end) {
          continue; // inside an atomic span (its first segment already laid it out)
        }
        const w = segment === "\t" ? TAB_WIDTH : stringWidth(segment);
        if (rowWidth + w > room && index > rowStart) {
          rows.push({ start: base + rowStart, end: base + index });
          rowStart = index;
          rowWidth = 0;
        }
        rowWidth += w;
      }
    }
    rows.push({ start: base + rowStart, end: base + line.length });
    if (rowWidth >= room && cursor === base + line.length) {
      rows.push({ start: base + line.length, end: base + line.length });
    }
    base += line.length + 1; // +1 for the newline
  }
  return rows;
}

/**
 * The layout of an already-expanded buffer: `inputView` with the token spans
 * supplied by `expandTokenText`, so the wrap keeps them whole.
 */
function inputViewExpanded(
  value: string,
  cursor: number,
  maxRows: number,
  width: number,
  atomic: readonly Pick<TokenSpan, "start" | "end">[],
): InputView {
  const max = Math.max(1, Math.floor(maxRows));
  const clampedCursor = Math.max(0, Math.min(value.length, cursor));
  const rows = wrapRows(value, clampedCursor, width, atomic);

  // The cursor sits on the last row starting at or before it: at a wrap
  // boundary that is the NEXT row (the cursor is on that row's first character).
  let row = 0;
  for (let i = 0; i < rows.length; i++) {
    if ((rows[i]?.start ?? 0) <= clampedCursor) {
      row = i;
    }
  }
  const col = clampedCursor - (rows[row]?.start ?? 0);

  const start =
    rows.length <= max ? 0 : Math.max(0, Math.min(row - Math.floor(max / 2), rows.length - max));
  const visible = rows.slice(start, start + max);
  return {
    lines: visible.map((r) => value.slice(r.start, r.end)),
    starts: visible.map((r) => r.start),
    cursorRow: row - start,
    cursorCol: col,
    moreAbove: start > 0,
    moreBelow: start + max < rows.length,
    totalLines: rows.length,
    windowStart: start,
  };
}

/**
 * @param value   the full buffer (may contain `\n` and token markers)
 * @param cursor  cursor offset into `value`
 * @param maxRows max visual rows the box may show (>= 1)
 * @param width   box width in cells, prefix included (default: no wrapping)
 * @param tokens  marker → short label; a token renders as `[label]` and wraps whole
 */
export function inputView(
  value: string,
  cursor: number,
  maxRows: number,
  width: number = Number.POSITIVE_INFINITY,
  tokens?: TokenLabels,
): InputView {
  if (tokens === undefined) {
    return inputViewExpanded(value, cursor, maxRows, width, []);
  }
  const layout = expandTokenText(value, fitTokenLabels(tokens, width) ?? tokens);
  const at = layout.toDisplay[Math.max(0, Math.min(value.length, cursor))] ?? layout.text.length;
  return inputViewExpanded(layout.text, at, maxRows, width, layout.spans);
}

/**
 * A dictation's live partial, shown in the box as a GHOST
 * (docs/feat/voice-live-transcript.md): display-only text that is never part of
 * the buffer. It sits right after the cursor — the cursor keeps its own cell —
 * so `hello` + ghost `wor` reads `hello█wor`, and the final, once inserted,
 * lands where the ghost was.
 *
 * Returns the DISPLAY buffer (the real text with one cursor cell and the ghost
 * spliced in at the cursor), the cursor in it, and the ghost's `[from, to)`
 * span; or null when there is nothing to show — an empty ghost, or an active
 * selection (whose highlight is the feedback then, and whose offsets a splice
 * would shift). The ghost is one line: a newline or a TAB in it reads as a space.
 */
export interface GhostLayout {
  readonly value: string;
  readonly cursor: number;
  readonly from: number;
  readonly to: number;
}

export function withGhost(
  value: string,
  cursor: number,
  anchor: number | null,
  ghost: string,
): GhostLayout | null {
  const text = ghost.replace(/[\r\n\t]+/g, " ");
  if (text === "") return null;
  const at = Math.max(0, Math.min(value.length, cursor));
  if (anchor !== null && anchor !== at && anchor >= 0 && anchor <= value.length) return null;
  return {
    value: `${value.slice(0, at)} ${text}${value.slice(at)}`,
    cursor: at,
    from: at + 1,
    to: at + 1 + text.length,
  };
}

/** Rows the input box occupies (content only, no border): visual rows, capped at `maxRows`. */
export function inputRowCount(
  value: string,
  cursor: number,
  width: number,
  maxRows: number,
  overlay: {
    readonly ghost?: string;
    readonly anchor?: number | null;
    readonly tokens?: TokenLabels;
  } = {},
): number {
  const g = withGhost(value, cursor, overlay.anchor ?? null, overlay.ghost ?? "");
  const shown = g === null ? value : g.value;
  const at = g === null ? cursor : g.cursor;
  return Math.min(
    inputView(shown, at, maxRows, width, overlay.tokens).totalLines,
    Math.max(1, Math.floor(maxRows)),
  );
}

/**
 * A run of cells in a rendered input row, flagged for inverse video. `inverse`
 * is semantic (selected, or the block cursor) — the renderer maps it to Ink's
 * `inverse`; it carries no colour, which stays presentation in the component.
 */
export interface InputSegment {
  readonly text: string;
  readonly inverse: boolean;
  /** A dictation ghost cell (`withGhost`): set only when true, rendered dim. */
  readonly ghost?: true;
  /** An attachment token's bracket / body (feat/tui-inline-attachment). */
  readonly token?: "bracket" | "body";
}

/** One rendered row of the input box: a gutter prefix plus content segments. */
export interface InputRow {
  /** Leading marker: "❯ " (first row), "  " (continuation / wrapped), or an
   * "↑ "/"↓ " overflow arrow. */
  readonly prefix: string;
  /** True for the overflow-arrow prefix (rendered dim/grey, not the accent). */
  readonly gutter: boolean;
  /** Content split into inverse / non-inverse runs, left to right. */
  readonly segments: readonly InputSegment[];
}

/** The full input box as rows of segments — every selection/cursor/windowing
 * decision resolved here, so the component is a dumb renderer. */
export interface InputRender {
  readonly rows: readonly InputRow[];
}

/** Group a line into inverse/non-inverse segments given the set of inverse
 * columns, plus an optional trailing inverse cell (the block cursor at EOL). */
function toSegments(
  line: string,
  inverse: boolean[],
  trailingCursor: boolean,
  ghost: boolean[] = [],
  token: readonly (0 | 1 | 2)[] = [],
): InputSegment[] {
  const segs: InputSegment[] = [];
  let i = 0;
  while (i < line.length) {
    const inv = inverse[i] ?? false;
    const dim = ghost[i] ?? false;
    const tok = token[i] ?? 0;
    let j = i + 1;
    while (
      j < line.length &&
      (inverse[j] ?? false) === inv &&
      (ghost[j] ?? false) === dim &&
      (token[j] ?? 0) === tok
    ) {
      j++;
    }
    const kind = tok === 2 ? "bracket" : tok === 1 ? "body" : undefined;
    segs.push({
      text: line.slice(i, j),
      inverse: inv,
      ...(dim ? { ghost: true as const } : {}),
      ...(kind !== undefined ? { token: kind } : {}),
    });
    i = j;
  }
  if (trailingCursor) {
    segs.push({ text: " ", inverse: true });
  }
  // Ink measures an empty <Text> as 0×0, which collapses the row; a blank row
  // must carry a single non-inverse space so it keeps its height.
  if (segs.length === 0) {
    segs.push({ text: " ", inverse: false });
  }
  return segs;
}

/** The `[from, to)` UTF-16 span of the grapheme cluster of `line` containing `col`. */
function graphemeSpan(line: string, col: number): [number, number] {
  for (const { segment, index } of segmenter.segment(line)) {
    if (col < index + segment.length) {
      return [index, index + segment.length];
    }
  }
  return [col, col + 1];
}

/**
 * Project the buffer into the input box as rows of inverse/plain segments, with
 * the selection highlight and the block cursor already resolved. Pure: the
 * renderer (`LineInput`) only maps rows → elements and adds colour.
 *
 * Selection is `[min(anchor,cursor), max(anchor,cursor))` when `anchor` is set
 * and differs from `cursor`; those cells render inverse. With no selection the
 * block cursor is a single inverse cell at `cursor` (a trailing space at EOL).
 * When a selection is active the highlight is the feedback — no separate cursor
 * cell is drawn (it sits at a selection edge, already inverse).
 *
 * A dictation `ghost` (`withGhost`) is spliced in after the cursor cell and its
 * segments are flagged `ghost`; the buffer itself is untouched.
 *
 * @param anchor selection anchor, or `null` for none.
 * @param width  box width in cells for soft-wrapping (default: no wrapping).
 * @param ghost  a live dictation partial to preview, `""` for none.
 */
export function inputRender(
  realValue: string,
  realCursor: number,
  realAnchor: number | null,
  maxRows: number,
  width: number = Number.POSITIVE_INFINITY,
  ghost = "",
  tokens?: TokenLabels,
): InputRender {
  const g = withGhost(realValue, realCursor, realAnchor, ghost);
  const rawValue = g === null ? realValue : g.value;
  const rawCursor = g === null ? realCursor : g.cursor;
  const rawAnchor = g === null ? realAnchor : null;
  // The editor works in RAW offsets (a token is one code unit); the renderer
  // works in DISPLAY offsets (a token is `[label]`). Expand once, map the
  // cursor/anchor/ghost across, and wrap with the token spans atomic.
  const layout = expandTokenText(rawValue, fitTokenLabels(tokens, width) ?? new Map());
  const value = layout.text;
  const clampRaw = (at: number): number => Math.max(0, Math.min(rawValue.length, at));
  const cursor = layout.toDisplay[clampRaw(rawCursor)] ?? value.length;
  const anchor =
    rawAnchor === null ? null : (layout.toDisplay[clampRaw(rawAnchor)] ?? value.length);
  const ghostFrom = g === null ? 0 : (layout.toDisplay[clampRaw(g.from)] ?? value.length);
  const ghostTo = g === null ? 0 : (layout.toDisplay[clampRaw(g.to)] ?? value.length);
  const view = inputViewExpanded(value, cursor, maxRows, width, layout.spans);
  const clampedCursor = Math.max(0, Math.min(value.length, cursor));
  const hasSel =
    anchor !== null && anchor !== clampedCursor && anchor >= 0 && anchor <= value.length;
  const selStart = hasSel ? Math.min(anchor, clampedCursor) : 0;
  const selEnd = hasSel ? Math.max(anchor, clampedCursor) : 0;

  const rows = view.lines.map((line, r): InputRow => {
    const lastVisible = r === view.lines.length - 1;
    const gutter = (view.moreAbove && r === 0) || (view.moreBelow && lastVisible);
    const prefix =
      view.moreAbove && r === 0
        ? "↑ "
        : view.moreBelow && lastVisible
          ? "↓ "
          : !view.moreAbove && r === 0
            ? `${glyphs().pointer} `
            : "  ";

    // `selected` covers a whole unit (a tab: all its cells); `cursorCell` marks
    // the block cursor (a tab: only its first cell).
    const selected: boolean[] = new Array(line.length).fill(false);
    const cursorCell: boolean[] = new Array(line.length).fill(false);
    if (hasSel) {
      const rowStart = view.starts[r] ?? 0;
      const c0 = Math.max(0, selStart - rowStart);
      const c1 = Math.min(line.length, selEnd - rowStart);
      for (let c = c0; c < c1; c++) {
        selected[c] = true;
      }
    }
    // The block cursor only shows when there is no active selection.
    const rowAt = view.starts[r] ?? 0;
    const cursorHere = !hasSel && r === view.cursorRow;
    const cursorCol = Math.max(0, Math.min(line.length, view.cursorCol));
    let trailingCursor = false;
    if (cursorHere) {
      // The cursor is an INSERTION POINT, never a token: at a token's raw
      // boundary it paints the boundary cell only (the `[` before it, or the
      // next cell after it). Backspace/Delete act on the unit before/after that
      // same boundary, so the picture and the keys agree.
      if (cursorCol < line.length) {
        const [from, to] = graphemeSpan(line, cursorCol);
        for (let c = from; c < to; c++) {
          cursorCell[c] = true;
        }
      } else {
        trailingCursor = true;
      }
    }
    // Expand each tab to TAB_WIDTH spaces for display.
    let shown = "";
    const inverse: boolean[] = [];
    const dim: boolean[] = [];
    // Token styling per display cell: brackets (2) and body (1). The spans are
    // display offsets; only the ones intersecting this row are walked.
    const tokenStyle: (0 | 1 | 2)[] = new Array(line.length).fill(0);
    for (const span of layout.spans) {
      const from = Math.max(0, span.start - rowAt);
      const to = Math.min(line.length, span.end - rowAt);
      for (let c = from; c < to; c++) {
        const abs = rowAt + c;
        tokenStyle[c] = abs === span.start || abs === span.end - 1 ? 2 : 1;
      }
    }
    for (let c = 0; c < line.length; c++) {
      const isGhost = g !== null && rowAt + c >= ghostFrom && rowAt + c < ghostTo;
      if (line[c] === "\t") {
        shown += " ".repeat(TAB_WIDTH);
        for (let k = 0; k < TAB_WIDTH; k++) {
          inverse.push((selected[c] ?? false) || (k === 0 && (cursorCell[c] ?? false)));
          dim.push(isGhost);
        }
      } else {
        shown += line[c];
        inverse.push((selected[c] ?? false) || (cursorCell[c] ?? false));
        dim.push(isGhost);
      }
    }
    // Tabs expand to several cells: the token style must follow the expansion
    // (a token label cannot contain a TAB, so its cells are all the same).
    const cellToken: (0 | 1 | 2)[] = [];
    for (let c = 0; c < line.length; c++) {
      const times = line[c] === "\t" ? TAB_WIDTH : 1;
      for (let k = 0; k < times; k++) cellToken.push(tokenStyle[c] ?? 0);
    }
    return {
      prefix,
      gutter,
      segments: toSegments(shown, inverse, trailingCursor, dim, cellToken),
    };
  });

  return { rows };
}
