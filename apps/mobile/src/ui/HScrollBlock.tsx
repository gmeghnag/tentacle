/**
 * The ONE sideways `ScrollView` of a transcript cell
 * (docs/fix/mobile-hscroll-vs-time-swipe.md). Render only: whether a block owns
 * a pan is `row-swipe.ts`'s `canScrollOn`. It takes the normal
 * `ScrollViewProps`, and the caller's own handlers still run.
 *
 * - At touch start it tells the row (`HScrollOwnership`) whether it can still
 *   scroll: touch events come before the first move the row judges, and grant no
 *   responder.
 * - A `Pressable` ANCESTOR of a scroller is the JS responder from touch start,
 *   and iOS then refuses to scroll (measured, Step 0). A row's long-press is
 *   therefore handed down (`HScrollPress`) and wraps the scroller's CONTENT.
 * - With a `testID` it draws an inert 1×1 mark, `<testID>-scrolled`, once the
 *   block has moved: the only way a Maestro flow can tell that a swipe did it.
 */
import { type JSX, type ReactNode, createContext, useContext, useRef, useState } from "react";
import {
  Pressable,
  type PressableProps,
  ScrollView,
  type ScrollViewProps,
  StyleSheet,
  View,
} from "react-native";
import { type ScrollMetrics, canScrollOn } from "../row-swipe.ts";

/** A block's report to its row; a no-op outside a row. */
export const HScrollOwnership = createContext<(owns: boolean) => void>(() => {});

/** The enclosing long-press a block's content must answer itself. */
export const HScrollPress = createContext<Pick<
  PressableProps,
  "onLongPress" | "onPressOut" | "delayLongPress"
> | null>(null);

/** Text of a message that answers the row's long-press (the row itself no longer does). */
export function PressArea({ children }: { readonly children: ReactNode }): JSX.Element {
  const press = useContext(HScrollPress);
  return press === null ? <>{children}</> : <Pressable {...press}>{children}</Pressable>;
}

export function HScrollBlock({
  children,
  onLayout,
  onContentSizeChange,
  onScroll,
  onScrollEndDrag,
  onMomentumScrollEnd,
  onTouchStart,
  ...props
}: ScrollViewProps): JSX.Element {
  const report = useContext(HScrollOwnership);
  const press = useContext(HScrollPress);
  const metrics = useRef<ScrollMetrics>({ offset: 0, viewport: 0, content: 0 });
  const [scrolled, setScrolled] = useState(false);
  const moved = (offset: number): void => {
    metrics.current = { ...metrics.current, offset };
    // React skips the render while the boolean stays the same.
    setScrolled(offset > 1);
  };
  const scroller = (
    <ScrollView
      {...props}
      horizontal
      scrollEventThrottle={16}
      onTouchStart={(event) => {
        report(canScrollOn(metrics.current));
        onTouchStart?.(event);
      }}
      onLayout={(event) => {
        metrics.current = { ...metrics.current, viewport: event.nativeEvent.layout.width };
        onLayout?.(event);
      }}
      onContentSizeChange={(width, height) => {
        metrics.current = { ...metrics.current, content: width };
        onContentSizeChange?.(width, height);
      }}
      onScroll={(event) => {
        moved(event.nativeEvent.contentOffset.x);
        onScroll?.(event);
      }}
      onScrollEndDrag={(event) => {
        moved(event.nativeEvent.contentOffset.x);
        onScrollEndDrag?.(event);
      }}
      onMomentumScrollEnd={(event) => {
        moved(event.nativeEvent.contentOffset.x);
        onMomentumScrollEnd?.(event);
      }}
    >
      {press === null ? (
        children
      ) : (
        <Pressable {...press} accessible={false} style={styles.press}>
          {children}
        </Pressable>
      )}
    </ScrollView>
  );
  if (props.testID === undefined) {
    return scroller;
  }
  return (
    <>
      {scroller}
      {scrolled ? (
        <View
          testID={`${props.testID}-scrolled`}
          accessible
          pointerEvents="none"
          style={styles.mark}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  /** Stands in for the content container: a row, at least as wide as the box. */
  press: { flexDirection: "row", flexGrow: 1 },
  mark: { position: "absolute", width: 1, height: 1 },
});
