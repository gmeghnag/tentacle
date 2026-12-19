/**
 * The desktop control banner (docs/feat/desktop-control-d4.md): a dumb renderer
 * of `desktop-lease-view.ts`. Compact (2A): one row, tap to open. Expanded (2B):
 * the window's live picture, «Add n min» (its minutes typed, d4c) and Stop. `onExtend` is bound to the
 * button's `onPress` and nothing else.
 *
 * testIDs: `desktop-banner`, `desktop-banner-toggle`, `desktop-banner-thumb`,
 * `desktop-banner-extend`, `desktop-banner-stop`, `desktop-banner-whole-pc`,
 * `desktop-banner-whole-pc-stop`.
 */
import type { JSX } from "react";
import { Image, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import { chartLang } from "../chart-hero.ts";
import { CHEVRON_BOX, chevronTurn } from "../chevron.ts";
import {
  type DesktopBanner,
  type DesktopBannerView,
  pictureHeight,
} from "../desktop-lease-view.ts";
import { liveQualityControl, liveQualityStatus } from "../live-quality-view.ts";
import { DENSE_FONT_SCALE, type Palette, radius, size, typography } from "../theme.ts";
import { Text, TextInput } from "../ui/Text.tsx";
import { DesktopLiveView } from "./DesktopLiveView.tsx";

/** The box's margin and padding, both sides: what the picture does not get. */
const BOX_CHROME = 48;
const THUMB_MAX = 220;

export interface DesktopLeaseBannerProps {
  readonly palette: Palette;
  readonly view: DesktopBannerView;
  readonly actions: Pick<
    DesktopBanner,
    | "toggle"
    | "stop"
    | "extend"
    | "setExtendMinutes"
    | "liveOffer"
    | "liveEvent"
    | "setLiveQuality"
    | "answerPause"
  >;
}

export function DesktopLeaseBanner({
  palette,
  view,
  actions,
}: DesktopLeaseBannerProps): JSX.Element {
  const { width } = useWindowDimensions();
  const lang = chartLang(Intl.DateTimeFormat().resolvedOptions().locale);
  if (view.kind === "ended") {
    return (
      <View testID="desktop-banner" style={[styles.box, { backgroundColor: palette.fill }]}>
        <Text style={[typography.footnote, { color: palette.label }]}>{view.note}</Text>
      </View>
    );
  }
  if (view.kind === "paused") {
    // feat/desktop-person-pause: open by itself; Resume / Stop answer the pause.
    return (
      <View testID="desktop-banner" style={[styles.box, { backgroundColor: palette.fill }]}>
        <Text numberOfLines={1} style={[typography.headline, { color: palette.label }]}>
          {`⏸ Paused on the computer — ${view.input}`}
        </Text>
        <Text numberOfLines={1} style={[typography.footnote, { color: palette.sec }]}>
          {`${view.app} · ${view.title}`}
        </Text>
        <Text style={[typography.footnote, { color: palette.sec }]}>
          {`With no answer, control ends in ${view.left}`}
        </Text>
        {view.note === null ? null : (
          <Text style={[typography.footnote, { color: palette.label }]}>{view.note}</Text>
        )}
        <View style={styles.buttons}>
          <Pressable
            testID="desktop-banner-resume"
            accessibilityRole="button"
            accessibilityLabel="Resume desktop control"
            accessibilityState={{ disabled: !view.canResume }}
            disabled={!view.canResume}
            onPress={() => void actions.answerPause(view.pauseId, "resume")}
            style={[styles.button, { backgroundColor: palette.bg }]}
          >
            <Text
              maxFontSizeMultiplier={DENSE_FONT_SCALE}
              style={[typography.headline, { color: view.canResume ? palette.label : palette.sec }]}
            >
              Resume
            </Text>
          </Pressable>
          <Pressable
            testID="desktop-banner-pause-stop"
            accessibilityRole="button"
            accessibilityLabel="Stop desktop control"
            accessibilityState={{ disabled: !view.canStop }}
            disabled={!view.canStop}
            onPress={() => void actions.answerPause(view.pauseId, "stop")}
            style={[styles.button, { backgroundColor: palette.bg }]}
          >
            <Text
              maxFontSizeMultiplier={DENSE_FONT_SCALE}
              style={[typography.headline, { color: palette.red }]}
            >
              Stop
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }
  if (view.kind === "wholePc") {
    // feat/desktop-whole-pc D7/D9 (variant A): a strip under the header, edge to
    // edge — the consent, its minutes, and its own Stop, always in view.
    return (
      <View testID="desktop-banner" style={[styles.strip, { borderBottomColor: palette.sepChat }]}>
        <View style={styles.row}>
          <Text style={[typography.title3, { color: palette.label }]}>{view.glyph}</Text>
          <View style={styles.flex}>
            <Text
              testID="desktop-banner-whole-pc"
              numberOfLines={1}
              style={[typography.headline, { color: palette.label }]}
            >
              {view.line}
            </Text>
            <Text numberOfLines={2} style={[typography.footnote, { color: palette.sec }]}>
              {view.detail}
            </Text>
          </View>
          <Pressable
            testID="desktop-banner-whole-pc-stop"
            accessibilityRole="button"
            accessibilityLabel="Stop whole-computer access"
            accessibilityState={{ disabled: !view.canStop }}
            disabled={!view.canStop}
            onPress={() => void actions.stop(view.consentId)}
            style={[styles.stop, { borderColor: palette.label }]}
          >
            <Text
              maxFontSizeMultiplier={DENSE_FONT_SCALE}
              style={[typography.headline, { color: palette.label }]}
            >
              ■ Stop
            </Text>
          </Pressable>
        </View>
        {view.note === null ? null : (
          <Text style={[typography.footnote, { color: palette.label }]}>{view.note}</Text>
        )}
      </View>
    );
  }
  return (
    <View testID="desktop-banner" style={[styles.box, { backgroundColor: palette.fill }]}>
      <Pressable
        testID="desktop-banner-toggle"
        accessibilityRole="button"
        accessibilityLabel={`Controlling ${view.app}, ${view.left} left`}
        accessibilityState={{ expanded: view.expanded }}
        onPress={() => actions.toggle()}
        style={styles.row}
      >
        <View style={styles.flex}>
          <Text numberOfLines={1} style={[typography.headline, { color: palette.label }]}>
            {`Controlling ${view.app} · ${view.left} left`}
          </Text>
          <Text numberOfLines={1} style={[typography.footnote, { color: palette.sec }]}>
            {view.title}
          </Text>
        </View>
        {/* ONE chevron (browser-ask-switch D7): the same glyph as a tool group's,
            turned in place — down when compact, up when expanded. */}
        <View
          style={{
            width: CHEVRON_BOX.lease,
            transform: [
              { translateY: chevronTurn("lease", view.expanded).lift },
              { rotate: `${chevronTurn("lease", view.expanded).deg}deg` },
            ],
          }}
        >
          <Text style={[typography.headline, { color: palette.sec }]}>❯</Text>
        </View>
      </Pressable>
      {view.wholePc === undefined ? null : (
        <Text
          testID="desktop-banner-whole-pc"
          style={[typography.footnote, { color: palette.label }]}
        >
          {view.wholePc}
        </Text>
      )}
      {view.note === null ? null : (
        <Text style={[typography.footnote, { color: palette.label }]}>{view.note}</Text>
      )}
      {view.expanded ? (
        <>
          <Text numberOfLines={1} style={[typography.footnote, { color: palette.sec }]}>
            {view.holder}
          </Text>
          {view.live?.mount === true ? (
            <DesktopLiveView
              view={view.live}
              label={`The ${view.app} window, live`}
              height={
                view.live.size === null
                  ? THUMB_MAX
                  : pictureHeight(
                      width - BOX_CHROME,
                      { width: view.live.size.w, height: view.live.size.h },
                      THUMB_MAX,
                    )
              }
              actions={actions}
            />
          ) : view.thumbnail === null ? (
            <Text style={[typography.footnote, { color: palette.sec }]}>No picture yet</Text>
          ) : (
            <Image
              testID="desktop-banner-thumb"
              accessibilityLabel={`The ${view.app} window now`}
              source={{ uri: view.thumbnail.uri }}
              resizeMode="contain"
              style={[
                styles.thumb,
                { height: pictureHeight(width - BOX_CHROME, view.thumbnail, THUMB_MAX) },
              ]}
            />
          )}
          {view.live?.status == null ? null : (
            <Text
              testID="desktop-banner-live-status"
              style={[typography.footnote, { color: palette.sec }]}
            >
              {`${view.live.status.glyph} ${view.live.status.text}`}
            </Text>
          )}
          {view.live === undefined ? null : (
            <>
              {liveQualityStatus(view.live.appliedQuality, view.live.size, lang) === null ? null : (
                <Text
                  testID="desktop-banner-live-quality-status"
                  style={[typography.footnote, { color: palette.sec }]}
                >
                  {liveQualityStatus(view.live.appliedQuality, view.live.size, lang)}
                </Text>
              )}
              <View style={styles.row}>
                <Text style={[typography.subhead, { color: palette.label }]}>
                  {liveQualityControl(view.live.quality, lang).prefix}
                </Text>
                {liveQualityControl(view.live.quality, lang).options.map((option) => (
                  <Pressable
                    key={option.value}
                    testID={`desktop-banner-quality-${option.value}`}
                    accessibilityRole="button"
                    accessibilityLabel={option.label}
                    accessibilityState={{ selected: option.selected }}
                    onPress={() => void actions.setLiveQuality(option.value)}
                    style={[styles.button, { backgroundColor: palette.bg }]}
                  >
                    <Text
                      maxFontSizeMultiplier={DENSE_FONT_SCALE}
                      style={[typography.subhead, { color: palette.label }]}
                    >
                      {option.label}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </>
          )}
          <View style={styles.row}>
            <Text style={[typography.subhead, { color: palette.label }]}>Add</Text>
            <TextInput
              testID="desktop-banner-minutes"
              accessibilityLabel="Minutes to add, 1 to 240"
              keyboardType="number-pad"
              maxLength={3}
              value={view.extendMinutes}
              onChangeText={(text) => actions.setExtendMinutes(text)}
              style={[
                typography.body,
                styles.minutes,
                { color: palette.label, backgroundColor: palette.bg },
              ]}
            />
            <Text style={[typography.subhead, { color: palette.label }]}>min</Text>
          </View>
          <View style={styles.buttons}>
            <Pressable
              testID="desktop-banner-extend"
              accessibilityRole="button"
              accessibilityLabel={view.extendLabel}
              accessibilityState={{ disabled: !view.canExtend }}
              disabled={!view.canExtend}
              onPress={() => void actions.extend({ leaseId: view.leaseId, seen: view.seen })}
              style={[styles.button, { backgroundColor: palette.bg }]}
            >
              <Text
                maxFontSizeMultiplier={DENSE_FONT_SCALE}
                style={[
                  typography.headline,
                  { color: view.canExtend ? palette.label : palette.sec },
                ]}
              >
                {view.extendLabel}
              </Text>
            </Pressable>
            <Pressable
              testID="desktop-banner-stop"
              accessibilityRole="button"
              accessibilityLabel="Stop controlling the window"
              accessibilityState={{ disabled: !view.canStop }}
              disabled={!view.canStop}
              onPress={() => void actions.stop(view.leaseId)}
              style={[styles.button, { backgroundColor: palette.bg }]}
            >
              <Text
                maxFontSizeMultiplier={DENSE_FONT_SCALE}
                style={[typography.headline, { color: palette.red }]}
              >
                Stop
              </Text>
            </Pressable>
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  box: { marginHorizontal: 12, marginVertical: 4, borderRadius: radius.tile, padding: 12, gap: 8 },
  strip: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  thumb: { width: "100%" },
  minutes: {
    minWidth: 56,
    borderRadius: radius.tile,
    paddingHorizontal: 10,
    paddingVertical: 6,
    textAlign: "center",
  },
  buttons: { flexDirection: "row", gap: 12 },
  stop: {
    minHeight: size.bigButton,
    paddingHorizontal: 18,
    borderRadius: size.bigButton / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  button: {
    flex: 1,
    minHeight: size.bigButton,
    borderRadius: size.bigButton / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
