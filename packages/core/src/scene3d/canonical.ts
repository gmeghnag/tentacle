/**
 * The canonical JSON of a scene: fixed key order, materials sorted by name,
 * numbers rounded to 4 decimals (-0 → 0), no whitespace. Byte-stable, so the
 * poster cache key `sha256(canonical)` and a later artifact are stable, and the
 * 64 KiB cap is measured on it (a pretty-printed file whose canonical form fits
 * is accepted).
 */
import { motionCanonical } from "./motion.ts";
import { physicsCanonical } from "./physics.ts";
import type {
  SceneCamera,
  SceneLights,
  SceneMaterial,
  SceneObject,
  SceneSpec,
  SceneVariant,
} from "./spec.ts";

const num = (n: number): number => Math.round(n * 1e4) / 1e4 + 0;

const nums = (a: readonly number[]): number[] => a.map(num);
const pts = (a: readonly (readonly number[])[]): number[][] => a.map(nums);

function put(out: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) {
    out[key] = value;
  }
}

function material(m: SceneMaterial): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  put(o, "color", m.color);
  put(o, "roughness", m.roughness === undefined ? undefined : num(m.roughness));
  put(o, "metalness", m.metalness === undefined ? undefined : num(m.metalness));
  put(o, "opacity", m.opacity === undefined ? undefined : num(m.opacity));
  return o;
}

function lights(l: SceneLights | undefined): Record<string, unknown> | undefined {
  if (l === undefined) {
    return undefined;
  }
  const o: Record<string, unknown> = {};
  put(o, "preset", l.preset);
  put(
    o,
    "extra",
    l.extra?.map((x) => {
      const e: Record<string, unknown> = {};
      put(e, "type", x.type);
      put(e, "at", nums(x.at));
      put(e, "color", x.color);
      put(e, "intensity", x.intensity === undefined ? undefined : num(x.intensity));
      return e;
    }),
  );
  return o;
}

function camera(c: SceneCamera | undefined): Record<string, unknown> | undefined {
  return c === undefined ? undefined : { position: nums(c.position), target: nums(c.target) };
}

function object(o: SceneObject): Record<string, unknown> {
  const r: Record<string, unknown> = {};
  put(r, "id", o.id);
  put(r, "type", o.type);
  put(r, "at", o.at && nums(o.at));
  put(r, "rotate", o.rotate && nums(o.rotate));
  put(r, "material", o.material);
  put(r, "hidden", o.hidden);
  put(r, "wall", o.wall);
  put(r, "size", o.size && nums(o.size));
  put(r, "radius", o.radius === undefined ? undefined : num(o.radius));
  put(r, "radiusTop", o.radiusTop === undefined ? undefined : num(o.radiusTop));
  put(r, "radiusBottom", o.radiusBottom === undefined ? undefined : num(o.radiusBottom));
  put(r, "height", o.height === undefined ? undefined : num(o.height));
  put(r, "segments", o.segments);
  put(r, "profile", o.profile && pts(o.profile));
  put(r, "holes", o.holes?.map(pts));
  put(r, "depth", o.depth === undefined ? undefined : num(o.depth));
  put(r, "children", o.children?.map(object));
  return r;
}

function variant(v: SceneVariant): Record<string, unknown> {
  const r: Record<string, unknown> = {};
  put(r, "name", v.name);
  put(r, "show", v.show);
  put(r, "hide", v.hide);
  put(r, "materials", v.materials && sortedObject(v.materials));
  put(r, "lights", lights(v.lights));
  put(r, "camera", camera(v.camera));
  return r;
}

function sortedObject<T>(src: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of Object.keys(src).sort()) {
    out[k] = src[k] as T;
  }
  return out;
}

export function canonicalSceneJson(spec: SceneSpec): string {
  const r: Record<string, unknown> = {};
  put(r, "v", spec.v);
  put(r, "title", spec.title);
  put(r, "units", spec.units);
  put(r, "objects", spec.objects.map(object));
  if (spec.materials !== undefined) {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(spec.materials).sort()) {
      sorted[k] = material(spec.materials[k] as SceneMaterial);
    }
    r.materials = sorted;
  }
  put(r, "lights", lights(spec.lights));
  put(r, "camera", camera(spec.camera));
  put(
    r,
    "dimensions",
    spec.dimensions?.map((d) => {
      const o: Record<string, unknown> = {};
      put(o, "from", nums(d.from));
      put(o, "to", nums(d.to));
      put(o, "label", d.label);
      put(o, "for", d.for);
      return o;
    }),
  );
  put(
    r,
    "labels",
    spec.labels?.map((l) => {
      const o: Record<string, unknown> = {};
      put(o, "at", nums(l.at));
      put(o, "text", l.text);
      put(o, "for", l.for);
      return o;
    }),
  );
  put(r, "variants", spec.variants?.map(variant));
  // LAST, and absent for a static scene: its bytes (and poster keys) are unchanged.
  put(r, "physics", spec.physics && physicsCanonical(spec.physics));
  put(r, "motion", spec.motion && motionCanonical(spec.motion));
  return JSON.stringify(r);
}

export function sceneSpecBytes(spec: SceneSpec): number {
  return new TextEncoder().encode(canonicalSceneJson(spec)).length;
}
