/**
 * The inline live scene (docs/feat/scene3d-phone-live.md, Active A): the viewer
 * page in a WebView at the poster's own size — drag rotates, pinch zooms (the
 * page's OrbitControls). The full screen's wiring, smaller: our generated page
 * offline (`scene3dViewerProps`), `show` on load, replies only through
 * `parseScene3dMessage` with our id, any failure or a silent page at the
 * timeout → `failed`. Hidden from accessibility (the row carries the label).
 *
 * It reports its status and each gesture start up; `Scene3dBlock` decides.
 */
import {
  type Scene3dMarks,
  type Scene3dMotionSpeed,
  type Scene3dPhysicsAction,
  type Scene3dPhysicsState,
  scene3dRequestScript,
} from "@tentacle/core";
import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { navigationPredicate, webViewParts } from "../../artifact-viewer.ts";
import { parseScene3dMessage } from "../../scene3d-bridge.ts";
import {
  SCENE3D_FULL_TIMEOUT_MS,
  type Scene3dFullStatus,
  scene3dFullStatus,
  scene3dViewerProps,
} from "../../scene3d-display.ts";
import { motionResync } from "../../scene3d-live.ts";
import { loadScene3dPage } from "../../scene3d-render-expo.ts";
import type { Scene3dRowView } from "../../scene3d-row.ts";

export interface Scene3dLiveViewProps {
  readonly view: Extract<Scene3dRowView, { kind: "scene" }>;
  /** The lit preset; a change after `show` is a `{op:"variant"}` cut. */
  readonly variant: number | null;
  /** Labels / measures drawn; a change after `show` is a `{op:"marks"}` (docs/feat/scene3d-labels.md). */
  readonly marks: Scene3dMarks;
  /** Bumped by ↺: each bump is a `{op:"reset"}`. */
  readonly resetTick: number;
  readonly opacity: 0 | 1;
  readonly testID: string;
  readonly onStatus: (status: Scene3dFullStatus) => void;
  /** The user started a gesture on the drawn scene. */
  readonly onMoved: () => void;
  /** A physics button: each new `tick` is one `{op:"physics"}` (docs/feat/scene3d-physics.md OD7). */
  readonly physicsCommand?: Scene3dPhysicsCommand | null;
  /** The page's physics state, on each change. */
  readonly onPhysics?: (state: Scene3dPhysicsState) => void;
  /**
   * A motion scene's speed, held by the row (docs/feat/scene3d-motion-phone.md
   * OD3): sent on the page's first `physics` reply (a new page starts at
   * «normal») and on every change. Undefined: not a motion scene, never sent.
   */
  readonly speed?: Scene3dMotionSpeed;
}

export interface Scene3dPhysicsCommand {
  readonly action: Scene3dPhysicsAction;
  readonly tick: number;
}

let seq = 0;

export function Scene3dLiveView(p: Scene3dLiveViewProps): JSX.Element | null {
  const { view, onStatus } = p;
  const [page, setPage] = useState<string | null>(null);
  const [status, setStatus] = useState<Scene3dFullStatus>("loading");
  const note = (event: "ready" | "failed" | "timeout") =>
    setStatus((s) => scene3dFullStatus(s, event));
  const web = useRef<WebView<object> | null>(null);
  const id = useMemo(() => {
    seq += 1;
    return `l${seq}-${Math.random().toString(36).slice(2, 10)}`;
  }, []);
  const inject = (script: string) => web.current?.injectJavaScript(script);
  // The variant the page shows (undefined until `show`), and the one asked.
  const shownVariant = useRef<number | null | undefined>(undefined);
  const wanted = useRef(p.variant);
  wanted.current = p.variant;
  // The same for the marks (a value key: a new object with the same flags is no change).
  const marksKey = `${p.marks.labels}/${p.marks.measures}`;
  const shownMarks = useRef<string | undefined>(undefined);
  const wantedMarks = useRef(p.marks);
  wantedMarks.current = p.marks;
  // The speed: sent once the page answered `physics` (its run exists), then on each change.
  const speed = useRef(p.speed);
  speed.current = p.speed;
  const speedSynced = useRef(false);

  useEffect(() => {
    let live = true;
    loadScene3dPage().then(
      (html) => live && setPage(html),
      () => live && setStatus((s) => scene3dFullStatus(s, "failed")),
    );
    const timer = setTimeout(
      () => setStatus((s) => scene3dFullStatus(s, "timeout")),
      SCENE3D_FULL_TIMEOUT_MS,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    onStatus(status);
  }, [status, onStatus]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `inject` reads a ref; only the variant drives this
  useEffect(() => {
    if (shownVariant.current === undefined || shownVariant.current === p.variant) return;
    shownVariant.current = p.variant;
    inject(scene3dRequestScript({ op: "variant", variant: p.variant }));
  }, [p.variant]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `inject` reads a ref; only the marks drive this
  useEffect(() => {
    if (shownMarks.current === undefined || shownMarks.current === marksKey) return;
    shownMarks.current = marksKey;
    inject(scene3dRequestScript({ op: "marks", marks: wantedMarks.current }));
  }, [marksKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `inject` reads a ref; only the tick drives this
  useEffect(() => {
    if (p.resetTick > 0) inject(scene3dRequestScript({ op: "reset" }));
  }, [p.resetTick]);

  // Declared BEFORE the command's effect: a speed set in the same render as a
  // start (Reduce Motion's first «Avvia», OD4) reaches the page first.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `inject` reads a ref; only the speed drives this
  useEffect(() => {
    if (p.speed !== undefined && speedSynced.current)
      inject(scene3dRequestScript(motionResync(p.speed)));
  }, [p.speed]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `inject` reads a ref; only the command drives this
  useEffect(() => {
    if (p.physicsCommand)
      inject(scene3dRequestScript({ op: "physics", action: p.physicsCommand.action }));
  }, [p.physicsCommand]);

  // The app leaving the foreground pauses a running world (OD6): never runs unseen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `inject` reads a ref
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      if (next !== "active") inject(scene3dRequestScript({ op: "physics", action: "pause" }));
    });
    return () => sub.remove();
  }, []);

  if (page === null || status === "failed") return null;
  const data = scene3dViewerProps(page);
  const { source, flags } = webViewParts(data);
  const allow = navigationPredicate(data);
  return (
    <View
      style={[styles.fill, { opacity: p.opacity }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <WebView
        ref={web}
        testID={p.testID}
        style={[styles.fill, { backgroundColor: view.background }]}
        onLoadEnd={() => {
          shownVariant.current = wanted.current;
          const marks = wantedMarks.current;
          shownMarks.current = `${marks.labels}/${marks.measures}`;
          speedSynced.current = false;
          inject(
            scene3dRequestScript({
              op: "show",
              id,
              scene: view.canonical,
              variant: wanted.current,
              background: view.background,
              marks,
            }),
          );
        }}
        onMessage={(event: WebViewMessageEvent) => {
          const reply = parseScene3dMessage(event.nativeEvent.data, new Set([id]));
          if (reply?.t === "ready") note("ready");
          else if (reply?.t === "failed") note("failed");
          else if (reply?.t === "moved") p.onMoved();
          else if (reply?.t === "physics") {
            if (!speedSynced.current && speed.current !== undefined) {
              inject(scene3dRequestScript(motionResync(speed.current)));
            }
            speedSynced.current = true;
            p.onPhysics?.(reply.state);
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

const styles = StyleSheet.create({
  fill: { ...StyleSheet.absoluteFill },
});
