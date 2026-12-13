/**
 * A row that swipes LEFT to reveal two actions (docs/feat/sessions-swipe.md,
 * mockup B): outline icons with the word under them, on the row's own
 * background, a hairline between. Render only (AGENTS §7): which pan is ours,
 * how far the row travels and where it snaps are `swipe-row.ts`'s; which
 * actions, `swipeActions`. RN `PanResponder` + `Animated` — no new native
 * dependency. The row is NARROWED (a right margin the width of the actions),
 * not translated, so its title keeps the left inset and ellipsizes. The gesture never fires an action: only a tap on one does.
 *
 * One axis at a time (docs/fix/swipe-axis-lock.md): the row consults the screen's
 * axis lock before claiming, takes it on the grant, gives it back on release or
 * terminate, and holds the pan (`onPanResponderTerminationRequest: false`) while
 * it has it — the list is switched off meanwhile, so nothing legitimate asks.
 * The actions draw the row's own top hairline (`first` suppressed), so the
 * separator runs edge to edge instead of stopping where they begin.
 */
import { type JSX, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, View } from "react-native";
import { rowMayClaim } from "../axis-lock.ts";
import type { SwipeAction } from "../drawer-row-menu.ts";
import {
  SWIPE_ACTIONS_WIDTH,
  SWIPE_ACTION_WIDTH,
  swipeClaims,
  swipeOffset,
  swipeRelease,
  swipeReveal,
  swipeRevealTo,
} from "../swipe-row.ts";
import { DENSE_FONT_SCALE, type Palette, typography } from "../theme.ts";
import { useAxisLock } from "./AxisLock.tsx";
import { Icon } from "./Icon.tsx";
import { Text } from "./Text.tsx";

export interface SwipeRowProps {
  readonly palette: Palette;
  readonly actions: readonly SwipeAction[];
  /** This row's actions are showing (`SwipeState.open === id`). */
  readonly open: boolean;
  /** The band's ground: the row hides the actions under it. */
  readonly ground: string;
  /** A release settled the row open or closed. */
  readonly onSettled: (open: boolean) => void;
  /** A TAP on an action (the only thing that runs one). */
  readonly onAction: (action: SwipeAction) => void;
  /** A row action is in flight: the actions are drawn dimmed and ignore taps. */
  readonly busy?: boolean;
  /** The first row of its band: no hairline above it, and none over the actions. */
  readonly first?: boolean;
  readonly children: ReactNode;
}

const SNAP_MS = 180;

export function SwipeRow({
  palette,
  actions,
  open,
  ground,
  onSettled,
  onAction,
  busy = false,
  first = false,
  children,
}: SwipeRowProps): JSX.Element {
  const axis = useAxisLock();
  // The lock is read SYNCHRONOUSLY by the responder, which is built once: keep
  // the latest handle in a ref rather than in the memo's closure.
  const axisRef = useRef(axis);
  axisRef.current = axis;
  /** Does this row hold the lock right now? (gives it back on unmount) */
  const holding = useRef(false);
  const reveal = useRef(new Animated.Value(0)).current;
  const openRef = useRef(open);
  openRef.current = open;
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  // The actions exist only while they can be seen: open, or mid-drag.
  const [dragging, setDragging] = useState(false);
  const snap = (to: boolean): void => {
    Animated.timing(reveal, {
      toValue: swipeRevealTo(to),
      duration: SNAP_MS,
      useNativeDriver: false,
    }).start();
  };
  // The screen closed it (another row opened, a scroll, a tap): follow.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `snap` only reads the stable `reveal`.
  useEffect(() => {
    snap(open);
  }, [open]);
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, g) =>
          swipeClaims(g.dx, g.dy, openRef.current, rowMayClaim(axisRef.current.read())),
        onPanResponderGrant: () => {
          holding.current = true;
          axisRef.current.dispatch({ type: "rowClaim" });
          setDragging(true);
        },
        onPanResponderMove: (_event, g) =>
          reveal.setValue(swipeReveal(swipeOffset(g.dx, openRef.current))),
        // While the row holds the lock the list cannot scroll, so nothing
        // legitimate asks for the gesture; handing it back would leave a row
        // stuck off-axis. A FORCED termination still fires below.
        onPanResponderTerminationRequest: () => false,
        onPanResponderRelease: (_event, g) => {
          const next = swipeRelease(g.dx, g.vx, openRef.current).open;
          setDragging(false);
          Animated.timing(reveal, {
            toValue: swipeRevealTo(next),
            duration: SNAP_MS,
            useNativeDriver: false,
          }).start();
          settledRef.current(next);
          holding.current = false;
          axisRef.current.dispatch({ type: "fingerUp" });
        },
        onPanResponderTerminate: () => {
          setDragging(false);
          Animated.timing(reveal, {
            toValue: swipeRevealTo(openRef.current),
            duration: SNAP_MS,
            useNativeDriver: false,
          }).start();
          holding.current = false;
          axisRef.current.dispatch({ type: "fingerUp" });
        },
      }),
    [reveal],
  );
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
    <View style={styles.root}>
      {open || dragging ? (
        <View style={[styles.actions, { backgroundColor: ground }]}>
          {/* The row's own hairline is inset and stops at the narrowed edge:
              this one closes the gap over the actions. Joined, it reads as ONE
              line edge to edge (docs/fix/swipe-axis-lock.md, finding 1). */}
          {first ? null : <View style={[styles.separator, { backgroundColor: palette.sep }]} />}
          {actions.map((action, index) => {
            const color = action.kind === "delete" ? palette.red : palette.label;
            return (
              <Pressable
                key={action.kind}
                testID={action.testID}
                accessibilityRole="button"
                accessibilityLabel={action.label}
                disabled={busy}
                onPress={() => onAction(action)}
                style={({ pressed }) => [
                  styles.action,
                  index > 0 ? { borderLeftColor: palette.sep, borderLeftWidth: 0.5 } : null,
                  { opacity: busy ? 0.4 : pressed ? 0.6 : 1 },
                ]}
              >
                <View>
                  <Icon name={action.icon} color={color} size={22} weight="light" />
                  {action.badge === null ? null : (
                    <View style={[styles.badge, { backgroundColor: ground }]}>
                      <Icon name={action.badge} color={color} size={9} weight="bold" />
                    </View>
                  )}
                </View>
                <Text
                  numberOfLines={2}
                  maxFontSizeMultiplier={DENSE_FONT_SCALE}
                  style={[typography.caption, styles.word, { color }]}
                >
                  {action.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <Animated.View {...pan.panHandlers} style={{ backgroundColor: ground, marginRight: reveal }}>
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { overflow: "hidden" },
  separator: { position: "absolute", top: 0, left: 0, right: 0, height: StyleSheet.hairlineWidth },
  actions: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
    width: SWIPE_ACTIONS_WIDTH,
    flexDirection: "row",
  },
  action: {
    width: SWIPE_ACTION_WIDTH,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 4,
  },
  word: { textAlign: "center" },
  badge: { position: "absolute", right: -4, bottom: -2, borderRadius: 6, padding: 1 },
});
