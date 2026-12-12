/**
 * A shown scene's run capsule (docs/feat/scene3d-motion-phone.md OD5/OD6, owner
 * variant A), shared by the row and the full screen. Render only:
 * `scene3dLiveChrome` (→ core `motionControls` / `physicsControls`) decides
 * which buttons and chips show and which chip is lit.
 *
 * - ONE glass capsule: the run buttons (▶ Avvia · ❚❚ Pausa · ↻ Ricomincia)
 *   above; for a motion scene a hairline, then the speed chips below («Lento ·
 *   Normale · Veloce»). Two rows: one does not fit 360 pt.
 * - The lit chip: ✓ + bold + fill (never colour alone: the owner is colour-blind).
 * - The grey caption («al rallentatore 1/25 · 3000 giri/min reali») is the
 *   chip row's VoiceOver `adjustable`: swipe up/down = «Più veloce»/«Più lento».
 *   The chips stay separate buttons (an accessible container would hide them).
 */
import type {
  MotionSpeedChip,
  PhysicsButton,
  Scene3dMotionSpeed,
  Scene3dPhysicsAction,
} from "@tentacle/core";
import type { JSX } from "react";
import { Pressable, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import type { Scene3dUiWords } from "../../scene3d-display.ts";
import type { Palette } from "../../theme.ts";
import { Text } from "../Text.tsx";

export function Scene3dRunCapsule(p: {
  readonly buttons: readonly PhysicsButton[];
  readonly speeds: readonly MotionSpeedChip[];
  readonly words: Scene3dUiWords;
  readonly palette: Palette;
  readonly background: string;
  readonly testID: string;
  /** The full screen's larger type. */
  readonly large?: boolean;
  readonly style?: StyleProp<ViewStyle>;
  readonly onAction: (action: Scene3dPhysicsAction) => void;
  readonly onSpeed: (speed: Scene3dMotionSpeed) => void;
}): JSX.Element | null {
  const { words, palette } = p;
  if (p.buttons.length === 0 && p.speeds.length === 0) return null;
  const text = [p.large ? styles.textLarge : styles.text, { color: palette.label }];
  return (
    <View style={[styles.capsule, { backgroundColor: p.background }, p.style]}>
      <View style={styles.row}>
        {p.buttons.map((b) => (
          <Pressable
            key={b.action}
            testID={`${p.testID}-physics-${b.action}`}
            accessibilityRole="button"
            accessibilityLabel={words[b.action]}
            onPress={() => p.onAction(b.action)}
            hitSlop={6}
            style={styles.button}
          >
            <Text style={text}>{`${b.glyph} ${words[b.action]}`}</Text>
          </Pressable>
        ))}
      </View>
      {p.speeds.length === 0 ? null : (
        <>
          <View style={[styles.hairline, { backgroundColor: palette.sep }]} />
          <View style={styles.row}>
            {p.speeds.map((s) => (
              <Pressable
                key={s.speed}
                testID={`${p.testID}-speed-${s.speed}`}
                accessibilityRole="button"
                accessibilityLabel={s.label}
                accessibilityState={{ selected: s.lit }}
                onPress={() => p.onSpeed(s.speed)}
                hitSlop={4}
                style={[styles.chip, s.lit ? { backgroundColor: palette.fill } : null]}
              >
                <Text style={[...text, s.lit ? styles.lit : null]}>
                  {s.lit ? `✓ ${s.label}` : s.label}
                </Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
    </View>
  );
}

/** The grey caption under the box; VoiceOver adjusts the speed on it. */
export function Scene3dMotionCaption(p: {
  readonly caption: string;
  readonly speeds: readonly MotionSpeedChip[];
  readonly words: Scene3dUiWords;
  readonly palette: Palette;
  readonly testID: string;
  readonly style?: StyleProp<ViewStyle>;
  readonly onStep: (step: 1 | -1) => void;
}): JSX.Element {
  const lit = p.speeds.find((s) => s.lit)?.label ?? "";
  return (
    <View
      testID={p.testID}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={p.caption}
      accessibilityValue={{ text: lit }}
      accessibilityActions={[
        { name: "increment", label: p.words.faster },
        { name: "decrement", label: p.words.slower },
      ]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "increment") p.onStep(1);
        else if (e.nativeEvent.actionName === "decrement") p.onStep(-1);
      }}
      style={p.style}
    >
      <Text style={[styles.caption, { color: p.palette.sec }]}>{p.caption}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  capsule: { borderRadius: 14, paddingHorizontal: 4, paddingVertical: 2, alignItems: "center" },
  row: { flexDirection: "row", justifyContent: "center", gap: 2 },
  hairline: { alignSelf: "stretch", height: StyleSheet.hairlineWidth, marginVertical: 2 },
  button: { paddingHorizontal: 8, paddingVertical: 5 },
  chip: { borderRadius: 12, paddingHorizontal: 9, paddingVertical: 4 },
  text: { fontSize: 13 },
  textLarge: { fontSize: 14 },
  lit: { fontWeight: "700" },
  caption: { fontSize: 13, textAlign: "center" },
});
