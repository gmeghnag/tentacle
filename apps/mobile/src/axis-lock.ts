/**
 * The list/row axis lock (docs/fix/swipe-axis-lock.md). ONE synchronous rule,
 * shared by both screens and every swipe row: a finger is either scrolling the
 * list or swiping a row — never both, because one iOS pan cannot serve two.
 * React-free (AGENTS §7); `ui/AxisLock.tsx` only carries it down the tree and the
 * screens only dispatch these events.
 *
 * - **The FIRST claimant wins** and keeps the touch until the finger lifts: a
 *   row's grant takes the lock away from the list, and the list's drag begins
 *   only while no row holds it. That is what stops UIKit's vertical pan from
 *   stealing a slightly drifting horizontal swipe — the list is switched off
 *   (`scrollEnabled`) for as long as a row has it.
 * - **Release is the only way back**: `fingerUp` on a row's release/terminate,
 *   on the list's `onScrollEndDrag`.
 * - **Self-healing**: `touchStart` on the list (a new FIRST finger) clears any
 *   lock a lost `fingerUp` left behind, so a leaked lock can never leave the
 *   list unscrollable.
 */
export type AxisLock = "none" | "row" | "list";

export type AxisEvent =
  /** A row was granted a horizontal pan. */
  | { readonly type: "rowClaim" }
  /** The list's finger-driven scroll began (`onScrollBeginDrag`). */
  | { readonly type: "listDrag" }
  /** Row release/terminate, list `onScrollEndDrag`. */
  | { readonly type: "fingerUp" }
  /** A new first finger on the list: reset whatever leaked. */
  | { readonly type: "touchStart" };

/** The next lock. Identity is preserved when nothing changes (no re-render). */
export function axisReduce(lock: AxisLock, event: AxisEvent): AxisLock {
  switch (event.type) {
    case "rowClaim":
      return lock === "none" ? "row" : lock;
    case "listDrag":
      return lock === "none" ? "list" : lock;
    case "fingerUp":
    case "touchStart":
      return lock === "none" ? lock : "none";
  }
}

/** May this row claim the pan? Never while the list is already scrolling. */
export function rowMayClaim(lock: AxisLock): boolean {
  return lock !== "list";
}

/** May the list scroll? Never while a row holds the touch. */
export function listMayScroll(lock: AxisLock): boolean {
  return lock !== "row";
}
