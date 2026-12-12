/**
 * The motion run of a shown scene (docs/eval/scene3d-motion.md, design): the
 * same shape as `PhysicsRun` (`state`, `act`, `advance`, `poses`, `free`), so
 * the driver's rAF loop and `syncMeshes` drive it unchanged — but no Rapier and
 * no world: every pose is `motionPoses(spec, t)`, a pure function of the
 * mechanism time `t`. Restart = t := 0 (stateless). `advance(dt)` moves t by
 * `dt × scale` (the selected speed's time scale); auto-pause after 60 s of wall
 * time since the last start. DOM-free, so Bun tests it.
 */
import { motionSpeedScale } from "../src/scene3d/motion-view.ts";
import { motionPoses, motionTimeScale } from "../src/scene3d/motion.ts";
import type {
  Scene3dMotionSpeed,
  Scene3dPhysicsAction,
  Scene3dPhysicsState,
} from "../src/scene3d/page.ts";
import { physicsNext } from "../src/scene3d/physics-view.ts";
import type { SceneSpec } from "../src/scene3d/spec.ts";
import type { PhysicsPose } from "./physics.ts";

export const MOTION_AUTOPAUSE_S = 60;

export class MotionRun {
  /** Mechanism seconds since the last restart. */
  t = 0;
  private wall = 0;
  state: Scene3dPhysicsState = "idle";
  /** The comfortable time scale of the scene (`motionTimeScale`). */
  readonly k: number;
  private readonly frozen: ReadonlySet<string>;

  constructor(
    private readonly spec: SceneSpec,
    /** The ids the shown view draws; a moving part outside it stays at t = 0. */
    visible: ReadonlySet<string>,
    public speed: Scene3dMotionSpeed = "normal",
  ) {
    this.k = motionTimeScale(spec);
    const frozen = new Set<string>();
    for (const p of spec.motion?.parts ?? []) if (!visible.has(p.id)) frozen.add(p.id);
    this.frozen = frozen;
  }

  /** The time scale the selected speed runs at. */
  get scale(): number {
    return motionSpeedScale(this.k, this.speed);
  }

  /** A host action; returns whether the state changed. */
  act(action: Scene3dPhysicsAction): boolean {
    const before = this.state;
    if (action === "restart") this.t = 0;
    if (action === "start" && before !== "running") this.wall = 0;
    this.state = physicsNext(this.state, action);
    return this.state !== before;
  }

  /** Advance by real `seconds` (a frame gap) × the speed's scale. May auto-pause. */
  advance(seconds: number): void {
    if (this.state !== "running") return;
    const dt = Math.max(0, seconds);
    this.t += dt * this.scale;
    this.wall += dt;
    if (this.wall >= MOTION_AUTOPAUSE_S - 1e-9) this.state = "paused";
  }

  poses(): PhysicsPose[] {
    return motionPoses(this.spec, this.t, this.frozen).map((p) => ({ ...p, gone: false }));
  }

  /** Nothing to release (no world). */
  free(): void {}
}

/** The poster / first frame: every moving part at its t = 0 pose. */
export function motionRestPoses(spec: SceneSpec): PhysicsPose[] {
  return motionPoses(spec, 0).map((p) => ({ ...p, gone: false }));
}
