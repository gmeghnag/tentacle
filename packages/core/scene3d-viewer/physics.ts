/**
 * The physics run of a shown scene (docs/feat/scene3d-physics.md OD6): the
 * descriptors of `physicsWorldDesc` mapped one-to-one onto Rapier (compat build,
 * the wasm inlined: no fetch under `connect-src 'none'`). DOM-free, so Bun tests
 * it with the real engine. Fixed dt 1/60, at most 4 steps per advance (excess
 * dropped: slow motion, never a death spiral), auto-pause after 30 s of
 * simulated time since the last start, restart = rebuild from the descriptors
 * (never a snapshot), a body 50 m below the scene stops being simulated/drawn.
 */
import RAPIER from "@dimforge/rapier3d-compat";
import type { Scene3dPhysicsAction, Scene3dPhysicsState } from "../src/scene3d/page.ts";
import type {
  PhysicsBodyDesc,
  PhysicsShape,
  PhysicsWorldDesc,
} from "../src/scene3d/physics-colliders.ts";
import { physicsNext } from "../src/scene3d/physics-view.ts";
import { geometryFor } from "./geometry-three.ts";

export type Rapier = typeof RAPIER;

export const PHYSICS_DT = 1 / 60;
export const PHYSICS_MAX_STEPS = 4;
export const PHYSICS_AUTOPAUSE_S = 30;
export const PHYSICS_FALL_GUARD_M = 50;

let loading: Promise<Rapier> | null = null;

/** Rapier, initialised once and only when a physics scene is SHOWN (never for posters). */
export function loadRapier(): Promise<Rapier> {
  if (loading === null) {
    loading = RAPIER.init().then(() => RAPIER);
    loading.catch(() => {
      loading = null; // a later show may retry
    });
  }
  return loading;
}

export interface PhysicsPose {
  /** `spec.objects` index of the mesh. */
  index: number;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  /** Fell 50 m below the scene: no longer simulated or drawn. */
  gone: boolean;
}

/** The part of a three `Object3D` a pose writes (a plain object in tests). */
export interface PoseTarget {
  position: { set(x: number, y: number, z: number): unknown };
  quaternion: { set(x: number, y: number, z: number, w: number): unknown };
  visible: boolean;
  userData: Record<string, unknown>;
}

/**
 * Mesh ← pose. A body past the fall guard is hidden; once a restart brings it
 * back it gets the visibility it had before the fall (a cut wall stays cut).
 */
export function applyPose(node: PoseTarget, p: PhysicsPose): void {
  node.position.set(...p.position);
  node.quaternion.set(...p.quaternion);
  const fell = node.userData.shownBeforeFall;
  if (p.gone) {
    if (typeof fell !== "boolean") node.userData.shownBeforeFall = node.visible;
    node.visible = false;
  } else if (typeof fell === "boolean") {
    node.visible = fell;
    node.userData.shownBeforeFall = undefined;
  }
}

function vertices(shape: Extract<PhysicsShape, { kind: "hull" | "trimesh" }>): {
  points: Float32Array;
  indices: Uint32Array;
} {
  const g = geometryFor(shape.params);
  const pos = g.getAttribute("position");
  const points = new Float32Array(pos.array);
  const idx = g.getIndex();
  const indices = idx
    ? new Uint32Array(idx.array)
    : Uint32Array.from({ length: points.length / 3 }, (_, i) => i);
  g.dispose();
  return { points, indices };
}

function colliderDesc(R: Rapier, shape: PhysicsShape): RAPIER.ColliderDesc | null {
  switch (shape.kind) {
    case "cuboid":
      return R.ColliderDesc.cuboid(shape.half[0], shape.half[1], shape.half[2]);
    case "ball":
      return R.ColliderDesc.ball(shape.radius);
    case "cylinder":
      return R.ColliderDesc.cylinder(shape.halfHeight, shape.radius);
    case "hull":
      return R.ColliderDesc.convexHull(vertices(shape).points);
    case "trimesh": {
      const v = vertices(shape);
      return R.ColliderDesc.trimesh(v.points, v.indices);
    }
  }
}

const vec = (v: readonly number[]) => ({ x: v[0] ?? 0, y: v[1] ?? 0, z: v[2] ?? 0 });
const quat = (q: readonly number[]) => ({ x: q[0] ?? 0, y: q[1] ?? 0, z: q[2] ?? 0, w: q[3] ?? 1 });

export class PhysicsRun {
  private world: RAPIER.World | null = null;
  private bodies: { desc: PhysicsBodyDesc; body: RAPIER.RigidBody; gone: boolean }[] = [];
  private acc = 0;
  private runTime = 0;
  /** Simulated seconds since the last restart. */
  simTime = 0;
  state: Scene3dPhysicsState = "idle";

  constructor(
    private readonly R: Rapier,
    private readonly desc: PhysicsWorldDesc,
  ) {
    this.build();
  }

  private build(): void {
    const { R, desc } = this;
    this.world?.free();
    const world = new R.World(vec(desc.gravity));
    world.timestep = PHYSICS_DT;
    this.bodies = [];
    for (const d of desc.bodies) {
      const bd = (d.dynamic ? R.RigidBodyDesc.dynamic() : R.RigidBodyDesc.fixed())
        .setTranslation(d.at[0], d.at[1], d.at[2])
        .setRotation(quat(d.rotation));
      if (d.dynamic) {
        bd.setLinvel(d.velocity[0], d.velocity[1], d.velocity[2]);
        bd.setAngvel(vec(d.spin));
        bd.setCcdEnabled(d.ccd);
      }
      const body = world.createRigidBody(bd);
      for (const c of d.colliders) {
        const cd = colliderDesc(R, c.shape);
        if (cd === null) continue; // a degenerate hull: no collider, never a crash
        cd.setTranslation(c.at[0], c.at[1], c.at[2]).setRotation(quat(c.rotation));
        cd.setRestitution(d.bounce).setFriction(d.friction);
        if (d.mass !== undefined) cd.setMass(d.mass / d.colliders.length);
        else cd.setDensity(d.density);
        world.createCollider(cd, body);
      }
      this.bodies.push({ desc: d, body, gone: false });
    }
    let ground: RAPIER.RigidBody | null = null;
    const theGround = (): RAPIER.RigidBody => {
      if (ground === null) ground = world.createRigidBody(R.RigidBodyDesc.fixed());
      return ground;
    };
    for (const j of desc.joints) {
      const a = this.bodies[j.a]?.body;
      const b = j.b === null ? theGround() : this.bodies[j.b]?.body;
      if (a === undefined || b === undefined) continue;
      let data: RAPIER.JointData;
      if (j.type === "hinge") {
        data = R.JointData.revolute(vec(j.anchorA), vec(j.anchorB), vec(j.axis));
        const hinge = world.createImpulseJoint(data, a, b, true) as RAPIER.RevoluteImpulseJoint;
        if (j.limits !== undefined) hinge.setLimits(j.limits[0], j.limits[1]);
        continue;
      }
      if (j.type === "ball") {
        data = R.JointData.spherical(vec(j.anchorA), vec(j.anchorB));
      } else {
        const r = j.relRotation;
        data = R.JointData.fixed(
          vec(j.anchorA),
          quat([0, 0, 0, 1]),
          vec(j.anchorB),
          quat([-r[0], -r[1], -r[2], r[3]]),
        );
      }
      world.createImpulseJoint(data, a, b, true);
    }
    this.world = world;
    this.acc = 0;
    this.runTime = 0;
    this.simTime = 0;
  }

  /** A host action; returns whether the state changed (a restart always rebuilds the world). */
  act(action: Scene3dPhysicsAction): boolean {
    const before = this.state;
    if (action === "restart") this.build();
    if (action === "start" && before !== "running") this.runTime = 0;
    this.state = physicsNext(this.state, action);
    if (this.state !== "running") this.acc = 0;
    return this.state !== before;
  }

  /** Advance by real `seconds` (a frame gap); returns the steps taken. May auto-pause. */
  advance(seconds: number): number {
    const world = this.world;
    if (this.state !== "running" || world === null) return 0;
    this.acc += Math.max(0, seconds);
    let n = Math.floor(this.acc / PHYSICS_DT);
    if (n > PHYSICS_MAX_STEPS) {
      n = PHYSICS_MAX_STEPS;
      this.acc = 0; // drop the excess: slow motion, never catch-up for ever
    } else {
      this.acc -= n * PHYSICS_DT;
    }
    let steps = 0;
    for (; steps < n; steps++) {
      world.step();
      this.simTime += PHYSICS_DT;
      this.runTime += PHYSICS_DT;
      if (this.runTime >= PHYSICS_AUTOPAUSE_S - 1e-9) {
        steps++;
        this.state = "paused";
        this.acc = 0;
        break;
      }
    }
    const limit = this.desc.floor - PHYSICS_FALL_GUARD_M;
    for (const b of this.bodies) {
      if (!b.gone && b.desc.dynamic && b.body.translation().y < limit) {
        b.gone = true;
        b.body.setEnabled(false);
      }
    }
    return steps;
  }

  /** The dynamic bodies' poses (fixed ones never move). */
  poses(): PhysicsPose[] {
    const out: PhysicsPose[] = [];
    for (const b of this.bodies) {
      if (!b.desc.dynamic) continue;
      const t = b.body.translation();
      const r = b.body.rotation();
      out.push({
        index: b.desc.index,
        position: [t.x, t.y, t.z],
        quaternion: [r.x, r.y, r.z, r.w],
        gone: b.gone,
      });
    }
    return out;
  }

  /** Discard the world (unmount / a new show). */
  free(): void {
    this.world?.free();
    this.world = null;
    this.bodies = [];
  }
}
