/**
 * The controls of a shown MOTION scene (docs/eval/scene3d-motion.md OD5/OD6),
 * decided ONCE for the phone, the web row and the standalone toolbar: the run
 * buttons (the physics ones, `physicsControls`), the speed chips and the grey
 * caption that says how much the mechanism is slowed. Pure; the look is the
 * renderer's. The selected chip reads from glyph + weight, never from hue.
 */
import { motionFastestRpm, motionTimeScale } from "./motion.ts";
import {
  SCENE3D_MOTION_SPEEDS,
  type Scene3dMotionSpeed,
  type Scene3dPhysicsState,
} from "./page.ts";
import { type PhysicsControls, physicsControls } from "./physics-view.ts";
import type { SceneMotionDropped, SceneSpec } from "./spec.ts";

export const MOTION_SPEED_WORDS = {
  it: { slow: "Lento", normal: "Normale", fast: "Veloce", speed: "Velocità" },
  en: { slow: "Slow", normal: "Normal", fast: "Fast", speed: "Speed" },
} as const;

/**
 * The time scale a speed runs at, from the comfortable scale `k`
 * (`motionTimeScale`): ¼k, k, 4k — never faster than real time.
 */
export function motionSpeedScale(k: number, speed: Scene3dMotionSpeed): number {
  if (speed === "slow") return k / 4;
  if (speed === "fast") return Math.min(1, 4 * k);
  return k;
}

/** The first «Start»'s speed: «Lento» with Reduce Motion on. */
export function motionFirstSpeed(reduceMotion: boolean): Scene3dMotionSpeed {
  return reduceMotion ? "slow" : "normal";
}

/** The TUI page's cycling button: slow → normal → fast → slow. */
export function motionNextSpeed(speed: Scene3dMotionSpeed): Scene3dMotionSpeed {
  const i = SCENE3D_MOTION_SPEEDS.indexOf(speed);
  return SCENE3D_MOTION_SPEEDS[(i + 1) % SCENE3D_MOTION_SPEEDS.length] ?? "normal";
}

/** «al rallentatore 1/25 · 3000 giri/min reali»; null when it runs in real time. */
export function motionCaption(scale: number, rpm: number, locale: "it" | "en"): string | null {
  if (scale >= 1) return null;
  const n = `1/${Math.round(1 / scale)}`;
  const r = Math.round(rpm);
  if (locale === "it")
    return r > 0 ? `al rallentatore ${n} · ${r} giri/min reali` : `al rallentatore ${n}`;
  return r > 0 ? `slowed ${n} · ${r} rpm real` : `slowed ${n}`;
}

export interface MotionSpeedChip {
  speed: Scene3dMotionSpeed;
  label: string;
  lit: boolean;
}

export interface MotionControls extends PhysicsControls {
  /** Empty when the run cannot be driven (dropped block, no reply yet). */
  speeds: MotionSpeedChip[];
  caption: string | null;
}

/**
 * `state`: the page's last `physics` reply (null: none yet). `dropped`: the
 * client dropped the motion block (`validateScene` `motionDropped`).
 */
export function motionControls(
  spec: SceneSpec,
  state: Scene3dPhysicsState | null,
  speed: Scene3dMotionSpeed,
  locale: "it" | "en",
  dropped?: SceneMotionDropped,
): MotionControls {
  const run = physicsControls(state, dropped);
  if (spec.motion === undefined || run.notice !== null || state === null) {
    return { ...run, speeds: [], caption: null };
  }
  const w = MOTION_SPEED_WORDS[locale];
  const scale = motionSpeedScale(motionTimeScale(spec), speed);
  return {
    ...run,
    speeds: SCENE3D_MOTION_SPEEDS.map((s) => ({ speed: s, label: w[s], lit: s === speed })),
    caption: motionCaption(scale, motionFastestRpm(spec.motion), locale),
  };
}
