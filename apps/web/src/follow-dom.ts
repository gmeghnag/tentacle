/**
 * The web transcript's follow glue (docs/fix/web-autoscroll.md): feeds the
 * phone's pure rule (`mobile/src/follow.ts`) the DOM scroll numbers and names
 * the scroll a layout step owes. Pure and DOM-free; `Session.tsx` only reads
 * the element and assigns `scrollTop`.
 */
import {
  type Follow,
  type ScrollMetrics,
  contentGrew,
  endOffset,
  initialFollow,
  jumped,
  scrolled,
  viewportChanged,
} from "../../mobile/src/follow.ts";

export interface Seen {
  readonly follow: Follow;
  /** The content height at the last layout step (0: none yet). */
  readonly content: number;
  /** The viewport height at the last layout step. */
  readonly viewport: number;
}

export const initialSeen: Seen = { follow: initialFollow, content: 0, viewport: 0 };

export interface Layout {
  readonly seen: Seen;
  /** The `scrollTop` to assign, or null to stay. */
  readonly scrollTo: number | null;
}

/** A scroll event: always the person's (our own assignment lands at the end). */
export function onScroll(seen: Seen, m: ScrollMetrics): Seen {
  return { ...seen, follow: scrolled(seen.follow, m, true) };
}

/** One layout measurement (after a render or a resize). */
export function onLayout(seen: Seen, m: ScrollMetrics): Layout {
  const next = { content: m.content, viewport: m.viewport };
  if (m.content !== seen.content) {
    const step = contentGrew(seen.follow, next);
    return { seen: { ...next, follow: step.state }, scrollTo: step.scrollTo };
  }
  if (m.viewport !== seen.viewport) {
    const step = viewportChanged(seen.follow, next);
    return { seen: { ...next, follow: step.state }, scrollTo: step.scrollTo };
  }
  return { seen, scrollTo: null };
}

/** The pill's tap: following again, at the end. */
export function onJump(seen: Seen, m: ScrollMetrics): Layout {
  return { seen: { ...seen, follow: jumped() }, scrollTo: endOffset(m) };
}
