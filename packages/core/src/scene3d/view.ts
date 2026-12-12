/**
 * The pure VIEW of a scene (docs/feat/scene3d-phone-viewer.md, slice S2a): what
 * a renderer draws for the base scene or one variant. React- and DOM-free, used
 * by BOTH the bundled viewer page (`packages/core/scene3d-viewer/`) and the
 * phone, so the framing, the visibility of measures and the cutaway are decided
 * once. The bench fixes live here: the camera frames the whole visible scene
 * (`fitCamera`), a measure vanishes with its hidden object (`for`), walls facing
 * the camera are cut (`cutawayWalls`).
 */
import { cutawayWalls, fitCamera, visibleIds } from "./geometry.ts";
import { motionFastestRpm, motionTimeScale } from "./motion.ts";
import type {
  Scene3dPreset,
  SceneDimension,
  SceneLabel,
  SceneLights,
  SceneObject,
  SceneSpec,
  Vec2,
  Vec3,
} from "./spec.ts";
import type { SceneSummary } from "./summary.ts";

export type SceneLocale = "it" | "en";

export interface SceneView {
  /** Ids visible in this view (`visibleIds`). */
  visible: Set<string>;
  camera: { position: Vec3; target: Vec3 };
  preset: Scene3dPreset;
  extraLights: NonNullable<SceneLights["extra"]>;
  /** Object id → material name, the variant's swaps. */
  materialOverrides: Record<string, string>;
  dimensions: SceneDimension[];
  labels: SceneLabel[];
  /** Wall ids cut away at `camera.position` (not drawn; their marks stay, OD5). */
  cutaway: string[];
}

/** A variant index that exists, else null (the base scene). */
export function variantIndex(spec: SceneSpec, variant: number | null | undefined): number | null {
  const n = spec.variants?.length ?? 0;
  return typeof variant === "number" && Number.isInteger(variant) && variant >= 0 && variant < n
    ? variant
    : null;
}

/** Whether an object is drawn on its own (its parent's visibility composes on top). */
export function objectShown(o: SceneObject, visible: ReadonlySet<string>): boolean {
  return o.id !== undefined ? visible.has(o.id) : o.hidden !== true;
}

const keepMark = (mark: { for?: string }, visible: ReadonlySet<string>): boolean =>
  mark.for === undefined || visible.has(mark.for);

export function sceneView(
  spec: SceneSpec,
  variant: number | null,
  opts: { aspect: number },
): SceneView {
  const i = variantIndex(spec, variant);
  const v = i === null ? undefined : spec.variants?.[i];
  const visible = visibleIds(spec, v);
  const camera = fitCamera(spec, v?.camera ?? spec.camera, visible, { aspect: opts.aspect });
  return {
    visible,
    camera,
    preset: v?.lights?.preset ?? spec.lights?.preset ?? "day",
    extraLights: [...(v?.lights?.extra ?? spec.lights?.extra ?? [])],
    materialOverrides: { ...(v?.materials ?? {}) },
    dimensions: (spec.dimensions ?? []).filter((d) => keepMark(d, visible)),
    labels: (spec.labels ?? []).filter((l) => keepMark(l, visible)),
    cutaway: cutawayWalls(spec, camera.position, visible),
  };
}

/** The walls to cut for a camera the user moved (orbit): same rule, new position. */
export function cutawayAt(spec: SceneSpec, view: SceneView, position: Vec3): string[] {
  return cutawayWalls(spec, position, view.visible);
}

/**
 * The three.js constructor arguments of one primitive, under spec.ts's
 * conventions. ONE function, so the drawing and `objectBounds` cannot disagree
 * (pinned by test/scene3d-primitives.test.ts). null: a group, or a primitive the
 * validator left incomplete (never drawn).
 */
export type PrimitiveParams =
  | { kind: "box"; width: number; height: number; depth: number }
  | { kind: "sphere"; radius: number; widthSegments: number; heightSegments: number }
  | {
      kind: "cylinder";
      radiusTop: number;
      radiusBottom: number;
      height: number;
      radialSegments: number;
    }
  /** Built in x/y, then rotated −90° about x so it lies horizontal (y = 0). */
  | { kind: "plane"; width: number; depth: number }
  /** Profile in local x/y, extruded along +z over 0..depth, no bevel. */
  | { kind: "extrusion"; profile: Vec2[]; holes: Vec2[][]; depth: number }
  /** `[radius, y]` points revolved about y from the base. */
  | { kind: "lathe"; profile: Vec2[]; segments: number };

export const DEFAULT_SEGMENTS = 32;

const pos = (x: unknown): number | null =>
  typeof x === "number" && Number.isFinite(x) && x > 0 ? x : null;
const nonNeg = (x: unknown): number | null =>
  typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null;
const segs = (x: unknown): number =>
  typeof x === "number" && Number.isInteger(x) && x >= 3 && x <= 64 ? x : DEFAULT_SEGMENTS;
const finitePoints = (pts: readonly Vec2[] | undefined): Vec2[] | null => {
  if (!Array.isArray(pts)) return null;
  const out: Vec2[] = [];
  for (const p of pts) {
    if (!(Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]))) return null;
    out.push([p[0], p[1]]);
  }
  return out;
};

export function primitiveParams(o: SceneObject): PrimitiveParams | null {
  switch (o.type) {
    case "box": {
      const [w, h, d] = [pos(o.size?.[0]), pos(o.size?.[1]), pos(o.size?.[2])];
      return w !== null && h !== null && d !== null
        ? { kind: "box", width: w, height: h, depth: d }
        : null;
    }
    case "plane": {
      const [w, d] = [pos(o.size?.[0]), pos(o.size?.[1])];
      return w !== null && d !== null ? { kind: "plane", width: w, depth: d } : null;
    }
    case "sphere": {
      const r = pos(o.radius);
      const s = segs(o.segments);
      return r === null
        ? null
        : {
            kind: "sphere",
            radius: r,
            widthSegments: s,
            heightSegments: Math.max(2, Math.round(s / 2)),
          };
    }
    case "cylinder": {
      const top = nonNeg(o.radiusTop ?? o.radius);
      const bottom = nonNeg(o.radiusBottom ?? o.radius);
      const h = pos(o.height);
      return top !== null && bottom !== null && top + bottom > 0 && h !== null
        ? {
            kind: "cylinder",
            radiusTop: top,
            radiusBottom: bottom,
            height: h,
            radialSegments: segs(o.segments),
          }
        : null;
    }
    case "extrusion": {
      const profile = finitePoints(o.profile);
      const depth = pos(o.depth);
      if (profile === null || profile.length < 3 || depth === null) return null;
      const holes: Vec2[][] = [];
      for (const h of o.holes ?? []) {
        const pts = finitePoints(h);
        if (pts !== null && pts.length >= 3) holes.push(pts);
      }
      return { kind: "extrusion", profile, holes, depth };
    }
    case "lathe": {
      const profile = finitePoints(o.profile);
      if (profile === null || profile.length < 2 || profile.some((p) => p[0] < 0)) return null;
      return { kind: "lathe", profile, segments: segs(o.segments) };
    }
    default:
      return null;
  }
}

const WORDS = {
  it: {
    base: "Base",
    scene: "Scena 3D",
    object: "oggetto",
    objects: "oggetti",
    by: "per",
    metres: "metri",
    physics: "con fisica",
    motion: "in movimento",
    rpm: "giri al minuto",
    slowed: (n: number) => `rallentato ${n} volte`,
  },
  en: {
    base: "Default",
    scene: "3D scene",
    object: "object",
    objects: "objects",
    by: "by",
    metres: "metres",
    physics: "with physics",
    motion: "in motion",
    rpm: "rpm",
    slowed: (n: number) => `slowed ${n} times`,
  },
} as const;

export interface SceneChip {
  /** null = the base scene, else the variant's index. */
  variant: number | null;
  label: string;
  lit: boolean;
}

/** The preset chips: the base chip, then one per variant — exactly one lit. */
export function sceneChips(
  spec: SceneSpec,
  selected: number | null,
  locale: SceneLocale,
): SceneChip[] {
  const sel = variantIndex(spec, selected);
  return [
    { variant: null, label: WORDS[locale].base, lit: sel === null },
    ...(spec.variants ?? []).map((v, i) => ({ variant: i, label: v.name, lit: sel === i })),
  ];
}

/** A number for speech: one decimal at most, the locale's decimal mark. */
export function speakNumber(n: number, locale: SceneLocale): string {
  const s = String(Number(n.toFixed(1)));
  return locale === "it" ? s.replace(".", ",") : s;
}

/** «Scena 3D, Balcone, 27 oggetti, 4,2 per 1,3 per 2,6 metri» — from the summary's numbers. */
export function sceneA11y(spec: SceneSpec, summary: SceneSummary, locale: SceneLocale): string {
  const w = WORDS[locale];
  const parts = [
    w.scene,
    spec.title,
    `${summary.objects} ${summary.objects === 1 ? w.object : w.objects}`,
  ];
  if (summary.size) {
    parts.push(`${summary.size.map((n) => speakNumber(n, locale)).join(` ${w.by} `)} ${w.metres}`);
  }
  if (spec.physics !== undefined) parts.push(w.physics);
  if (spec.motion !== undefined) {
    parts.push(w.motion);
    const rpm = motionFastestRpm(spec.motion);
    if (rpm > 0) parts.push(`${speakNumber(rpm, locale)} ${w.rpm}`);
    const k = motionTimeScale(spec);
    if (k < 1) parts.push(w.slowed(Math.round(1 / k)));
  }
  return parts.join(", ");
}
