/**
 * Where the rail's line segments sit in one row, pure (docs/fix/web-rail-polish.md).
 * Two differences from the phone's list (which has no row gap and hides a line's
 * overlap under the node by z-order): the transcript has a gap between rows, so
 * `up` owns it (it starts `ROW_GAP` above the row and meets the previous row's
 * `down`); and every segment stops at the node's EDGE, never its centre, because
 * the thought and queued rings are transparent.
 */
import type { ThreadPos } from "../../mobile/src/tool-steps.ts";

/** The `.transcript` row gap, px. */
export const ROW_GAP = 8;

export type NodeKind = "dot" | "therefore";

/** Half the node's box, px: the 8 px dot, the 12 px ∴ glyph. */
export const NODE_RADIUS: Readonly<Record<NodeKind, number>> = { dot: 4, therefore: 6 };

/** A vertical span in the row's own coordinates (y grows downward; `top` may be negative). */
export interface Span {
  readonly top: number;
  readonly height: number;
}

export function railSegments(o: {
  /** The node's centre, `nodeY(1, subline)`. */
  readonly ny: number;
  /** The row's laid-out height (the line runs to its bottom edge). */
  readonly rowHeight: number;
  readonly thread: ThreadPos;
  readonly node: NodeKind;
  /** The `$` branch's box (`branchGeometry(1)`) when the step is stacked. */
  readonly branch?: Span;
}): { readonly up: Span | null; readonly down: Span | null; readonly branch: Span | null } {
  const r = NODE_RADIUS[o.node];
  const edgeTop = o.ny - r;
  const edgeBottom = o.ny + r;
  const up = o.thread.up ? { top: -ROW_GAP, height: Math.max(0, edgeTop + ROW_GAP) } : null;
  const down = o.thread.down
    ? { top: edgeBottom, height: Math.max(0, o.rowHeight - edgeBottom) }
    : null;
  let branch: Span | null = null;
  if (o.branch) {
    const top = Math.max(o.branch.top, edgeBottom);
    branch = { top, height: Math.max(0, o.branch.top + o.branch.height - top) };
  }
  return { up, down, branch };
}
