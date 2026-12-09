/**
 * A tool row's coloured diff (docs/feat/web-chat-polish.md §3), pure: the
 * phone's `diffView` (bounded hunks, signs stripped) with the sign put back as
 * TEXT — `+`, `−` (U+2212) or a space — and a word for assistive tech, so the
 * meaning never rests on the background hue. A cut is never silent: `more`
 * says how many lines were held back.
 */
import type { ToolDiffDetail } from "@tentacle/core";
import { diffView } from "../../mobile/src/diff-view.ts";

export interface DiffRowLine {
  readonly key: string;
  readonly kind: "add" | "del" | "ctx";
  readonly oldNo: number | null;
  readonly newNo: number | null;
  readonly sign: "+" | "−" | " ";
  /** For `aria-label`: the line's change in words (null for context). */
  readonly label: "added" | "removed" | null;
  readonly text: string;
}

export interface DiffRowHunk {
  readonly heading: string;
  readonly lines: readonly DiffRowLine[];
}

export interface DiffRows {
  readonly path: string;
  /** `+3 −1`: the same text the tool row's trailing shows (`toolMeta`). */
  readonly counts: string;
  readonly hunks: readonly DiffRowHunk[];
  /** `+N more lines not shown`, or null when the whole patch is drawn. */
  readonly more: string | null;
}

const SIGN = { add: "+", del: "−", ctx: " " } as const;
const LABEL = { add: "added", del: "removed", ctx: null } as const;

export function diffRows(detail: ToolDiffDetail): DiffRows {
  const view = diffView(detail);
  return {
    path: view.path,
    counts: `+${view.added} −${view.removed}`,
    hunks: view.hunks.map((hunk, h) => ({
      heading: hunk.heading,
      lines: hunk.lines.map((line, i) => {
        const kind = line.kind === "add" || line.kind === "del" ? line.kind : "ctx";
        return {
          key: `${h}-${i}`,
          kind,
          oldNo: line.oldNo,
          newNo: line.newNo,
          sign: SIGN[kind],
          label: LABEL[kind],
          text: line.text,
        };
      }),
    })),
    more: view.hidden > 0 ? `+${view.hidden} more lines not shown` : null,
  };
}
