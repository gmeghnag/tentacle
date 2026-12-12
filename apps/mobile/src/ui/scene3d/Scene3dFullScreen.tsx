/**
 * The 3D scene full screen (docs/feat/scene3d-phone-viewer.md, Full screen A):
 * immersive — the interactive viewer page fills the screen; native glass ✕
 * «Chiudi», the title pill and ↺ «Reimposta vista» on top; the preset capsule
 * and the gesture hint at the bottom. Controls are native (testIDs, VoiceOver,
 * Dynamic Type); the WebView is hidden from accessibility and its container
 * carries the scene's label. A variant switch is a cut (never animated).
 *
 * The page's replies count only through `parseScene3dMessage` with our id.
 */
import {
  type Scene3dMarks,
  type Scene3dMotionSpeed,
  type Scene3dPhysicsAction,
  type Scene3dPhysicsState,
  type Scene3dRequest,
  markControls,
  scene3dRequestScript,
  sceneChips,
  sceneMarkCounts,
  toggleMarks,
} from "@tentacle/core";
import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { navigationPredicate, webViewParts } from "../../artifact-viewer.ts";
import { parseScene3dMessage } from "../../scene3d-bridge.ts";
import {
  SCENE3D_FULL_TIMEOUT_MS,
  type Scene3dFullStatus,
  type Scene3dUiWords,
  scene3dFullStatus,
  scene3dViewerProps,
} from "../../scene3d-display.ts";
import {
  motionResync,
  motionSpeedStep,
  motionStartRequests,
  scene3dLiveChrome,
} from "../../scene3d-live.ts";
import { loadScene3dPage } from "../../scene3d-render-expo.ts";
import type { Scene3dRowView } from "../../scene3d-row.ts";
import type { Palette } from "../../theme.ts";
import { Text } from "../Text.tsx";
import { FULL_SCREEN_ORIENTATIONS, FULL_SCREEN_PRESENTATION } from "../chart/ChartFullScreen.tsx";
import { Scene3dLabelsToggle, Scene3dMeasuresChip } from "./Scene3dMarksControls.tsx";
import { Scene3dMotionCaption, Scene3dRunCapsule } from "./Scene3dMotionControls.tsx";

export interface Scene3dFullScreenProps {
  readonly view: Extract<Scene3dRowView, { kind: "scene" }>;
  readonly variant: number | null;
  /** The row's labels / measures (docs/feat/scene3d-labels.md). */
  readonly marks: Scene3dMarks;
  readonly words: Scene3dUiWords;
  readonly palette: Palette;
  readonly reduceMotion: boolean;
  /**
   * The row's motion speed and whether it started (docs/feat/scene3d-motion-phone.md
   * OD3): it opens with them and reports each change back. Absent (an artifact
   * opened alone): «normal», not started.
   */
  readonly motion?: Scene3dMotionState;
  readonly onMotion?: (motion: Scene3dMotionState) => void;
  readonly testID: string;
  /** Back to the row, with the preset and the marks the user left. */
  readonly onClose: (variant: number | null, marks: Scene3dMarks) => void;
}

export interface Scene3dMotionState {
  readonly speed: Scene3dMotionSpeed;
  readonly started: boolean;
}

let seq = 0;

export function Scene3dFullScreen(p: Scene3dFullScreenProps): JSX.Element {
  const { view, words, palette, testID } = p;
  const insets = useSafeAreaInsets();
  const [page, setPage] = useState<string | null>(null);
  const [status, setStatus] = useState<Scene3dFullStatus>("loading");
  const note = (event: "ready" | "failed" | "timeout") =>
    setStatus((s) => scene3dFullStatus(s, event));
  const [variant, setVariant] = useState<number | null>(p.variant);
  const [marks, setMarks] = useState<Scene3dMarks>(p.marks);
  // `show` on a (re)load draws the marks as they are now (a theme flip remounts the page).
  const marksNow = useRef(marks);
  marksNow.current = marks;
  const marksUi = markControls(sceneMarkCounts(view.spec), marks);
  const [describe, setDescribe] = useState(false);
  const web = useRef<WebView<object> | null>(null);
  const id = useMemo(() => {
    seq += 1;
    return `f${seq}-${Math.random().toString(36).slice(2, 10)}`;
  }, []);

  useEffect(() => {
    let live = true;
    loadScene3dPage().then(
      (html) => live && setPage(html),
      () => live && setStatus((s) => scene3dFullStatus(s, "failed")),
    );
    // A page that never answers `show` must not stay blank forever.
    const timer = setTimeout(
      () => setStatus((s) => scene3dFullStatus(s, "timeout")),
      SCENE3D_FULL_TIMEOUT_MS,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  // Physics (docs/feat/scene3d-physics.md OD9): the page's last state → the same
  // pure chrome as the inline box (buttons only once drawn).
  const [physics, setPhysics] = useState<Scene3dPhysicsState | null>(null);
  const [motion, setMotionHere] = useState<Scene3dMotionState>(
    p.motion ?? { speed: "normal", started: false },
  );
  const setMotion = (m: Scene3dMotionState) => {
    setMotionHere(m);
    p.onMotion?.(m);
  };
  const chrome = scene3dLiveChrome({
    live: true,
    status,
    moved: false,
    failedLast: false,
    physics,
    physicsDropped: view.physicsDropped ?? undefined,
    hasLabels: marksUi.labels !== null,
    spec: view.spec,
    speed: motion.speed,
    locale: view.locale,
    motionDropped: view.motionDropped ?? undefined,
  });
  const isMotion = view.spec.motion !== undefined;
  // This page is a new WebView at «normal»: its first `physics` reply re-sends the row's speed.
  const motionNow = useRef(motion);
  motionNow.current = motion;
  const speedSynced = useRef(false);
  // The app leaving the foreground pauses a running world (OD6). `inject` is
  // defined below; the listener only calls it after render.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      if (next !== "active") inject(scene3dRequestScript({ op: "physics", action: "pause" }));
    });
    return () => sub.remove();
  }, []);

  const chips = sceneChips(view.spec, variant, view.locale);
  const inject = (script: string) => web.current?.injectJavaScript(script);
  const pick = (v: number | null) => {
    setVariant(v);
    inject(scene3dRequestScript({ op: "variant", variant: v }));
  };
  const toggle = (which: "labels" | "measures") => {
    const next = toggleMarks(marks, which);
    setMarks(next);
    inject(scene3dRequestScript({ op: "marks", marks: next }));
  };
  const send = (req: Scene3dRequest) => inject(scene3dRequestScript(req));
  const runAction = (action: Scene3dPhysicsAction) => {
    if (!(isMotion && action === "start")) return send({ op: "physics", action });
    const r = motionStartRequests({ ...motion, reduceMotion: p.reduceMotion });
    for (const req of r.requests) send(req);
    setMotion({ speed: r.speed, started: true });
  };
  const pickSpeed = (speed: Scene3dMotionSpeed) => {
    send(motionResync(speed));
    setMotion({ speed, started: true });
  };
  const close = () => p.onClose(variant, marks);

  let body: JSX.Element | null = null;
  if (page !== null && status !== "failed") {
    const data = scene3dViewerProps(page);
    const { source, flags } = webViewParts(data);
    const allow = navigationPredicate(data);
    body = (
      <View
        style={StyleSheet.absoluteFill}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <WebView
          // A theme flip remounts the page on the new background (OD5 of scene3d-phone-live).
          key={view.background}
          ref={web}
          testID={`${testID}-viewer`}
          style={[styles.fill, { backgroundColor: palette.page }]}
          onLoadEnd={() => {
            speedSynced.current = false;
            inject(
              scene3dRequestScript({
                op: "show",
                id,
                scene: view.canonical,
                variant: p.variant,
                background: view.background,
                marks: marksNow.current,
              }),
            );
          }}
          onMessage={(event: WebViewMessageEvent) => {
            const reply = parseScene3dMessage(event.nativeEvent.data, new Set([id]));
            if (reply?.t === "ready") note("ready");
            else if (reply?.t === "failed") note("failed");
            else if (reply?.t === "physics") {
              if (isMotion && !speedSynced.current) send(motionResync(motionNow.current.speed));
              speedSynced.current = true;
              setPhysics(reply.state);
            }
          }}
          onContentProcessDidTerminate={() => note("failed")}
          onError={() => note("failed")}
          scrollEnabled={false}
          bounces={false}
          source={source}
          {...flags}
          originWhitelist={[...flags.originWhitelist]}
          onShouldStartLoadWithRequest={(request: { url: string }) => allow(request.url)}
        />
      </View>
    );
  }

  const glass = {
    backgroundColor: /^#[0-9a-fA-F]{6}$/.test(palette.page) ? `${palette.page}d9` : palette.page,
  };
  return (
    <Modal
      visible
      testID={testID}
      animationType={p.reduceMotion ? "none" : "fade"}
      presentationStyle={FULL_SCREEN_PRESENTATION}
      supportedOrientations={[...FULL_SCREEN_ORIENTATIONS]}
      onRequestClose={close}
    >
      <View style={[styles.screen, { backgroundColor: palette.page }]}>
        <View
          style={StyleSheet.absoluteFill}
          accessible
          accessibilityLabel={view.a11yLabel}
          testID={status === "ready" ? `${testID}-ready` : `${testID}-scene`}
        >
          {body}
        </View>
        {status === "failed" ? (
          <View testID={`${testID}-failed`} style={styles.failed}>
            <Text style={[styles.note, { color: palette.sec }]}>{words.failed}</Text>
            <Pressable
              testID={`${testID}-describe`}
              accessibilityRole="button"
              onPress={() => setDescribe((d) => !d)}
              hitSlop={8}
            >
              <Text style={[styles.note, { color: palette.accent }]}>{words.describe}</Text>
            </Pressable>
            {describe ? (
              <Text style={[styles.note, { color: palette.label }]}>{view.a11yLabel}</Text>
            ) : null}
          </View>
        ) : null}
        <View
          style={[
            styles.top,
            { top: insets.top + 8, left: insets.left + 12, right: insets.right + 12 },
          ]}
        >
          <Pressable
            testID={`${testID}-close`}
            accessibilityRole="button"
            accessibilityLabel={words.close}
            onPress={close}
            hitSlop={10}
            style={[styles.round, glass]}
          >
            <Text style={[styles.glyph, { color: palette.label }]}>✕</Text>
          </Pressable>
          <View style={[styles.titlePill, glass]}>
            <Text numberOfLines={1} style={[styles.title, { color: palette.label }]}>
              {view.title}
            </Text>
          </View>
          {chrome.labels && marksUi.labels !== null ? (
            <Scene3dLabelsToggle
              control={marksUi.labels}
              words={words}
              palette={palette}
              background={glass.backgroundColor}
              testID={`${testID}-labels`}
              style={styles.labels}
              onPress={() => toggle("labels")}
            />
          ) : null}
          <Pressable
            testID={`${testID}-reset`}
            accessibilityRole="button"
            accessibilityLabel={words.reset}
            onPress={() => inject(scene3dRequestScript({ op: "reset" }))}
            hitSlop={10}
            style={[styles.round, glass]}
          >
            <Text style={[styles.glyph, { color: palette.label }]}>↺</Text>
          </Pressable>
        </View>
        <View style={[styles.bottom, { bottom: insets.bottom + 12 }]}>
          {chrome.physicsNotice !== null || chrome.motionCaption === null ? null : (
            <Scene3dMotionCaption
              caption={chrome.motionCaption}
              speeds={chrome.speeds}
              words={words}
              palette={palette}
              testID={`${testID}-motion-caption`}
              onStep={(step) => pickSpeed(motionSpeedStep(motion.speed, step))}
            />
          )}
          <Scene3dRunCapsule
            buttons={chrome.physics}
            speeds={chrome.speeds}
            words={words}
            palette={palette}
            background={glass.backgroundColor}
            testID={testID}
            large
            onAction={runAction}
            onSpeed={pickSpeed}
          />
          {chrome.physicsNotice === null ? null : (
            <Text testID={`${testID}-physics-notice`} style={[styles.hint, { color: palette.sec }]}>
              {chrome.physicsNotice === "newer" ? words.physicsNewer : words.physicsUnavailable}
            </Text>
          )}
          <View style={[styles.capsule, glass]}>
            {chips.map((c) => (
              <Pressable
                key={c.variant ?? "base"}
                testID={`${testID}-chip-${c.variant ?? "base"}`}
                accessibilityRole="button"
                accessibilityState={{ selected: c.lit }}
                onPress={() => pick(c.variant)}
                hitSlop={4}
                style={[styles.chip, c.lit ? { backgroundColor: palette.fill } : null]}
              >
                <Text
                  style={[styles.chipText, { color: palette.label }, c.lit ? styles.lit : null]}
                >
                  {c.lit ? `✓ ${c.label}` : c.label}
                </Text>
              </Pressable>
            ))}
            {marksUi.measures !== null ? (
              <Scene3dMeasuresChip
                lit={marksUi.measures.lit}
                words={words}
                palette={palette}
                testID={`${testID}-chip-measures`}
                onPress={() => toggle("measures")}
              />
            ) : null}
          </View>
          <Text style={[styles.hint, { color: palette.sec }]}>{words.hint}</Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  fill: { flex: 1 },
  failed: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: 24,
  },
  note: { fontSize: 15, textAlign: "center" },
  top: { position: "absolute", flexDirection: "row", alignItems: "center", gap: 10 },
  round: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  glyph: { fontSize: 17 },
  /** The labels toggle: the round buttons' height. */
  labels: { height: 36, minWidth: 36, borderRadius: 18 },
  titlePill: {
    flex: 1,
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 8,
    alignItems: "center",
  },
  title: { fontSize: 15, fontWeight: "600" },
  bottom: { position: "absolute", left: 12, right: 12, alignItems: "center", gap: 8 },
  capsule: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    borderRadius: 20,
    padding: 4,
    gap: 4,
  },
  chip: { borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
  chipText: { fontSize: 14 },
  lit: { fontWeight: "700" },
  hint: { fontSize: 12 },
});
