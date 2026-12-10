/**
 * Spec → physics world descriptors (docs/feat/scene3d-physics.md OD4/OD5).
 * Pure and Rapier-free: the viewer (`scene3d-viewer/physics.ts`) maps these
 * one-to-one onto Rapier. One body per visible TOP-LEVEL object: a listed
 * `dynamic` one moves, every other visible one is a fixed collider (`none` and
 * hidden objects have none). A group body is the compound of its visible
 * children. Shapes: box → cuboid, sphere → ball, cylinder → cylinder (a cone or
 * frustum → convex hull), plane → a 1 cm cuboid under its surface, extrusion and
 * lathe → convex hull when dynamic, triangle mesh when fixed (a window stays open).
 */
import { sceneBounds } from "./geometry.ts";
import {
  SCENE3D_PHYSICS_DEFAULTS as DEF,
  type SceneJointType,
  type SceneObject,
  type SceneSpec,
  type Vec3,
} from "./spec.ts";
import { type PrimitiveParams, objectShown, primitiveParams } from "./view.ts";

export type Quat = readonly [number, number, number, number];

export type PhysicsShape =
  | { kind: "cuboid"; half: Vec3 }
  | { kind: "ball"; radius: number }
  | { kind: "cylinder"; halfHeight: number; radius: number }
  /** Vertices come from the drawn geometry (`geometryFor(params)`), so collider = mesh. */
  | { kind: "hull"; params: PrimitiveParams }
  | { kind: "trimesh"; params: PrimitiveParams };

export interface PhysicsColliderDesc {
  shape: PhysicsShape;
  /** Relative to the body. */
  at: Vec3;
  rotation: Quat;
}

export interface PhysicsBodyDesc {
  /** Index in `spec.objects` (the mesh the viewer syncs). */
  index: number;
  id?: string;
  dynamic: boolean;
  at: Vec3;
  rotation: Quat;
  colliders: PhysicsColliderDesc[];
  /** kg over the whole body; absent → `density`. */
  mass?: number;
  density: number;
  velocity: Vec3;
  /** rad/s. */
  spin: Vec3;
  bounce: number;
  friction: number;
  /** Continuous collision detection: on for a dynamic sphere (fast small bodies tunnel). */
  ccd: boolean;
}

export interface PhysicsJointDesc {
  type: SceneJointType;
  /** Index into `bodies`. */
  a: number;
  /** Index into `bodies`, or null = the world. */
  b: number | null;
  /** Anchor in a's local frame. */
  anchorA: Vec3;
  /** Anchor in b's local frame (world coordinates when b is null). */
  anchorB: Vec3;
  /** Hinge axis in a's local frame (unit). */
  axis: Vec3;
  /** Hinge limits in radians. */
  limits?: readonly [number, number];
  /** b's orientation relative to a at t = 0 (a `fixed` joint keeps it). */
  relRotation: Quat;
}

export interface PhysicsWorldDesc {
  gravity: Vec3;
  bodies: PhysicsBodyDesc[];
  joints: PhysicsJointDesc[];
  /** Lowest y of the visible scene: a body 50 m below it stops being drawn. */
  floor: number;
}

const DEG = Math.PI / 180;
const IDENTITY: Quat = [0, 0, 0, 1];

/** three.js Euler `XYZ` (degrees) → quaternion [x,y,z,w]. */
export function eulerQuat(rotate: Vec3 | undefined): Quat {
  const [x, y, z] = (rotate ?? [0, 0, 0]).map((d) => (d * DEG) / 2) as [number, number, number];
  const c1 = Math.cos(x);
  const c2 = Math.cos(y);
  const c3 = Math.cos(z);
  const s1 = Math.sin(x);
  const s2 = Math.sin(y);
  const s3 = Math.sin(z);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3,
  ];
}

export function quatMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

export function rotateVec(q: Quat, v: Vec3): Vec3 {
  const p = quatMul(quatMul(q, [v[0], v[1], v[2], 0]), conj(q));
  return [p[0], p[1], p[2]];
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** A world point in a body's local frame. */
const toLocal = (body: { at: Vec3; rotation: Quat }, p: Vec3): Vec3 =>
  rotateVec(conj(body.rotation), sub(p, body.at));

const PLANE_THICKNESS = 0.01;

/** The shape of one leaf primitive (null: incomplete, never drawn → no collider). */
function leafShape(o: SceneObject, dynamic: boolean): { shape: PhysicsShape; offset: Vec3 } | null {
  const p = primitiveParams(o);
  if (p === null) return null;
  const at0: Vec3 = [0, 0, 0];
  switch (p.kind) {
    case "box":
      return {
        shape: { kind: "cuboid", half: [p.width / 2, p.height / 2, p.depth / 2] },
        offset: at0,
      };
    case "sphere":
      return { shape: { kind: "ball", radius: p.radius }, offset: at0 };
    case "cylinder":
      return p.radiusTop === p.radiusBottom
        ? {
            shape: { kind: "cylinder", halfHeight: p.height / 2, radius: p.radiusTop },
            offset: at0,
          }
        : { shape: { kind: "hull", params: p }, offset: at0 };
    case "plane":
      return {
        shape: { kind: "cuboid", half: [p.width / 2, PLANE_THICKNESS / 2, p.depth / 2] },
        offset: [0, -PLANE_THICKNESS / 2, 0],
      };
    case "extrusion":
    case "lathe":
      return { shape: { kind: dynamic ? "hull" : "trimesh", params: p }, offset: at0 };
  }
}

/** The colliders of a top-level object, in its own (body) frame. */
function collidersOf(
  top: SceneObject,
  dynamic: boolean,
  visible: ReadonlySet<string>,
): PhysicsColliderDesc[] {
  const out: PhysicsColliderDesc[] = [];
  const visit = (o: SceneObject, at: Vec3, rotation: Quat): void => {
    if (o.type === "group") {
      for (const c of o.children ?? []) {
        if (!objectShown(c, visible)) continue;
        const r = eulerQuat(c.rotate);
        visit(c, add(at, rotateVec(rotation, c.at ?? [0, 0, 0])), quatMul(rotation, r));
      }
      return;
    }
    const leaf = leafShape(o, dynamic);
    if (leaf === null) return;
    out.push({ shape: leaf.shape, at: add(at, rotateVec(rotation, leaf.offset)), rotation });
  };
  visit(top, [0, 0, 0], IDENTITY);
  return out;
}

/** The world a shown physics scene starts from, for the visible set of one view. null: no physics. */
export function physicsWorldDesc(
  spec: SceneSpec,
  visible: ReadonlySet<string>,
): PhysicsWorldDesc | null {
  const physics = spec.physics;
  if (physics === undefined) return null;
  const listed = new Map(physics.bodies.map((b) => [b.id, b]));
  const bodies: PhysicsBodyDesc[] = [];
  const byId = new Map<string, number>();
  spec.objects.forEach((o, index) => {
    if (!objectShown(o, visible)) return;
    const b = o.id !== undefined ? listed.get(o.id) : undefined;
    const type = b?.type ?? "fixed";
    if (type === "none") return;
    const dynamic = type === "dynamic";
    const colliders = collidersOf(o, dynamic, visible);
    if (colliders.length === 0) return;
    const spin = b?.spin ?? [0, 0, 0];
    const desc: PhysicsBodyDesc = {
      index,
      dynamic,
      at: o.at ?? [0, 0, 0],
      rotation: eulerQuat(o.rotate),
      colliders,
      density: DEF.density,
      velocity: b?.velocity ?? [0, 0, 0],
      spin: [spin[0] * DEG, spin[1] * DEG, spin[2] * DEG],
      bounce: b?.bounce ?? DEF.bounce,
      friction: b?.friction ?? DEF.friction,
      ccd: dynamic && o.type === "sphere",
    };
    if (o.id !== undefined) {
      desc.id = o.id;
      byId.set(o.id, bodies.length);
    }
    if (b?.mass !== undefined) desc.mass = b.mass;
    bodies.push(desc);
  });
  const joints: PhysicsJointDesc[] = [];
  for (const j of physics.joints ?? []) {
    const a = byId.get(j.a);
    const b = j.b === undefined ? null : byId.get(j.b);
    if (a === undefined || b === undefined) continue; // hidden in this view → no joint
    const ba = bodies[a];
    if (ba === undefined || !ba.dynamic) continue;
    const bb = b === null ? null : bodies[b];
    const axis = rotateVec(conj(ba.rotation), j.axis ?? [0, 1, 0]);
    const len = Math.hypot(...axis) || 1;
    const joint: PhysicsJointDesc = {
      type: j.type,
      a,
      b,
      anchorA: toLocal(ba, j.anchor),
      anchorB: bb ? toLocal(bb, j.anchor) : j.anchor,
      axis: [axis[0] / len, axis[1] / len, axis[2] / len],
      relRotation: quatMul(conj(ba.rotation), bb?.rotation ?? IDENTITY),
    };
    if (j.limits !== undefined) joint.limits = [j.limits[0] * DEG, j.limits[1] * DEG];
    joints.push(joint);
  }
  return {
    gravity: physics.gravity ?? DEF.gravity,
    bodies,
    joints,
    floor: sceneBounds(spec, visible)?.min[1] ?? 0,
  };
}
