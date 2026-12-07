/**
 * The Model sheet (docs/feat/model-providers-s2.md D6, variant 3 «Albero»):
 * per provider a head, then its models; the one in use says `✓ in use`.
 *
 * It is drawn INSIDE the Commands sheet's own native route: opening the picker
 * swaps that sheet's CONTENT (`SheetsPane`) rather than presenting a second
 * one. An RN `Modal` queued behind the route's dismissal is dropped by iOS —
 * the sheet slides away and no picker appears (F6b; Review round 3, the
 * simulator flow `55-model-picker`).
 *
 * RENDER ONLY (AGENTS §7): `model-picker.ts` decides the rows, what a tap sends
 * and when a tap does nothing; this maps its view to elements.
 */
import type { JSX } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { ModelSheetItem, ModelSheetView } from "../model-picker.ts";
import type { ProfileSheetView } from "../profile-picker.ts";
import { DENSE_FONT_SCALE, type Palette, radius, space, typography } from "../theme.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { Text, TextInput } from "../ui/Text.tsx";

export interface ModelSheetProps {
  readonly palette: Palette;
  readonly view: ModelSheetView;
  readonly onFilter: (text: string) => void;
  /** The tapped row's KEY (never its position: `model-picker.ts`'s `pickForKey`). */
  readonly onChoose: (key: string) => void;
  readonly onClose: () => void;
  /** The «Model | Profile» control (docs/feat/model-providers-s4.md D7). */
  readonly onTab?: (tab: "model" | "profile") => void;
  /** The Profile segment's tapped row KEY (`profile-picker.ts`'s `profileForKey`). */
  readonly onChooseProfile?: (key: string) => void;
}

const SEGMENTS = [
  { id: "model", label: "Model" },
  { id: "profile", label: "Profile" },
] as const;

/** ToolsSheet's segmented control, drawn the same way (P10b: one sheet). */
function Segments({
  palette,
  tab,
  onTab,
}: {
  readonly palette: Palette;
  readonly tab: "model" | "profile";
  readonly onTab: (tab: "model" | "profile") => void;
}): JSX.Element {
  return (
    <View style={[styles.segments, { backgroundColor: palette.fill }]}>
      {SEGMENTS.map((segment) => {
        const on = segment.id === tab;
        return (
          <Pressable
            key={segment.id}
            testID={`model-segment-${segment.id}`}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            accessibilityLabel={segment.label}
            onPress={() => onTab(segment.id)}
            style={[styles.segment, on ? { backgroundColor: palette.card } : null]}
          >
            <Text
              maxFontSizeMultiplier={DENSE_FONT_SCALE}
              style={[
                typography.subhead,
                on ? styles.segmentOn : null,
                { color: on ? palette.label : palette.sec },
              ]}
            >
              {segment.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** The Profile segment's body: rows (✓ in use, words — never colour alone), or why not. */
function ProfileBody({
  palette,
  view,
  onChoose,
}: {
  readonly palette: Palette;
  readonly view: ProfileSheetView;
  readonly onChoose: (key: string) => void;
}): JSX.Element {
  return (
    <>
      {view.refusal === null ? null : (
        <Text
          testID="profile-refusal"
          style={[typography.footnote, styles.line, { color: palette.sec }]}
        >
          {view.refusal}
        </Text>
      )}
      {view.error === null ? null : (
        <Text
          testID="profile-error"
          style={[typography.footnote, styles.line, { color: palette.orange }]}
        >
          {view.error}
        </Text>
      )}
      {view.asking ? (
        <Text
          testID="profile-asking"
          style={[typography.footnote, styles.line, { color: palette.sec }]}
        >
          Asking…
        </Text>
      ) : (
        <View testID="profile-rows">
          {view.rows.map((row, index) => (
            <Pressable
              key={row.key}
              testID={`profile-row-${index}`}
              accessibilityRole="button"
              accessibilityState={{ disabled: !view.enabled, selected: row.inUse }}
              disabled={!view.enabled}
              onPress={() => onChoose(row.key)}
              style={({ pressed }) => [
                styles.row,
                styles.tall,
                {
                  backgroundColor: pressed ? palette.fill : "transparent",
                  opacity: view.enabled ? 1 : 0.4,
                },
              ]}
            >
              <View style={styles.rowText}>
                <Text style={[typography.body, { color: palette.label }]} numberOfLines={1}>
                  {row.title}
                </Text>
                <Text style={[typography.footnote, { color: palette.sec }]} numberOfLines={2}>
                  {row.subtitle}
                </Text>
              </View>
              {row.inUse ? (
                <Text
                  testID={`profile-in-use-${index}`}
                  style={[typography.footnote, { color: palette.green }]}
                >
                  ✓ in use
                </Text>
              ) : null}
            </Pressable>
          ))}
          {view.empty === null ? null : (
            <Text
              testID="profile-empty"
              style={[typography.footnote, styles.line, { color: palette.sec }]}
            >
              {view.empty}
            </Text>
          )}
        </View>
      )}
    </>
  );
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
  readonly onChoose: (key: string) => void;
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
      onPress={() => onChoose(item.key)}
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
  onTab,
  onChooseProfile,
}: ModelSheetProps): JSX.Element {
  const profiles = view.profiles;
  const onProfile = profiles !== undefined && view.tab === "profile";
  return (
    <Sheet
      palette={palette}
      title={onProfile ? "Profile" : "Model"}
      subtitle={onProfile ? "for this session" : "What answers this session"}
      testID="model-sheet"
      insetBottom={false}
      scroll
      native
      onClose={onClose}
      closeTestID="model-sheet-close"
      scrollTestID="model-scroll"
    >
      {profiles === undefined || onTab === undefined ? null : (
        <Segments palette={palette} tab={view.tab ?? "model"} onTab={onTab} />
      )}
      {onProfile ? (
        <ProfileBody palette={palette} view={profiles} onChoose={(key) => onChooseProfile?.(key)} />
      ) : (
        <ModelBody palette={palette} view={view} onFilter={onFilter} onChoose={onChoose} />
      )}
    </Sheet>
  );
}

/** The Model segment's body (S2 D6), as before. */
function ModelBody({
  palette,
  view,
  onFilter,
  onChoose,
}: {
  readonly palette: Palette;
  readonly view: ModelSheetView;
  readonly onFilter: (text: string) => void;
  readonly onChoose: (key: string) => void;
}): JSX.Element {
  return (
    <>
      <TextInput
        testID="model-filter"
        accessibilityLabel="Filter models"
        style={[
          typography.body,
          styles.field,
          { color: palette.label, backgroundColor: palette.fill },
        ]}
        value={view.filter}
        onChangeText={onFilter}
        placeholder="Filter"
        placeholderTextColor={palette.sec}
        autoCapitalize="none"
        autoCorrect={false}
      />
      {view.refusal === null ? null : (
        <Text
          testID="model-refusal"
          style={[typography.footnote, styles.line, { color: palette.sec }]}
        >
          {view.refusal}
        </Text>
      )}
      {view.error === null ? null : (
        <Text
          testID="model-error"
          style={[typography.footnote, styles.line, { color: palette.orange }]}
        >
          {view.error}
        </Text>
      )}
      {view.asking ? (
        <Text
          testID="model-asking"
          style={[typography.footnote, styles.line, { color: palette.sec }]}
        >
          Asking…
        </Text>
      ) : (
        <View testID="model-rows">
          {view.items.map((item) => (
            <Item key={item.key} item={item} view={view} palette={palette} onChoose={onChoose} />
          ))}
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  segments: {
    flexDirection: "row",
    marginHorizontal: space.inset,
    marginTop: space.inset,
    marginBottom: 8,
    padding: 3,
    borderRadius: radius.tile,
    gap: 3,
  },
  segment: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 32,
    borderRadius: radius.tile - 3,
  },
  segmentOn: { fontWeight: "600" },
  field: { marginHorizontal: space.inset, borderRadius: radius.tile, padding: 10 },
  line: { paddingHorizontal: space.inset },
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
