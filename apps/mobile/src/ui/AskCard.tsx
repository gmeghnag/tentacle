/**
 * THE ask card (docs/fix/mobile-ask-surfaces.md D4): title · command box (4 rows,
 * the footer link) · `…  Deny  Allow once`, plus `AskOrigin`, the sheet's header
 * row. Drawn from `ask-card.ts`'s
 * view-model; this file owns colours, glyph art and spacing only. The command
 * scrolls inside the card when expanded, the actions sit OUTSIDE the scroll so
 * they stay reachable at any detent. Deny is grey (`fill`/`label`), never red.
 * A desktop ask that may lend its window adds `Allow 10 min` and one dim caption
 * (`perm-caption`); which action carries the accent is the VIEW-MODEL's
 * `primary`, never guessed here (docs/feat/desktop-control-d4b.md).
 *
 * testIDs: `perm-reject_once`, `perm-allow_once`, `perm-desktop_lease` (a question: `perm-reply`), `perm-menu`, `perm-<menuId>`,
 * `perm-command-toggle`, `perm-also-asked`, `perm-caption`, `perm-arming`.
 */
import { type JSX, type ReactNode, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { AskAction, AskCardView, AskMenuItem } from "../ask-card.ts";
import { DENSE_FONT_SCALE, type Palette, size as SIZE, radius, typography } from "../theme.ts";
import { Icon } from "./Icon.tsx";
import { MascotGlyph } from "./MascotGlyph.tsx";
import { Text, TextInput } from "./Text.tsx";

type Asking = Extract<AskCardView, { kind: "asking" }>;

export interface AskCardProps {
  readonly palette: Palette;
  readonly view: Asking;
  readonly onAnswer: (optionId: AskAction["optionId"]) => void;
  readonly onMenu: (id: AskMenuItem["id"]) => void;
  /** The lease's minutes field changed (d4c OD5); drawn only when `view.leaseField`. */
  readonly onLeaseMinutes?: (text: string) => void;
  /** Extra rows under the command (the reply field, the auto-accept switch). */
  readonly children?: ReactNode;
}

function OriginGlyph({
  view,
  color,
}: { readonly view: Asking; readonly color: string }): JSX.Element {
  return view.origin.glyph === "mascot" ? (
    <MascotGlyph color={color} size={18} />
  ) : (
    <Icon name={view.origin.glyph} color={color} size={17} />
  );
}

/**
 * Who is asking (glyph · lead · rest · age), centred. Not part of the card: the
 * permission sheet draws it in its header band (docs/feat/mobile-tool-toggles.md
 * OD9).
 */
export function AskOrigin({
  palette,
  view,
}: { readonly palette: Palette; readonly view: Asking }): JSX.Element {
  return (
    <View style={styles.origin}>
      <OriginGlyph view={view} color={palette.sec} />
      <Text numberOfLines={1} style={[typography.footnote, styles.shrink, { color: palette.sec }]}>
        <Text style={{ color: palette.label }}>{view.origin.lead}</Text>
        {view.origin.rest === "" ? "" : ` · ${view.origin.rest}`}
      </Text>
      {view.origin.age === null ? null : (
        <Text style={[typography.footnote, { color: palette.sec }]}>{view.origin.age}</Text>
      )}
    </View>
  );
}

export function AskCard({
  palette,
  view,
  onAnswer,
  onMenu,
  onLeaseMinutes,
  children,
}: AskCardProps): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const preview = view.preview;
  const rows = preview === null ? [] : expanded ? preview.expandedRows : preview.shown;
  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={[typography.title3, { color: palette.label }]}>
        {view.title}
      </Text>
      {preview === null ? null : (
        <View style={[styles.box, { backgroundColor: palette.codeOnSheet }]}>
          <ScrollView style={expanded ? styles.boxScroll : undefined} nestedScrollEnabled>
            {rows.map((row, at) => (
              <Text
                // biome-ignore lint/suspicious/noArrayIndexKey: a row's position is its identity
                key={at}
                style={[typography.monoInline, { color: palette.label }]}
              >
                {row === "" ? " " : row}
              </Text>
            ))}
            {expanded && preview.expandedCut > 0 ? (
              <Text style={[typography.footnote, { color: palette.sec }]}>
                {`… ${preview.expandedCut} more lines not shown`}
              </Text>
            ) : null}
          </ScrollView>
          {preview.more > 0 ? (
            <Pressable testID="perm-command-toggle" onPress={() => setExpanded((on) => !on)}>
              <Text style={[typography.footnote, { color: palette.accent }]}>
                {expanded ? "Show less" : `+${preview.more} lines · Show all`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}
      {view.alsoAsked === null ? null : (
        <Text testID="perm-also-asked" style={[typography.footnote, { color: palette.sec }]}>
          {`${view.alsoAsked} · the first answer wins`}
        </Text>
      )}
      {menuOpen && view.menu !== null ? (
        <View style={styles.menu}>
          {view.menu.map((item) => (
            <Pressable
              key={item.id}
              testID={`perm-${item.id}`}
              accessibilityRole="button"
              disabled={!view.armed && item.id !== "auto_accept"}
              onPress={() => {
                setMenuOpen(false);
                onMenu(item.id);
              }}
              style={[styles.menuItem, { backgroundColor: palette.fill }]}
            >
              <Text style={[typography.subhead, { color: palette.label }]}>
                {item.label.replaceAll("`", "")}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {children}
      {view.armed ? null : (
        <Text testID="perm-arming" style={[typography.footnote, { color: palette.sec }]}>
          Hold on…
        </Text>
      )}
      {view.leaseField === null || onLeaseMinutes === undefined ? null : (
        // The lease's duration, typed (docs/feat/desktop-control-d4c.md OD5):
        // prefilled 10; the button and the caption say the number in words.
        <View style={styles.minutesRow}>
          <Text style={[typography.subhead, { color: palette.label }]}>Lend for</Text>
          <TextInput
            testID="perm-lease-minutes"
            accessibilityLabel="Lease minutes, 1 to 240"
            keyboardType="number-pad"
            maxLength={3}
            value={view.leaseField.text}
            onChangeText={onLeaseMinutes}
            style={[
              typography.body,
              styles.minutes,
              { color: palette.label, backgroundColor: palette.fill },
            ]}
          />
          <Text style={[typography.subhead, { color: palette.label }]}>min</Text>
        </View>
      )}
      <View style={styles.actions}>
        {view.menu === null ? (
          <View style={styles.flex} />
        ) : (
          <Pressable
            testID="perm-menu"
            accessibilityRole="button"
            accessibilityLabel="More options"
            onPress={() => setMenuOpen((on) => !on)}
            style={[styles.more, { backgroundColor: palette.fill }]}
          >
            <Icon name="ellipsis" color={palette.label} size={16} />
          </Pressable>
        )}
        {view.actions.map((action) => {
          // The primary look, decided by the view-model (the LAST action — Allow
          // once, a question's «Answer…», or a desktop ask's «Allow 10 min»;
          // never Deny/Skip).
          const allow = action.primary;
          // The age guard, or (a lease) a minutes field that is not 1..240.
          const off = !view.armed || action.disabled === true;
          return (
            <Pressable
              key={action.optionId}
              testID={`perm-${action.optionId}`}
              accessibilityRole="button"
              accessibilityLabel={action.label.replaceAll("`", "")}
              accessibilityState={{ disabled: off }}
              // The age guard's own decision, read at the tap: `answer` ignores
              // what is too early, and the look says so.
              disabled={off}
              onPress={() => onAnswer(action.optionId)}
              style={({ pressed }) => [
                styles.capsule,
                { backgroundColor: allow ? palette.accentFill : palette.fill },
                off ? styles.dimmed : undefined,
                pressed ? { opacity: 0.7 } : undefined,
              ]}
            >
              <Text
                maxFontSizeMultiplier={DENSE_FONT_SCALE}
                style={[typography.headline, { color: allow ? palette.onAccent : palette.label }]}
              >
                {action.label.replaceAll("`", "")}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {view.caption === null ? null : (
        // ONE dim line under the actions (docs/feat/desktop-control-d4b.md D4):
        // what «Allow 10 min» lends. Display only — it sends nothing.
        <Text testID="perm-caption" style={[typography.footnote, { color: palette.sec }]}>
          {view.caption}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 32, gap: 12 },
  flex: { flex: 1 },
  shrink: { flexShrink: 1 },
  origin: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  box: { borderRadius: radius.tile, padding: 12, gap: 6 },
  boxScroll: { maxHeight: 280 },
  menu: { gap: 8 },
  menuItem: { borderRadius: radius.tile, paddingHorizontal: 14, paddingVertical: 10 },
  // Wraps: four actions (a desktop ask) do not fit one row on a 402 pt iPhone.
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 10,
    justifyContent: "flex-end",
  },
  more: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    marginRight: "auto",
  },
  capsule: {
    minHeight: SIZE.capsule,
    borderRadius: SIZE.capsule / 2,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  dimmed: { opacity: 0.4 },
  minutesRow: { flexDirection: "row", alignItems: "center", gap: 8, justifyContent: "flex-end" },
  minutes: {
    minWidth: 56,
    borderRadius: radius.tile,
    paddingHorizontal: 10,
    paddingVertical: 6,
    textAlign: "center",
  },
});
