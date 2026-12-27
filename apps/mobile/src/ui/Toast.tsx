/**
 * A short toast above the composer (docs/feat/mobile-model-chip.md): the text is
 * the view's, the timer the controller's. Render-only.
 */
import type { JSX } from "react";
import { StyleSheet, View } from "react-native";
import { type Palette, typography } from "../theme.ts";
import { Text } from "./Text.tsx";

export function Toast({
  palette,
  text,
  testID,
}: { readonly palette: Palette; readonly text: string; readonly testID: string }): JSX.Element {
  return (
    <View style={styles.wrap} pointerEvents="none">
      <View
        testID={testID}
        accessibilityLiveRegion="polite"
        style={[styles.box, { backgroundColor: palette.fill, borderColor: palette.sep }]}
      >
        <Text style={[typography.caption, { color: palette.label }]}>{text}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", paddingBottom: 6 },
  box: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
});
