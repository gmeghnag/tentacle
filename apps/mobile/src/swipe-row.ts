/**
 * A Sessions row's swipe, the pure half (docs/feat/sessions-swipe.md Design 7,
 * mockup B). React-free (AGENTS §7): `ui/SwipeRow.tsx` only maps these numbers
 * to an `Animated` offset. Not to be confused with `row-swipe.ts` (the
 * transcript's swipe-to-time).
 *
 * - **Which pan is ours**: clearly horizontal (`swipeIsHorizontal`, so a
 *   vertical scroll is never stolen) and LEFTWARD — or rightward on the row
 *   that is already open (to close it).
 * - **Where it travels**: never past the actions' width — there is NO
 *   full-swipe shortcut (variant B): a long swipe only opens the row.
 * - **Where it snaps** on release: open past ⅓ of the actions' width or on a
 *   leftward fling; else closed.
 * - **At most one row open** (F13): opening another closes the first; a tap
 *   elsewhere closes it (F14). A SCROLL closes it only when the list has moved
 *   more than `SWIPE_SCROLL_CLOSE` since the row opened — a small one does not
 *   (docs/fix/swipe-axis-lock.md).
 * - **One axis at a time**: the row claims only while the screen's axis lock is
 *   free (`rowMay`, `axis-lock.ts`), so a list already scrolling is never stolen.
 * - **The row is narrowed, not translated**: the actions' width is taken from
 *   the row's right margin (`swipeReveal`, `swipeRevealTo`), so the title keeps
 *   its left inset and is cut with «…»; the chevron hides on the open row
 *   (`swipeShowsChevron`).
 * - **The gesture never fires an action**: `release` decides open/closed only.
 *   An action runs from a TAP on it, which also closes the row.
 */
import { swipeIsHorizontal } from "./drawer-nav.ts";

/** One action button's width (pt); a row has two. */
export const SWIPE_ACTION_WIDTH = 76;
/** Both actions: the farthest the row travels. */
export const SWIPE_ACTIONS_WIDTH = 2 * SWIPE_ACTION_WIDTH;
/** A release this fast (pt/ms) leftward opens, rightward closes, whatever the distance. */
export const SWIPE_FLING = 0.5;
/**
 * How far the list may move (pt) with a row open before the row closes (F14,
 * owner's «~40 pt»): half a `size.rowSession` row. Strictly MORE than this
 * closes, so a 40 pt scroll does not (docs/fix/swipe-axis-lock.md).
 */
export const SWIPE_SCROLL_CLOSE = 40;

/**
 * Does this row claim the pan? `isOpen`: this row's actions are showing.
 * `rowMay` false → never: the list is already scrolling, and one iOS pan cannot
 * serve both (the screen's axis lock, `axis-lock.ts`).
 */
export function swipeClaims(dx: number, dy: number, isOpen: boolean, rowMay = true): boolean {
  if (!rowMay || !swipeIsHorizontal(dx, dy)) {
    return false;
  }
  return dx < 0 || isOpen;
}

/** The row's offset (≤ 0) while dragging: clamped to `[-width, 0]`, never further. */
export function swipeOffset(dx: number, isOpen: boolean, width = SWIPE_ACTIONS_WIDTH): number {
  const at = (isOpen ? -width : 0) + dx;
  return Math.max(-width, Math.min(0, at));
}

/** The width given to the actions (≥ 0) for a row `offset` (≤ 0), clamped to `[0, width]`. */
export function swipeReveal(offset: number, width = SWIPE_ACTIONS_WIDTH): number {
  return Math.max(0, Math.min(width, -offset));
}

/** The width the actions rest at: all of it when open, none when closed. */
export function swipeRevealTo(open: boolean, width = SWIPE_ACTIONS_WIDTH): number {
  return open ? width : 0;
}

/** The row shows its chevron unless it is the swiped-open one. */
export function swipeShowsChevron(openId: string | null, id: string): boolean {
  return openId !== id;
}

/**
 * Where the row rests after a release: `open` only. It NEVER says «run the
 * action» — however far or fast the swipe, nothing is sent until a tap.
 */
export function swipeRelease(
  dx: number,
  vx: number,
  isOpen: boolean,
  width = SWIPE_ACTIONS_WIDTH,
): { readonly open: boolean } {
  if (vx <= -SWIPE_FLING) {
    return { open: true };
  }
  if (vx >= SWIPE_FLING) {
    return { open: false };
  }
  return { open: -swipeOffset(dx, isOpen, width) > width / 3 };
}

/** Which row is open on the screen: at most one, and where the list was when it opened. */
export interface SwipeState {
  readonly open: string | null;
  /** The list's `contentOffset.y` when it settled open (null while none is). */
  readonly openedAt: number | null;
}

export type SwipeEvent =
  /** A release settled a row open or closed (`y`: the list's offset at that moment). */
  | { readonly type: "settled"; readonly id: string; readonly open: boolean; readonly y: number }
  /** A tap landed outside the open row. */
  | { readonly type: "dismiss" }
  /** The list scrolled to `y`: a REAL move closes the open row (F14, `SWIPE_SCROLL_CLOSE`). */
  | { readonly type: "scrolled"; readonly y: number }
  /** One of the open row's actions was tapped: the row closes (the action runs elsewhere). */
  | { readonly type: "action"; readonly id: string };

export function swipeReduce(state: SwipeState, event: SwipeEvent): SwipeState {
  switch (event.type) {
    case "settled":
      if (event.open) {
        // Opening one row closes any other (F13).
        return state.open === event.id && state.openedAt === event.y
          ? state
          : { open: event.id, openedAt: event.y };
      }
      return state.open === event.id ? { open: null, openedAt: null } : state;
    case "dismiss":
      return state.open === null ? state : { open: null, openedAt: null };
    case "scrolled":
      // A small scroll (a touch's own jitter, a bounce) keeps the row; only a
      // real move since it opened closes it — up or down.
      if (state.open === null) {
        return state;
      }
      if (state.openedAt !== null && Math.abs(event.y - state.openedAt) <= SWIPE_SCROLL_CLOSE) {
        return state;
      }
      return { open: null, openedAt: null };
    case "action":
      return state.open === event.id ? { open: null, openedAt: null } : state;
  }
}
