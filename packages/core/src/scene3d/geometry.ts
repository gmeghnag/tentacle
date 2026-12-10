/**
 * Pure scene maths shared by every renderer (the phone, the browser page, the
 * validator's notes) so they agree: world bounds under the spec's conventions
 * (see spec.ts: metres, y-up, Euler XYZ degrees, `at` = centre), camera framing
 * from those bounds, and which `wall` objects stand between camera and scene.
 */
import {
  SCENE3D_FOV_DEG,
  type SceneCamera,
  type SceneObject,
  type SceneSpec,
  type SceneVariant,
  type Vec3,
} from "./spec.ts";

export interface Box {
  min: [number, number, number];
  max: [number, number, number];
}

export interface ObjectBox {
  id?: string;
  wall: boolean;
  hidden: boolean;
  type: SceneObject["type"];
  box: Box;
}

type Mat = readonly number[]; // row-major 4x4

const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function mul(a: Mat, b: Mat): Mat {
  const out: number[] = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let k = 0; k < 4; k++) {
        s += (a[r * 4 + k] ?? 0) * (b[k * 4 + c] ?? 0);
      }
      out[r * 4 + c] = s;
    }
  }
  return out;
}

/** T(at) · Rx · Ry · Rz (three.js Euler order XYZ, degrees). */
function local(at: Vec3 | undefined, rotate: Vec3 | undefined): Mat {
  const [ax, ay, az] = at ?? [0, 0, 0];
  const [rx, ry, rz] = (rotate ?? [0, 0, 0]).map((d) => (d * Math.PI) / 180) as [
    number,
    number,
    number,
  ];
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  const Rx: Mat = [1, 0, 0, 0, 0, cx, -sx, 0, 0, sx, cx, 0, 0, 0, 0, 1];
  const Ry: Mat = [cy, 0, sy, 0, 0, 1, 0, 0, -sy, 0, cy, 0, 0, 0, 0, 1];
  const Rz: Mat = [cz, -sz, 0, 0, sz, cz, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const T: Mat = [1, 0, 0, ax, 0, 1, 0, ay, 0, 0, 1, az, 0, 0, 0, 1];
  return mul(T, mul(Rx, mul(Ry, Rz)));
}

function apply(m: Mat, p: readonly [number, number, number]): [number, number, number] {
  const [x, y, z] = p;
  return [
    (m[0] ?? 0) * x + (m[1] ?? 0) * y + (m[2] ?? 0) * z + (m[3] ?? 0),
    (m[4] ?? 0) * x + (m[5] ?? 0) * y + (m[6] ?? 0) * z + (m[7] ?? 0),
    (m[8] ?? 0) * x + (m[9] ?? 0) * y + (m[10] ?? 0) * z + (m[11] ?? 0),
  ];
}

/** The object's own box in its LOCAL frame (before its transform); null for a group. */
function localBox(o: SceneObject): Box | null {
  const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  switch (o.type) {
    case "box": {
      const [w, h, d] = [n(o.size?.[0]), n(o.size?.[1]), n(o.size?.[2])];
      return { min: [-w / 2, -h / 2, -d / 2], max: [w / 2, h / 2, d / 2] };
    }
    case "plane": {
      const [w, d] = [n(o.size?.[0]), n(o.size?.[1])];
      return { min: [-w / 2, 0, -d / 2], max: [w / 2, 0, d / 2] };
    }
    case "sphere": {
      const r = n(o.radius);
      return { min: [-r, -r, -r], max: [r, r, r] };
    }
    case "cylinder": {
      const r = Math.max(n(o.radius), n(o.radiusTop), n(o.radiusBottom));
      const h = n(o.height);
      return { min: [-r, -h / 2, -r], max: [r, h / 2, r] };
    }
    case "extrusion": {
      const pts = o.profile ?? [];
      if (pts.length === 0) {
        return null;
      }
      const xs = pts.map((p) => n(p[0]));
      const ys = pts.map((p) => n(p[1]));
      return {
        min: [Math.min(...xs), Math.min(...ys), 0],
        max: [Math.max(...xs), Math.max(...ys), n(o.depth)],
      };
    }
    case "lathe": {
      const pts = o.profile ?? [];
      if (pts.length === 0) {
        return null;
      }
      const r = Math.max(...pts.map((p) => n(p[0])));
      const ys = pts.map((p) => n(p[1]));
      return { min: [-r, Math.min(...ys), -r], max: [r, Math.max(...ys), r] };
    }
    default:
      return null;
  }
}

function transformBox(m: Mat, b: Box): Box {
  const out: Box = {
    min: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
    max: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
  };
  for (const x of [b.min[0], b.max[0]]) {
    for (const y of [b.min[1], b.max[1]]) {
      for (const z of [b.min[2], b.max[2]]) {
        const p = apply(m, [x, y, z]);
        for (let i = 0; i < 3; i++) {
          out.min[i] = Math.min(
            out.min[i] ?? Number.POSITIVE_INFINITY,
            p[i] ?? Number.POSITIVE_INFINITY,
          );
          out.max[i] = Math.max(
            out.max[i] ?? Number.NEGATIVE_INFINITY,
            p[i] ?? Number.NEGATIVE_INFINITY,
          );
        }
      }
    }
  }
  return out;
}

export function unionBox(a: Box | null, b: Box | null): Box | null {
  if (a === null) {
    return b;
  }
  if (b === null) {
    return a;
  }
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  };
}

/**
 * The ids visible in the base scene (`variant` undefined) or under a variant:
 * hidden objects (and everything under a hidden group) are out, a variant's
 * `hide` removes, its `show` adds.
 */
export function visibleIds(spec: SceneSpec, variant?: SceneVariant): Set<string> {
  const ids = new Set<string>();
  const walk = (list: readonly SceneObject[], parentVisible: boolean): void => {
    for (const o of list) {
      const vis = parentVisible && o.hidden !== true;
      if (o.id !== undefined && vis) {
        ids.add(o.id);
      }
      if (o.children) {
        walk(o.children, vis);
      }
    }
  };
  walk(spec.objects, true);
  for (const id of variant?.hide ?? []) {
    ids.delete(id);
  }
  for (const id of variant?.show ?? []) {
    ids.add(id);
  }
  return ids;
}

/**
 * World boxes of every object (groups included, composed over their children).
 * `visible` (from `visibleIds`) decides visibility of objects that have an id;
 * without it the objects' own `hidden` flag does. Hidden objects are excluded
 * unless `includeHidden`.
 */
export function objectBounds(
  spec: SceneSpec,
  visible?: ReadonlySet<string>,
  includeHidden = false,
): ObjectBox[] {
  const out: ObjectBox[] = [];
  const walk = (list: readonly SceneObject[], parent: Mat, parentVisible: boolean): Box | null => {
    let acc: Box | null = null;
    for (const o of list) {
      const own = o.id !== undefined && visible ? visible.has(o.id) : o.hidden !== true;
      const vis = parentVisible && own;
      const m = mul(parent, local(o.at, o.rotate));
      let box: Box | null;
      if (o.type === "group") {
        box = walk(o.children ?? [], m, vis || includeHidden);
        // a group's own children were already pushed; push the group's union too
        if (box !== null && (vis || includeHidden)) {
          out.push({ id: o.id, wall: o.wall === true, hidden: !vis, type: o.type, box });
        }
      } else {
        const lb = localBox(o);
        box = lb === null ? null : transformBox(m, lb);
        if (box !== null && (vis || includeHidden)) {
          out.push({ id: o.id, wall: o.wall === true, hidden: !vis, type: o.type, box });
        }
      }
      if (box !== null && (vis || includeHidden)) {
        acc = unionBox(acc, box);
      }
    }
    return acc;
  };
  walk(spec.objects, IDENTITY, true);
  return out;
}

/** The union of the visible leaf boxes; null when nothing is visible. */
export function sceneBounds(spec: SceneSpec, visible?: ReadonlySet<string>): Box | null {
  let acc: Box | null = null;
  for (const b of objectBounds(spec, visible)) {
    if (b.type !== "group") {
      acc = unionBox(acc, b.box);
    }
  }
  return acc;
}

const DEFAULT_DIRECTION: Vec3 = [1, 0.7, 1];

export interface FitOptions {
  aspect: number;
  fovDeg?: number;
}

/**
 * Frame the visible scene: keeps the model's view DIRECTION (`position -
 * target`), aims at the bounding-sphere centre and backs off until the sphere
 * fits the narrower field of view (+10%). Never throws: an empty scene gets
 * the default direction at a minimum distance.
 */
export function fitCamera(
  spec: SceneSpec,
  camera: SceneCamera | undefined,
  visible: ReadonlySet<string> | undefined,
  opts: FitOptions,
): { position: Vec3; target: Vec3 } {
  const b = sceneBounds(spec, visible);
  const target: [number, number, number] = b
    ? [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]
    : [0, 0, 0];
  const radius = b
    ? Math.max(0.25, Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2)
    : 1;
  let dir: Vec3 = camera
    ? [
        camera.position[0] - camera.target[0],
        camera.position[1] - camera.target[1],
        camera.position[2] - camera.target[2],
      ]
    : DEFAULT_DIRECTION;
  let len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!(len > 1e-9)) {
    dir = DEFAULT_DIRECTION;
    len = Math.hypot(dir[0], dir[1], dir[2]);
  }
  const vfov = ((opts.fovDeg ?? SCENE3D_FOV_DEG) * Math.PI) / 180;
  const aspect = opts.aspect > 0 && Number.isFinite(opts.aspect) ? opts.aspect : 1;
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
  const distance = (radius / Math.sin(Math.min(vfov, hfov) / 2)) * 1.1;
  return {
    position: [
      target[0] + (dir[0] / len) * distance,
      target[1] + (dir[1] / len) * distance,
      target[2] + (dir[2] / len) * distance,
    ],
    target,
  };
}

/**
 * Ids of the `wall` objects standing between the camera and the scene centre
 * (the renderer hides or fades them so a room's interior stays visible): a wall
 * is cut when, along its thin horizontal axis, it lies on the camera's side of
 * the centre and nearer than the camera.
 */
export function cutawayWalls(
  spec: SceneSpec,
  cameraPosition: Vec3,
  visible?: ReadonlySet<string>,
): string[] {
  const all = objectBounds(spec, visible).filter((o) => o.type !== "group");
  const centre = sceneBounds(spec, visible);
  if (centre === null) {
    return [];
  }
  const c = [
    (centre.min[0] + centre.max[0]) / 2,
    (centre.min[1] + centre.max[1]) / 2,
    (centre.min[2] + centre.max[2]) / 2,
  ];
  const ids: string[] = [];
  for (const o of all) {
    if (!o.wall || o.id === undefined) {
      continue;
    }
    const ex = o.box.max[0] - o.box.min[0];
    const ez = o.box.max[2] - o.box.min[2];
    const axis = ex <= ez ? 0 : 2;
    const wallAt = (o.box.min[axis] + o.box.max[axis]) / 2;
    const toWall = wallAt - (c[axis] ?? 0);
    const toCam = (cameraPosition[axis] ?? 0) - (c[axis] ?? 0);
    if (toWall * toCam > 0 && Math.abs(toWall) < Math.abs(toCam)) {
      ids.push(o.id);
    }
  }
  return ids;
}

/** Distance from a point to a box (0 inside). */
export function distanceToBox(p: Vec3, b: Box): number {
  let s = 0;
  for (let i = 0; i < 3; i++) {
    const v = p[i] ?? 0;
    const d = Math.max((b.min[i] ?? 0) - v, 0, v - (b.max[i] ?? 0));
    s += d * d;
  }
  return Math.sqrt(s);
}
