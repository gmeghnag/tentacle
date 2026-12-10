/**
 * The inline 3D scene (docs/feat/scene3d-phone-viewer.md, Row A): the mono
 * caption `Titolo · 3D`, the poster (4:3) on the conversation background with a
 * glass «Tocca per esplorare» pill and ⤢, then the preset chips (base chip
 * first, exactly one lit: filled + ✓ + bold, never hue alone). A tap on the
 * poster, ⤢ or a chip opens the full screen on that preset; ✕ returns here with
 * that preset lit and its poster asked for.
 *
 * It holds state only (the selected preset, the open full screen, the shown
 * description); `scene3d-row.ts`/`scene3d-display.ts` decide, the service renders.
 */
import { type JSX, useEffect, useState, useSyncExternalStore } from "react";
import { Image, Pressable, StyleSheet, View } from "react-native";
import { scene3dA11yEffect, scene3dBlockBody, scene3dUiWords } from "../../scene3d-display.ts";
import { scene3dRenderService } from "../../scene3d-render-expo.ts";
import type { Scene3dRowView } from "../../scene3d-row.ts";
import { MONO, type Palette } from "../../theme.ts";
import { Text } from "../Text.tsx";
import { useReduceMotion } from "../chart/ChartAppear.tsx";
import { Scene3dFullScreen } from "./Scene3dFullScreen.tsx";

export interface Scene3dBlockProps {
  readonly view: Extract<Scene3dRowView, { kind: "scene" }>;
  readonly palette: Palette;
  readonly width: number;
  readonly locale: string;
  readonly testID: string;
  /** Pick another preset for the row (the row re-derives its view). */
  readonly onSelect: (variant: number | null) => void;
}

export function Scene3dBlock({
  view,
  palette,
  width,
  locale,
  testID,
  onSelect,
}: Scene3dBlockProps): JSX.Element {
  const [open, setOpen] = useState<{ variant: number | null } | null>(null);
  const [describe, setDescribe] = useState(false);
  const reduceMotion = useReduceMotion();
  const words = scene3dUiWords(locale);
  const key = view.poster.key;
  const state = useSyncExternalStore(
    (listener) => scene3dRenderService.subscribe(key, listener),
    () => scene3dRenderService.state(key),
  );
  // The previous preset's poster stays until the new one lands.
  const [shown, setShown] = useState<string | null>(null);
  const body = scene3dBlockBody(state);
  const job = view.poster;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the job is a new object each render; its key is its identity
  useEffect(() => {
    scene3dRenderService.request(job);
  }, [job.key]);
  const doneUri = body.kind === "poster" ? body.uri : null;
  useEffect(() => {
    if (doneUri !== null) setShown(doneUri);
  }, [doneUri]);

  const height = Math.round((width * 3) / 4);
  const posterUri = body.kind === "poster" ? body.uri : body.kind === "loading" ? shown : null;
  return (
    <View style={styles.block}>
      {/* One accessible element (iOS hides its children's ids): the id names the
          state — `-poster` only once THIS preset's poster landed. */}
      <Pressable
        testID={`${testID}-${body.kind}`}
        accessible
        accessibilityRole="image"
        accessibilityLabel={view.a11yLabel}
        accessibilityActions={view.a11yActions.map((a) => ({ name: a.name, label: a.label }))}
        onAccessibilityAction={(event) => {
          const effect = scene3dA11yEffect(
            event.nativeEvent.actionName,
            view.a11yActions,
            view.selected,
          );
          if (effect === null) return;
          if ("describe" in effect) setDescribe((d) => !d);
          else setOpen({ variant: effect.open });
        }}
        onPress={() => setOpen({ variant: view.selected })}
        style={styles.press}
      >
        <Text numberOfLines={1} style={[styles.caption, { color: palette.sec }]}>
          {view.caption}
        </Text>
        <View style={[styles.box, { width, height, backgroundColor: palette.page }]}>
          {posterUri !== null ? (
            <>
              <Image source={{ uri: posterUri }} style={{ width, height }} resizeMode="cover" />
              <View style={[styles.pill, { backgroundColor: glass(palette) }]} pointerEvents="none">
                <Text style={[styles.pillText, { color: palette.label }]}>{words.explore}</Text>
              </View>
              <Pressable
                testID={`${testID}-expand`}
                accessibilityRole="button"
                accessibilityLabel={words.fullScreen}
                onPress={() => setOpen({ variant: view.selected })}
                hitSlop={10}
                style={[styles.expand, { backgroundColor: glass(palette) }]}
              >
                <Text style={[styles.expandText, { color: palette.label }]}>⤢</Text>
              </Pressable>
            </>
          ) : body.kind === "failed" ? (
            <View style={styles.center}>
              <Text style={[styles.note, { color: palette.sec }]}>{words.failed}</Text>
              <Pressable
                testID={`${testID}-describe`}
                accessibilityRole="button"
                onPress={() => setDescribe((d) => !d)}
                hitSlop={8}
              >
                <Text style={[styles.note, { color: palette.accent }]}>{words.describe}</Text>
              </Pressable>
            </View>
          ) : (
            <View style={[styles.center, styles.hairline, { borderColor: palette.sep }]}>
              <Text style={[styles.note, { color: palette.sec }]}>{words.loading}</Text>
            </View>
          )}
        </View>
      </Pressable>
      <View style={styles.chips}>
        {view.chips.map((c) => (
          <Pressable
            key={c.variant ?? "base"}
            testID={`${testID}-chip-${c.variant ?? "base"}`}
            accessibilityRole="button"
            accessibilityState={{ selected: c.lit }}
            onPress={() => setOpen({ variant: c.variant })}
            style={[
              styles.chip,
              { borderColor: palette.sep },
              c.lit ? { backgroundColor: palette.fill, borderColor: palette.label } : null,
            ]}
          >
            <Text style={[styles.chipText, { color: palette.label }, c.lit ? styles.lit : null]}>
              {c.lit ? `✓ ${c.label}` : c.label}
            </Text>
          </Pressable>
        ))}
      </View>
      {view.skippedNote === null ? null : (
        <Text
          testID={`${testID}-skipped`}
          style={[styles.note, styles.centerText, { color: palette.sec }]}
        >
          {view.skippedNote}
        </Text>
      )}
      {describe ? (
        <Text
          testID={`${testID}-description`}
          style={[styles.note, styles.centerText, { color: palette.label }]}
        >
          {view.a11yLabel}
        </Text>
      ) : null}
      {open === null ? null : (
        <Scene3dFullScreen
          view={view}
          variant={open.variant}
          words={words}
          palette={palette}
          reduceMotion={reduceMotion !== false}
          testID={`${testID}-full`}
          onClose={(variant) => {
            setOpen(null);
            if (variant !== view.selected) onSelect(variant);
          }}
        />
      )}
    </View>
  );
}

/** The glass behind the pill and ⤢: the page colour, translucent. */
function glass(palette: Palette): string {
  return /^#[0-9a-fA-F]{6}$/.test(palette.page) ? `${palette.page}cc` : palette.page;
}

const styles = StyleSheet.create({
  block: { paddingVertical: 8, alignItems: "center", gap: 8 },
  press: { alignItems: "center", gap: 8 },
  caption: { fontFamily: MONO, fontSize: 12, textAlign: "center" },
  box: { overflow: "hidden" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 16 },
  hairline: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pill: {
    position: "absolute",
    bottom: 10,
    alignSelf: "center",
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 14,
  },
  pillText: { fontSize: 13 },
  expand: {
    position: "absolute",
    top: 8,
    right: 8,
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  expandText: { fontSize: 16 },
  chips: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 },
  chip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  chipText: { fontSize: 13 },
  lit: { fontWeight: "700" },
  note: { fontSize: 13, textAlign: "center" },
  centerText: { alignSelf: "stretch", paddingHorizontal: 16 },
});
