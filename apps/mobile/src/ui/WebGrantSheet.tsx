/**
 * The connect-a-browser sheet (docs/feat/web-grant-pairing.md §5, owner pick
 * 3A): a DUMB renderer of `WebGrantSheetView` (`web-grant-sheet.ts` decides
 * everything). A foreign origin's warning is an icon AND words, never colour
 * alone (the owner is colour-blind).
 */
import type { JSX } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { type Palette, typography } from "../theme.ts";
import type { SheetChoice, WebGrantSheetView } from "../web-grant-sheet.ts";
import { Icon } from "./Icon.tsx";
import { PillButton } from "./PillButton.tsx";
import { Text } from "./Text.tsx";
import { Toggle } from "./Toggle.tsx";

export interface WebGrantSheetProps {
  readonly palette: Palette;
  readonly view: WebGrantSheetView;
  readonly notice?: string;
  readonly busy: boolean;
  readonly onToggle: (which: "computer" | "session") => void;
  readonly onComputer: (id: string) => void;
  readonly onSession: (id: string) => void;
  readonly onScope: (id: string) => void;
  readonly onDuration: (id: string) => void;
  /** The per-grant auto-accept switch (`docs/feat/web-grant-auto-accept.md`). */
  readonly onAutoAccept: (on: boolean) => void;
  readonly onConnect: () => void;
  readonly onCancel: () => void;
}

function Choices({
  palette,
  choices,
  onPick,
  testID,
}: {
  readonly palette: Palette;
  readonly choices: readonly SheetChoice[];
  readonly onPick: (id: string) => void;
  readonly testID: string;
}): JSX.Element {
  return (
    <View style={styles.choices}>
      {choices.map((c) => (
        <Pressable
          key={c.id}
          testID={`${testID}-${c.id}`}
          accessibilityRole="button"
          accessibilityState={{ selected: c.selected }}
          onPress={() => onPick(c.id)}
          style={[styles.choice, { borderColor: palette.sep }]}
        >
          {c.selected ? <Icon name="checkmark" size={14} color={palette.label} /> : null}
          <Text style={[typography.subhead, { color: palette.label }]}>{c.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function WebGrantSheet(props: WebGrantSheetProps): JSX.Element {
  const { palette, view } = props;
  const cancel = (
    <PillButton
      key="cancel"
      palette={palette}
      kind="secondary"
      label="Cancel"
      testID="web-grant-cancel"
      onPress={props.onCancel}
    />
  );
  const connect = (
    <PillButton
      key="connect"
      palette={palette}
      kind={view.warning ? "destructive" : "primary"}
      label={view.primary.label}
      disabled={!view.primary.enabled || props.busy}
      busy={props.busy}
      testID="web-grant-connect"
      onPress={props.onConnect}
    />
  );
  return (
    <View style={[styles.card, { backgroundColor: palette.card }]} testID="web-grant-sheet">
      <Text style={[typography.headline, { color: palette.label }]}>Connect a browser</Text>
      {view.warning ? (
        <View
          testID="web-grant-warning"
          style={[styles.warning, { backgroundColor: palette.warnBg }]}
        >
          <Icon name="exclamationmark.triangle" size={18} color={palette.label} />
          <Text style={[typography.subhead, styles.flex, { color: palette.label }]}>
            {view.warning.text}
          </Text>
        </View>
      ) : null}
      {view.rows.map((row) => (
        <View key={row.key}>
          <Pressable
            testID={`web-grant-row-${row.key}`}
            disabled={row.expandable === undefined}
            onPress={() => row.expandable && props.onToggle(row.expandable)}
            style={[styles.row, { borderColor: palette.sep }]}
          >
            <Text style={[typography.subhead, { color: palette.sec }]}>{row.label}</Text>
            <View style={styles.value}>
              <Text style={[typography.body, { color: palette.label }]} numberOfLines={2}>
                {row.value}
              </Text>
              {row.note ? (
                <Text style={[typography.footnote, { color: palette.sec }]}>{row.note}</Text>
              ) : null}
            </View>
          </Pressable>
          {row.key === "computer" && view.expanded === "computer" ? (
            <Choices
              palette={palette}
              choices={view.computerChoices}
              onPick={props.onComputer}
              testID="web-grant-computer"
            />
          ) : null}
          {row.key === "session" && view.expanded === "session" ? (
            <Choices
              palette={palette}
              choices={view.sessionChoices}
              onPick={props.onSession}
              testID="web-grant-session"
            />
          ) : null}
          {row.key === "access" ? (
            <>
              <Choices
                palette={palette}
                choices={view.scopes}
                onPick={props.onScope}
                testID="web-grant-scope"
              />
              {view.autoAccept === undefined ? null : (
                <Pressable
                  testID="web-grant-auto-accept"
                  accessibilityRole="switch"
                  accessibilityLabel={view.autoAccept.label}
                  accessibilityState={{ checked: view.autoAccept.on }}
                  onPress={() => props.onAutoAccept(!view.autoAccept?.on)}
                  style={[styles.autoAccept, { borderColor: palette.sep }]}
                >
                  <View style={styles.flex}>
                    <Text style={[typography.body, { color: palette.label }]}>
                      {view.autoAccept.label}
                    </Text>
                    <Text style={[typography.footnote, { color: palette.sec }]}>
                      {view.autoAccept.detail}
                    </Text>
                  </View>
                  {/* The state as a WORD; the switch only reinforces it. */}
                  <Text style={[typography.subhead, { color: palette.sec }]}>
                    {view.autoAccept.on ? "On" : "Off"}
                  </Text>
                  <Toggle
                    palette={palette}
                    testID="web-grant-auto-accept-toggle"
                    accessibilityLabel={view.autoAccept.label}
                    value={view.autoAccept.on}
                    onValueChange={(on) => props.onAutoAccept(on)}
                  />
                </Pressable>
              )}
            </>
          ) : null}
          {row.key === "duration" ? (
            <Choices
              palette={palette}
              choices={view.durations}
              onPick={props.onDuration}
              testID="web-grant-duration"
            />
          ) : null}
        </View>
      ))}
      {view.sasLine ? (
        <Text testID="web-grant-sas" style={[typography.headline, { color: palette.label }]}>
          {view.sasLine}
        </Text>
      ) : null}
      {props.notice ? (
        <Text testID="web-grant-notice" style={[typography.subhead, { color: palette.label }]}>
          {props.notice}
        </Text>
      ) : null}
      {view.primary.reason ? (
        <Text testID="web-grant-reason" style={[typography.subhead, { color: palette.sec }]}>
          {view.primary.reason}
        </Text>
      ) : null}
      {view.note ? (
        <Text style={[typography.footnote, { color: palette.sec }]}>{view.note}</Text>
      ) : null}
      <View style={styles.buttons}>{view.cancelFirst ? [cancel, connect] : [connect, cancel]}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, padding: 16, gap: 8 },
  warning: { flexDirection: "row", gap: 8, padding: 12, borderRadius: 12 },
  flex: { flex: 1 },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  value: { flex: 1, alignItems: "flex-end" },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingVertical: 8 },
  autoAccept: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  choice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  buttons: { gap: 8, marginTop: 12 },
});
