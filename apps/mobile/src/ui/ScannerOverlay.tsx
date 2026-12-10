/**
 * Full-screen camera chrome: an absolute, edge-to-edge dark layer that gives
 * the scanner (absolute inside its nearest positioned parent) the whole screen,
 * plus a Cancel that stops the camera. Presentation only; rules live in
 * `scanner-layout.ts`.
 */
import type { JSX, ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { overlayCancelTop } from "../scanner-layout.ts";
import { type Palette, space } from "../theme.ts";
import { GlassButton } from "./GlassButton.tsx";

export interface ScannerOverlayProps {
  readonly palette: Palette;
  readonly testID: string;
  readonly closeTestID: string;
  readonly stop: () => void;
  readonly children: ReactNode;
}

export function ScannerOverlay({
  palette,
  testID,
  closeTestID,
  stop,
  children,
}: ScannerOverlayProps): JSX.Element {
  const insets = useSafeAreaInsets();
  return (
    <View testID={testID} style={[styles.overlay, { backgroundColor: palette.camera }]}>
      {children}
      <View style={[styles.bar, { top: overlayCancelTop(insets.top) }]}>
        <GlassButton
          testID={closeTestID}
          palette={palette}
          onDark
          label="Cancel"
          accessibilityLabel="Close camera"
          onPress={stop}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  bar: { position: "absolute", left: space.inset },
});
