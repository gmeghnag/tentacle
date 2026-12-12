/**
 * A row that swipes LEFT to reveal two actions (docs/feat/sessions-swipe.md,
 * mockup B): outline icons with the word under them, on the row's own
 * background, a hairline between. Render only (AGENTS §7): which pan is ours,
 * how far the row travels and where it snaps are `swipe-row.ts`'s; which
 * actions, `swipeActions`. RN `PanResponder` + `Animated` — no new native
 * dependency. The row is NARROWED (a right margin the width of the actions),
 * not translated, so its title keeps the left inset and ellipsizes. The gesture never fires an action: only a tap on one does.
 */
import { type JSX, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, View } from "react-native";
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
  children,
}: SwipeRowProps): JSX.Element {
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
        onMoveShouldSetPanResponder: (_event, g) => swipeClaims(g.dx, g.dy, openRef.current),
        onPanResponderGrant: () => setDragging(true),
        onPanResponderMove: (_event, g) =>
          reveal.setValue(swipeReveal(swipeOffset(g.dx, openRef.current))),
        onPanResponderRelease: (_event, g) => {
          const next = swipeRelease(g.dx, g.vx, openRef.current).open;
          setDragging(false);
          Animated.timing(reveal, {
            toValue: swipeRevealTo(next),
            duration: SNAP_MS,
            useNativeDriver: false,
          }).start();
          settledRef.current(next);
        },
        onPanResponderTerminate: () => {
          setDragging(false);
          Animated.timing(reveal, {
            toValue: swipeRevealTo(openRef.current),
            duration: SNAP_MS,
            useNativeDriver: false,
          }).start();
        },
      }),
    [reveal],
  );
  return (
    <View style={styles.root}>
      {open || dragging ? (
        <View style={[styles.actions, { backgroundColor: ground }]}>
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
