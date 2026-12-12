/**
 * The inline live scene (docs/feat/scene3d-phone-live.md, Active A): which ONE
 * scene row is live (rotatable in the chat), and what deactivates it. Pure and
 * React-free (AGENTS §7): `Scene3dBlock` and `SessionScreen` only dispatch the
 * events and render the answer.
 *
 * Tap outside: a touch that starts on the live block reaches the block wrapper
 * (`touchBlock`) BEFORE the screen root (`touchScreen`) with the same
 * `nativeEvent` — React's bubbling order — so the root keeps the view live only
 * for the stamp it just saw inside, and drops it for any other touch.
 */
import {
  type MotionSpeedChip,
  type PhysicsButton,
  type PhysicsControls,
  SCENE3D_MOTION_SPEEDS,
  type Scene3dMotionSpeed,
  type Scene3dPhysicsState,
  type Scene3dRequest,
  type SceneMotionDropped,
  type ScenePhysicsDropped,
  type SceneSpec,
  motionControls,
  motionFirstSpeed,
  physicsControls,
} from "@tentacle/core";
import type { Scene3dFullStatus } from "./scene3d-display.ts";

export interface Scene3dLiveState {
  /** The live block's id (its tool call id), or null: every row is a poster. */
  readonly active: string | null;
  /** The touch stamp last seen starting inside the live block. */
  readonly inside: string | null;
}

export type Scene3dLiveEvent =
  /** A tap on an inactive poster or chip. */
  | { readonly t: "activate"; readonly id: string }
  /** A touch starting on a scene block (wrapper `onTouchStart`). */
  | { readonly t: "touchBlock"; readonly id: string; readonly stamp: string }
  /** The same touch at the screen root (after bubbling). */
  | { readonly t: "touchScreen"; readonly stamp: string }
  /** The user started scrolling the transcript («scorrendo via»). */
  | { readonly t: "scrollBegin" }
  /** Full screen opened from it, a live failure, the row unmounted. */
  | { readonly t: "release"; readonly id: string }
  /** The session screen unmounted. */
  | { readonly t: "reset" };

export const SCENE3D_LIVE_IDLE: Scene3dLiveState = { active: null, inside: null };

/** `${timestamp}:${identifier}` of a touch: the same for every ancestor it bubbles to. */
export function touchStamp(e: { readonly timestamp: number; readonly identifier: number }): string {
  return `${e.timestamp}:${e.identifier}`;
}

/** The state after one event; the SAME object when nothing changed (no re-render). */
export function liveReduce(s: Scene3dLiveState, e: Scene3dLiveEvent): Scene3dLiveState {
  switch (e.t) {
    case "activate":
      return s.active === e.id ? s : { active: e.id, inside: null };
    case "touchBlock":
      return e.id === s.active && s.inside !== e.stamp ? { active: s.active, inside: e.stamp } : s;
    case "touchScreen": {
      const active = s.active !== null && s.inside === e.stamp ? s.active : null;
      return active === s.active && s.inside === null ? s : { active, inside: null };
    }
    case "scrollBegin":
      return s.active === null && s.inside === null ? s : SCENE3D_LIVE_IDLE;
    case "release":
      return s.active === e.id ? SCENE3D_LIVE_IDLE : s;
    case "reset":
      return SCENE3D_LIVE_IDLE;
  }
}

/**
 * The scroll guard (OD1): `true` = L1, the transcript does not scroll while a
 * view is live (a disabled `UIScrollView` pan cannot steal the drag); `false` =
 * L0, WebKit alone keeps the drag. Decided by flow 57 (Execution step 0).
 */
export const SCENE3D_LOCK_LIST = true;

export function listScrollEnabled(s: Scene3dLiveState, lock: boolean = SCENE3D_LOCK_LIST): boolean {
  return !(lock && s.active !== null);
}

/**
 * Does a touch starting on block `id`'s scene box own the row's sideways pan?
 * Only while that block is live: a drag there turns the scene, so the row's
 * time swipe (`SwipeTime`, told through `HScrollOwnership`) must not take it.
 * A poster gives the pan back to the row.
 */
export function ownsRowPan(s: Scene3dLiveState, id: string): boolean {
  return s.active === id;
}

export interface Scene3dLiveChrome {
  /** Mount the live WebView. */
  readonly webView: boolean;
  /** 0 until the page's `ready`: the poster stays visible under it (no blank flash). */
  readonly webViewOpacity: 0 | 1;
  /** The hairline frame of a live view. */
  readonly frame: boolean;
  /** «Tocca per ruotare» · «Trascina per ruotare · pizzica per lo zoom» · the failure. */
  readonly pill: "tap" | "drag" | "failed";
  /** ↺ «Reimposta vista»: only after the user rotated a drawn view. */
  readonly reset: boolean;
  /** The physics capsule (docs/feat/scene3d-physics.md OD9): only on a drawn live view. */
  readonly physics: PhysicsButton[];
  /** A grey line under the box: physics could not run, or a newer format. */
  readonly physicsNotice: PhysicsControls["notice"];
  /** The labels on/off toggle (docs/feat/scene3d-labels.md): a drawn live view of a scene with labels. */
  readonly labels: boolean;
  /** The «Measures» chip lit: measures on AND a live view (a poster never draws them, D2). */
  readonly measuresLit: boolean;
  /**
   * A motion scene's speed chips (docs/feat/scene3d-motion-phone.md OD1/OD2):
   * exactly when the run buttons show; `lit` = the selected one.
   */
  readonly speeds: MotionSpeedChip[];
  /** «al rallentatore 1/25 · 3000 giri/min reali»; null in real time or with no chips. */
  readonly motionCaption: string | null;
}

/** What the scene box shows (the poster is always under it). */
export function scene3dLiveChrome(i: {
  readonly live: boolean;
  readonly status: Scene3dFullStatus;
  readonly moved: boolean;
  readonly failedLast: boolean;
  /** The page's last `physics` reply (null: none yet, a static scene, or not live). */
  readonly physics?: Scene3dPhysicsState | null;
  /** The row's client validation dropped the block (`physicsDropped`). */
  readonly physicsDropped?: ScenePhysicsDropped;
  /** The scene (any variant) has labels (`markControls(...).labels !== null`). */
  readonly hasLabels?: boolean;
  /** The row's marks have measures on. */
  readonly measures?: boolean;
  /** The shown scene: a `motion` block gets the speed chips and the caption. */
  readonly spec?: SceneSpec;
  /** The row's selected speed (default «normal»). */
  readonly speed?: Scene3dMotionSpeed;
  readonly locale?: "it" | "en";
  /** The row's client validation dropped the motion block (`motionDropped`). */
  readonly motionDropped?: SceneMotionDropped;
}): Scene3dLiveChrome {
  const drawn = i.live && i.status === "ready";
  const state = drawn ? (i.physics ?? null) : null;
  // A motion scene, or one whose motion block was dropped — unless physics owns
  // it (motion + physics → physics wins, motion dropped: the physics run stays).
  const motion =
    i.spec !== undefined &&
    i.physicsDropped === undefined &&
    (i.spec.motion !== undefined ||
      (i.motionDropped !== undefined && i.spec.physics === undefined));
  const m =
    motion && i.spec !== undefined
      ? motionControls(i.spec, state, i.speed ?? "normal", i.locale ?? "it", i.motionDropped)
      : { ...physicsControls(state, i.physicsDropped), speeds: [], caption: null };
  const physics = {
    physics: m.buttons,
    physicsNotice: m.notice,
    speeds: m.speeds,
    motionCaption: m.caption,
  };
  if (i.live && i.status !== "failed") {
    return {
      webView: true,
      webViewOpacity: drawn ? 1 : 0,
      frame: true,
      pill: "drag",
      reset: drawn && i.moved,
      ...physics,
      labels: drawn && i.hasLabels === true,
      measuresLit: i.measures === true,
    };
  }
  const failed = i.live || i.failedLast;
  return {
    webView: false,
    webViewOpacity: 0,
    frame: false,
    pill: failed ? "failed" : "tap",
    reset: false,
    ...physics,
    labels: false,
    measuresLit: false,
  };
}

/**
 * What a press of ▶ «Avvia» sends (OD4): with Reduce Motion on, the row's
 * FIRST start runs at «Lento» (`motionFirstSpeed`), its `{op:"speed"}` sent
 * BEFORE the start. `started`: the row already started once, or the user
 * picked a speed — then the speed is never forced.
 */
export function motionStartRequests(i: {
  readonly speed: Scene3dMotionSpeed;
  readonly started: boolean;
  readonly reduceMotion: boolean;
}): { speed: Scene3dMotionSpeed; requests: Scene3dRequest[] } {
  const start: Scene3dRequest = { op: "physics", action: "start" };
  if (i.started || !i.reduceMotion) return { speed: i.speed, requests: [start] };
  const speed = motionFirstSpeed(true);
  return { speed, requests: [{ op: "speed", speed }, start] };
}

/** The chip row's VoiceOver increment/decrement (OD6): clamps, never wraps. */
export function motionSpeedStep(speed: Scene3dMotionSpeed, step: 1 | -1): Scene3dMotionSpeed {
  const i = SCENE3D_MOTION_SPEEDS.indexOf(speed) + step;
  return SCENE3D_MOTION_SPEEDS[Math.max(0, Math.min(SCENE3D_MOTION_SPEEDS.length - 1, i))] ?? speed;
}

/** A new WebView starts at the page's «normal»: its first `physics` reply re-sends the row's speed (OD3). */
export function motionResync(speed: Scene3dMotionSpeed): Scene3dRequest {
  return { op: "speed", speed };
}

export interface Scene3dLiveStore {
  state(): Scene3dLiveState;
  dispatch(e: Scene3dLiveEvent): void;
  subscribe(listener: () => void): () => void;
}

export function createScene3dLive(): Scene3dLiveStore {
  let state = SCENE3D_LIVE_IDLE;
  const listeners = new Set<() => void>();
  return {
    state: () => state,
    dispatch(e) {
      const next = liveReduce(state, e);
      if (next === state) return;
      state = next;
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app's ONE live-scene store: one live view per app. */
export const scene3dLive: Scene3dLiveStore = createScene3dLive();
