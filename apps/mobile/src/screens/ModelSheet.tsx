/**
 * The Model sheet (docs/feat/model-providers-s2.md D6, variant 3 «Albero»):
 * per provider a head, then its models; the one in use says `✓ in use`. An RN
 * `Modal` opened from Commands through Rename's `afterDismiss` path (a Modal may
 * not open while a native sheet is up, F6b).
 *
 * RENDER ONLY (AGENTS §7): `model-picker.ts` decides the rows, what a tap sends
 * and when a tap does nothing; this maps its view to elements.
 */
import type { JSX } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { ModelSheetItem, ModelSheetView } from "../model-picker.ts";
import { DENSE_FONT_SCALE, type Palette, radius, space, typography } from "../theme.ts";
import { Text, TextInput } from "../ui/Text.tsx";

export interface ModelSheetProps {
  readonly palette: Palette;
  /** `null`: the sheet is closed (nothing is drawn). */
  readonly view: ModelSheetView | null;
  readonly onFilter: (text: string) => void;
  readonly onChoose: (index: number) => void;
  readonly onClose: () => void;
}

function Item({
  item,
  view,
  palette,
  onChoose,
}: {
  readonly item: ModelSheetItem;
  readonly view: ModelSheetView;
  readonly palette: Palette;
  readonly onChoose: (index: number) => void;
}): JSX.Element {
  if (item.kind === "head") {
    return (
      <View style={styles.head}>
        <Text style={[typography.headline, { color: palette.label }]}>
          {item.local ? "⌂ " : "☁ "}
          {item.name}
        </Text>
        <Text style={[typography.footnote, { color: palette.sec }]}>{item.footnote}</Text>
        {item.hint === undefined ? null : (
          <Text style={[typography.footnote, { color: palette.sec }]}>{item.hint}</Text>
        )}
      </View>
    );
  }
  if (item.kind === "more") {
    return (
      <Text style={[typography.footnote, styles.more, { color: palette.sec }]}>{item.text}</Text>
    );
  }
  return (
    <Pressable
      testID={`model-row-${item.index}`}
      accessibilityRole="button"
      accessibilityState={{ disabled: !view.enabled, selected: item.inUse }}
      disabled={!view.enabled}
      onPress={() => onChoose(item.index)}
      style={({ pressed }) => [
        styles.row,
        item.tall ? styles.tall : null,
        {
          backgroundColor: pressed ? palette.fill : "transparent",
          opacity: view.enabled ? 1 : 0.4,
        },
      ]}
    >
      <View style={styles.rowText}>
        <Text style={[typography.body, { color: palette.label }]} numberOfLines={1}>
          {item.title}
        </Text>
        {item.detail === "" ? null : (
          <Text style={[typography.footnote, { color: palette.sec }]} numberOfLines={1}>
            {item.detail}
          </Text>
        )}
      </View>
      {item.inUse ? (
        <Text
          testID={`model-in-use-${item.index}`}
          style={[typography.footnote, { color: palette.green }]}
        >
          ✓ in use
        </Text>
      ) : null}
    </Pressable>
  );
}

export function ModelSheet({
  palette,
  view,
  onFilter,
  onChoose,
  onClose,
}: ModelSheetProps): JSX.Element {
  return (
    <Modal visible={view !== null} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable
          accessibilityLabel="Dismiss"
          style={[StyleSheet.absoluteFill, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />
        <View testID="model-sheet" style={[styles.card, { backgroundColor: palette.sheet }]}>
          <View style={styles.title}>
            <Text
              maxFontSizeMultiplier={DENSE_FONT_SCALE}
              style={[typography.title3, { color: palette.label, flex: 1 }]}
            >
              Model
            </Text>
            <Pressable testID="model-sheet-close" accessibilityRole="button" onPress={onClose}>
              <Text style={[typography.body, { color: palette.accent }]}>Done</Text>
            </Pressable>
          </View>
          <TextInput
            testID="model-filter"
            accessibilityLabel="Filter models"
            style={[
              typography.body,
              styles.field,
              { color: palette.label, backgroundColor: palette.fill },
            ]}
            value={view?.filter ?? ""}
            onChangeText={onFilter}
            placeholder="Filter"
            placeholderTextColor={palette.sec}
            autoCapitalize="none"
            autoCorrect={false}
          />
          {view?.refusal === null || view?.refusal === undefined ? null : (
            <Text
              testID="model-refusal"
              style={[typography.footnote, styles.line, { color: palette.sec }]}
            >
              {view.refusal}
            </Text>
          )}
          {view?.error === null || view?.error === undefined ? null : (
            <Text
              testID="model-error"
              style={[typography.footnote, styles.line, { color: palette.orange }]}
            >
              {view.error}
            </Text>
          )}
          <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
            {view === null ? null : view.asking ? (
              <Text
                testID="model-asking"
                style={[typography.footnote, styles.line, { color: palette.sec }]}
              >
                Asking…
              </Text>
            ) : (
              view.items.map((item) => (
                <Item
                  key={item.key}
                  item={item}
                  view={view}
                  palette={palette}
                  onChoose={onChoose}
                />
              ))
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "flex-end" },
  card: {
    maxHeight: "75%",
    borderTopLeftRadius: radius.dialog,
    borderTopRightRadius: radius.dialog,
    paddingTop: 16,
    paddingBottom: 28,
    gap: 8,
  },
  title: { flexDirection: "row", alignItems: "center", paddingHorizontal: space.inset },
  field: { marginHorizontal: space.inset, borderRadius: radius.tile, padding: 10 },
  line: { paddingHorizontal: space.inset },
  list: { flexGrow: 0 },
  head: { paddingHorizontal: space.inset, paddingTop: 12, paddingBottom: 4 },
  more: { paddingHorizontal: space.inset, paddingVertical: 8 },
  row: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space.inset,
    gap: 8,
  },
  tall: { minHeight: 56 },
  rowText: { flex: 1 },
});
