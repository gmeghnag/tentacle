/**
 * The OPTIONAL `motion` block of a scene (docs/eval/scene3d-motion.md, OD1/OD2):
 * mechanisms that move BY THEMSELVES, as kinematic drivers with closed forms
 * (spin + gear `follow`, swing, slide, the slider-crank `piston`). Pure and
 * React-free: the validator (called by `validateScene` ONLY when `raw.motion`
 * is present, so a static scene's path is unchanged), the canonical form (put
 * LAST), the pose function `motionPoses(spec, t)` (stateless: restart = t := 0),
 * the comfortable time scale, and the guide `scene3d_motion` returns (loaded on
 * demand, never in the base `scene3d` description or schema).
 */
import {
  SCENE3D_MOTION_CAPS as MCAP,
  SCENE3D_MOTION_VERSION,
  type SceneMotion,
  type SceneMotionDropped,
  type SceneMotionPart,
  type SceneObject,
  type ScenePiston,
  type SceneSpec,
  type Vec3,
} from "./spec.ts";

type V = [number, number, number];
/** A quaternion `[x, y, z, w]` (three.js order; `physics-colliders` exports the readonly one). */
type Quat = [number, number, number, number];

const DEG = Math.PI / 180;

// ── vectors / quaternions ────────────────────────────────────────────────────

const sub = (a: Vec3, b: Vec3): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): V => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): V => mul(a, 1 / len(a));

const qAxis = (u: Vec3, a: number): Quat => {
  const n = unit(u);
  const s = Math.sin(a / 2);
  return [n[0] * s, n[1] * s, n[2] * s, Math.cos(a / 2)];
};
const qMul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qRot = (q: Quat, v: Vec3): V => {
  const u: V = [q[0], q[1], q[2]];
  const t = mul(cross(u, v), 2);
  return add(add(v, mul(t, q[3])), cross(u, t));
};
/** three.js Euler `XYZ` in degrees → quaternion (the viewer's `rotate`). */
const restQuat = (r: Vec3 = [0, 0, 0]): Quat =>
  qMul(
    qMul(qAxis([1, 0, 0], r[0] * DEG), qAxis([0, 1, 0], r[1] * DEG)),
    qAxis([0, 0, 1], r[2] * DEG),
  );
const qFromTo = (a: Vec3, b: Vec3): Quat => {
  const ua = unit(a);
  const ub = unit(b);
  const d = dot(ua, ub);
  if (d < -0.999999) {
    return qAxis(Math.abs(ua[0]) < 0.9 ? cross(ua, [1, 0, 0]) : cross(ua, [0, 1, 0]), Math.PI);
  }
  const c = cross(ua, ub);
  const n = Math.hypot(c[0], c[1], c[2], 1 + d);
  return [c[0] / n, c[1] / n, c[2] / n, (1 + d) / n];
};

/** «Straight up» around an axis: world +y projected on the plane ⟂ axis (+x if the axis is vertical). */
export function motionRefDir(axis: Vec3): Vec3 {
  const u = unit(axis);
  const p = sub([0, 1, 0], mul(u, u[1]));
  if (len(p) > 1e-6) return unit(p);
  return unit(sub([1, 0, 0], mul(u, u[0])));
}

// ── validation ───────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const MAX_NUM = 10000;
/** Canonical rounding (4 decimals, -0 → 0): the validated spec already holds it. */
const num = (n: number): number => Math.round(n * 1e4) / 1e4 + 0;
const fin = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= MAX_NUM;

/** Appended once to a failing motion block (tool mode): where the format is. */
export const MOTION_POINTER =
  "motion: the format is in the scene3d_motion tool — call it, then retry";

const MOTION_KEYS = ["v", "parts"];
const PART_KEYS = ["id", "spin", "swing", "slide", "piston"];
const VERBS = ["spin", "swing", "slide", "piston"] as const;
const VERB_KEYS: Record<(typeof VERBS)[number], string[]> = {
  spin: ["pivot", "axis", "rpm", "follow", "ratio", "phase"],
  swing: ["pivot", "axis", "from", "to", "seconds"],
  slide: ["dir", "from", "to", "seconds"],
  piston: ["crank", "throw", "length", "bank", "phase", "rod"],
};

export interface MotionValidation {
  motion?: SceneMotion;
  errors: string[];
  notes: string[];
  /** Client mode: why the block was dropped (the scene is drawn static). */
  dropped?: SceneMotionDropped;
}

/**
 * Validates `raw` (the scene's `motion` value) against the already-validated
 * `spec`. Tool mode: every error with its fix + one pointer line. Client mode:
 * unknown keys stripped; anything else wrong → the whole block is dropped
 * (`invalid`), a newer `v` → `newer`; never an error.
 */
export function validateMotion(raw: unknown, spec: SceneSpec, strict: boolean): MotionValidation {
  const errors: string[] = [];
  const err = (m: string): void => {
    errors.push(m);
  };
  const done = (motion: SceneMotion | undefined): MotionValidation => {
    if (errors.length === 0 && motion !== undefined) {
      return { motion, errors, notes: strict ? motionNotes(spec, motion) : [] };
    }
    if (strict) return { errors: [...errors, MOTION_POINTER], notes: [] };
    return { errors: [], notes: [], dropped: "invalid" };
  };
  if (strict && typeof raw === "string") {
    // Same class and words as objects/variants (docs/fix/scene3d-stringified-objects.md).
    err('motion: arrived as a string — send the object itself ({"v":1,"parts":[…]}), not "{…}"');
    return done(undefined);
  }
  if (!isObj(raw)) {
    err('motion: an object like {"v":1,"parts":[{"id":"fan","spin":{…}}]}');
    return done(undefined);
  }
  if (typeof raw.v === "number" && raw.v > SCENE3D_MOTION_VERSION) {
    if (!strict) return { errors: [], notes: [], dropped: "newer" };
    err(`motion.v: must be ${SCENE3D_MOTION_VERSION}`);
  } else if (raw.v !== SCENE3D_MOTION_VERSION) {
    err(`motion.v: must be the number ${SCENE3D_MOTION_VERSION} ("v":1)`);
  }
  const unknownKeys = (p: string, o: Obj, keys: readonly string[], what: string): void => {
    if (!strict) return;
    for (const k of Object.keys(o)) {
      if (!keys.includes(k)) err(`${p}.${k}: unknown key — ${what} takes ${keys.join(", ")}`);
    }
  };
  unknownKeys("motion", raw, MOTION_KEYS, "motion");

  // Which objects a part may name: top-level ids only; a nested id gets WHERE it is.
  const topLevel = new Set<string>();
  for (const o of spec.objects) if (o.id !== undefined) topLevel.add(o.id);
  const parentOf = new Map<string, string>();
  const walk = (list: readonly SceneObject[], parent: string): void => {
    for (const o of list) {
      if (o.id !== undefined && !parentOf.has(o.id)) parentOf.set(o.id, parent);
      if (o.children) walk(o.children, o.id ?? parent);
    }
  };
  spec.objects.forEach((o, i) => {
    walk(o.children ?? [], o.id ?? `objects[${i}]`);
  });
  const objectRef = (p: string, id: unknown, hint: string): string | undefined => {
    if (typeof id !== "string") {
      err(`${p}: ${hint}`);
      return undefined;
    }
    if (topLevel.has(id)) return id;
    const parent = parentOf.get(id);
    if (parent !== undefined) {
      err(
        `${p}: "${id}" is inside the children of "${parent}" — move it out to the top-level "objects" list (only top-level objects move on their own)`,
      );
    } else {
      const known = [...topLevel].slice(0, 12).join(", ") || "(no object has an id)";
      err(
        `${p}: "${id}" is not a top-level object id — give that object "id":"${id}" in "objects" or use one of ${known}`,
      );
    }
    return undefined;
  };
  const vec = (p: string, x: unknown, hint: string, nonzero = false): Vec3 | undefined => {
    if (!Array.isArray(x) || x.length !== 3 || !x.every(fin)) {
      err(`${p}: 3 numbers from -${MAX_NUM} to ${MAX_NUM}, ${hint}`);
      return undefined;
    }
    const [a, b, c] = x as [number, number, number];
    const v: Vec3 = [num(a), num(b), num(c)];
    if (nonzero && len(v) < 1e-3) {
      err(`${p}: a direction, not all 0, ${hint}`);
      return undefined;
    }
    return v;
  };
  const number = (p: string, x: unknown, hint: string): number | undefined => {
    if (!fin(x)) {
      err(`${p}: ${hint}`);
      return undefined;
    }
    return num(x);
  };
  const seconds = (p: string, x: unknown): number | undefined => {
    if (!(fin(x) && x >= MCAP.minSeconds && x <= MCAP.maxSeconds)) {
      err(
        `${p}: one full back-and-forth in seconds, ${MCAP.minSeconds} to ${MCAP.maxSeconds}, e.g. 4`,
      );
      return undefined;
    }
    return num(x);
  };

  const motion: SceneMotion = { v: 1, parts: [] };
  const kinds = new Map<string, (typeof VERBS)[number]>();
  if (!Array.isArray(raw.parts) || raw.parts.length === 0) {
    err(
      'motion.parts: a non-empty array, e.g. [{"id":"fan","spin":{"pivot":[0,2,0],"axis":[0,1,0],"rpm":120}}]',
    );
  } else if (raw.parts.length > MCAP.maxParts) {
    err(
      `motion.parts: ${raw.parts.length} parts, the cap is ${MCAP.maxParts} — group parts that move together`,
    );
  } else {
    raw.parts.forEach((x, i) => {
      const p = `motion.parts[${i}]`;
      if (!isObj(x)) {
        err(`${p}: an object like {"id":"fan","spin":{"pivot":[0,2,0],"axis":[0,1,0],"rpm":120}}`);
        return;
      }
      unknownKeys(p, x, PART_KEYS, "a part");
      const id = objectRef(`${p}.id`, x.id, 'the id of a top-level object, e.g. "fan"');
      if (id !== undefined && kinds.has(id)) {
        err(
          `${p}.id: "${id}" moves twice — one motion per object (put both in a group to combine)`,
        );
      }
      const verbs = VERBS.filter((k) => x[k] !== undefined);
      if (verbs.length !== 1) {
        err(`${p}: exactly one of spin, swing, slide, piston (got ${verbs.join(", ") || "none"})`);
        return;
      }
      const verb = verbs[0] as (typeof VERBS)[number];
      const b = x[verb];
      const q = `${p}.${verb}`;
      if (!isObj(b)) {
        err(`${q}: an object — see the scene3d_motion format`);
        return;
      }
      unknownKeys(q, b, VERB_KEYS[verb], verb);
      const part: SceneMotionPart = { id: id ?? "" };
      if (verb === "spin") {
        const pivot = vec(`${q}.pivot`, b.pivot, "a point on the rotation axis, e.g. [0,2,0]");
        const axis = vec(`${q}.axis`, b.axis, "e.g. [0,1,0]", true);
        const hasRpm = b.rpm !== undefined;
        if (hasRpm === (b.follow !== undefined)) {
          err(
            `${q}: exactly one of "rpm" (drives itself) or "follow" + "ratio" (geared to another spin)`,
          );
        }
        let rpm: number | undefined;
        if (hasRpm) {
          const r = b.rpm;
          if (typeof r === "number" && Number.isFinite(r) && Math.abs(r) <= MCAP.maxRpm) {
            rpm = num(r);
          } else {
            err(
              `${q}.rpm: turns per minute, from -${MCAP.maxRpm} to ${MCAP.maxRpm} (real rpm: the viewer slows it down)`,
            );
          }
        }
        let follow: string | undefined;
        let ratio: number | undefined;
        if (b.follow !== undefined) {
          if (typeof b.follow === "string") follow = b.follow;
          else err(`${q}.follow: the id of another spin part, e.g. "gearA"`);
          ratio = number(
            `${q}.ratio`,
            b.ratio,
            "a number (meshing gears: minus driver teeth / follower teeth, e.g. -2; same shaft: 1)",
          );
          if (ratio !== undefined && Math.abs(ratio) > MCAP.maxRatio) {
            err(`${q}.ratio: from -${MCAP.maxRatio} to ${MCAP.maxRatio}`);
          }
        } else if (b.ratio !== undefined) {
          err(`${q}.ratio: only with "follow" — drop it or add "follow"`);
        }
        const phase =
          b.phase === undefined ? undefined : number(`${q}.phase`, b.phase, "degrees at the start");
        if (pivot && axis) {
          part.spin = { pivot, axis };
          if (rpm !== undefined) part.spin.rpm = rpm;
          if (follow !== undefined) part.spin.follow = follow;
          if (ratio !== undefined) part.spin.ratio = ratio;
          if (phase !== undefined) part.spin.phase = phase;
        }
      } else if (verb === "swing") {
        const pivot = vec(`${q}.pivot`, b.pivot, "the hinge point, e.g. [0.45,1.05,0]");
        const axis = vec(`${q}.axis`, b.axis, "the hinge direction, e.g. [0,1,0]", true);
        const from = number(`${q}.from`, b.from, "degrees, e.g. 0");
        const to = number(`${q}.to`, b.to, "degrees, e.g. 90");
        const s = seconds(`${q}.seconds`, b.seconds);
        if (pivot && axis && from !== undefined && to !== undefined && s !== undefined) {
          part.swing = { pivot, axis, from, to, seconds: s };
        }
      } else if (verb === "slide") {
        const dir = vec(`${q}.dir`, b.dir, "e.g. [0,0,1]", true);
        const from = number(`${q}.from`, b.from, "metres along dir, e.g. 0");
        const to = number(`${q}.to`, b.to, "metres along dir, e.g. 0.4");
        const s = seconds(`${q}.seconds`, b.seconds);
        if (dir && from !== undefined && to !== undefined && s !== undefined) {
          part.slide = { dir, from, to, seconds: s };
        }
      } else {
        const crank = typeof b.crank === "string" ? b.crank : undefined;
        if (crank === undefined)
          err(`${q}.crank: the id of the spinning crankshaft part, e.g. "crank"`);
        const thr = number(
          `${q}.throw`,
          b.throw,
          "crank radius in metres (half the stroke), e.g. 0.043",
        );
        if (thr !== undefined && thr <= 0)
          err(`${q}.throw: more than 0 (half the stroke, in metres)`);
        const length = number(
          `${q}.length`,
          b.length,
          "con-rod length pin to pin in metres, e.g. 0.15",
        );
        if (length !== undefined && thr !== undefined && length <= thr) {
          err(`${q}.length: longer than throw (${thr}) — the con-rod pin to pin`);
        }
        const bank = number(
          `${q}.bank`,
          b.bank,
          "cylinder direction in degrees from straight up (V8: -45 or 45)",
        );
        const phase = number(
          `${q}.phase`,
          b.phase,
          "crank-pin angle in degrees (pistons on one throw share it)",
        );
        let rod: string | undefined;
        if (b.rod !== undefined) {
          rod = objectRef(
            `${q}.rod`,
            b.rod,
            'the id of the con-rod, a top-level object, e.g. "rod1"',
          );
          if (rod !== undefined && rod === id)
            err(`${q}.rod: the rod is its own object, not the piston`);
        }
        if (
          crank !== undefined &&
          thr !== undefined &&
          length !== undefined &&
          bank !== undefined &&
          phase !== undefined
        ) {
          const piston: ScenePiston = { crank, throw: thr, length, bank, phase };
          if (rod !== undefined) piston.rod = rod;
          part.piston = piston;
        }
      }
      if (id !== undefined && !kinds.has(id)) kinds.set(id, verb);
      motion.parts.push(part);
    });
  }

  // ── cross references ───────────────────────────────────────────────────────
  const byId = new Map(motion.parts.map((pt) => [pt.id, pt]));
  const rods = new Map<string, string>();
  motion.parts.forEach((pt, i) => {
    const p = `motion.parts[${i}]`;
    const follow = pt.spin?.follow;
    if (follow !== undefined) {
      if (kinds.get(follow) !== "spin") {
        err(`${p}.spin.follow: "${follow}" is not a spin part — follow another part's "spin"`);
      } else {
        let cur: string | undefined = pt.id;
        for (let d = 0; cur !== undefined; d++) {
          if (d > MCAP.maxFollowDepth) {
            err(
              `${p}.spin.follow: a loop or a chain deeper than ${MCAP.maxFollowDepth} — one part must have "rpm"`,
            );
            break;
          }
          cur = byId.get(cur)?.spin?.follow;
        }
      }
    }
    if (pt.piston !== undefined) {
      const c = pt.piston.crank;
      if (kinds.get(c) !== "spin") {
        err(`${p}.piston.crank: "${c}" is not a spin part — give the crankshaft a "spin"`);
      }
      const r = pt.piston.rod;
      if (r !== undefined) {
        if (kinds.has(r)) {
          err(
            `${p}.piston.rod: "${r}" also has its own motion — the rod moves with its piston, list it only here`,
          );
        }
        const other = rods.get(r);
        if (other !== undefined)
          err(`${p}.piston.rod: "${r}" is already the rod of "${other}" — one rod per piston`);
        else rods.set(r, pt.id);
      }
    }
  });
  if (errors.length === 0) {
    const fastest = motionFastestRpm(motion);
    if (fastest > MCAP.maxRpm) {
      err(
        `motion.parts: a geared part turns at ${Math.round(fastest)} rpm, over ${MCAP.maxRpm} — lower a ratio or the driver's rpm`,
      );
    }
  }
  return done(motion);
}

// ── evaluation (closed forms; a pure function of t) ──────────────────────────

/** turns per minute → degrees per second. */
const RPM_DEG_S = 6;

function spinAngle(m: SceneMotion, id: string, t: number, depth = 0): number {
  const s = m.parts.find((x) => x.id === id)?.spin;
  if (s === undefined || depth > MCAP.maxFollowDepth) return 0;
  const base =
    s.rpm !== undefined
      ? s.rpm * RPM_DEG_S * t
      : (s.ratio ?? 1) * spinAngle(m, s.follow ?? "", t, depth + 1);
  return base + (s.phase ?? 0);
}

/** Cosine back and forth: `from` at t = 0, `to` at half a cycle. */
const wave = (from: number, to: number, seconds: number, t: number): number =>
  from + ((to - from) * (1 - Math.cos((2 * Math.PI * t) / seconds))) / 2;

export interface PistonState {
  crankpin: Vec3;
  wristpin: Vec3;
  /** Unit vector of the cylinder (bank) line. */
  bankDir: Vec3;
}

/**
 * The slider-crank in closed form: the crank pin at `throw` on the crank, the
 * wrist pin on the bank line at `x(θ) = r·cos(θ−β) + √(L² − r²·sin²(θ−β))`, so the
 * stroke is exactly 2r and the rod exactly L at every t. `axial` = the offset
 * along the crank axis (the piston's written position, kept).
 */
export function pistonState(
  m: SceneMotion,
  p: ScenePiston,
  t: number,
  axial = 0,
): PistonState | null {
  const crank = m.parts.find((x) => x.id === p.crank)?.spin;
  if (crank === undefined) return null;
  const u = unit(crank.axis);
  const ref = motionRefDir(u);
  const th = (spinAngle(m, p.crank, t) + p.phase) * DEG;
  const bank = p.bank * DEG;
  const bankDir = qRot(qAxis(u, bank), ref);
  const o = add(crank.pivot, mul(u, axial));
  const crankpin = add(o, mul(qRot(qAxis(u, th), ref), p.throw));
  const a = th - bank;
  const r2 = p.length ** 2 - (p.throw * Math.sin(a)) ** 2;
  const x = p.throw * Math.cos(a) + Math.sqrt(Math.max(0, r2));
  return { crankpin, wristpin: add(o, mul(bankDir, x)), bankDir };
}

function axialOf(m: SceneMotion, p: ScenePiston, at: Vec3): number {
  const crank = m.parts.find((x) => x.id === p.crank)?.spin;
  return crank === undefined ? 0 : dot(sub(at, crank.pivot), unit(crank.axis));
}

export interface MotionPose {
  /** `spec.objects` index of the node. */
  index: number;
  position: [number, number, number];
  quaternion: Quat;
}

/**
 * Every moving top-level node's pose at time `t` (seconds of mechanism time).
 * A part's rest pose is its written `at`/`rotate` at t = 0, except a piston and
 * its rod: only their offset along the crank axis is kept, the rest is solved
 * (drawn upright, long along y), so they always sit on the crank. `frozen` ids
 * (e.g. hidden by the shown variant) stay at t = 0, and so do the pistons of a
 * frozen crank.
 */
export function motionPoses(
  spec: SceneSpec,
  t: number,
  frozen?: ReadonlySet<string>,
): MotionPose[] {
  const m = spec.motion;
  if (m === undefined) return [];
  const index = new Map<string, number>();
  spec.objects.forEach((o, i) => {
    if (o.id !== undefined && !index.has(o.id)) index.set(o.id, i);
  });
  const out: MotionPose[] = [];
  for (const p of m.parts) {
    const i = index.get(p.id);
    const o = i === undefined ? undefined : spec.objects[i];
    if (i === undefined || o === undefined) continue;
    const at: Vec3 = o.at ?? [0, 0, 0];
    const rq = restQuat(o.rotate);
    const still = frozen?.has(p.id) === true || (p.piston && frozen?.has(p.piston.crank)) === true;
    const tt = still ? 0 : t;
    const turn = (pivot: Vec3, axis: Vec3, deg: number): void => {
      const qa = qAxis(axis, deg * DEG);
      out.push({
        index: i,
        position: add(pivot, qRot(qa, sub(at, pivot))),
        quaternion: qMul(qa, rq),
      });
    };
    if (p.spin) {
      turn(p.spin.pivot, p.spin.axis, spinAngle(m, p.id, tt));
    } else if (p.swing) {
      const w = p.swing;
      turn(w.pivot, w.axis, wave(w.from, w.to, w.seconds, tt));
    } else if (p.slide) {
      const d = wave(p.slide.from, p.slide.to, p.slide.seconds, tt);
      out.push({ index: i, position: add(at, mul(unit(p.slide.dir), d)), quaternion: rq });
    } else if (p.piston) {
      const s = pistonState(m, p.piston, tt, axialOf(m, p.piston, at));
      if (s === null) continue;
      out.push({
        index: i,
        position: [s.wristpin[0], s.wristpin[1], s.wristpin[2]],
        quaternion: qFromTo([0, 1, 0], s.bankDir),
      });
      const ri = p.piston.rod === undefined ? undefined : index.get(p.piston.rod);
      if (ri !== undefined) {
        out.push({
          index: ri,
          position: mul(add(s.crankpin, s.wristpin), 0.5),
          quaternion: qFromTo([0, 1, 0], sub(s.wristpin, s.crankpin)),
        });
      }
    }
  }
  return out;
}

/** The fastest turning part, in REAL rpm (geared parts included). */
export function motionFastestRpm(m: SceneMotion): number {
  const eff = (id: string, depth: number): number => {
    const s = m.parts.find((x) => x.id === id)?.spin;
    if (s === undefined || depth > MCAP.maxFollowDepth) return 0;
    if (s.rpm !== undefined) return Math.abs(s.rpm);
    return Math.abs(s.ratio ?? 1) * eff(s.follow ?? "", depth + 1);
  };
  let fastest = 0;
  for (const p of m.parts) if (p.spin) fastest = Math.max(fastest, eff(p.id, 0));
  return fastest;
}

/** The comfortable rpm on screen: at 60 fps that is 12° per frame (no wagon-wheel aliasing). */
export const MOTION_COMFORT_RPM = 120;
/** The time scales the viewer shows, real time first (1/200 covers the 20 000 rpm cap). */
export const MOTION_SCALES: readonly number[] = [
  1,
  1 / 2,
  1 / 5,
  1 / 10,
  1 / 25,
  1 / 50,
  1 / 100,
  1 / 200,
];

/**
 * The comfortable time scale `k` of a scene: real time unless a part turns
 * faster than 120 rpm, else the largest listed scale that brings it to ≤ 120
 * rpm (3000 rpm → 1/25). 1 for a scene without motion.
 */
export function motionTimeScale(spec: SceneSpec): number {
  if (spec.motion === undefined) return 1;
  const fastest = motionFastestRpm(spec.motion);
  const k = fastest <= MOTION_COMFORT_RPM ? 1 : MOTION_COMFORT_RPM / fastest;
  return MOTION_SCALES.find((s) => s <= k + 1e-12) ?? 1 / 200;
}

// ── tool-mode notes: not errors ──────────────────────────────────────────────

/** World position of each direct child of a top-level object. */
function childPositions(o: SceneObject): Vec3[] {
  const q = restQuat(o.rotate);
  const at: Vec3 = o.at ?? [0, 0, 0];
  return (o.children ?? []).map((c) => add(at, qRot(q, c.at ?? [0, 0, 0])));
}

/** «the crank pins are drawn elsewhere»: the rods still sit on the solved pins. */
export function motionNotes(spec: SceneSpec, m: SceneMotion): string[] {
  const off: string[] = [];
  for (const p of m.parts) {
    const pi = p.piston;
    if (pi === undefined) continue;
    const crankObj = spec.objects.find((o) => o.id === pi.crank);
    const pistonObj = spec.objects.find((o) => o.id === p.id);
    if (!crankObj?.children?.length || pistonObj === undefined) continue;
    const s = pistonState(m, pi, 0, axialOf(m, pi, pistonObj.at ?? [0, 0, 0]));
    if (s === null) continue;
    const near = childPositions(crankObj).some((c) => len(sub(c, s.crankpin)) <= pi.throw / 3);
    if (!near) off.push(p.id);
  }
  if (off.length === 0) return [];
  const ids = off.map((id) => `"${id}"`).join(", ");
  return [
    `motion: no crank child is drawn at the crank pin of ${ids} — the rods still sit on the right pins; draw each pin at throw from the pivot, at its phase (see scene3d_motion)`,
  ];
}

// ── canonical form (key order fixed; numbers already rounded) ────────────────

function put(out: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) out[key] = value;
}

/** The motion block's canonical record (`canonicalSceneJson` puts it LAST). */
export function motionCanonical(m: SceneMotion): Record<string, unknown> {
  const n = (x: number | undefined): number | undefined => (x === undefined ? undefined : num(x));
  const v = (x: Vec3): number[] => [num(x[0]), num(x[1]), num(x[2])];
  const parts = m.parts.map((p) => {
    const o: Record<string, unknown> = { id: p.id };
    if (p.spin) {
      const s = p.spin;
      const r: Record<string, unknown> = { pivot: v(s.pivot), axis: v(s.axis) };
      put(r, "rpm", n(s.rpm));
      put(r, "follow", s.follow);
      put(r, "ratio", n(s.ratio));
      put(r, "phase", n(s.phase));
      o.spin = r;
    }
    if (p.swing) {
      const s = p.swing;
      o.swing = {
        pivot: v(s.pivot),
        axis: v(s.axis),
        from: num(s.from),
        to: num(s.to),
        seconds: num(s.seconds),
      };
    }
    if (p.slide) {
      const s = p.slide;
      o.slide = { dir: v(s.dir), from: num(s.from), to: num(s.to), seconds: num(s.seconds) };
    }
    if (p.piston) {
      const s = p.piston;
      const r: Record<string, unknown> = {
        crank: s.crank,
        throw: num(s.throw),
        length: num(s.length),
        bank: num(s.bank),
        phase: num(s.phase),
      };
      put(r, "rod", s.rod);
      o.piston = r;
    }
    return o;
  });
  return { v: m.v, parts };
}

// ── the on-demand guide (the scene3d_motion tool's whole output) ─────────────

/** The example scene inside the guide (a test validates it, so it cannot drift). */
export const MOTION_EXAMPLE = {
  v: 1,
  title: "Bicilindrico",
  objects: [
    { type: "box", size: [0.5, 0.05, 0.3], at: [0, -0.15, 0] },
    {
      id: "crank",
      type: "group",
      at: [0, 0, 0],
      children: [
        { type: "cylinder", radius: 0.012, height: 0.3, rotate: [90, 0, 0] },
        { type: "cylinder", radius: 0.01, height: 0.03, at: [0, 0.03, -0.06], rotate: [90, 0, 0] },
        { type: "cylinder", radius: 0.01, height: 0.03, at: [0, -0.03, 0.06], rotate: [90, 0, 0] },
      ],
    },
    { id: "p1", type: "cylinder", radius: 0.035, height: 0.04, at: [0, 0.14, -0.06] },
    { id: "p2", type: "cylinder", radius: 0.035, height: 0.04, at: [0, 0.08, 0.06] },
    { id: "r1", type: "box", size: [0.012, 0.11, 0.01], at: [0, 0.08, -0.06] },
    { id: "r2", type: "box", size: [0.012, 0.11, 0.01], at: [0, 0.02, 0.06] },
    {
      id: "gearA",
      type: "cylinder",
      radius: 0.06,
      height: 0.02,
      at: [0, 0, 0.17],
      rotate: [90, 0, 0],
    },
    {
      id: "gearB",
      type: "cylinder",
      radius: 0.03,
      height: 0.02,
      at: [0.09, 0, 0.17],
      rotate: [90, 0, 0],
    },
  ],
  motion: {
    v: 1,
    parts: [
      { id: "crank", spin: { pivot: [0, 0, 0], axis: [0, 0, 1], rpm: 600 } },
      { id: "gearA", spin: { pivot: [0, 0, 0.17], axis: [0, 0, 1], follow: "crank", ratio: 1 } },
      {
        id: "gearB",
        spin: { pivot: [0.09, 0, 0.17], axis: [0, 0, 1], follow: "gearA", ratio: -2 },
      },
      {
        id: "p1",
        piston: { crank: "crank", throw: 0.03, length: 0.11, bank: 0, phase: 0, rod: "r1" },
      },
      {
        id: "p2",
        piston: { crank: "crank", throw: 0.03, length: 0.11, bank: 0, phase: 180, rod: "r2" },
      },
    ],
  },
};

export const MOTION_GUIDE = [
  'scene3d motion: parts that move BY THEMSELVES at set speeds (engines, gears, fans, doors, drawers). Add a top-level "motion" block to a normal scene3d call; the user presses Start.',
  "",
  "Format:",
  '"motion":{"v":1,"parts":[{"id":"<top-level object id>", ONE of spin|swing|slide|piston}]}',
  '- spin: {"pivot":[x,y,z],"axis":[x,y,z],"rpm":n} turns for ever (fan, crankshaft, wheel). Geared: {"pivot","axis","follow":"<spin id>","ratio":r} (meshing gears: r = -driver teeth / follower teeth; same shaft: 1).',
  '- swing: {"pivot":[x,y,z],"axis":[x,y,z],"from":deg,"to":deg,"seconds":s} back and forth (door on its hinge edge, wiper). seconds = one full cycle.',
  '- slide: {"dir":[x,y,z],"from":m,"to":m,"seconds":s} back and forth in a line (drawer).',
  '- piston: {"crank":"<spin id>","throw":m,"length":m,"bank":deg,"phase":deg,"rod":"<rod id>"} slider-crank. throw = half the stroke, length = con-rod pin to pin.',
  "  - bank = cylinder direction, degrees from straight up around the crank axis (V8: -45 and 45; inline: 0).",
  "  - phase = crank-pin angle; pistons on the same throw share it (cross-plane V8 throws: 0, 90, 270, 180).",
  "  - draw pistons and rods UPRIGHT (long along y), each in line with its crank pin along the crank axis: the motion keeps that and sets the rest, so they always sit on the crank.",
  "  - draw each crank pin as a child of the crank group at throw from the pivot: crank axis z → [-sin(phase), cos(phase), 0]·throw; axis x → [0, cos(phase), sin(phase)]·throw.",
  "- rules: every moving id (pistons and rods too) is a TOP-LEVEL object, never inside another group's children (a group moves with its children); one motion per object; a rod is named only in its piston's \"rod\"; pivot = a point on the axis, in scene coordinates. A scene has motion OR physics, not both.",
  `- caps: ${MCAP.maxParts} parts, |rpm| ≤ ${MCAP.maxRpm}, seconds ${MCAP.minSeconds}..${MCAP.maxSeconds}. Real rpm is fine: the viewer slows fast parts down and says so.`,
  "",
  "Example:",
  JSON.stringify(MOTION_EXAMPLE),
].join("\n");
