/**
 * The OPTIONAL `physics` block of a scene (docs/feat/scene3d-physics.md, S5).
 * Pure: its validator (called by `validateScene` ONLY when `raw.physics` is
 * present, so a static scene's path is unchanged), its canonical form (put LAST,
 * so a static scene's bytes are unchanged), the tool-mode notes (OD10) and the
 * guide the `scene3d_physics` tool returns (the format is loaded on demand,
 * never in the base `scene3d` description or schema).
 */
import { type Box, sceneBounds, visibleIds } from "./geometry.ts";
import {
  SCENE3D_PHYSICS_CAPS as PCAP,
  SCENE3D_BODY_TYPES,
  SCENE3D_JOINT_TYPES,
  SCENE3D_PHYSICS_DEFAULTS,
  SCENE3D_PHYSICS_VERSION,
  type SceneBody,
  type SceneBodyType,
  type SceneJoint,
  type SceneJointType,
  type SceneObject,
  type ScenePhysics,
  type ScenePhysicsDropped,
  type SceneSpec,
  type Vec2,
  type Vec3,
} from "./spec.ts";

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** Appended once to a failing physics block (tool mode): where the format is. */
export const PHYSICS_POINTER =
  "physics: the format is in the scene3d_physics tool — call it, then retry";

const BODY_KEYS = ["id", "type", "mass", "velocity", "spin", "bounce", "friction"];
const JOINT_KEYS = ["type", "a", "b", "anchor", "axis", "limits"];
const PHYSICS_KEYS = ["v", "gravity", "bodies", "joints"];

export interface PhysicsValidation {
  physics?: ScenePhysics;
  errors: string[];
  notes: string[];
  /** Client mode: why the block was dropped (the scene is drawn static). */
  dropped?: ScenePhysicsDropped;
}

/**
 * Validates `raw` (the scene's `physics` value) against the already-validated
 * `spec` (its objects and variants). Tool mode: errors with their fix + one
 * pointer line. Client mode: unknown keys stripped; anything else wrong → the
 * whole block is dropped (`invalid`), a newer `v` → `newer`; never an error.
 */
export function validatePhysics(raw: unknown, spec: SceneSpec, strict: boolean): PhysicsValidation {
  const errors: string[] = [];
  const err = (m: string): void => {
    errors.push(m);
  };
  const done = (physics: ScenePhysics | undefined): PhysicsValidation => {
    if (errors.length === 0 && physics !== undefined) {
      return { physics, errors, notes: strict ? physicsNotes(spec, physics) : [] };
    }
    if (strict) return { errors: [...errors, PHYSICS_POINTER], notes: [] };
    return { errors: [], notes: [], dropped: "invalid" };
  };
  if (!isObj(raw)) {
    err('physics: an object like {"v":1,"bodies":[{"id":"ball","type":"dynamic"}]}');
    return done(undefined);
  }
  if (typeof raw.v === "number" && raw.v > SCENE3D_PHYSICS_VERSION) {
    if (!strict) return { errors: [], notes: [], dropped: "newer" };
    err(`physics.v: must be ${SCENE3D_PHYSICS_VERSION}`);
  } else if (raw.v !== SCENE3D_PHYSICS_VERSION) {
    err(`physics.v: must be the number ${SCENE3D_PHYSICS_VERSION} ("v":1)`);
  }
  if (strict) {
    for (const k of Object.keys(raw)) {
      if (!PHYSICS_KEYS.includes(k)) {
        err(`physics.${k}: unknown key — physics takes ${PHYSICS_KEYS.join(", ")}`);
      }
    }
  }
  const vec = (p: string, x: unknown, max: number, example: string): Vec3 | undefined => {
    if (!Array.isArray(x) || x.length !== 3 || !x.every((v) => finite(v) && Math.abs(v) <= max)) {
      err(`${p}: 3 numbers from -${max} to ${max}, e.g. ${example}`);
      return undefined;
    }
    return [x[0], x[1], x[2]] as Vec3;
  };
  const range = (p: string, x: unknown, max: number, hint: string): number | undefined => {
    if (x === undefined) return undefined;
    if (!(finite(x) && x >= 0 && x <= max)) {
      err(`${p}: a number from 0 to ${max}${hint}`);
      return undefined;
    }
    return x;
  };

  // Which objects a body may name: top-level ids only; nested ids get their fix.
  const topLevel = new Map<string, SceneObject>();
  for (const o of spec.objects) if (o.id !== undefined) topLevel.set(o.id, o);
  const nested = new Set<string>();
  const walk = (list: readonly SceneObject[]): void => {
    for (const o of list) {
      if (o.id !== undefined) nested.add(o.id);
      if (o.children) walk(o.children);
    }
  };
  for (const o of spec.objects) walk(o.children ?? []);
  const everShown = visibleIds(spec);
  for (const v of spec.variants ?? []) for (const id of visibleIds(spec, v)) everShown.add(id);
  const objectRef = (p: string, id: unknown): string | undefined => {
    if (typeof id !== "string") {
      err(`${p}: a top-level object id, e.g. "ball"`);
      return undefined;
    }
    if (nested.has(id) && !topLevel.has(id)) {
      err(
        `${p}: "${id}" is inside a group — make it a top-level object (move it out of "children")`,
      );
      return undefined;
    }
    if (!topLevel.has(id)) {
      const known = [...topLevel.keys()].slice(0, 12).join(", ") || "(no object has an id)";
      err(
        `${p}: "${id}" is not a top-level object id — give that object "id":"${id}" or use one of ${known}`,
      );
      return undefined;
    }
    if (!everShown.has(id)) {
      err(`${p}: "${id}" is hidden and no variant shows it — drop it from physics or show it`);
      return undefined;
    }
    return id;
  };

  const physics: ScenePhysics = { v: 1, bodies: [] };
  if (raw.gravity !== undefined) {
    const g = vec("physics.gravity", raw.gravity, PCAP.maxGravity, "[0,-9.81,0] (m/s²)");
    if (g) physics.gravity = g;
  }

  // ── bodies ─────────────────────────────────────────────────────────────────
  const types = new Map<string, SceneBodyType>();
  if (!Array.isArray(raw.bodies) || raw.bodies.length === 0) {
    err('physics.bodies: a non-empty array, e.g. [{"id":"ball","type":"dynamic"}]');
  } else if (raw.bodies.length > PCAP.maxBodies) {
    err(
      `physics.bodies: ${raw.bodies.length} bodies, the cap is ${PCAP.maxBodies} — merge or drop some`,
    );
  } else {
    raw.bodies.forEach((b, i) => {
      const p = `physics.bodies[${i}]`;
      if (!isObj(b)) {
        err(`${p}: an object like {"id":"ball","type":"dynamic","bounce":0.6}`);
        return;
      }
      if (strict) {
        for (const k of Object.keys(b)) {
          if (!BODY_KEYS.includes(k))
            err(`${p}.${k}: unknown key — a body takes ${BODY_KEYS.join(", ")}`);
        }
      }
      const id = objectRef(`${p}.id`, b.id);
      if (id !== undefined && types.has(id)) {
        err(`${p}.id: "${id}" is listed twice — one entry per object`);
      }
      let type: SceneBodyType = "dynamic";
      if (b.type !== undefined) {
        if ((SCENE3D_BODY_TYPES as readonly string[]).includes(b.type as string)) {
          type = b.type as SceneBodyType;
        } else {
          err(`${p}.type: "${String(b.type)}" — use one of ${SCENE3D_BODY_TYPES.join(", ")}`);
        }
      }
      const body: SceneBody = { id: id ?? "", type };
      if (type !== "dynamic") {
        for (const k of ["mass", "velocity", "spin"]) {
          if (b[k] !== undefined)
            err(`${p}.${k}: only a "dynamic" body moves — drop "${k}" or make it dynamic`);
        }
      } else {
        if (b.mass !== undefined) {
          if (finite(b.mass) && b.mass > 0 && b.mass <= PCAP.maxMass) body.mass = b.mass;
          else err(`${p}.mass: kilograms, more than 0 and at most ${PCAP.maxMass}, e.g. 0.4`);
        }
        if (b.velocity !== undefined) {
          const v = vec(`${p}.velocity`, b.velocity, PCAP.maxSpeed, "[1,0,0] (m/s)");
          if (v) body.velocity = v;
        }
        if (b.spin !== undefined) {
          const v = vec(`${p}.spin`, b.spin, PCAP.maxSpin, "[0,90,0] (degrees per second)");
          if (v) body.spin = v;
        }
      }
      if (type === "none") {
        for (const k of ["bounce", "friction"]) {
          if (b[k] !== undefined) err(`${p}.${k}: a "none" body has no collider — drop "${k}"`);
        }
      }
      const bounce = range(`${p}.bounce`, b.bounce, 1, ", e.g. 0.6 (1 = perfectly bouncy)");
      if (bounce !== undefined && type !== "none") body.bounce = bounce;
      const friction = range(`${p}.friction`, b.friction, PCAP.maxFriction, ", e.g. 0.5 (0 = ice)");
      if (friction !== undefined && type !== "none") body.friction = friction;
      if (id !== undefined && !types.has(id)) types.set(id, type);
      physics.bodies.push(body);
    });
  }

  // ── joints ─────────────────────────────────────────────────────────────────
  if (raw.joints !== undefined) {
    if (!Array.isArray(raw.joints)) {
      err('physics.joints: an array, e.g. [{"type":"hinge","a":"door","anchor":[0.45,1,0]}]');
    } else if (raw.joints.length > PCAP.maxJoints) {
      err(`physics.joints: ${raw.joints.length} joints, the cap is ${PCAP.maxJoints} — drop some`);
    } else {
      const joints: SceneJoint[] = [];
      raw.joints.forEach((j, i) => {
        const p = `physics.joints[${i}]`;
        if (!isObj(j)) {
          err(
            `${p}: an object like {"type":"hinge","a":"door","anchor":[0.45,1,0],"axis":[0,1,0]}`,
          );
          return;
        }
        if (strict) {
          for (const k of Object.keys(j)) {
            if (!JOINT_KEYS.includes(k))
              err(`${p}.${k}: unknown key — a joint takes ${JOINT_KEYS.join(", ")}`);
          }
        }
        const typeOk = (SCENE3D_JOINT_TYPES as readonly string[]).includes(j.type as string);
        if (!typeOk)
          err(`${p}.type: "${String(j.type)}" — use one of ${SCENE3D_JOINT_TYPES.join(", ")}`);
        const a = objectRef(`${p}.a`, j.a);
        if (a !== undefined && types.get(a) !== "dynamic") {
          err(`${p}.a: "${a}" must be a "dynamic" body — list it in bodies with "type":"dynamic"`);
        }
        let bId: string | undefined;
        if (j.b !== undefined) {
          bId = objectRef(`${p}.b`, j.b);
          if (bId !== undefined && types.get(bId) === "none") {
            err(
              `${p}.b: "${bId}" is "none" (no collider) — joint it to another object or drop "b"`,
            );
          }
          if (bId !== undefined && bId === a)
            err(`${p}.b: a joint needs two different objects — drop "b" to pin it to the world`);
        }
        const anchor = vec(
          `${p}.anchor`,
          j.anchor,
          10000,
          "[0.45,1,0] (the pivot, in scene coordinates)",
        );
        const joint: SceneJoint = {
          type: (typeOk ? j.type : "hinge") as SceneJointType,
          a: a ?? "",
          anchor: anchor ?? [0, 0, 0],
        };
        if (bId !== undefined) joint.b = bId;
        if (j.axis !== undefined) {
          if (j.type !== "hinge") err(`${p}.axis: only a "hinge" has an axis — drop it`);
          const ax = vec(`${p}.axis`, j.axis, 1000, "[0,1,0] (a direction, not all 0)");
          if (ax?.every((n) => n === 0)) err(`${p}.axis: not all 0, e.g. [0,1,0]`);
          else if (ax) joint.axis = ax;
        }
        if (j.limits !== undefined) {
          const l = j.limits;
          if (j.type !== "hinge") err(`${p}.limits: only a "hinge" has limits — drop them`);
          if (
            !Array.isArray(l) ||
            l.length !== 2 ||
            !l.every((n) => finite(n) && Math.abs(n) <= 180) ||
            !(l[0] < l[1])
          ) {
            err(`${p}.limits: [min,max] in degrees from -180 to 180, min < max, e.g. [-90,90]`);
          } else {
            joint.limits = [l[0], l[1]] as Vec2;
          }
        }
        joints.push(joint);
      });
      physics.joints = joints;
    }
  }
  return done(physics);
}

// ── canonical form (key order fixed, 4 decimals) ─────────────────────────────

const num = (n: number): number => Math.round(n * 1e4) / 1e4 + 0;
const nums = (a: readonly number[]): number[] => a.map(num);

function put(out: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) out[key] = value;
}

/** The physics block's canonical record (`canonicalSceneJson` puts it LAST). */
export function physicsCanonical(p: ScenePhysics): Record<string, unknown> {
  const r: Record<string, unknown> = {};
  put(r, "v", p.v);
  put(r, "gravity", p.gravity && nums(p.gravity));
  put(
    r,
    "bodies",
    p.bodies.map((b) => {
      const o: Record<string, unknown> = {};
      put(o, "id", b.id);
      put(o, "type", b.type);
      put(o, "mass", b.mass === undefined ? undefined : num(b.mass));
      put(o, "velocity", b.velocity && nums(b.velocity));
      put(o, "spin", b.spin && nums(b.spin));
      put(o, "bounce", b.bounce === undefined ? undefined : num(b.bounce));
      put(o, "friction", b.friction === undefined ? undefined : num(b.friction));
      return o;
    }),
  );
  put(
    r,
    "joints",
    p.joints?.map((j) => {
      const o: Record<string, unknown> = {};
      put(o, "type", j.type);
      put(o, "a", j.a);
      put(o, "b", j.b);
      put(o, "anchor", nums(j.anchor));
      put(o, "axis", j.axis && nums(j.axis));
      put(o, "limits", j.limits && nums(j.limits));
      return o;
    }),
  );
  return r;
}

// ── tool-mode notes (OD10): not errors ───────────────────────────────────────

const OVERLAP = 0.01;

function topBox(o: SceneObject, visible: ReadonlySet<string>): Box | null {
  return sceneBounds({ v: 1, title: "", objects: [o] }, visible);
}

/** «they will jump apart» and «it will fall for ever», in the base view. */
export function physicsNotes(spec: SceneSpec, physics: ScenePhysics): string[] {
  const notes: string[] = [];
  const visible = visibleIds(spec);
  const byId = new Map(physics.bodies.map((b) => [b.id, b]));
  const dyn: { id: string; box: Box }[] = [];
  const solid: Box[] = [];
  for (const o of spec.objects) {
    const shown = o.id !== undefined ? visible.has(o.id) : o.hidden !== true;
    if (!shown) continue;
    const box = topBox(o, visible);
    if (box === null) continue;
    const type = o.id !== undefined ? (byId.get(o.id)?.type ?? "fixed") : "fixed";
    if (type === "dynamic" && o.id !== undefined) dyn.push({ id: o.id, box });
    else if (type === "fixed") solid.push(box);
  }
  const depth = (a: Box, b: Box, i: number): number =>
    Math.min(a.max[i] ?? 0, b.max[i] ?? 0) - Math.max(a.min[i] ?? 0, b.min[i] ?? 0);
  for (let i = 0; i < dyn.length; i++) {
    for (let k = i + 1; k < dyn.length; k++) {
      const a = dyn[i];
      const b = dyn[k];
      if (a && b && [0, 1, 2].every((ax) => depth(a.box, b.box, ax) > OVERLAP)) {
        notes.push(
          `physics: "${a.id}" and "${b.id}" overlap at the start — they will jump apart; move them apart`,
        );
      }
    }
  }
  const g = physics.gravity ?? SCENE3D_PHYSICS_DEFAULTS.gravity;
  if (g[1] < 0) {
    const jointed = new Set<string>();
    for (const j of physics.joints ?? []) jointed.add(j.a);
    for (const d of dyn) {
      if (jointed.has(d.id)) continue;
      const under = solid.some(
        (s) =>
          depth(s, d.box, 0) > 0 && depth(s, d.box, 2) > 0 && s.max[1] <= d.box.min[1] + OVERLAP,
      );
      if (!under) {
        notes.push(
          `physics: nothing is under "${d.id}" — it will fall for ever: add a floor (e.g. a "plane")`,
        );
      }
    }
  }
  return notes;
}

// ── the on-demand guide (the scene3d_physics tool's whole output) ────────────

/** The example scene inside the guide (a test validates it, so it cannot drift). */
export const PHYSICS_EXAMPLE = {
  v: 1,
  title: "Palla e porta",
  objects: [
    { type: "plane", size: [6, 6] },
    { id: "ball", type: "sphere", radius: 0.12, at: [-1, 1.5, 0] },
    { id: "ramp", type: "box", size: [1.2, 0.05, 0.6], at: [-0.8, 0.4, 0], rotate: [0, 0, -20] },
    { id: "door", type: "box", size: [0.9, 2, 0.04], at: [1.5, 1.01, 0] },
  ],
  physics: {
    v: 1,
    bodies: [
      { id: "ball", type: "dynamic", mass: 0.4, bounce: 0.6 },
      { id: "door", type: "dynamic", mass: 20 },
    ],
    joints: [
      { type: "hinge", a: "door", anchor: [1.05, 1, 0], axis: [0, 1, 0], limits: [-90, 90] },
    ],
  },
};

export const PHYSICS_GUIDE = [
  'scene3d physics: add a top-level "physics" block to a normal scene3d call. The user presses Start to run it.',
  "",
  "Format:",
  '"physics":{"v":1,"gravity":[0,-9.81,0],"bodies":[…],"joints":[…]}',
  '- bodies: {"id":"<top-level object id>","type":"dynamic"|"fixed"|"none","mass":kg,"velocity":[x,y,z] m/s,"spin":[x,y,z] deg/s,"bounce":0..1,"friction":0..2}',
  "  - only TOP-LEVEL objects (not inside a group's children); a group body moves with all its children.",
  "  - every visible object you do NOT list is a fixed collider: floors, tables and walls just work.",
  '  - "fixed" = list it only to set bounce/friction; "none" = no collisions; mass/velocity/spin only for "dynamic".',
  `  - defaults: gravity -9.81, bounce ${SCENE3D_PHYSICS_DEFAULTS.bounce}, friction ${SCENE3D_PHYSICS_DEFAULTS.friction}, density ${SCENE3D_PHYSICS_DEFAULTS.density} kg/m³ when mass is absent.`,
  '- joints: {"type":"hinge"|"ball"|"fixed","a":"<dynamic body>","b":"<other object, optional>","anchor":[x,y,z],"axis":[x,y,z],"limits":[min,max]}',
  '  - anchor is the pivot in scene coordinates; without "b" the body is pinned to the world.',
  "  - hinge: axis (default [0,1,0]) and limits in degrees (optional). ball: swings freely. fixed: glues a to b.",
  `- caps: ${PCAP.maxBodies} bodies, ${PCAP.maxJoints} joints. Never write collider shapes: they come from the objects.`,
  "",
  "Tips: start bodies apart (not overlapping) and above a floor; a pendulum = a ball joint at the pivot; dominoes = thin dynamic boxes on a plane.",
  "",
  "Example:",
  JSON.stringify(PHYSICS_EXAMPLE),
].join("\n");
