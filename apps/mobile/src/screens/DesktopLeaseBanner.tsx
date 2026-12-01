/**
 * The desktop control banner (docs/feat/desktop-control-d4.md): a dumb renderer
 * of `desktop-lease-view.ts`. Compact (2A): one row, tap to open. Expanded (2B):
 * the window's live picture, +10 min and Stop. `onExtend` is bound to the
 * button's `onPress` and nothing else.
 *
 * testIDs: `desktop-banner`, `desktop-banner-toggle`, `desktop-banner-thumb`,
 * `desktop-banner-extend`, `desktop-banner-stop`.
 */
import type { JSX } from "react";
import { Image, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import {
  type DesktopBanner,
  type DesktopBannerView,
  pictureHeight,
} from "../desktop-lease-view.ts";
import { DENSE_FONT_SCALE, type Palette, radius, size, typography } from "../theme.ts";
import { Text } from "../ui/Text.tsx";

/** The box's margin and padding, both sides: what the picture does not get. */
const BOX_CHROME = 48;
const THUMB_MAX = 220;

export interface DesktopLeaseBannerProps {
  readonly palette: Palette;
  readonly view: DesktopBannerView;
  readonly actions: Pick<DesktopBanner, "toggle" | "stop" | "extend">;
}

export function DesktopLeaseBanner({
  palette,
  view,
  actions,
}: DesktopLeaseBannerProps): JSX.Element {
  const { width } = useWindowDimensions();
  if (view.kind === "ended") {
    return (
      <View testID="desktop-banner" style={[styles.box, { backgroundColor: palette.fill }]}>
        <Text style={[typography.footnote, { color: palette.label }]}>{view.note}</Text>
      </View>
    );
  }
  return (
    <View testID="desktop-banner" style={[styles.box, { backgroundColor: palette.fill }]}>
      <Pressable
        testID="desktop-banner-toggle"
        accessibilityRole="button"
        accessibilityLabel={`Controlling ${view.app}, ${view.left} left`}
        accessibilityState={{ expanded: view.expanded }}
        onPress={() => actions.toggle()}
        style={styles.row}
      >
        <View style={styles.flex}>
          <Text numberOfLines={1} style={[typography.headline, { color: palette.label }]}>
            {`Controlling ${view.app} · ${view.left} left`}
          </Text>
          <Text numberOfLines={1} style={[typography.footnote, { color: palette.sec }]}>
            {view.title}
          </Text>
        </View>
        <Text style={[typography.headline, { color: palette.sec }]}>
          {view.expanded ? "⌃" : "⌄"}
        </Text>
      </Pressable>
      {view.note === null ? null : (
        <Text style={[typography.footnote, { color: palette.label }]}>{view.note}</Text>
      )}
      {view.expanded ? (
        <>
          <Text numberOfLines={1} style={[typography.footnote, { color: palette.sec }]}>
            {view.holder}
          </Text>
          {view.thumbnail === null ? (
            <Text style={[typography.footnote, { color: palette.sec }]}>No picture yet</Text>
          ) : (
            <Image
              testID="desktop-banner-thumb"
              accessibilityLabel={`The ${view.app} window now`}
              source={{ uri: view.thumbnail.uri }}
              resizeMode="contain"
              style={[
                styles.thumb,
                { height: pictureHeight(width - BOX_CHROME, view.thumbnail, THUMB_MAX) },
              ]}
            />
          )}
          <View style={styles.buttons}>
            <Pressable
              testID="desktop-banner-extend"
              accessibilityRole="button"
              accessibilityLabel="Add 10 minutes"
              accessibilityState={{ disabled: !view.canExtend }}
              disabled={!view.canExtend}
              onPress={() => void actions.extend({ leaseId: view.leaseId, seen: view.seen })}
              style={[styles.button, { backgroundColor: palette.bg }]}
            >
              <Text
                maxFontSizeMultiplier={DENSE_FONT_SCALE}
                style={[
                  typography.headline,
                  { color: view.canExtend ? palette.label : palette.sec },
                ]}
              >
                +10 min
              </Text>
            </Pressable>
            <Pressable
              testID="desktop-banner-stop"
              accessibilityRole="button"
              accessibilityLabel="Stop controlling the window"
              accessibilityState={{ disabled: !view.canStop }}
              disabled={!view.canStop}
              onPress={() => void actions.stop(view.leaseId)}
              style={[styles.button, { backgroundColor: palette.bg }]}
            >
              <Text
                maxFontSizeMultiplier={DENSE_FONT_SCALE}
                style={[typography.headline, { color: palette.red }]}
              >
                Stop
              </Text>
            </Pressable>
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  box: { marginHorizontal: 12, marginVertical: 4, borderRadius: radius.tile, padding: 12, gap: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  thumb: { width: "100%" },
  buttons: { flexDirection: "row", gap: 12 },
  button: {
    flex: 1,
    minHeight: size.bigButton,
    borderRadius: size.bigButton / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
