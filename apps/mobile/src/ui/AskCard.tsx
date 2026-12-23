/**
 * THE ask card (docs/fix/mobile-ask-surfaces.md D4): title · command box (4 rows,
 * the footer link) · `…  Deny  Allow once`, plus `AskOrigin`, the sheet's header
 * row. Drawn from `ask-card.ts`'s view-model; this file owns colours and spacing
 * only (no icon: the asker line is words, docs/feat/ask-asker-line.md). The
 * command scrolls inside the card when expanded, the actions sit OUTSIDE the
 * scroll so they stay reachable at any detent. Deny is grey (`fill`/`label`),
 * never red.
 * A desktop ask that may lend its window adds `Allow 10 min` and one dim caption
 * (`perm-caption`); which action carries the accent is the VIEW-MODEL's
 * `primary`, never guessed here (docs/feat/desktop-control-d4b.md).
 *
 * A danger option is a row under a separator (glyph + the word RISK + its
 * label); its second step replaces the actions with the risk, the fixed lines,
 * a hold button and Back (docs/feat/generic-ask-phone.md). No hue carries it.
 *
 * An option whose number is picked has its own band under the answers
 * (feat/desktop-whole-pc D9, variant B): the lengths in view, one outlined button.
 *
 * testIDs: `perm-<optionId>` (capsules, menu items, danger rows, the band's
 * button), `perm-band-pick`, `perm-pick-<value>`, `perm-menu`,
 * `perm-auto_accept`, `perm-browser_auto`, `perm-danger-confirm`, `perm-danger-back`,
 * `perm-danger-risk`, `perm-undrawn`, `perm-nothing`,
 * `perm-command-toggle`, `perm-guard-note`, `perm-also-asked`, `perm-caption`, `perm-arming`.
 */
import { type JSX, type ReactNode, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import type { AskAction, AskCardView, AskMenuItem } from "../ask-card.ts";
import { DENSE_FONT_SCALE, type Palette, size as SIZE, radius, typography } from "../theme.ts";
import { Icon } from "./Icon.tsx";
import { Text, TextInput } from "./Text.tsx";

type Asking = Extract<AskCardView, { kind: "asking" }>;

export interface AskCardProps {
  readonly palette: Palette;
  readonly view: Asking;
  readonly onAnswer: (optionId: AskAction["optionId"]) => void;
  readonly onMenu: (item: AskMenuItem) => void;
  /** A danger row was tapped: open its second step. */
  readonly onDanger: (optionId: string) => void;
  /** The second step's button was held, the press having started at `pressedAt`. */
  readonly onConfirmDanger: (pressedAt: number) => void;
  readonly onBack: () => void;
  /** The lease's minutes field changed (d4c OD5); drawn only when `view.leaseField`. */
  readonly onLeaseMinutes?: (text: string) => void;
  /** A length was tapped in the band (feat/desktop-whole-pc D9). */
  readonly onPick?: (value: number) => void;
  /** Extra rows under the command (the reply field, the auto-accept switch). */
  readonly children?: ReactNode;
}

/**
 * Who is asking (words · rest · age), centred. Not part of the card: the
 * permission sheet draws it in its header band (docs/feat/mobile-tool-toggles.md
 * OD9). `null` when the line says nothing (a lone main agent, ask-asker-line’s
 * rule), so the band itself is absent too.
 */
export function AskOrigin({
  palette,
  view,
}: { readonly palette: Palette; readonly view: Asking }): JSX.Element | null {
  const asker = view.origin.asker;
  if (asker === null) {
    return null;
  }
  return (
    <View style={styles.origin}>
      <Text numberOfLines={1} style={[typography.footnote, styles.shrink, { color: palette.sec }]}>
        <Text style={{ color: palette.label }}>{asker}</Text>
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
  onDanger,
  onConfirmDanger,
  onBack,
  onLeaseMinutes,
  onPick,
  children,
}: AskCardProps): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const pressedAt = useRef<number | null>(null);
  const preview = view.preview;
  const step = view.dangerStep;
  if (step !== null) {
    return (
      <View style={styles.card}>
        <Text accessibilityRole="header" style={[typography.title3, { color: palette.label }]}>
          {view.title}
        </Text>
        <View style={styles.riskRow}>
          <Icon name="exclamationmark.triangle" color={palette.label} size={16} />
          <Text style={[typography.footnote, { color: palette.label }]}>RISK</Text>
          <Text style={[typography.subhead, styles.shrink, { color: palette.label }]}>
            {step.label}
          </Text>
        </View>
        <Text testID="perm-danger-risk" style={[typography.body, { color: palette.label }]}>
          {step.risk}
        </Text>
        {step.lines.map((line) => (
          <Text key={line} style={[typography.footnote, { color: palette.sec }]}>
            {line}
          </Text>
        ))}
        {step.armed ? null : (
          <Text testID="perm-arming" style={[typography.footnote, { color: palette.sec }]}>
            Hold on…
          </Text>
        )}
        <Pressable
          testID="perm-danger-confirm"
          accessibilityRole="button"
          accessibilityLabel={step.confirm}
          accessibilityState={{ disabled: !step.armed }}
          disabled={!step.armed}
          // The sheet re-checks both times: this only measures the press.
          delayLongPress={step.holdMs + 50}
          onPressIn={() => {
            pressedAt.current = Date.now();
          }}
          onPressOut={() => {
            pressedAt.current = null;
          }}
          onLongPress={() => {
            if (pressedAt.current !== null) onConfirmDanger(pressedAt.current);
          }}
          style={({ pressed }) => [
            styles.hold,
            { borderColor: palette.label },
            pressed ? { backgroundColor: palette.fill } : undefined,
            step.armed ? undefined : styles.dimmed,
          ]}
        >
          <Text
            maxFontSizeMultiplier={DENSE_FONT_SCALE}
            style={[typography.headline, { color: palette.label }]}
          >
            {step.confirm}
          </Text>
        </Pressable>
        <Pressable
          testID="perm-danger-back"
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={onBack}
          style={[styles.hold, styles.borderless, { backgroundColor: palette.fill }]}
        >
          <Text style={[typography.headline, { color: palette.label }]}>Back</Text>
        </Pressable>
      </View>
    );
  }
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
      {view.guardNote === null ? null : (
        // decision-guard D10: the host's guard held it for the person. Words only.
        <Text testID="perm-guard-note" style={[typography.footnote, { color: palette.sec }]}>
          {view.guardNote}
        </Text>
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
              key={item.kind === "option" ? `o:${item.optionId}` : item.kind}
              testID={`perm-${item.kind === "option" ? item.optionId : item.kind}`}
              accessibilityRole="button"
              disabled={!view.armed && item.kind !== "auto_accept"}
              onPress={() => {
                setMenuOpen(false);
                onMenu(item);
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
      {view.band === null || onPick === undefined ? null : (
        <View
          testID="perm-band-pick"
          style={[
            styles.band,
            { borderTopColor: palette.sepSheet, borderBottomColor: palette.sepSheet },
          ]}
        >
          <Text style={[typography.headline, { color: palette.label }]}>{view.band.title}</Text>
          {view.band.detail === null ? null : (
            <Text style={[typography.footnote, { color: palette.sec }]}>{view.band.detail}</Text>
          )}
          <View
            accessibilityRole="radiogroup"
            style={[styles.lengths, { borderColor: palette.sepSheet }]}
          >
            {view.band.choices.map((choice, at) => (
              <Pressable
                key={choice.value}
                testID={`perm-pick-${choice.value}`}
                accessibilityRole="radio"
                accessibilityLabel={choice.label}
                accessibilityState={{ checked: choice.selected }}
                onPress={() => onPick(choice.value)}
                style={[
                  styles.length,
                  at === 0 ? undefined : [styles.lengthNext, { borderLeftColor: palette.sepSheet }],
                  choice.selected
                    ? { backgroundColor: palette.fill, borderBottomColor: palette.label }
                    : undefined,
                ]}
              >
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={DENSE_FONT_SCALE}
                  style={[
                    typography.subhead,
                    { color: choice.selected ? palette.label : palette.sec },
                  ]}
                >
                  {choice.label}
                </Text>
              </Pressable>
            ))}
          </View>
          <Pressable
            testID={`perm-${view.band.optionId}`}
            accessibilityRole="button"
            accessibilityLabel={view.band.action}
            accessibilityState={{ disabled: !view.armed }}
            disabled={!view.armed}
            onPress={() => view.band !== null && onAnswer(view.band.optionId)}
            style={({ pressed }) => [
              styles.hold,
              { borderColor: palette.label },
              pressed ? { backgroundColor: palette.fill } : undefined,
              view.armed ? undefined : styles.dimmed,
            ]}
          >
            <Text
              maxFontSizeMultiplier={DENSE_FONT_SCALE}
              style={[typography.headline, { color: palette.label }]}
            >
              {view.band.action}
            </Text>
          </Pressable>
        </View>
      )}
      {view.nothingDrawable === null ? null : (
        <Text testID="perm-nothing" style={[typography.subhead, { color: palette.label }]}>
          {view.nothingDrawable}
        </Text>
      )}
      {view.undrawnNote === null ? null : (
        <Text testID="perm-undrawn" style={[typography.footnote, { color: palette.sec }]}>
          {view.undrawnNote}
        </Text>
      )}
      {view.danger.length === 0 ? null : (
        <>
          <View style={[styles.separator, { backgroundColor: palette.sepSheet }]} />
          {view.danger.map((row) => (
            <Pressable
              key={row.optionId}
              testID={`perm-${row.optionId}`}
              accessibilityRole="button"
              accessibilityLabel={`Risk. ${row.label}`}
              accessibilityState={{ disabled: !view.armed }}
              disabled={!view.armed}
              onPress={() => onDanger(row.optionId)}
              style={[styles.riskRow, styles.dangerRow, view.armed ? undefined : styles.dimmed]}
            >
              <Icon name="exclamationmark.triangle" color={palette.label} size={16} />
              <Text style={[typography.footnote, { color: palette.label }]}>RISK</Text>
              <Text style={[typography.subhead, styles.shrink, { color: palette.label }]}>
                {row.label}
              </Text>
            </Pressable>
          ))}
        </>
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
  separator: { height: StyleSheet.hairlineWidth },
  riskRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  dangerRow: { minHeight: SIZE.capsule },
  hold: {
    minHeight: SIZE.bigButton,
    borderRadius: SIZE.bigButton / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
  },
  borderless: { borderWidth: 0 },
  // Edge to edge: a section of the sheet, not an inset card.
  band: {
    marginHorizontal: -20,
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 14,
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  lengths: { flexDirection: "row", borderWidth: StyleSheet.hairlineWidth },
  length: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderBottomWidth: 3,
    borderBottomColor: "transparent",
  },
  lengthNext: { borderLeftWidth: StyleSheet.hairlineWidth },
  minutesRow: { flexDirection: "row", alignItems: "center", gap: 8, justifyContent: "flex-end" },
  minutes: {
    minWidth: 56,
    borderRadius: radius.tile,
    paddingHorizontal: 10,
    paddingVertical: 6,
    textAlign: "center",
  },
});
