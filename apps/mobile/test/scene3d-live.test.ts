/** The inline live scene's state (docs/feat/scene3d-phone-live.md): one live view, tap outside / scroll / release deactivate. */
import { describe, expect, test } from "bun:test";
import { type SceneSpec, validateScene } from "@tentacle/core";
import { SCENE_MOTION_SPEC, SCENE_PHYSICS_SPEC } from "../e2e/mock-model.ts";
import { scene3dUiWords } from "../src/scene3d-display.ts";
import {
  SCENE3D_LIVE_IDLE,
  type Scene3dLiveEvent,
  type Scene3dLiveState,
  createScene3dLive,
  listScrollEnabled,
  liveReduce,
  motionResync,
  motionSpeedStep,
  motionStartRequests,
  ownsRowPan,
  scene3dLiveChrome,
  touchStamp,
} from "../src/scene3d-live.ts";

const run = (events: readonly Scene3dLiveEvent[], from = SCENE3D_LIVE_IDLE): Scene3dLiveState =>
  events.reduce(liveReduce, from);

describe("liveReduce", () => {
  test("activate makes one view live; activating B returns A to its poster", () => {
    expect(run([{ t: "activate", id: "a" }]).active).toBe("a");
    expect(
      run([
        { t: "activate", id: "a" },
        { t: "activate", id: "b" },
      ]).active,
    ).toBe("b");
  });

  test("a touch inside the live block (same stamp) keeps it live", () => {
    const s = run([
      { t: "activate", id: "a" },
      { t: "touchBlock", id: "a", stamp: "10:1" },
      { t: "touchScreen", stamp: "10:1" },
    ]);
    expect(s.active).toBe("a");
    expect(s.inside).toBeNull();
  });

  test("a touch outside (other stamp, or no inside touch) deactivates", () => {
    expect(
      run([
        { t: "activate", id: "a" },
        { t: "touchBlock", id: "a", stamp: "10:1" },
        { t: "touchScreen", stamp: "11:1" },
      ]).active,
    ).toBeNull();
    expect(
      run([
        { t: "activate", id: "a" },
        { t: "touchScreen", stamp: "12:1" },
      ]).active,
    ).toBeNull();
  });

  test("an inside touch on an INACTIVE block does not protect the live one", () => {
    expect(
      run([
        { t: "activate", id: "a" },
        { t: "touchBlock", id: "b", stamp: "10:1" },
        { t: "touchScreen", stamp: "10:1" },
      ]).active,
    ).toBeNull();
  });

  test("an old inside stamp does not protect a later touch", () => {
    const s = run([
      { t: "activate", id: "a" },
      { t: "touchBlock", id: "a", stamp: "10:1" },
      { t: "touchScreen", stamp: "10:1" },
      { t: "touchScreen", stamp: "10:1" },
    ]);
    expect(s.active).toBeNull();
  });

  test("scrollBegin, reset each clear the live view", () => {
    expect(run([{ t: "activate", id: "a" }, { t: "scrollBegin" }]).active).toBeNull();
    expect(run([{ t: "activate", id: "a" }, { t: "reset" }])).toEqual(SCENE3D_LIVE_IDLE);
  });

  test("release clears only its own id", () => {
    expect(
      run([
        { t: "activate", id: "a" },
        { t: "release", id: "a" },
      ]).active,
    ).toBeNull();
    expect(
      run([
        { t: "activate", id: "a" },
        { t: "release", id: "b" },
      ]).active,
    ).toBe("a");
  });

  test("an event that changes nothing keeps the same state object", () => {
    const s = run([{ t: "activate", id: "a" }]);
    expect(liveReduce(s, { t: "release", id: "b" })).toBe(s);
    expect(liveReduce(s, { t: "activate", id: "a" })).toBe(s);
    expect(liveReduce(SCENE3D_LIVE_IDLE, { t: "touchScreen", stamp: "1:1" })).toBe(
      SCENE3D_LIVE_IDLE,
    );
  });
});

describe("listScrollEnabled", () => {
  test("under the lock: false only while a view is live", () => {
    expect(listScrollEnabled(SCENE3D_LIVE_IDLE, true)).toBe(true);
    expect(listScrollEnabled(run([{ t: "activate", id: "a" }]), true)).toBe(false);
  });
  test("with the lock off: always true", () => {
    expect(listScrollEnabled(run([{ t: "activate", id: "a" }]), false)).toBe(true);
  });
  test("every exit path unlocks", () => {
    const live = run([{ t: "activate", id: "a" }]);
    for (const e of [
      { t: "touchScreen", stamp: "9:9" },
      { t: "scrollBegin" },
      { t: "release", id: "a" },
      { t: "reset" },
    ] as const) {
      expect(listScrollEnabled(liveReduce(live, e), true)).toBe(true);
    }
  });
});

describe("ownsRowPan (Review round 1, MEDIUM 1)", () => {
  test("only the LIVE block owns its row's sideways pan", () => {
    const live = run([{ t: "activate", id: "a" }]);
    expect(ownsRowPan(live, "a")).toBe(true);
    // Another row's poster, and every poster when nothing is live: the row's time swipe.
    expect(ownsRowPan(live, "b")).toBe(false);
    expect(ownsRowPan(SCENE3D_LIVE_IDLE, "a")).toBe(false);
  });
  test("after an exit the poster gives the pan back", () => {
    const live = run([{ t: "activate", id: "a" }]);
    expect(ownsRowPan(liveReduce(live, { t: "scrollBegin" }), "a")).toBe(false);
    expect(ownsRowPan(liveReduce(live, { t: "release", id: "a" }), "a")).toBe(false);
  });
});

describe("scene3dLiveChrome", () => {
  test("inactive: the poster, the tap pill, no WebView, no frame, no ↺", () => {
    expect(
      scene3dLiveChrome({ live: false, status: "loading", moved: false, failedLast: false }),
    ).toEqual({
      webView: false,
      webViewOpacity: 0,
      frame: false,
      pill: "tap",
      reset: false,
      physics: [],
      physicsNotice: null,
      labels: false,
      measuresLit: false,
      speeds: [],
      motionCaption: null,
    });
  });
  test("live and loading: the WebView is mounted but invisible over the poster", () => {
    const c = scene3dLiveChrome({ live: true, status: "loading", moved: false, failedLast: false });
    expect(c.webView).toBe(true);
    expect(c.webViewOpacity).toBe(0);
    expect(c.frame).toBe(true);
    expect(c.pill).toBe("drag");
  });
  test("live and ready: visible; ↺ only after moved", () => {
    const ready = scene3dLiveChrome({
      live: true,
      status: "ready",
      moved: false,
      failedLast: false,
    });
    expect(ready.webViewOpacity).toBe(1);
    expect(ready.reset).toBe(false);
    expect(
      scene3dLiveChrome({ live: true, status: "ready", moved: true, failedLast: false }).reset,
    ).toBe(true);
    expect(
      scene3dLiveChrome({ live: true, status: "loading", moved: true, failedLast: false }).reset,
    ).toBe(false);
  });
  test("a live failure: no WebView, the failed pill, until the next tap", () => {
    expect(
      scene3dLiveChrome({ live: true, status: "failed", moved: true, failedLast: false }),
    ).toEqual({
      webView: false,
      webViewOpacity: 0,
      frame: false,
      pill: "failed",
      reset: false,
      physics: [],
      physicsNotice: null,
      labels: false,
      measuresLit: false,
      speeds: [],
      motionCaption: null,
    });
    expect(
      scene3dLiveChrome({ live: false, status: "loading", moved: false, failedLast: true }).pill,
    ).toBe("failed");
    expect(
      scene3dLiveChrome({ live: true, status: "loading", moved: false, failedLast: true }).pill,
    ).toBe("drag");
  });
  test("the labels toggle: only on a drawn live view of a scene that has labels (D6)", () => {
    const c = (i: Partial<Parameters<typeof scene3dLiveChrome>[0]>) =>
      scene3dLiveChrome({ live: true, status: "ready", moved: false, failedLast: false, ...i })
        .labels;
    expect(c({ hasLabels: true })).toBe(true);
    expect(c({ hasLabels: true, moved: true })).toBe(true);
    expect(c({ hasLabels: false })).toBe(false);
    expect(c({})).toBe(false);
    expect(c({ hasLabels: true, status: "loading" })).toBe(false);
    expect(c({ hasLabels: true, status: "failed" })).toBe(false);
    expect(c({ hasLabels: true, live: false })).toBe(false);
  });

  test("the Measures chip is lit only while the row is live: a poster draws no measures (D2)", () => {
    const c = (i: Partial<Parameters<typeof scene3dLiveChrome>[0]>) =>
      scene3dLiveChrome({ live: true, status: "ready", moved: false, failedLast: false, ...i })
        .measuresLit;
    expect(c({ measures: true })).toBe(true);
    expect(c({ measures: true, status: "loading" })).toBe(true);
    expect(c({ measures: false })).toBe(false);
    expect(c({})).toBe(false);
    // another row went live: this one is a poster again, its marks kept
    expect(c({ measures: true, live: false })).toBe(false);
    expect(c({ measures: true, status: "failed" })).toBe(false);
  });
});

describe("marks words (docs/feat/scene3d-labels.md)", () => {
  test("both tables carry the labels toggle and the Measures chip", () => {
    const en = scene3dUiWords("en-US");
    const it = scene3dUiWords("it-IT");
    expect([en.labelsOn, en.labelsOff, en.measures]).toEqual([
      "Labels on",
      "Labels off",
      "Measures",
    ]);
    expect([it.labelsOn, it.labelsOff, it.measures]).toEqual([
      "Etichette sì",
      "Etichette no",
      "Misure",
    ]);
  });
});

describe("words and stamps", () => {
  test("the inactive pill says tap to rotate (D7)", () => {
    expect(scene3dUiWords("it-IT").tap).toBe("Tocca per ruotare");
    expect(scene3dUiWords("en-US").tap).toBe("Tap to rotate");
    expect(scene3dUiWords("it-IT").hint).toBe("Trascina per ruotare · pizzica per lo zoom");
  });
  test("a touch stamp is timestamp + identifier", () => {
    expect(touchStamp({ timestamp: 12.5, identifier: 2 })).toBe("12.5:2");
    expect(touchStamp({ timestamp: 12.5, identifier: 2 })).not.toBe(
      touchStamp({ timestamp: 12.5, identifier: 3 }),
    );
  });
});

describe("createScene3dLive", () => {
  test("dispatch notifies subscribers only on a change; unsubscribe stops it", () => {
    const store = createScene3dLive();
    let calls = 0;
    const off = store.subscribe(() => {
      calls += 1;
    });
    store.dispatch({ t: "activate", id: "a" });
    store.dispatch({ t: "activate", id: "a" });
    expect(calls).toBe(1);
    expect(store.state().active).toBe("a");
    off();
    store.dispatch({ t: "reset" });
    expect(calls).toBe(1);
    expect(store.state().active).toBeNull();
  });
});

describe("physics chrome (docs/feat/scene3d-physics.md OD9)", () => {
  const chrome = (i: Partial<Parameters<typeof scene3dLiveChrome>[0]>) =>
    scene3dLiveChrome({ live: true, status: "ready", moved: false, failedLast: false, ...i });
  const actions = (c: ReturnType<typeof scene3dLiveChrome>) =>
    c.physics.map((b) => `${b.glyph} ${b.action}`);
  test("buttons only on a drawn live view, per the page's state", () => {
    expect(actions(chrome({ physics: "idle" }))).toEqual(["▶ start"]);
    expect(actions(chrome({ physics: "running" }))).toEqual(["❚❚ pause", "↻ restart"]);
    expect(actions(chrome({ physics: "paused" }))).toEqual(["▶ start", "↻ restart"]);
    expect(chrome({ physics: "idle", status: "loading" }).physics).toEqual([]);
    expect(chrome({ physics: "idle", live: false }).physics).toEqual([]); // a poster: a tap activates first
    expect(chrome({}).physics).toEqual([]); // a static scene
  });
  test("notices: init failed while live, a dropped block always", () => {
    expect(chrome({ physics: "unavailable" })).toMatchObject({
      physics: [],
      physicsNotice: "unavailable",
    });
    expect(chrome({ physics: null, live: false, physicsDropped: "newer" }).physicsNotice).toBe(
      "newer",
    );
    expect(chrome({ physics: null, live: false, physicsDropped: "invalid" }).physicsNotice).toBe(
      "unavailable",
    );
    expect(chrome({ physics: "idle" }).physicsNotice).toBeNull();
  });
  test("the Italian and English words", () => {
    expect(scene3dUiWords("it")).toMatchObject({
      start: "Avvia",
      pause: "Pausa",
      restart: "Ricomincia",
      physicsUnavailable: "Non riesco ad animare questa scena",
      physicsNewer: "Scena mostrata ferma: aggiorna l'app",
    });
    expect(scene3dUiWords("en")).toMatchObject({
      start: "Start",
      pause: "Pause",
      restart: "Restart",
    });
  });
});

describe("motion chrome (docs/feat/scene3d-motion-phone.md OD1-OD6)", () => {
  const spec = (raw: unknown): SceneSpec => {
    const r = validateScene(raw, { mode: "client" });
    if (!r.ok) throw new Error("not a scene");
    return r.spec;
  };
  const V8 = spec(SCENE_MOTION_SPEC);
  const chrome = (i: Partial<Parameters<typeof scene3dLiveChrome>[0]>) =>
    scene3dLiveChrome({
      live: true,
      status: "ready",
      moved: false,
      failedLast: false,
      spec: V8,
      speed: "normal",
      locale: "it",
      ...i,
    });
  const chips = (c: ReturnType<typeof scene3dLiveChrome>) =>
    c.speeds.map((s) => `${s.lit ? "✓ " : ""}${s.label}`);

  test("the e2e seed (OD7) is a tool-mode-valid scene under 64 KiB", () => {
    expect(validateScene(SCENE_MOTION_SPEC, { mode: "tool" }).ok).toBe(true);
    expect(JSON.stringify(SCENE_MOTION_SPEC).length).toBeLessThanOrEqual(64 * 1024);
  });

  test("idle: ▶ only, three chips with the given speed lit, the 1/25 caption", () => {
    const c = chrome({ physics: "idle" });
    expect(c.physics.map((b) => b.action)).toEqual(["start"]);
    expect(chips(c)).toEqual(["Lento", "✓ Normale", "Veloce"]);
    expect(c.motionCaption).toBe("al rallentatore 1/25 · 3000 giri/min reali");
    expect(c.physicsNotice).toBeNull();
    expect(chrome({ physics: "running" }).physics.map((b) => b.action)).toEqual([
      "pause",
      "restart",
    ]);
    expect(chrome({ physics: "paused" }).physics.map((b) => b.action)).toEqual([
      "start",
      "restart",
    ]);
  });

  test("the caption follows the chip; English words", () => {
    const slow = chrome({ physics: "running", speed: "slow" });
    expect(chips(slow)).toEqual(["✓ Lento", "Normale", "Veloce"]);
    expect(slow.motionCaption).toBe("al rallentatore 1/100 · 3000 giri/min reali");
    const fast = chrome({ physics: "paused", speed: "fast", locale: "en" });
    expect(chips(fast)).toEqual(["Slow", "Normal", "✓ Fast"]);
    expect(fast.motionCaption).toBe("slowed 1/6 · 3000 rpm real");
  });

  test("no chips and no caption before the first reply, on a poster, while loading", () => {
    for (const c of [
      chrome({ physics: null }),
      chrome({ physics: "idle", live: false }),
      chrome({ physics: "idle", status: "loading" }),
    ]) {
      expect(c.speeds).toEqual([]);
      expect(c.motionCaption).toBeNull();
      expect(c.physics).toEqual([]);
    }
  });

  test("a dropped motion block: the notice, no chips, no buttons", () => {
    const bare = spec({ ...SCENE_MOTION_SPEC, motion: undefined });
    for (const [motionDropped, notice] of [
      ["invalid", "unavailable"],
      ["newer", "newer"],
    ] as const) {
      const c = chrome({ spec: bare, motionDropped, physics: null });
      expect(c).toMatchObject({ physics: [], speeds: [], motionCaption: null });
      expect(c.physicsNotice).toBe(notice);
    }
  });

  test("motion + physics on one scene: physics wins, its buttons stay (no motion notice)", () => {
    const ball = spec(SCENE_PHYSICS_SPEC);
    const c = chrome({ spec: ball, motionDropped: "invalid", physics: "idle" });
    expect(c.physics.map((b) => b.action)).toEqual(["start"]);
    expect(c.physicsNotice).toBeNull();
    expect(c.speeds).toEqual([]);
  });

  test("a physics scene's chrome is unchanged (no speeds, no caption)", () => {
    const ball = spec(SCENE_PHYSICS_SPEC);
    const base = { live: true, status: "ready", moved: false, failedLast: false } as const;
    const before = scene3dLiveChrome({ ...base, physics: "idle" });
    const after = scene3dLiveChrome({ ...base, physics: "idle", spec: ball, speed: "fast" });
    expect(after).toEqual(before);
    expect(before).toMatchObject({ speeds: [], motionCaption: null });
  });

  test("motionStartRequests (OD4): Reduce Motion slows the FIRST start only", () => {
    const start = { op: "physics", action: "start" } as const;
    expect(motionStartRequests({ speed: "normal", started: false, reduceMotion: true })).toEqual({
      speed: "slow",
      requests: [{ op: "speed", speed: "slow" }, start],
    });
    expect(motionStartRequests({ speed: "normal", started: true, reduceMotion: true })).toEqual({
      speed: "normal",
      requests: [start],
    });
    // The user picked «Veloce» (the host marks the row started): never forced.
    expect(motionStartRequests({ speed: "fast", started: true, reduceMotion: true })).toEqual({
      speed: "fast",
      requests: [start],
    });
    expect(motionStartRequests({ speed: "normal", started: false, reduceMotion: false })).toEqual({
      speed: "normal",
      requests: [start],
    });
  });

  test("motionSpeedStep (OD6) clamps at both ends; motionResync re-sends the speed", () => {
    expect(motionSpeedStep("slow", -1)).toBe("slow");
    expect(motionSpeedStep("slow", 1)).toBe("normal");
    expect(motionSpeedStep("normal", 1)).toBe("fast");
    expect(motionSpeedStep("fast", 1)).toBe("fast");
    expect(motionSpeedStep("fast", -1)).toBe("normal");
    expect(motionResync("fast")).toEqual({ op: "speed", speed: "fast" });
  });

  test("the a11y words", () => {
    expect(scene3dUiWords("it")).toMatchObject({ slower: "Più lento", faster: "Più veloce" });
    expect(scene3dUiWords("en")).toMatchObject({ slower: "Slower", faster: "Faster" });
  });
});
