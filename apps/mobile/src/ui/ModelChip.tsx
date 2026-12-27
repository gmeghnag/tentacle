/**
 * The composer's model pill (docs/feat/mobile-model-chip.md, owner variant A): a
 * filled pill in the tint of the «+» and mic circles, 32 pt high, the model's
 * short name in `label` and its `:tag` dimmed — no chevron, no lock. Locked
 * (the session cannot switch): everything dimmed, STILL tappable (the tap says
 * why). What it says and its width are `model-chip.ts`'s; this only draws.
 */
import type { JSX } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { ModelChipView } from "../model-chip.ts";
import { DENSE_FONT_SCALE, type Palette, typography } from "../theme.ts";
import { Text } from "./Text.tsx";

export interface ModelChipProps {
  readonly palette: Palette;
  readonly view: ModelChipView;
  readonly maxWidth: number;
  readonly onPress: () => void;
  /** The press's start and end (release or cancel): the composer holds a blur meanwhile. */
  readonly onPressIn?: () => void;
  readonly onPressOut?: () => void;
}

export function ModelChip({
  palette,
  view,
  maxWidth,
  onPress,
  onPressIn,
  onPressOut,
}: ModelChipProps): JSX.Element | null {
  if (!view.visible) {
    return null;
  }
  const dim = view.locked ? 0.55 : 1;
  return (
    <Pressable
      testID="composer-model-chip"
      accessibilityRole="button"
      accessibilityLabel={view.accessibilityLabel}
      onPress={onPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      hitSlop={6}
      style={{ maxWidth, flexShrink: 1 }}
    >
      <View style={[styles.pill, { backgroundColor: palette.accentSoft, opacity: dim }]}>
        <Text
          testID="composer-model-chip-name"
          maxFontSizeMultiplier={DENSE_FONT_SCALE}
          numberOfLines={1}
          ellipsizeMode="tail"
          style={[typography.footnote, styles.name, { color: palette.label }]}
        >
          {view.name}
        </Text>
        {view.qualifier === undefined ? null : (
          <Text
            maxFontSizeMultiplier={DENSE_FONT_SCALE}
            numberOfLines={1}
            style={[typography.footnote, styles.qualifier, { color: palette.sec }]}
          >
            {view.qualifier}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: {
    minHeight: 32,
    borderRadius: 16,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  // The name gives way first (tail «…»); the short qualifier keeps its width.
  name: { flexShrink: 1 },
  qualifier: { flexShrink: 0 },
});
