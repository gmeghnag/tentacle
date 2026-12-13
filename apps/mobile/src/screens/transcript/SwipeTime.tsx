/**
 * Swipe a row left to reveal its arrival time (docs/fix/mobile-open-at-end.md,
 * slice B). A DUMB renderer over `row-swipe.ts`'s pure rules: which gesture the
 * row claims, how far it travels and what the label says are all decided there
 * (AGENTS §7); this file owns the `Animated.Value`, the `PanResponder` wiring and
 * the look.
 *
 * Why it is safe over a virtualised list, a scroll and a native back-swipe:
 * - the responder is **move-only** (`onMoveShouldSetPanResponder`, never
 *   `onStart…`): a tap — a tool row's expand, a text selection, the speak button
 *   — never grants us the gesture;
 * - `claimsPan` refuses everything but a clearly horizontal LEFT movement, so a
 *   vertical scroll keeps the responder and the RIGHTWARD back-swipe (the
 *   native-stack pop) is never ours;
 * - a sideways block that can still scroll left **owns the pan**: it reports it
 *   at touch start (`HScrollBlock`), by touch events, so the responder stays
 *   move-only; at its end, or when its content fits, the row takes it;
 * - the screen's axis lock decides WHO owns the touch (`axis-lock.ts`, the same
 *   one the list reads, docs/fix/swipe-axis-lock.md): the row claims only while
 *   the list is not already scrolling, takes the lock on the grant, gives it
 *   back on release or terminate, and holds the pan
 *   (`onPanResponderTerminationRequest: false`) while it has it — the list is
 *   switched off meanwhile, so nothing legitimate asks. A forced termination
 *   (touches cancelled, the cell recycled) still settles and frees the lock;
 * - the row's layout is untouched: `translateX` is a transform and the label is
 *   absolutely positioned INSIDE the frame at its right edge (`right: 0`), so
 *   neither extends the content height (`follow.ts`'s `contentGrew` never fires
 *   from a swipe) nor changes a row's cell size. The row is OPAQUE and drawn over
 *   the label, so the time only shows where the row has given up its strip
 *   (Review round 1, HIGH 2: at `right: -REVEAL` the label sat outside the
 *   full-width cell — past the ScrollView's edge, clipped — and the row uncovered
 *   an empty strip instead).
 *
 * The label has no `Date`/`Intl` of its own: `timeLabel(item.at)` is computed by
 * the caller (which already reads the row), so this component stays a renderer.
 */
import { type JSX, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, PanResponder, StyleSheet, View } from "react-native";
import { rowMayClaim } from "../../axis-lock.ts";
import { REVEAL, claimsPan, revealOffset } from "../../row-swipe.ts";
import { type Palette, typography } from "../../theme.ts";
import type { Row } from "../../transcript-rows.ts";
import { useAxisLock } from "../../ui/AxisLock.tsx";
import { HScrollOwnership } from "../../ui/HScrollBlock.tsx";
import { Text } from "../../ui/Text.tsx";

export interface SwipeTimeProps {
  readonly row: Row;
  readonly palette: Palette;
  /** The label to reveal: `timeLabel(row.at)`, or null (no time → the row never moves). */
  readonly label: string | null;
  readonly children: JSX.Element;
}

export function SwipeTime({ row, palette, label, children }: SwipeTimeProps): JSX.Element {
  /** The row took the last pan: drives the inert mark a flow reads. */
  const [claimed, setClaimed] = useState(false);
  /**
   * The row held the pan to a RELEASE: a second mark, so a flow can tell «the
   * swipe completed» from «it was granted and then stolen» (the old bug).
   */
  const [held, setHeld] = useState(false);
  const axis = useAxisLock();
  const axisRef = useRef(axis);
  axisRef.current = axis;
  /** Does this row hold the lock right now? (gives it back on unmount) */
  const holding = useRef(false);
  const translateX = useRef(new Animated.Value(0)).current;
  /**
   * The label as the responder reads it: a `PanResponder` is created once (its
   * handlers must stay stable across renders), so it reads the LATEST label from
   * here rather than from the closure it was built in.
   */
  const latest = useRef<{ hasTime: boolean }>({ hasTime: label !== null });
  latest.current = { hasTime: label !== null };
  /** Did this touch start in a block that can still scroll? Any nested one wins. */
  const blockOwns = useRef(false);
  const report = useCallback((owns: boolean) => {
    blockOwns.current ||= owns;
  }, []);

  const pan = useMemo(() => {
    /** Back to rest: on release, on termination, and after a completed swipe. */
    const settle = (): void => {
      Animated.spring(translateX, {
        toValue: 0,
        useNativeDriver: true,
        bounciness: 0,
      }).start();
    };
    return PanResponder.create({
      // MOVE-only: a touch that never travels is the row's own (taps, selection).
      onMoveShouldSetPanResponder: (_event, g) =>
        claimsPan(
          { dx: g.dx, dy: g.dy },
          latest.current.hasTime,
          blockOwns.current,
          rowMayClaim(axisRef.current.read()),
        ),
      onPanResponderGrant: () => {
        holding.current = true;
        axisRef.current.dispatch({ type: "rowClaim" });
        setClaimed(true);
      },
      onPanResponderMove: (_event, g) => {
        translateX.setValue(revealOffset(g.dx));
      },
      // The list is off while this row holds the lock, so nothing legitimate may
      // take the gesture: refusing is what keeps a drifting swipe a swipe. A
      // forced termination still fires `onPanResponderTerminate` below.
      onPanResponderTerminationRequest: () => false,
      onPanResponderRelease: () => {
        settle();
        setHeld(true);
        holding.current = false;
        axisRef.current.dispatch({ type: "fingerUp" });
      },
      onPanResponderTerminate: () => {
        settle();
        holding.current = false;
        axisRef.current.dispatch({ type: "fingerUp" });
      },
    });
  }, [translateX]);
  // A row unmounted mid-drag (its cell recycled) must not leave the list locked.
  useEffect(
    () => () => {
      if (holding.current) {
        axisRef.current.dispatch({ type: "fingerUp" });
      }
    },
    [],
  );

  return (
    <View style={styles.frame}>
      {/* Absolutely positioned INSIDE the frame at its right edge, and a SIBLING
          BEFORE the translating view: it can never change the row's height (so
          the follow machinery sees no growth), and the opaque row covers it until
          the swipe gives up that strip. */}
      <View pointerEvents="none" style={styles.label}>
        <Text
          maxFontSizeMultiplier={1}
          numberOfLines={1}
          style={[typography.mono, { color: palette.sec }]}
        >
          {label ?? ""}
        </Text>
      </View>
      <Animated.View
        style={[{ backgroundColor: palette.page }, { transform: [{ translateX }] }]}
        {...pan.panHandlers}
        onTouchStartCapture={(event) => {
          // A new FIRST finger only: a second one must not reset a live touch.
          if (event.nativeEvent.touches.length <= 1) {
            blockOwns.current = false;
            setClaimed(false);
            setHeld(false);
          }
        }}
      >
        <HScrollOwnership.Provider value={report}>{children}</HScrollOwnership.Provider>
      </Animated.View>
      {/* Inert, and absolute (no layout space): the row springs back on release,
          so a flow needs a mark that outlives the gesture. */}
      {claimed ? (
        <View
          testID={`row-${row.key}-time-claimed`}
          accessible
          pointerEvents="none"
          style={styles.mark}
        />
      ) : null}
      {/* Set on RELEASE only: a swipe that was granted and then terminated
          leaves it absent, which is what the drift flow asserts. */}
      {held ? (
        <View
          testID={`row-${row.key}-time-held`}
          accessible
          pointerEvents="none"
          style={styles.mark}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  /** Clipped: the row translating left must not draw past its own cell. */
  frame: { overflow: "hidden" },
  mark: { position: "absolute", width: 1, height: 1 },
  label: {
    position: "absolute",
    right: 0,
    width: REVEAL,
    top: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
});
