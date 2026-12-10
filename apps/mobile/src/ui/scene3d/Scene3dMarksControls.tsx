/**
 * The scene's marks controls (docs/feat/scene3d-labels.md, owner variant B),
 * shared by the row and the full screen. Render only: `markControls`
 * (`@tentacle/core`) decides what shows and in which state.
 *
 * - The labels toggle: a round glass button, the tag icon full / struck through;
 *   when labels are off the word «Labels off» shows beside it (shape + word,
 *   never colour alone).
 * - The «Measures» chip: ruler icon; lit = ✓ + fill + bold (like a preset chip).
 */
import type { Scene3dMarkControls } from "@tentacle/core";
import type { JSX } from "react";
import { Pressable, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import type { Scene3dUiWords } from "../../scene3d-display.ts";
import type { Palette } from "../../theme.ts";
import { Icon } from "../Icon.tsx";
import { Text } from "../Text.tsx";

export function Scene3dLabelsToggle(p: {
  readonly control: NonNullable<Scene3dMarkControls["labels"]>;
  readonly words: Scene3dUiWords;
  readonly palette: Palette;
  readonly background: string;
  readonly testID: string;
  readonly style?: StyleProp<ViewStyle>;
  readonly onPress: () => void;
}): JSX.Element {
  const { control, words, palette } = p;
  return (
    <Pressable
      testID={p.testID}
      accessibilityRole="button"
      accessibilityLabel={control.on ? words.labelsOn : words.labelsOff}
      accessibilityState={{ selected: control.on }}
      onPress={p.onPress}
      hitSlop={10}
      style={[styles.toggle, { backgroundColor: p.background }, p.style]}
    >
      <Icon name={control.icon} color={palette.label} size={16} weight="regular" />
      {control.on ? null : (
        <Text testID={`${p.testID}-off`} style={[styles.word, { color: palette.label }]}>
          {words.labelsOff}
        </Text>
      )}
    </Pressable>
  );
}

export function Scene3dMeasuresChip(p: {
  readonly lit: boolean;
  readonly words: Scene3dUiWords;
  readonly palette: Palette;
  readonly testID: string;
  readonly onPress: () => void;
}): JSX.Element {
  const { lit, words, palette } = p;
  return (
    <View style={styles.row}>
      <View style={[styles.separator, { backgroundColor: palette.sep }]} />
      <Pressable
        testID={p.testID}
        accessibilityRole="button"
        accessibilityLabel={words.measures}
        accessibilityState={{ selected: lit }}
        onPress={p.onPress}
        style={[
          styles.chip,
          { borderColor: palette.sep },
          lit ? { backgroundColor: palette.fill, borderColor: palette.label } : null,
        ]}
      >
        {lit ? (
          <Text style={[styles.chipText, styles.lit, { color: palette.label }]}>✓</Text>
        ) : null}
        <Icon name="ruler" color={palette.label} size={13} weight={lit ? "semibold" : "regular"} />
        <Text style={[styles.chipText, { color: palette.label }, lit ? styles.lit : null]}>
          {words.measures}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  toggle: {
    height: 32,
    minWidth: 32,
    borderRadius: 16,
    paddingHorizontal: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  word: { fontSize: 13 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  separator: { width: StyleSheet.hairlineWidth, height: 18 },
  chip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 5,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  chipText: { fontSize: 13 },
  lit: { fontWeight: "700" },
});
