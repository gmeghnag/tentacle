/**
 * The `scene3d` spec (docs/feat/scene3d-core.md, slice S1): a declarative 3D
 * scene as plain JSON, the arguments of the model's `scene3d` tool.
 *
 * Conventions every renderer AND `geometry.ts` agree on: metres, y-up,
 * right-handed, the floor is y=0; rotations in degrees applied as three.js Euler
 * `XYZ`; `at` is the CENTRE of a box/sphere/cylinder/plane; an `extrusion`
 * profile lies in local x/y, extruded along +z over `0..depth`, `at` = profile
 * origin; a `lathe` profile is `[radius, y]`, `at` = base centre; a `plane` is
 * horizontal, `size` = `[w, d]`.
 */

export const SCENE3D_MIME_TYPE = "application/vnd.tentacle.scene3d+json";
export const SCENE3D_VERSION = 1;
export const SCENE3D_FOV_DEG = 45;

export const SCENE3D_PRESETS = ["day", "evening", "night", "studio"] as const;
export type Scene3dPreset = (typeof SCENE3D_PRESETS)[number];

export const SCENE3D_PRIMITIVES = [
  "box",
  "cylinder",
  "sphere",
  "plane",
  "extrusion",
  "lathe",
  "group",
] as const;
export type Scene3dPrimitive = (typeof SCENE3D_PRIMITIVES)[number];

/** One source of truth for every limit (validator, schema text, tool text). */
export const SCENE3D_CAPS = {
  maxBytes: 65536,
  maxObjects: 500,
  maxDepth: 8,
  maxProfilePoints: 64,
  maxHoles: 16,
  minSegments: 3,
  maxSegments: 64,
  maxExtraLights: 8,
  maxVariants: 12,
  maxMarks: 50,
  maxText: 80,
  maxTitle: 80,
  maxVariantName: 24,
  maxCoord: 10000,
  maxTriangles: 200000,
  maxIdLength: 40,
} as const;

export type Vec3 = readonly [number, number, number];
export type Vec2 = readonly [number, number];

export interface SceneMaterial {
  color: string;
  roughness?: number;
  metalness?: number;
  opacity?: number;
}

export interface SceneObject {
  id?: string;
  type: Scene3dPrimitive;
  at?: Vec3;
  rotate?: Vec3;
  material?: string;
  hidden?: boolean;
  /** A vertical enclosure a renderer may cut away when it faces the viewer. */
  wall?: boolean;
  size?: readonly number[];
  radius?: number;
  radiusTop?: number;
  radiusBottom?: number;
  height?: number;
  segments?: number;
  profile?: readonly Vec2[];
  holes?: readonly (readonly Vec2[])[];
  depth?: number;
  children?: SceneObject[];
}

export interface SceneLights {
  preset?: Scene3dPreset;
  extra?: { type: "directional" | "point"; at: Vec3; color?: string; intensity?: number }[];
}

export interface SceneCamera {
  position: Vec3;
  target: Vec3;
}

export interface SceneDimension {
  from: Vec3;
  to: Vec3;
  label: string;
  /** An object id: the measure hides whenever that object is not visible. */
  for?: string;
}

export interface SceneLabel {
  at: Vec3;
  text: string;
  for?: string;
}

export interface SceneVariant {
  name: string;
  show?: string[];
  hide?: string[];
  materials?: Record<string, string>;
  lights?: SceneLights;
  camera?: SceneCamera;
}

// ── physics (docs/feat/scene3d-physics.md, S5): an OPTIONAL top-level block ──

/** The physics block's own format version (independent of the scene's `v`). */
export const SCENE3D_PHYSICS_VERSION = 1;

/** One source of truth for the physics limits (validator, guide text). */
export const SCENE3D_PHYSICS_CAPS = {
  maxBodies: 200,
  maxJoints: 20,
  maxGravity: 50,
  maxMass: 10000,
  maxSpeed: 50,
  maxSpin: 3600,
  maxFriction: 2,
} as const;

/** Physics defaults (OD4): an unlisted visible object is a `fixed` collider. */
export const SCENE3D_PHYSICS_DEFAULTS = {
  gravity: [0, -9.81, 0] as Vec3,
  bounce: 0.3,
  friction: 0.6,
  /** kg/m³, when `mass` is absent. */
  density: 500,
} as const;

export const SCENE3D_BODY_TYPES = ["dynamic", "fixed", "none"] as const;
export type SceneBodyType = (typeof SCENE3D_BODY_TYPES)[number];

export const SCENE3D_JOINT_TYPES = ["hinge", "ball", "fixed"] as const;
export type SceneJointType = (typeof SCENE3D_JOINT_TYPES)[number];

export interface SceneBody {
  /** A TOP-LEVEL object id. */
  id: string;
  type: SceneBodyType;
  /** kg (dynamic only); else density 500 kg/m³. */
  mass?: number;
  /** m/s at t = 0 (dynamic only). */
  velocity?: Vec3;
  /** deg/s at t = 0 (dynamic only). */
  spin?: Vec3;
  bounce?: number;
  friction?: number;
}

export interface SceneJoint {
  type: SceneJointType;
  /** A dynamic body's id. */
  a: string;
  /** A body or any collider object's id; absent = jointed to the world. */
  b?: string;
  /** World point at t = 0. */
  anchor: Vec3;
  /** Hinge axis (world, t = 0); default [0,1,0]. */
  axis?: Vec3;
  /** Hinge limits in degrees, min < max. */
  limits?: Vec2;
}

export interface ScenePhysics {
  v: 1;
  gravity?: Vec3;
  bodies: SceneBody[];
  joints?: SceneJoint[];
}

// ── motion (docs/eval/scene3d-motion.md, OD2): an OPTIONAL top-level block ──

/** The motion block's own format version (independent of the scene's `v`). */
export const SCENE3D_MOTION_VERSION = 1;

/** One source of truth for the motion limits (validator, guide text). */
export const SCENE3D_MOTION_CAPS = {
  maxParts: 64,
  maxRpm: 20000,
  maxRatio: 100,
  minSeconds: 0.2,
  maxSeconds: 120,
  maxFollowDepth: 4,
} as const;

/** Turns for ever about `axis` through `pivot`: `rpm` (drives itself) XOR `follow` + `ratio`. */
export interface SceneSpin {
  pivot: Vec3;
  axis: Vec3;
  rpm?: number;
  follow?: string;
  ratio?: number;
  /** Degrees added at t = 0. */
  phase?: number;
}

/** Cosine back and forth between `from` and `to` degrees; `seconds` = one full cycle. */
export interface SceneSwing {
  pivot: Vec3;
  axis: Vec3;
  from: number;
  to: number;
  seconds: number;
}

/** Cosine back and forth along `dir` between `from` and `to` metres. */
export interface SceneSlide {
  dir: Vec3;
  from: number;
  to: number;
  seconds: number;
}

/** A slider-crank: placed by the solver on the `crank` spin (angles in degrees from straight up). */
export interface ScenePiston {
  crank: string;
  throw: number;
  length: number;
  bank: number;
  phase: number;
  rod?: string;
}

export interface SceneMotionPart {
  /** A TOP-LEVEL object id. Exactly one of the four verbs. */
  id: string;
  spin?: SceneSpin;
  swing?: SceneSwing;
  slide?: SceneSlide;
  piston?: ScenePiston;
}

export interface SceneMotion {
  v: 1;
  parts: SceneMotionPart[];
}

export interface SceneSpec {
  v: 1;
  title: string;
  units?: "m";
  objects: SceneObject[];
  materials?: Record<string, SceneMaterial>;
  lights?: SceneLights;
  camera?: SceneCamera;
  dimensions?: SceneDimension[];
  labels?: SceneLabel[];
  variants?: SceneVariant[];
  /** Absent for a static scene (its canonical bytes are unchanged). */
  physics?: ScenePhysics;
  /** Absent unless the scene has moving mechanisms (exclusive with `physics` in v1). */
  motion?: SceneMotion;
}

/** Why a client drew a physics scene static (OD8). */
export type ScenePhysicsDropped = "newer" | "invalid";
/** Why a client drew a motion scene static (same words as physics). */
export type SceneMotionDropped = ScenePhysicsDropped;

export type SceneValidation =
  | {
      ok: true;
      spec: SceneSpec;
      notes: string[];
      skipped: number;
      /** Client mode only: the physics block was dropped, the scene is drawn static. */
      physicsDropped?: ScenePhysicsDropped;
      /** Client mode only: the motion block was dropped, the scene is drawn static. */
      motionDropped?: SceneMotionDropped;
    }
  | { ok: false; errors: string[]; reason?: "newer" };

export type SceneValidationMode = "tool" | "client";
