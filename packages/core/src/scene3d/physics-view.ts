/**
 * Which physics buttons and which notice a shown scene gets (docs/feat/
 * scene3d-physics.md OD9), decided ONCE for the phone and the standalone
 * toolbar. Pure: the words and the look are the renderer's. The state reads from
 * glyph + word, never from hue (the owner is colour-blind).
 */
import type { Scene3dPhysicsAction, Scene3dPhysicsState } from "./page.ts";
import type { ScenePhysicsDropped } from "./spec.ts";

export interface PhysicsButton {
  action: Scene3dPhysicsAction;
  glyph: string;
}

export interface PhysicsControls {
  buttons: PhysicsButton[];
  /** A grey line under the scene: physics could not run, or a newer format. */
  notice: "unavailable" | "newer" | null;
}

const START: PhysicsButton = { action: "start", glyph: "▶" };
const PAUSE: PhysicsButton = { action: "pause", glyph: "❚❚" };
const RESTART: PhysicsButton = { action: "restart", glyph: "↻" };

/**
 * `state`: the page's last `physics` reply (null: none yet, or a static scene).
 * `dropped`: the client dropped the block (`validateScene` `physicsDropped`).
 */
export function physicsControls(
  state: Scene3dPhysicsState | null,
  dropped?: ScenePhysicsDropped,
): PhysicsControls {
  if (dropped === "newer") return { buttons: [], notice: "newer" };
  if (dropped === "invalid") return { buttons: [], notice: "unavailable" };
  switch (state) {
    case "idle":
      return { buttons: [START], notice: null };
    case "running":
      return { buttons: [PAUSE, RESTART], notice: null };
    case "paused":
      return { buttons: [START, RESTART], notice: null };
    case "unavailable":
      return { buttons: [], notice: "unavailable" };
    default:
      return { buttons: [], notice: null };
  }
}

/**
 * The next state of a run for a host action (the page owns the run; this is
 * its transition table, so it is tested once). `unavailable` never leaves.
 */
export function physicsNext(
  state: Scene3dPhysicsState,
  action: Scene3dPhysicsAction,
): Scene3dPhysicsState {
  if (state === "unavailable") return state;
  if (action === "restart") return "idle";
  if (action === "start") return "running";
  return state === "running" ? "paused" : state;
}
