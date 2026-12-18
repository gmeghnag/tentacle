/**
 * «Watch a window», drawn (docs/feat/desktop-live-view-phone.md): ONE modal for
 * the picker and the live picture — closing an iOS modal while another opens can
 * drop the second — portrait and landscape. A dumb renderer of
 * `desktop-view-model.ts`; every word comes with the view.
 *
 * Two layout rules, both pinned by `desktop-view-layout.test.ts`:
 * - the picture's box is MEASURED and its height handed to `DesktopLiveView`
 *   (a WebView's own `style` never sizes it, docs/fix/live-video-not-rendered.md);
 *   the page mounts only once that height is above 0;
 * - rotation changes `flexDirection` on the SAME tree, so the WebView is never
 *   remounted and the stream does not restart.
 *
 * testIDs: `desktop-view`, `desktop-view-picture`, `desktop-view-live`,
 * `desktop-view-over`, `desktop-view-close`, `desktop-view-row-<window>`.
 */
import { type JSX, useState } from "react";
import {
  type LayoutChangeEvent,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  DesktopView,
  DesktopWatchView,
  WatchMessage,
  WatchOver,
} from "../desktop-view-model.ts";
import { DENSE_FONT_SCALE, type Palette, size, space, typography } from "../theme.ts";
import { Icon, type IconName } from "../ui/Icon.tsx";
import { Text } from "../ui/Text.tsx";
import {
  FULL_SCREEN_ORIENTATIONS,
  FULL_SCREEN_PRESENTATION,
} from "../ui/chart/ChartFullScreen.tsx";
import { DesktopLiveView } from "./DesktopLiveView.tsx";

/** The strip's width beside a landscape picture (mockup 3C). */
export const STRIP_WIDTH = 230;

type Actions = Pick<
  DesktopView,
  | "refresh"
  | "pick"
  | "act"
  | "extend"
  | "close"
  | "stopAgent"
  | "setQuality"
  | "liveOffer"
  | "liveEvent"
>;
type Picker = Extract<DesktopWatchView, { kind: "picker" }>;
type Live = Extract<DesktopWatchView, { kind: "live" }>;

export interface DesktopViewScreenProps {
  readonly palette: Palette;
  readonly view: DesktopWatchView | null;
  readonly visible: boolean;
  readonly actions: Actions;
}

export function DesktopViewScreen({
  palette,
  view,
  visible,
  actions,
}: DesktopViewScreenProps): JSX.Element {
  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="fade"
      presentationStyle={FULL_SCREEN_PRESENTATION}
      supportedOrientations={[...FULL_SCREEN_ORIENTATIONS]}
      onRequestClose={() => actions.close()}
    >
      {view === null ? null : view.kind === "picker" ? (
        <PickerScreen palette={palette} view={view} actions={actions} />
      ) : (
        <LiveScreen palette={palette} view={view} actions={actions} />
      )}
    </Modal>
  );
}

interface PartProps<V> {
  readonly palette: Palette;
  readonly view: V;
  readonly actions: Actions;
}

function PickerScreen({ palette, view, actions }: PartProps<Picker>): JSX.Element {
  const insets = useSafeAreaInsets();
  const { body } = view;
  const footer = body.kind === "list" || body.kind === "empty" ? body.footer : null;
  return (
    <View
      testID="desktop-view"
      style={[
        styles.page,
        {
          backgroundColor: palette.page,
          paddingTop: insets.top,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      <View style={[styles.header, { borderBottomColor: palette.sep }]}>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={[typography.headline, styles.flex, { color: palette.label }]}
        >
          {view.title}
        </Text>
        <HeaderButton
          testID="desktop-view-refresh"
          icon="arrow.clockwise"
          label={view.refreshLabel}
          palette={palette}
          onPress={() => actions.refresh()}
        />
        <HeaderButton
          testID="desktop-view-close"
          icon="xmark"
          label={view.closeLabel}
          palette={palette}
          onPress={() => actions.close()}
        />
      </View>
      {view.line === null ? null : (
        <Text
          testID="desktop-view-line"
          style={[typography.footnote, styles.line, { color: palette.label }]}
        >
          {view.line}
        </Text>
      )}
      {body.kind === "loading" ? (
        <Text style={[typography.subhead, styles.line, { color: palette.sec }]}>{body.text}</Text>
      ) : body.kind === "list" ? (
        <ScrollView style={styles.flex} contentContainerStyle={{ paddingBottom: insets.bottom }}>
          {body.groups.flatMap((group) =>
            group.rows.map((row) => (
              <Pressable
                key={row.id}
                testID={`desktop-view-row-${row.id}`}
                accessibilityRole="button"
                accessibilityLabel={[row.app, row.title, row.inFront, row.opening]
                  .filter((part) => part !== null && part !== "")
                  .join(", ")}
                onPress={() => actions.pick(row.id)}
                style={({ pressed }) => [
                  styles.row,
                  {
                    backgroundColor: pressed ? palette.fill : "transparent",
                    borderBottomColor: palette.sep,
                  },
                ]}
              >
                <View style={[styles.initial, { borderColor: palette.sec }]}>
                  <Text
                    maxFontSizeMultiplier={1}
                    style={[typography.subhead, { color: palette.label }]}
                  >
                    {group.initial}
                  </Text>
                </View>
                <View style={styles.flex}>
                  <Text numberOfLines={1} style={[typography.body, { color: palette.label }]}>
                    {row.app}
                  </Text>
                  {row.title === "" ? null : (
                    <Text numberOfLines={1} style={[typography.footnote, { color: palette.sec }]}>
                      {row.title}
                    </Text>
                  )}
                </View>
                {row.opening !== null ? (
                  <Text style={[typography.footnote, { color: palette.sec }]}>{row.opening}</Text>
                ) : row.inFront === null ? null : (
                  <View style={[styles.word, { borderColor: palette.sec }]}>
                    <Text
                      maxFontSizeMultiplier={DENSE_FONT_SCALE}
                      style={[typography.caption, { color: palette.label }]}
                    >
                      {row.inFront}
                    </Text>
                  </View>
                )}
              </Pressable>
            )),
          )}
          {footer === null ? null : (
            <Text
              testID="desktop-view-footer"
              style={[typography.footnote, styles.line, { color: palette.sec }]}
            >
              {footer}
            </Text>
          )}
        </ScrollView>
      ) : (
        <View style={styles.middle}>
          <Message palette={palette} message={body.message} />
          <TextButton
            testID={body.kind === "empty" ? "desktop-view-empty-refresh" : "desktop-view-retry"}
            label={body.kind === "empty" ? view.refreshLabel : body.retryLabel}
            color={palette.accent}
            onPress={() => actions.refresh()}
          />
          {footer === null ? null : (
            <Text style={[typography.footnote, { color: palette.sec }]}>{footer}</Text>
          )}
        </View>
      )}
    </View>
  );
}

function LiveScreen({ palette, view, actions }: PartProps<Live>): JSX.Element {
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const wide = window.width > window.height;
  // ONE tree for both orientations: only these two styles change.
  return (
    <View
      testID="desktop-view"
      style={[
        styles.page,
        {
          flexDirection: wide ? "row" : "column",
          backgroundColor: palette.page,
          paddingTop: insets.top,
          paddingLeft: insets.left,
          // Portrait: the strip is the bottom, and keeps clear by itself.
          paddingBottom: wide ? insets.bottom : 0,
        },
      ]}
    >
      <PictureBox palette={palette} view={view} actions={actions} />
      <ScrollView
        style={[
          styles.strip,
          {
            width: wide ? STRIP_WIDTH + insets.right : "100%",
            // Large text scrolls inside the strip; the picture keeps its part.
            maxHeight: wide ? "100%" : "60%",
            borderTopWidth: wide ? 0 : StyleSheet.hairlineWidth,
            borderLeftWidth: wide ? StyleSheet.hairlineWidth : 0,
            borderColor: palette.sep,
            backgroundColor: palette.page,
          },
        ]}
        contentContainerStyle={{
          paddingBottom: wide ? 0 : insets.bottom,
          paddingRight: insets.right,
        }}
        alwaysBounceVertical={false}
      >
        <View style={styles.head}>
          <Icon name="eye" color={palette.label} size={20} weight="light" />
          <View style={styles.flex}>
            <Text
              testID="desktop-view-title"
              numberOfLines={wide ? 2 : 1}
              style={[typography.subheadStrong, { color: palette.label }]}
            >
              {view.title}
            </Text>
            <Text
              testID="desktop-view-sub"
              style={[typography.footnote, styles.figures, { color: palette.sec }]}
            >
              {view.sub}
            </Text>
          </View>
        </View>
        {view.note === null ? null : (
          <Text style={[typography.footnote, styles.line, { color: palette.label }]}>
            {view.note}
          </Text>
        )}
        {view.agent === null ? null : (
          <View style={[styles.band, { borderTopColor: palette.sep }]}>
            <Text style={[typography.footnote, styles.flex, { color: palette.label }]}>
              {view.agent.text}
            </Text>
            <TextButton
              testID="desktop-view-agent-stop"
              label={view.agent.stopLabel}
              color={palette.red}
              onPress={() => void actions.stopAgent(view.agent?.leaseId ?? "")}
            />
          </View>
        )}
        {view.quality === null ? null : (
          <View style={[styles.band, { borderTopColor: palette.sep }]}>
            {view.quality.options.map((option) => (
              <TextButton
                key={option.value}
                testID={`desktop-view-quality-${option.value}`}
                label={option.label}
                selected={option.selected}
                color={option.selected ? palette.label : palette.sec}
                onPress={() => void actions.setQuality(option.value)}
              />
            ))}
          </View>
        )}
        <View style={[styles.band, { borderTopColor: palette.sep }]}>
          {view.extend === null ? null : (
            <TextButton
              testID="desktop-view-extend"
              label={view.extend.label}
              disabled={!view.extend.enabled}
              color={view.extend.enabled ? palette.accent : palette.sec}
              onPress={() => void actions.extend()}
            />
          )}
          <TextButton
            testID="desktop-view-close"
            label={view.closeLabel}
            glyph="■"
            color={palette.red}
            onPress={() => actions.close()}
          />
        </View>
      </ScrollView>
    </View>
  );
}

function PictureBox({ palette, view, actions }: PartProps<Live>): JSX.Element {
  const [height, setHeight] = useState(0);
  const onLayout = (event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height);
  const { video } = view;
  return (
    <View testID="desktop-view-picture" onLayout={onLayout} style={styles.picture}>
      {video.mount && height > 0 ? (
        <DesktopLiveView
          // A new attempt is a new page: it must gather and offer again.
          key={video.attempt}
          view={video}
          height={height}
          label={view.pictureLabel}
          testID="desktop-view-live"
          actions={actions}
        />
      ) : null}
      {view.over === null ? null : (
        <Over palette={palette} over={view.over} dim={view.dim} actions={actions} />
      )}
    </View>
  );
}

/** The words over the picture: on a veil while its last frame is behind, else on the ground. */
function Over({
  palette,
  over,
  dim,
  actions,
}: {
  readonly palette: Palette;
  readonly over: WatchOver;
  readonly dim: boolean;
  readonly actions: Actions;
}): JSX.Element {
  return (
    <View testID="desktop-view-over" style={styles.over}>
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: palette.page, opacity: dim ? 0.82 : 1 },
        ]}
      />
      {dim ? <Icon name="eye.slash" color={palette.sec} size={28} weight="thin" /> : null}
      <Message palette={palette} message={over} />
      {over.actions.map((action) => (
        <TextButton
          key={action.id}
          testID={`desktop-view-${action.id}`}
          label={action.label}
          color={palette.accent}
          onPress={() => actions.act(action.id)}
        />
      ))}
    </View>
  );
}

function Message({
  palette,
  message,
}: {
  readonly palette: Palette;
  readonly message: WatchMessage;
}): JSX.Element {
  return (
    <View style={styles.message}>
      <Text style={[typography.headline, styles.center, { color: palette.label }]}>
        {message.title}
      </Text>
      {message.detail === null ? null : (
        <Text style={[typography.subhead, styles.center, { color: palette.sec }]}>
          {message.detail}
        </Text>
      )}
    </View>
  );
}

function HeaderButton({
  testID,
  icon,
  label,
  palette,
  onPress,
}: {
  readonly testID: string;
  readonly icon: IconName;
  readonly label: string;
  readonly palette: Palette;
  readonly onPress: () => void;
}): JSX.Element {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={styles.headerButton}
    >
      <Icon name={icon} color={palette.label} size={20} weight="light" />
    </Pressable>
  );
}

function TextButton({
  testID,
  label,
  glyph,
  color,
  disabled = false,
  selected,
  onPress,
}: {
  readonly testID: string;
  readonly label: string;
  readonly glyph?: string;
  readonly color: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly onPress: () => void;
}): JSX.Element {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, ...(selected === undefined ? {} : { selected }) }}
      disabled={disabled}
      onPress={onPress}
      style={styles.button}
    >
      <Text maxFontSizeMultiplier={DENSE_FONT_SCALE} style={[typography.subheadStrong, { color }]}>
        {glyph === undefined ? label : `${glyph} ${label}`}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  page: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: size.headerChat,
    paddingLeft: space.rowX,
    paddingRight: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerButton: {
    width: size.touch,
    height: size.touch,
    alignItems: "center",
    justifyContent: "center",
  },
  line: { paddingHorizontal: space.rowX, paddingVertical: 10 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: size.rowSession,
    paddingHorizontal: space.rowX,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  initial: {
    width: size.iconTile,
    height: size.iconTile,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  word: { borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 6, paddingVertical: 2 },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", padding: space.rowX, gap: 8 },
  picture: { flex: 1, overflow: "hidden" },
  over: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    padding: space.rowX,
    gap: 8,
  },
  message: { gap: 6, maxWidth: 420 },
  center: { textAlign: "center" },
  strip: { flexGrow: 0, flexShrink: 0 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: space.rowX,
    paddingVertical: 10,
  },
  figures: { fontVariant: ["tabular-nums"] },
  band: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 20,
    minHeight: size.touch,
    paddingHorizontal: space.rowX,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  button: { minHeight: size.touch, justifyContent: "center" },
});
