/**
 * Carries the screen's axis lock down to its rows (docs/fix/swipe-axis-lock.md).
 * The RULE is `src/axis-lock.ts`'s (pure, unit-tested); this file only exposes it:
 * a handle with a synchronous `read()` (a `PanResponder` handler must decide now,
 * not on the next render) and a `dispatch()`. The default handle is inert — a row
 * outside a provider reads `"none"` and dispatches nowhere, i.e. exactly the
 * behaviour before the lock existed.
 *
 * `useAxisLockState` is the screens' half: the lock lives in a ref (read
 * synchronously), and the same value is mirrored into state so the one render
 * that depends on it (`listMayScroll`) happens on a claim or a release, never on
 * a move.
 */
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { type AxisEvent, type AxisLock, axisReduce } from "../axis-lock.ts";

export interface AxisLockHandle {
  /** The lock right now, synchronously. */
  readonly read: () => AxisLock;
  readonly dispatch: (event: AxisEvent) => void;
}

const INERT: AxisLockHandle = { read: () => "none", dispatch: () => undefined };

export const AxisLockContext = createContext<AxisLockHandle>(INERT);

/** The row's side: the nearest screen's lock (or the inert default). */
export function useAxisLock(): AxisLockHandle {
  return useContext(AxisLockContext);
}

/** The screen's side: hold the lock in a ref, and mirror it for the one render that needs it. */
export function useAxisLockState(): {
  readonly value: AxisLockHandle;
  /** The lock as of the last CHANGE — what a render derives `listMayScroll` from. */
  readonly lock: AxisLock;
} {
  const lockRef = useRef<AxisLock>("none");
  const [lock, setLock] = useState<AxisLock>("none");
  const dispatch = useCallback((event: AxisEvent) => {
    const next = axisReduce(lockRef.current, event);
    if (next === lockRef.current) {
      return;
    }
    lockRef.current = next;
    setLock(next);
  }, []);
  const value = useMemo<AxisLockHandle>(
    () => ({ read: () => lockRef.current, dispatch }),
    [dispatch],
  );
  return { value, lock };
}
