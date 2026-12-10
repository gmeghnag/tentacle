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
}

export type SceneValidation =
  | { ok: true; spec: SceneSpec; notes: string[]; skipped: number }
  | { ok: false; errors: string[]; reason?: "newer" };

export type SceneValidationMode = "tool" | "client";
