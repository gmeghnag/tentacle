/**
 * The `scene3d` validator (docs/feat/scene3d-core.md D-S1.5). ONE module, two
 * modes:
 *
 * - `"tool"` (the model's call): unknown keys are ERRORS with their fix, every
 *   error comes back at once so a small model repairs it in one retry.
 * - `"client"` (a renderer re-validating the arguments it was handed — a pod can
 *   forge them): unknown keys are stripped, an unknown primitive is skipped and
 *   COUNTED, an unknown light preset falls back to `day`, a `v` above 1 is
 *   `reason: "newer"` (draw nothing). Limits, finite numbers and references are
 *   the same in both, so a forgery is bounded the same way.
 *
 * Never throws: pathological input (huge arrays, deep nesting, NaN, non-JSON
 * values) is counted from `length` / stopped at the depth cap / fails `finite`.
 */
import { sceneSpecBytes } from "./canonical.ts";
import { distanceToBox, objectBounds } from "./geometry.ts";
import { validateMotion } from "./motion.ts";
import { validatePhysics } from "./physics.ts";
import {
  SCENE3D_CAPS as CAP,
  SCENE3D_PRESETS,
  SCENE3D_PRIMITIVES,
  type Scene3dPreset,
  type SceneCamera,
  type SceneDimension,
  type SceneLabel,
  type SceneLights,
  type SceneMaterial,
  type SceneMotionDropped,
  type SceneObject,
  type ScenePhysicsDropped,
  type SceneSpec,
  type SceneValidation,
  type SceneValidationMode,
  type SceneVariant,
  type Vec3,
} from "./spec.ts";

const COLOR = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const ALIASES: Record<string, string> = {
  position: "at",
  pos: "at",
  rotation: "rotate",
  dimensions: "size",
  color: "material",
  name: "id",
  width: "size",
};
const OBJ_KEYS: Record<string, string[]> = {
  box: ["size"],
  plane: ["size"],
  sphere: ["radius", "segments"],
  cylinder: ["radius", "radiusTop", "radiusBottom", "height", "segments"],
  extrusion: ["profile", "holes", "depth"],
  lathe: ["profile", "segments"],
  group: ["children"],
};
const COMMON = ["id", "type", "at", "rotate", "material", "hidden", "wall"];
const TOP = [
  "v",
  "title",
  "units",
  "objects",
  "materials",
  "lights",
  "camera",
  "dimensions",
  "labels",
  "variants",
  "physics",
  "motion",
];

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const fin = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= CAP.maxCoord;

export function validateScene(
  raw: unknown,
  opts: { mode: SceneValidationMode } = { mode: "tool" },
): SceneValidation {
  const strict = opts.mode === "tool";
  const errors: string[] = [];
  const notes: string[] = [];
  const err = (msg: string): void => {
    errors.push(msg);
  };
  let skipped = 0;
  let objects = 0;
  let triangles = 0;

  if (!isObj(raw)) {
    return {
      ok: false,
      errors: ['the scene must be a JSON object, e.g. {"v":1,"title":"…","objects":[…]}'],
    };
  }
  if (typeof raw.v === "number" && raw.v > 1) {
    return {
      ok: false,
      reason: "newer",
      errors: [`v: ${raw.v} is newer than this client understands (1)`],
    };
  }
  if (strict) {
    for (const k of Object.keys(raw)) {
      if (!TOP.includes(k)) {
        err(`${k}: unknown top-level key — valid keys: ${TOP.join(", ")}`);
      }
    }
  }
  if (raw.v !== 1) {
    err('v: must be the number 1 ("v":1)');
  }
  if (typeof raw.title !== "string" || raw.title.length === 0 || raw.title.length > CAP.maxTitle) {
    err('title: a short text (1–80 chars), e.g. "Balcony"');
  }
  if (raw.units !== undefined && raw.units !== "m") {
    err('units: only "m" (metres) — convert cm/mm to metres');
  }

  const vec = (
    p: string,
    x: unknown,
    n: number,
    positive = false,
    example = n === 3 ? "[0,0.75,0]" : "[1.2,0.6]",
  ): number[] | undefined => {
    if (
      !Array.isArray(x) ||
      x.length !== n ||
      !x.every(fin) ||
      (positive && !x.every((v) => (v as number) > 0))
    ) {
      err(`${p}: ${n} ${positive ? "positive " : ""}numbers in metres, e.g. ${example}`);
      return undefined;
    }
    return x.slice();
  };
  const color = (p: string, x: unknown): string | undefined => {
    if (typeof x !== "string" || !COLOR.test(x)) {
      err(`${p}: a hex colour like "#b9b4ab"`);
      return undefined;
    }
    return x;
  };
  const unit01 = (p: string, x: unknown): number | undefined => {
    if (x === undefined) {
      return undefined;
    }
    if (!(typeof x === "number" && x >= 0 && x <= 1)) {
      err(`${p}: a number from 0 to 1`);
      return undefined;
    }
    return x;
  };
  const points = (
    p: string,
    x: unknown,
    min: number,
    hint: string,
  ): [number, number][] | undefined => {
    if (
      !Array.isArray(x) ||
      x.length < min ||
      x.length > CAP.maxProfilePoints ||
      !x.every((pt) => Array.isArray(pt) && pt.length === 2 && pt.every(fin))
    ) {
      err(`${p}: ${hint}`);
      return undefined;
    }
    return x.map((pt) => [pt[0], pt[1]] as [number, number]);
  };

  // ── materials ──────────────────────────────────────────────────────────────
  const materials: Record<string, SceneMaterial> = {};
  const materialNames = new Set<string>();
  if (raw.materials !== undefined) {
    if (!isObj(raw.materials)) {
      err('materials: an object of name → {"color":"#rrggbb","roughness":0.8}');
    } else {
      for (const [name, m] of Object.entries(raw.materials)) {
        materialNames.add(name);
        const p = `materials.${name}`;
        if (!isObj(m)) {
          err(`${p}: an object like {"color":"#cfe8f0","opacity":0.3}`);
          continue;
        }
        if (strict) {
          for (const k of Object.keys(m)) {
            if (!["color", "roughness", "metalness", "opacity"].includes(k)) {
              err(
                `${p}.${k}: unknown key — a material has only color, roughness, metalness, opacity (no textures)`,
              );
            }
          }
        }
        const c = color(`${p}.color`, m.color);
        const out: SceneMaterial = { color: c ?? "#808080" };
        const r = unit01(`${p}.roughness`, m.roughness);
        const me = unit01(`${p}.metalness`, m.metalness);
        const o = unit01(`${p}.opacity`, m.opacity);
        if (r !== undefined) out.roughness = r;
        if (me !== undefined) out.metalness = me;
        if (o !== undefined) out.opacity = o;
        materials[name] = out;
      }
    }
  }

  // ── objects ────────────────────────────────────────────────────────────────
  const ids = new Set<string>();
  const skippedIds = new Set<string>();
  const baseHidden = new Set<string>();
  const stray = (p: string, name: string, known: ReadonlySet<string>): string | undefined =>
    name.trim() !== name && known.has(name.trim())
      ? `${p}: '${name}' has a stray space — write "${name.trim()}"`
      : undefined;

  const walk = (
    list: unknown,
    path: string,
    depth: number,
    parentHidden: boolean,
  ): SceneObject[] => {
    if (strict && path === "objects" && typeof list === "string") {
      err(stringifiedMessage("objects", '[{…},…], not "[{…}]"'));
      return [];
    }
    if (!Array.isArray(list) || list.length === 0) {
      err(`${path}: a non-empty array of objects`);
      return [];
    }
    if (depth > CAP.maxDepth) {
      err(`${path}: groups nest at most ${CAP.maxDepth} deep — flatten it`);
      return [];
    }
    if (objects + list.length > CAP.maxObjects + 1000) {
      // Count from `length`, never walk a pathological array.
      objects += list.length;
      return [];
    }
    const out: SceneObject[] = [];
    list.forEach((o, i) => {
      const p = `${path}[${i}]`;
      objects += 1;
      if (objects > CAP.maxObjects + 1) {
        return;
      }
      if (!isObj(o)) {
        err(`${p}: an object like {"type":"box","size":[1,1,1],"at":[0,0.5,0]}`);
        return;
      }
      const t = o.type as string;
      if (!(SCENE3D_PRIMITIVES as readonly string[]).includes(t)) {
        if (strict) {
          err(
            `${p}.type: "${String(t)}" is not a primitive — use one of ${SCENE3D_PRIMITIVES.join(", ")}`,
          );
        } else {
          skipped += 1;
          if (typeof o.id === "string") skippedIds.add(o.id);
        }
        return;
      }
      const allowed = [...COMMON, ...(OBJ_KEYS[t] ?? [])];
      if (strict) {
        for (const k of Object.keys(o)) {
          if (!allowed.includes(k)) {
            const alias = ALIASES[k];
            err(
              alias && allowed.includes(alias)
                ? `${p}.${k}: unknown key — use "${alias}"`
                : `${p}.${k}: not used by a ${t} — a ${t} takes ${allowed.join(", ")}`,
            );
          }
        }
      }
      const r: SceneObject = { type: t as SceneObject["type"] };
      let hidden = parentHidden;
      if (o.id !== undefined) {
        if (typeof o.id !== "string" || !ID.test(o.id)) {
          err(`${p}.id: letters, digits, - or _ (max 40), e.g. "awning"`);
        } else if (ids.has(o.id)) {
          err(`${p}.id: "${o.id}" is used twice — ids must be unique`);
        } else {
          ids.add(o.id);
          r.id = o.id;
        }
      }
      if (o.at !== undefined) {
        const v = vec(`${p}.at`, o.at, 3);
        if (v) r.at = v as unknown as Vec3;
      }
      if (o.rotate !== undefined) {
        const v = vec(`${p}.rotate`, o.rotate, 3, false, "[0,45,0] (degrees)");
        if (v) r.rotate = v as unknown as Vec3;
      }
      if (o.hidden !== undefined) {
        if (typeof o.hidden !== "boolean") err(`${p}.hidden: true or false`);
        else {
          r.hidden = o.hidden;
          hidden = hidden || o.hidden;
        }
      }
      if (o.wall !== undefined) {
        if (typeof o.wall !== "boolean") err(`${p}.wall: true or false`);
        else r.wall = o.wall;
      }
      if (r.id !== undefined && hidden) baseHidden.add(r.id);
      if (o.material !== undefined) {
        if (typeof o.material !== "string") {
          err(`${p}.material: a material NAME from "materials", e.g. "wood"`);
        } else if (!materialNames.has(o.material)) {
          err(
            stray(`${p}.material`, o.material, materialNames) ??
              `${p}.material: "${o.material}" is not in materials — define it there or use one of ${[...materialNames].join(", ") || "(none defined)"}`,
          );
        } else {
          r.material = o.material;
        }
      }
      const seg = o.segments;
      const segCount = typeof seg === "number" ? seg : 32;
      if (seg !== undefined) {
        if (
          !(
            Number.isInteger(seg) &&
            (seg as number) >= CAP.minSegments &&
            (seg as number) <= CAP.maxSegments
          )
        ) {
          err(`${p}.segments: a whole number from ${CAP.minSegments} to ${CAP.maxSegments}`);
        } else {
          r.segments = seg as number;
        }
      }
      const posNum = (key: string, msg: string): number | undefined => {
        const x = o[key];
        if (!(fin(x) && x > 0)) {
          err(`${p}.${key}: ${msg}`);
          return undefined;
        }
        return x;
      };
      switch (t) {
        case "box": {
          const v = vec(`${p}.size`, o.size, 3, true, "[1.2,0.1,0.6]");
          if (v) r.size = v;
          triangles += 12;
          break;
        }
        case "plane": {
          const v = vec(`${p}.size`, o.size, 2, true, "[4,3] (width, depth)");
          if (v) r.size = v;
          triangles += 2;
          break;
        }
        case "sphere": {
          const v = posNum("radius", "a positive number in metres, e.g. 0.2");
          if (v !== undefined) r.radius = v;
          triangles += segCount * segCount;
          break;
        }
        case "cylinder": {
          const rad = o.radius;
          const rt = o.radiusTop;
          const rb = o.radiusBottom;
          const hasR = rad !== undefined;
          const hasTB = rt !== undefined || rb !== undefined;
          if (hasR) {
            if (fin(rad) && rad > 0) r.radius = rad;
            else err(`${p}.radius: a positive number in metres, e.g. 0.35`);
          }
          if (hasTB) {
            const top = rt ?? rad;
            const bot = rb ?? rad;
            if (fin(top) && fin(bot) && top >= 0 && bot >= 0 && top + bot > 0) {
              if (rt !== undefined) r.radiusTop = rt as number;
              if (rb !== undefined) r.radiusBottom = rb as number;
            } else {
              err(
                `${p}: radiusTop/radiusBottom ≥ 0, not both 0 (0 makes a cone), e.g. "radiusTop":0,"radiusBottom":0.3`,
              );
            }
          }
          if (!hasR && !hasTB) {
            err(`${p}.radius: a cylinder needs "radius" (or radiusTop + radiusBottom for a cone)`);
          }
          const h = posNum("height", "a positive number in metres, e.g. 0.72");
          if (h !== undefined) r.height = h;
          triangles += 4 * segCount;
          break;
        }
        case "extrusion": {
          const prof = points(
            `${p}.profile`,
            o.profile,
            3,
            `3–${CAP.maxProfilePoints} points [x,y] in metres, e.g. [[0,0],[1,0],[1,0.5]]`,
          );
          if (prof) r.profile = prof;
          let holePoints = 0;
          if (o.holes !== undefined) {
            if (!Array.isArray(o.holes) || o.holes.length > CAP.maxHoles) {
              err(`${p}.holes: up to ${CAP.maxHoles} polygons, each 3–64 points [x,y]`);
            } else {
              const hs: [number, number][][] = [];
              o.holes.forEach((hole, j) => {
                const hp = points(
                  `${p}.holes[${j}]`,
                  hole,
                  3,
                  "3–64 points [x,y] inside the profile",
                );
                if (hp) {
                  hs.push(hp);
                  holePoints += hp.length;
                }
              });
              r.holes = hs;
            }
          }
          const d = posNum("depth", "a positive thickness in metres, e.g. 0.02");
          if (d !== undefined) r.depth = d;
          triangles += 4 * ((prof?.length ?? 0) + holePoints);
          break;
        }
        case "lathe": {
          const prof = points(
            `${p}.profile`,
            o.profile,
            2,
            `2–${CAP.maxProfilePoints} points [x,y] in metres, e.g. [[0,0],[1,0],[1,0.5]]`,
          );
          if (prof) {
            if (prof.some((pt) => pt[0] < 0)) {
              err(
                `${p}.profile: x is the RADIUS, so every x must be ≥ 0, e.g. [[0.12,0],[0.16,0.35]]`,
              );
            } else {
              r.profile = prof;
            }
          }
          triangles += 2 * Math.max(0, (prof?.length ?? 0) - 1) * segCount;
          break;
        }
        case "group": {
          r.children = walk(o.children, `${p}.children`, depth + 1, hidden);
          break;
        }
      }
      out.push(r);
    });
    return out;
  };
  const objectList = walk(raw.objects, "objects", 1, false);
  if (objects > CAP.maxObjects) {
    err(
      `objects: ${objects} objects (children included), the cap is ${CAP.maxObjects} — merge or drop ${objects - CAP.maxObjects}`,
    );
  }
  if (triangles > CAP.maxTriangles) {
    err(`scene: ~${triangles} triangles, the cap is ${CAP.maxTriangles} — lower "segments"`);
  }

  // ── references, lights, camera ─────────────────────────────────────────────
  const idRef = (p: string, id: string): boolean => {
    if (ids.has(id)) return true;
    if (!strict && skippedIds.has(id)) return false; // client: an object we skipped
    err(
      stray(p, id, ids) ??
        `${p}: "${id}" is not an object id — give that object "id":"${id}" or use one of ${[...ids].slice(0, 12).join(", ")}`,
    );
    return false;
  };
  const refList = (p: string, x: unknown): string[] | undefined => {
    if (x === undefined) return undefined;
    if (!Array.isArray(x) || !x.every((s) => typeof s === "string")) {
      err(`${p}: an array of object ids, e.g. ["awning"]`);
      return undefined;
    }
    return (x as string[]).filter((id) => idRef(p, id));
  };
  const lights = (p: string, l: unknown): SceneLights | undefined => {
    if (l === undefined) return undefined;
    if (!isObj(l)) {
      err(`${p}: {"preset":"day"} — presets: ${SCENE3D_PRESETS.join(", ")}`);
      return undefined;
    }
    const out: SceneLights = {};
    if (strict) {
      for (const k of Object.keys(l)) {
        if (!["preset", "extra"].includes(k)) {
          err(`${p}.${k}: unknown key — lights take "preset" and "extra"`);
        }
      }
    }
    if (l.preset !== undefined) {
      if ((SCENE3D_PRESETS as readonly string[]).includes(l.preset as string)) {
        out.preset = l.preset as Scene3dPreset;
      } else if (strict) {
        err(
          `${p}.preset: "${String(l.preset)}" is not a preset — use one of ${SCENE3D_PRESETS.join(", ")}`,
        );
      } else {
        out.preset = "day";
      }
    }
    if (l.extra !== undefined) {
      if (!Array.isArray(l.extra) || l.extra.length > CAP.maxExtraLights) {
        err(`${p}.extra: up to ${CAP.maxExtraLights} lights`);
      } else {
        const extra: NonNullable<SceneLights["extra"]> = [];
        l.extra.forEach((x, j) => {
          const q = `${p}.extra[${j}]`;
          if (!isObj(x)) {
            err(`${q}: {"type":"point","at":[0,2.4,0],"intensity":1}`);
            return;
          }
          if (strict) {
            for (const k of Object.keys(x)) {
              if (!["type", "at", "color", "intensity"].includes(k)) {
                err(`${q}.${k}: unknown key — a light takes type, at, color, intensity`);
              }
            }
          }
          const typeOk = ["directional", "point"].includes(x.type as string);
          if (!typeOk) err(`${q}.type: "directional" or "point"`);
          const at = vec(`${q}.at`, x.at, 3);
          const c = x.color !== undefined ? color(`${q}.color`, x.color) : undefined;
          let intensity: number | undefined;
          if (x.intensity !== undefined) {
            if (typeof x.intensity === "number" && x.intensity >= 0 && x.intensity <= 100) {
              intensity = x.intensity;
            } else {
              err(`${q}.intensity: a number from 0 to 100`);
            }
          }
          if (typeOk && at) {
            const e: NonNullable<SceneLights["extra"]>[number] = {
              type: x.type as "directional" | "point",
              at: at as unknown as Vec3,
            };
            if (c !== undefined) e.color = c;
            if (intensity !== undefined) e.intensity = intensity;
            extra.push(e);
          }
        });
        out.extra = extra;
      }
    }
    return out;
  };
  const camera = (p: string, c: unknown): SceneCamera | undefined => {
    if (c === undefined) return undefined;
    if (!isObj(c)) {
      err(`${p}: {"position":[3,2,4],"target":[0,0.8,0]}`);
      return undefined;
    }
    if (strict) {
      for (const k of Object.keys(c)) {
        if (!["position", "target"].includes(k)) {
          err(`${p}.${k}: unknown key — a camera takes position and target`);
        }
      }
    }
    const position = vec(`${p}.position`, c.position, 3, false, "[3,2.2,4]");
    const target = vec(`${p}.target`, c.target, 3, false, "[0,0.8,0]");
    return position && target
      ? { position: position as unknown as Vec3, target: target as unknown as Vec3 }
      : undefined;
  };
  const spec: SceneSpec = {
    v: 1,
    title: typeof raw.title === "string" ? raw.title : "",
    objects: objectList,
  };
  if (raw.units === "m") spec.units = "m";
  if (Object.keys(materials).length > 0 || raw.materials !== undefined) spec.materials = materials;
  const baseLights = lights("lights", raw.lights);
  if (baseLights) spec.lights = baseLights;
  const baseCamera = camera("camera", raw.camera);
  if (baseCamera) spec.camera = baseCamera;

  // ── dimensions / labels (with `for`) ───────────────────────────────────────
  const hiddenBoxes = objectBounds(spec, undefined, true).filter(
    (b) => b.hidden && b.id !== undefined && b.type !== "group",
  );
  const marks = (key: "dimensions" | "labels"): (SceneDimension | SceneLabel)[] | undefined => {
    const list = raw[key];
    if (list === undefined) return undefined;
    if (!Array.isArray(list) || list.length > CAP.maxMarks) {
      err(`${key}: an array of at most ${CAP.maxMarks}`);
      return undefined;
    }
    const out: (SceneDimension | SceneLabel)[] = [];
    list.forEach((d, j) => {
      const p = `${key}[${j}]`;
      if (!isObj(d)) {
        err(
          key === "dimensions"
            ? `${p}: {"from":[…],"to":[…],"label":"4.20 m"}`
            : `${p}: {"at":[…],"text":"pot"}`,
        );
        return;
      }
      const keys = key === "dimensions" ? ["from", "to", "label", "for"] : ["at", "text", "for"];
      if (strict) {
        for (const k of Object.keys(d)) {
          if (!keys.includes(k)) err(`${p}.${k}: unknown key — takes ${keys.join(", ")}`);
        }
      }
      const textKey = key === "dimensions" ? "label" : "text";
      const text = d[textKey];
      const textOk = typeof text === "string" && text.length > 0 && text.length <= CAP.maxText;
      if (!textOk) err(`${p}.${textKey}: a text of 1–${CAP.maxText} chars, e.g. "4.20 m"`);
      let forId: string | undefined;
      let forDropped = false;
      if (d.for !== undefined) {
        if (typeof d.for !== "string") err(`${p}.for: an object id, e.g. "awning"`);
        else if (idRef(`${p}.for`, d.for)) forId = d.for;
        else forDropped = !strict && skippedIds.has(d.for);
      }
      if (key === "dimensions") {
        const from = vec(`${p}.from`, d.from, 3);
        const to = vec(`${p}.to`, d.to, 3);
        if (from && to && textOk && !forDropped) {
          const dim: SceneDimension = {
            from: from as unknown as Vec3,
            to: to as unknown as Vec3,
            label: text as string,
          };
          if (forId !== undefined) dim.for = forId;
          out.push(dim);
          if (forId === undefined) {
            const near = hiddenBoxes.find(
              (b) => distanceToBox(dim.from, b.box) <= 0.05 && distanceToBox(dim.to, b.box) <= 0.05,
            );
            if (near?.id !== undefined) {
              notes.push(
                `${p} looks like the measure of "${near.id}": add "for":"${near.id}" so it hides with it`,
              );
            }
          }
        }
      } else {
        const at = vec(`${p}.at`, d.at, 3);
        if (at && textOk && !forDropped) {
          const lab: SceneLabel = { at: at as unknown as Vec3, text: text as string };
          if (forId !== undefined) lab.for = forId;
          out.push(lab);
        }
      }
    });
    return out;
  };
  const dims = marks("dimensions");
  if (dims) spec.dimensions = dims as SceneDimension[];
  const labs = marks("labels");
  if (labs) spec.labels = labs as SceneLabel[];

  // ── variants ───────────────────────────────────────────────────────────────
  if (raw.variants !== undefined) {
    if (strict && typeof raw.variants === "string") {
      err(stringifiedMessage("variants", '[{"name":…},…], not "[{…}]"'));
    } else if (!Array.isArray(raw.variants) || raw.variants.length > CAP.maxVariants) {
      err(`variants: an array of at most ${CAP.maxVariants}`);
    } else {
      const names = new Set<string>();
      const out: SceneVariant[] = [];
      raw.variants.forEach((v, j) => {
        const p = `variants[${j}]`;
        if (!isObj(v)) {
          err(`${p}: {"name":"Evening","lights":{"preset":"evening"}}`);
          return;
        }
        if (strict) {
          for (const k of Object.keys(v)) {
            if (!["name", "show", "hide", "materials", "lights", "camera"].includes(k)) {
              err(
                `${p}.${k}: unknown key — a variant takes name, show, hide, materials, lights, camera`,
              );
            }
          }
        }
        const nm = v.name;
        let name = "";
        if (typeof nm !== "string" || nm.length === 0 || nm.length > CAP.maxVariantName) {
          err(`${p}.name: a short button label (1–${CAP.maxVariantName} chars), e.g. "Evening"`);
        } else if (nm.trim().toLowerCase() === "default") {
          err(`${p}.name: the base scene is already the default button — drop this variant`);
        } else if (names.has(nm.trim().toLowerCase())) {
          err(`${p}.name: "${nm}" is used twice — variant names must be unique`);
        } else {
          names.add(nm.trim().toLowerCase());
          name = nm;
        }
        const variant: SceneVariant = { name };
        const show = refList(`${p}.show`, v.show);
        if (show) {
          variant.show = show;
          for (const id of show) {
            if (!baseHidden.has(id))
              notes.push(`"${id}" is already visible in the base (${p}.show)`);
          }
        }
        const hide = refList(`${p}.hide`, v.hide);
        if (hide) variant.hide = hide;
        if (v.materials !== undefined) {
          if (!isObj(v.materials)) {
            err(`${p}.materials: object id → material name, e.g. {"awning":"canvas_red"}`);
          } else {
            const m: Record<string, string> = {};
            for (const [id, mat] of Object.entries(v.materials)) {
              const okId = idRef(`${p}.materials.${id}`, id);
              if (typeof mat !== "string" || !materialNames.has(mat)) {
                err(
                  stray(`${p}.materials.${id}`, String(mat), materialNames) ??
                    `${p}.materials.${id}: "${String(mat)}" is not in materials`,
                );
              } else if (okId) {
                m[id] = mat;
              }
            }
            variant.materials = m;
          }
        }
        const vl = lights(`${p}.lights`, v.lights);
        if (vl) variant.lights = vl;
        const vc = camera(`${p}.camera`, v.camera);
        if (vc) variant.camera = vc;
        out.push(variant);
      });
      spec.variants = out;
      combinedNotes(out, notes);
    }
  }

  // ── room without walls flagged ─────────────────────────────────────────────
  wallNote(spec, notes);

  // ── physics (S5): the ONE entry point; absent → today's path, unchanged ────
  let physicsDropped: ScenePhysicsDropped | undefined;
  if (raw.physics !== undefined) {
    const p = validatePhysics(raw.physics, spec, strict);
    errors.push(...p.errors);
    notes.push(...p.notes);
    if (p.physics !== undefined) spec.physics = p.physics;
    physicsDropped = p.dropped;
  }

  // ── motion: the ONE entry point; absent → today's path, unchanged ──────────
  let motionDropped: SceneMotionDropped | undefined;
  if (raw.motion !== undefined) {
    if (raw.physics !== undefined) {
      // v1: exclusive. The model gets the fix; a client keeps physics, drops motion.
      if (strict) {
        err(
          "motion: a scene has motion OR physics, keep one — motion for mechanisms that move by themselves at a set speed, physics for things that fall or collide",
        );
      } else {
        motionDropped = "invalid";
      }
    } else {
      const m = validateMotion(raw.motion, spec, strict);
      errors.push(...m.errors);
      notes.push(...m.notes);
      if (m.motion !== undefined) spec.motion = m.motion;
      motionDropped = m.dropped;
    }
  }

  // ── cap on the canonical bytes ─────────────────────────────────────────────
  const bytes = sceneSpecBytes(spec);
  if (bytes > CAP.maxBytes) {
    err(
      `scene is ${bytes} bytes, over the ${CAP.maxBytes} cap: cut ${bytes - CAP.maxBytes} bytes (fewer objects, shorter profiles)`,
    );
  }
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  const ok: Extract<SceneValidation, { ok: true }> = { ok: true, spec, notes, skipped };
  if (physicsDropped !== undefined) ok.physicsDropped = physicsDropped;
  if (motionDropped !== undefined) ok.motionDropped = motionDropped;
  return ok;
}

/** Tool mode only: the model sent a field as a JSON string (docs/fix/scene3d-stringified-objects.md). */
function stringifiedMessage(field: string, shape: string): string {
  return `${field}: arrived as a string — send the array itself (${shape}), and keep title, materials, lights, camera, variants… as top-level fields beside it, never inside the string`;
}

/** A variant that is the union of two or more others (by overrides or by name). */
function combinedNotes(variants: readonly SceneVariant[], notes: string[]): void {
  const tokens = (v: SceneVariant): Set<string> => {
    const t = new Set<string>();
    for (const id of v.show ?? []) t.add(`show:${id}`);
    for (const id of v.hide ?? []) t.add(`hide:${id}`);
    for (const [id, m] of Object.entries(v.materials ?? {})) t.add(`mat:${id}=${m}`);
    if (v.lights) t.add(`lights:${JSON.stringify(v.lights)}`);
    if (v.camera) t.add(`camera:${JSON.stringify(v.camera)}`);
    return t;
  };
  const all = variants.filter((v) => v.name !== "");
  const byName = new Map(all.map((v) => [v.name.trim().toLowerCase(), v]));
  for (const v of all) {
    const mine = tokens(v);
    let parts: SceneVariant[] = [];
    const pieces = v.name.split(/\s*(?:\+|&|\be\b|\band\b)\s*/i).map((s) => s.trim().toLowerCase());
    if (pieces.length >= 2) {
      const found = pieces.map((s) => byName.get(s));
      if (found.every((f): f is SceneVariant => f !== undefined && f !== v)) {
        parts = found;
      }
    }
    if (parts.length < 2 && mine.size > 0) {
      const subsets = all.filter((o) => {
        if (o === v) return false;
        const t = tokens(o);
        return t.size > 0 && [...t].every((x) => mine.has(x));
      });
      const covered = new Set<string>();
      for (const o of subsets) for (const x of tokens(o)) covered.add(x);
      if (subsets.length >= 2 && covered.size === mine.size) parts = subsets;
    }
    if (parts.length >= 2) {
      const quoted = parts.map((o) => `"${o.name}"`);
      const last = quoted.pop();
      notes.push(
        `variant "${v.name}" combines ${quoted.join(", ")} and ${last} — keep it only if the user asked for the combination, else remove it`,
      );
    }
  }
}

/** ≥3 wall-like objects and none flagged → suggest `wall`. */
function wallNote(spec: SceneSpec, notes: string[]): void {
  const boxes = objectBounds(spec, undefined, true).filter((b) => b.type !== "group");
  if (boxes.some((b) => b.wall)) return;
  const wallLike = boxes.filter((b) => {
    const ex = b.box.max[0] - b.box.min[0];
    const ey = b.box.max[1] - b.box.min[1];
    const ez = b.box.max[2] - b.box.min[2];
    return Math.min(ex, ez) <= 0.4 && ey >= 1.8 && Math.max(ex, ez) >= 1;
  });
  if (wallLike.length >= 3) {
    notes.push(
      'looks like a room: mark its walls with "wall":true so they are cut away when they face the viewer',
    );
  }
}
