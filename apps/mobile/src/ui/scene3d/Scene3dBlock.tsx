import {
  SCENE3D_MARKS_DEFAULT,
  type Scene3dMarks,
  type Scene3dMotionSpeed,
  type Scene3dPhysicsAction,
  type Scene3dPhysicsState,
  markControls,
  sceneMarkCounts,
  toggleMarks,
} from "@tentacle/core";
/**
 * The inline 3D scene (docs/feat/scene3d-phone-viewer.md Row A,
 * docs/feat/scene3d-phone-live.md Active A): the mono caption `Titolo · 3D`, the
 * poster (4:3) on the conversation background with a glass «Tocca per ruotare»
 * pill and ⤢, then the preset chips (base chip first, exactly one lit: filled +
 * ✓ + bold, never hue alone).
 *
 * A tap on the poster or a chip makes the row LIVE in place (same size): the
 * viewer page over the poster, a hairline frame, «Trascina per ruotare ·
 * pizzica per lo zoom», ↺ once the user rotated. One live row per app
 * (`scene3dLive`); a tap outside, a scroll, ⤢ or a failure returns it to its
 * poster. ⤢ opens the full screen; ✕ returns here with that preset lit.
 * VoiceOver keeps S2a: activate opens the full screen.
 *
 * It holds state only (the selected preset, the open full screen, the live
 * view's status); `scene3d-live.ts`/`scene3d-row.ts`/`scene3d-display.ts`
 * decide, the service renders.
 */
import {
  type JSX,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { Image, Pressable, StyleSheet, View } from "react-native";
import {
  type Scene3dFullStatus,
  scene3dA11yEffect,
  scene3dBlockBody,
  scene3dUiWords,
} from "../../scene3d-display.ts";
import {
  motionSpeedStep,
  motionStartRequests,
  ownsRowPan,
  scene3dLive,
  scene3dLiveChrome,
  touchStamp,
} from "../../scene3d-live.ts";
import { scene3dRenderService } from "../../scene3d-render-expo.ts";
import type { Scene3dRowView } from "../../scene3d-row.ts";
import { MONO, type Palette } from "../../theme.ts";
import { HScrollOwnership } from "../HScrollBlock.tsx";
import { Text } from "../Text.tsx";
import { useReduceMotion } from "../chart/ChartAppear.tsx";
import { Scene3dFullScreen } from "./Scene3dFullScreen.tsx";
import { Scene3dLiveView, type Scene3dPhysicsCommand } from "./Scene3dLiveView.tsx";
import { Scene3dLabelsToggle, Scene3dMeasuresChip } from "./Scene3dMarksControls.tsx";
import { Scene3dMotionCaption, Scene3dRunCapsule } from "./Scene3dMotionControls.tsx";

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
  // Labels / measures drawn: per row, like the preset, never persisted (D4).
  const [marks, setMarks] = useState<Scene3dMarks>(SCENE3D_MARKS_DEFAULT);
  const marksUi = markControls(sceneMarkCounts(view.spec), marks);
  const [describe, setDescribe] = useState(false);
  const reduceMotion = useReduceMotion();
  const report = useContext(HScrollOwnership);
  const words = scene3dUiWords(locale);
  const key = view.poster.key;
  const state = useSyncExternalStore(
    (listener) => scene3dRenderService.subscribe(key, listener),
    () => scene3dRenderService.state(key),
  );
  // The live view: the block's id (`scene3d-<callId>`) is unique per session.
  const id = testID;
  const live = useSyncExternalStore(scene3dLive.subscribe, () => scene3dLive.state().active === id);
  const [liveStatus, setLiveStatus] = useState<Scene3dFullStatus>("loading");
  const [moved, setMoved] = useState(false);
  const [failedLast, setFailedLast] = useState(false);
  const [resetTick, setResetTick] = useState(0);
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
  // A row that leaves the list (virtualised, session left) is no longer live.
  useEffect(() => () => scene3dLive.dispatch({ t: "release", id }), [id]);
  const onStatus = useCallback(
    (s: Scene3dFullStatus) => {
      setLiveStatus(s);
      if (s === "loading") setMoved(false);
      if (s === "failed") {
        setFailedLast(true);
        scene3dLive.dispatch({ t: "release", id });
      }
    },
    [id],
  );
  const onMoved = useCallback(() => setMoved(true), []);
  // Physics (docs/feat/scene3d-physics.md OD9): the page's last state, the last button.
  const [physics, setPhysics] = useState<Scene3dPhysicsState | null>(null);
  const [physicsCommand, setPhysicsCommand] = useState<Scene3dPhysicsCommand | null>(null);
  // Motion (docs/feat/scene3d-motion-phone.md OD3/OD4): the speed lives on the
  // row, so it follows into full screen and back; `started` = the row already
  // started once or the user picked a speed (Reduce Motion never forces it then).
  const [motion, setMotion] = useState<{ speed: Scene3dMotionSpeed; started: boolean }>({
    speed: "normal",
    started: false,
  });
  const isMotion = view.spec.motion !== undefined;
  const runAction = (action: Scene3dPhysicsAction) => {
    if (isMotion && action === "start") {
      // Its `{op:"speed"}` reaches the page first: the live view's speed effect
      // is declared before its command effect.
      const r = motionStartRequests({ ...motion, reduceMotion: reduceMotion === true });
      setMotion({ speed: r.speed, started: true });
    }
    setPhysicsCommand((c) => ({ action, tick: (c?.tick ?? 0) + 1 }));
  };
  const pickSpeed = (speed: Scene3dMotionSpeed) => setMotion({ speed, started: true });
  const activate = () => {
    setFailedLast(false);
    setLiveStatus("loading");
    setMoved(false);
    setPhysics(null); // a new WebView: a new world, `idle` again
    scene3dLive.dispatch({ t: "activate", id });
  };
  const openFull = () => {
    scene3dLive.dispatch({ t: "release", id });
    setOpen({ variant: view.selected });
  };

  const chrome = scene3dLiveChrome({
    live,
    status: liveStatus,
    moved,
    failedLast,
    physics,
    physicsDropped: view.physicsDropped ?? undefined,
    hasLabels: marksUi.labels !== null,
    measures: marks.measures,
    spec: view.spec,
    speed: motion.speed,
    locale: view.locale,
    motionDropped: view.motionDropped ?? undefined,
  });
  const height = Math.round((width * 3) / 4);
  const posterUri = body.kind === "poster" ? body.uri : body.kind === "loading" ? shown : null;
  // One accessible element (iOS hides its children's ids): the id names the
  // state — `-live`/`-live-ready` while live, else `-poster` only once THIS
  // preset's poster landed.
  const stateId = chrome.webView
    ? liveStatus === "ready"
      ? `${testID}-live-ready`
      : `${testID}-live`
    : `${testID}-${body.kind}`;
  const pill =
    chrome.pill === "tap" ? words.tap : chrome.pill === "drag" ? words.hint : words.failed;
  return (
    <View
      style={styles.block}
      onTouchStart={(e) =>
        scene3dLive.dispatch({ t: "touchBlock", id, stamp: touchStamp(e.nativeEvent) })
      }
    >
      {/* The scene box tells its row at touch start whether it owns the sideways
          pan (live: a drag turns the scene, never the row's time swipe). */}
      <View style={{ width }} onTouchStart={() => report(ownsRowPan(scene3dLive.state(), id))}>
        <Pressable
          testID={stateId}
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
          disabled={chrome.webView}
          onPress={activate}
          style={styles.press}
        >
          <Text numberOfLines={1} style={[styles.caption, { color: palette.sec }]}>
            {view.caption}
          </Text>
          <View style={[styles.box, { width, height, backgroundColor: palette.page }]}>
            {posterUri !== null ? (
              <Image source={{ uri: posterUri }} style={{ width, height }} resizeMode="cover" />
            ) : body.kind === "failed" && !chrome.webView ? (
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
            ) : body.kind === "loading" ? (
              <View style={[styles.center, styles.hairline, { borderColor: palette.sep }]}>
                <Text style={[styles.note, { color: palette.sec }]}>{words.loading}</Text>
              </View>
            ) : null}
            {chrome.webView ? (
              <Scene3dLiveView
                key={view.background}
                view={view}
                variant={view.selected}
                marks={marks}
                resetTick={resetTick}
                opacity={chrome.webViewOpacity}
                testID={`${testID}-live-viewer`}
                onStatus={onStatus}
                onMoved={onMoved}
                physicsCommand={physicsCommand}
                onPhysics={setPhysics}
                speed={isMotion ? motion.speed : undefined}
              />
            ) : null}
            {chrome.frame ? (
              <View pointerEvents="none" style={[styles.frame, { borderColor: palette.label }]} />
            ) : null}
          </View>
        </Pressable>
        {/* Siblings of the accessible element, over the box (its bottom edge). */}
        <View pointerEvents="box-none" style={[styles.overlay, { width, height }]}>
          {posterUri !== null || chrome.webView ? (
            <View
              testID={`${testID}-hint`}
              accessible
              style={[styles.pill, { backgroundColor: glass(palette) }]}
              pointerEvents="none"
            >
              <Text style={[styles.pillText, { color: palette.label }]}>
                {chrome.pill === "drag" ? `☝︎ ${pill}` : pill}
              </Text>
            </View>
          ) : null}
          <Scene3dRunCapsule
            buttons={chrome.physics}
            speeds={chrome.speeds}
            words={words}
            palette={palette}
            background={glass(palette)}
            testID={testID}
            style={styles.physics}
            onAction={runAction}
            onSpeed={pickSpeed}
          />
          {chrome.reset ? (
            <Pressable
              testID={`${testID}-live-reset`}
              accessibilityRole="button"
              accessibilityLabel={words.reset}
              onPress={() => {
                setMoved(false);
                setResetTick((t) => t + 1);
              }}
              hitSlop={10}
              style={[styles.round, styles.left, { backgroundColor: glass(palette) }]}
            >
              <Text style={[styles.expandText, { color: palette.label }]}>↺</Text>
            </Pressable>
          ) : null}
          {chrome.labels && marksUi.labels !== null ? (
            <Scene3dLabelsToggle
              control={marksUi.labels}
              words={words}
              palette={palette}
              background={glass(palette)}
              testID={`${testID}-labels`}
              style={styles.labels}
              onPress={() => setMarks((m) => toggleMarks(m, "labels"))}
            />
          ) : null}
          {posterUri !== null || chrome.webView ? (
            <Pressable
              testID={`${testID}-expand`}
              accessibilityRole="button"
              accessibilityLabel={words.fullScreen}
              onPress={openFull}
              hitSlop={10}
              style={[styles.round, styles.right, { backgroundColor: glass(palette) }]}
            >
              <Text style={[styles.expandText, { color: palette.label }]}>⤢</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      <View style={styles.chips}>
        {view.chips.map((c) => (
          <Pressable
            key={c.variant ?? "base"}
            testID={`${testID}-chip-${c.variant ?? "base"}`}
            accessibilityRole="button"
            accessibilityState={{ selected: c.lit }}
            onPress={() => {
              if (c.variant !== view.selected) onSelect(c.variant);
              if (!live) activate();
            }}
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
        {marksUi.measures !== null ? (
          <Scene3dMeasuresChip
            lit={chrome.measuresLit}
            words={words}
            palette={palette}
            testID={`${testID}-chip-measures`}
            onPress={() => {
              // On a poster (always drawn without measures, D2) it turns them on, like a preset chip.
              setMarks((m) => (live ? toggleMarks(m, "measures") : { ...m, measures: true }));
              if (!live) activate();
            }}
          />
        ) : null}
      </View>
      {view.skippedNote === null ? null : (
        <Text
          testID={`${testID}-skipped`}
          style={[styles.note, styles.centerText, { color: palette.sec }]}
        >
          {view.skippedNote}
        </Text>
      )}
      {chrome.physicsNotice === null ? null : (
        <Text
          testID={`${testID}-physics-notice`}
          style={[styles.note, styles.centerText, { color: palette.sec }]}
        >
          {chrome.physicsNotice === "newer" ? words.physicsNewer : words.physicsUnavailable}
        </Text>
      )}
      {chrome.physicsNotice !== null || chrome.motionCaption === null ? null : (
        <Scene3dMotionCaption
          caption={chrome.motionCaption}
          speeds={chrome.speeds}
          words={words}
          palette={palette}
          testID={`${testID}-motion-caption`}
          style={styles.centerText}
          onStep={(step) => pickSpeed(motionSpeedStep(motion.speed, step))}
        />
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
          marks={marks}
          words={words}
          palette={palette}
          reduceMotion={reduceMotion !== false}
          motion={motion}
          onMotion={setMotion}
          testID={`${testID}-full`}
          onClose={(variant, closedMarks) => {
            setOpen(null);
            setMarks(closedMarks);
            if (variant !== view.selected) onSelect(variant);
          }}
        />
      )}
    </View>
  );
}

/** The glass behind the pill, ↺ and ⤢: the page colour, translucent. */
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
  frame: { ...StyleSheet.absoluteFill, borderWidth: StyleSheet.hairlineWidth },
  pill: {
    position: "absolute",
    bottom: 10,
    alignSelf: "center",
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 14,
  },
  pillText: { fontSize: 13 },
  /** The run capsule: bottom-left, above the centred hint pill (never over it). */
  physics: { position: "absolute", left: 8, bottom: 44 },
  overlay: { position: "absolute", left: 0, bottom: 0 },
  round: {
    position: "absolute",
    top: 8,
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  left: { left: 8 },
  right: { right: 8 },
  /** The labels toggle: left of ⤢ (32 pt + 8 pt gap). */
  labels: { position: "absolute", top: 8, right: 48 },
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
