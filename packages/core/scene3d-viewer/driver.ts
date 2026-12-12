/**
 * The scene3d viewer page's driver (docs/feat/scene3d-phone-viewer.md, S2a):
 * a dumb three.js renderer of `sceneView` + `primitiveParams`. Bundled by
 * `scripts/gen-scene3d-renderer.ts` into ONE page shared by the phone (app mode:
 * `window.__tentacleScene3d(request)`) and the TUI's browser (standalone mode: a
 * `<script type="application/json" id="tentacle-scene3d">` block).
 *
 * Every scene is a JSON string, parsed and re-validated here before drawing.
 * Text is canvas `fillText` into sprites (never DOM from the model); the
 * standalone toolbar uses `textContent` only. Rendering is on demand — no idle
 * animation loop; a requestAnimationFrame loop runs ONLY while a physics world
 * is `running` (docs/feat/scene3d-physics.md OD6).
 */
import {
  AmbientLight,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  Float32BufferAttribute,
  Group,
  HemisphereLight,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  PerspectiveCamera,
  PointLight,
  SRGBColorSpace,
  Scene,
  Sprite,
  SpriteMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { frameInbound, frameOutbound } from "../src/scene3d/frame-bridge.ts";
import { sceneBounds } from "../src/scene3d/geometry.ts";
import {
  type LabelBox,
  type LabelMode,
  SCENE3D_MARKS_DEFAULT,
  type Scene3dMarks,
  declutterLabels,
  dotAt,
  hoverAt,
  markControls,
  marksKey,
  parseMarks,
  sceneMarkCounts,
  toggleMarks,
} from "../src/scene3d/labels.ts";
import { MOTION_SPEED_WORDS, motionControls, motionNextSpeed } from "../src/scene3d/motion-view.ts";
import {
  SCENE3D_GLOBAL,
  SCENE3D_MOTION_SPEEDS,
  SCENE3D_PHYSICS_ACTIONS,
  SCENE3D_POSTER_MAX,
  SCENE3D_POSTER_MIN,
  SCENE3D_STANDALONE_ID,
  type Scene3dFailCode,
  type Scene3dMotionSpeed,
  type Scene3dPhysicsAction,
  type Scene3dPhysicsState,
  type Scene3dReply,
  type Scene3dStandaloneWords,
} from "../src/scene3d/page.ts";
import { physicsWorldDesc } from "../src/scene3d/physics-colliders.ts";
import {
  SCENE3D_FOV_DEG,
  type SceneMotionDropped,
  type SceneObject,
  type ScenePhysicsDropped,
  type SceneSpec,
  type Vec3,
} from "../src/scene3d/spec.ts";
import { validateScene } from "../src/scene3d/validate.ts";
import {
  type SceneView,
  cutawayAt,
  objectShown,
  primitiveParams,
  sceneChips,
  sceneView,
  variantIndex,
} from "../src/scene3d/view.ts";
import { geometryFor } from "./geometry-three.ts";
import { MotionRun, motionRestPoses } from "./motion.ts";
import { PhysicsRun, type Rapier, applyPose, loadRapier } from "./physics.ts";

/** The phone's bridge, else the framing parent (the web app), else nothing (the TUI tab). */
function post(msg: Scene3dReply): void {
  frameOutbound(window)?.(JSON.stringify(msg));
}

class Fail extends Error {
  constructor(readonly code: Scene3dFailCode) {
    super(code);
  }
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const bg = (x: unknown): string => (typeof x === "string" && HEX.test(x) ? x : "#ffffff");
const okId = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 64;
const variantArg = (x: unknown): number | null =>
  typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : null;

function parseSceneFull(raw: unknown): {
  spec: SceneSpec;
  dropped?: ScenePhysicsDropped;
  motionDropped?: SceneMotionDropped;
} {
  if (typeof raw !== "string" || raw.length > 65536 * 2) throw new Fail("invalid");
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Fail("invalid");
  }
  const r = validateScene(data, { mode: "client" });
  if (!r.ok) throw new Fail("invalid");
  return { spec: r.spec, dropped: r.physicsDropped, motionDropped: r.motionDropped };
}

const parseScene = (raw: unknown): SceneSpec => parseSceneFull(raw).spec;

let renderer: WebGLRenderer | null = null;
let lost = false;
function getRenderer(): WebGLRenderer {
  if (lost) throw new Fail("webgl");
  if (renderer !== null) return renderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: false });
  } catch {
    throw new Fail("webgl");
  }
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.domElement.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    pausePhysics();
    lost = true;
    if (shown !== null) post({ t: "failed", id: shown.id, code: "webgl" });
  });
  return renderer;
}

// ── presentation: lights, materials, text ─────────────────────────────────────

const PRESETS = {
  day: { sky: "#ffffff", ground: "#8c8577", hemi: 1.4, sun: "#ffffff", key: 2.2, dir: [5, 10, 7] },
  evening: {
    sky: "#ffd6b0",
    ground: "#3d2f45",
    hemi: 0.8,
    sun: "#ff9a52",
    key: 1.8,
    dir: [-8, 3, 4],
  },
  night: {
    sky: "#5a6a9a",
    ground: "#14141e",
    hemi: 0.45,
    sun: "#b8c8ff",
    key: 0.6,
    dir: [3, 8, -4],
  },
  studio: {
    sky: "#ffffff",
    ground: "#bdbdbd",
    hemi: 1.1,
    sun: "#ffffff",
    key: 1.6,
    dir: [-4, 9, 6],
  },
} as const;

function addLights(scene: Scene, view: SceneView, centre: Vector3, radius: number): void {
  const p = PRESETS[view.preset];
  scene.add(new HemisphereLight(p.sky, p.ground, p.hemi));
  const sun = new DirectionalLight(p.sun, p.key);
  sun.position.set(
    centre.x + p.dir[0] * radius,
    centre.y + p.dir[1] * radius,
    centre.z + p.dir[2] * radius,
  );
  sun.target.position.copy(centre);
  scene.add(sun, sun.target);
  if (view.preset === "studio") {
    const fill = new DirectionalLight("#ffffff", 0.7);
    fill.position.set(centre.x + 6 * radius, centre.y + 3 * radius, centre.z - 5 * radius);
    scene.add(fill);
    scene.add(new AmbientLight("#ffffff", 0.3));
  }
  for (const x of view.extraLights) {
    const color = typeof x.color === "string" && HEX.test(x.color) ? x.color : "#ffffff";
    const intensity =
      typeof x.intensity === "number" && Number.isFinite(x.intensity) ? x.intensity : 1;
    if (x.type === "point") {
      const l = new PointLight(color, intensity, 0, 0);
      l.position.set(...x.at);
      scene.add(l);
    } else {
      const l = new DirectionalLight(color, intensity);
      l.position.set(...x.at);
      l.target.position.copy(centre);
      scene.add(l, l.target);
    }
  }
}

const DEFAULT_COLOR = "#b9b6b0";

function materialFor(spec: SceneSpec, name: string | undefined): MeshStandardMaterial {
  const m = name !== undefined ? spec.materials?.[name] : undefined;
  const opacity = m?.opacity ?? 1;
  return new MeshStandardMaterial({
    color: new Color(m?.color ?? DEFAULT_COLOR),
    roughness: m?.roughness ?? 0.8,
    metalness: m?.metalness ?? 0,
    transparent: opacity < 1,
    opacity,
  });
}

function isLight(hex: string): boolean {
  const c = new Color(hex);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b > 0.5;
}

/** A text sprite: canvas fillText → texture. Never DOM text. */
function textSprite(text: string, height: number, dark: boolean): Sprite {
  const px = 48;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const font = `600 ${px}px -apple-system, system-ui, sans-serif`;
  let width = 64;
  if (ctx !== null) {
    ctx.font = font;
    width = Math.ceil(ctx.measureText(text).width) + px;
  }
  canvas.width = width;
  canvas.height = Math.round(px * 1.6);
  if (ctx !== null) {
    ctx.font = font;
    ctx.fillStyle = dark ? "rgba(20,20,20,0.72)" : "rgba(255,255,255,0.86)";
    const r = canvas.height / 2;
    ctx.beginPath();
    ctx.roundRect(0, 0, canvas.width, canvas.height, r);
    ctx.fill();
    ctx.fillStyle = dark ? "#f2f2f2" : "#1a1a1a";
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillText(text, canvas.width / 2, canvas.height / 2);
  }
  return canvasSprite(canvas, height);
}

/** A canvas → a camera-facing sprite drawn over the model (`depthTest: false`). */
function canvasSprite(canvas: HTMLCanvasElement, height: number): Sprite {
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  const sprite = new Sprite(new SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set((height * canvas.width) / canvas.height, height, 1);
  sprite.renderOrder = 10;
  return sprite;
}

/**
 * A label's anchor marks (docs/feat/scene3d-labels.md): a small filled dot under
 * a full pill, or a hollow ring for a collapsed label — told apart by SHAPE, not
 * colour. Drawn strokes only (no text).
 */
function dotSprite(height: number, dark: boolean, hollow: boolean): Sprite {
  const n = 64;
  const canvas = document.createElement("canvas");
  canvas.width = n;
  canvas.height = n;
  const ctx = canvas.getContext("2d");
  if (ctx !== null) {
    const ink = dark ? "#f2f2f2" : "#1a1a1a";
    const halo = dark ? "rgba(20,20,20,0.72)" : "rgba(255,255,255,0.86)";
    ctx.beginPath();
    if (hollow) {
      ctx.arc(n / 2, n / 2, n / 2 - 12, 0, Math.PI * 2);
      ctx.lineWidth = 18;
      ctx.strokeStyle = halo;
      ctx.stroke();
      ctx.lineWidth = 7;
      ctx.strokeStyle = ink;
      ctx.stroke();
    } else {
      ctx.arc(n / 2, n / 2, n / 2 - 8, 0, Math.PI * 2);
      ctx.fillStyle = halo;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(n / 2, n / 2, n / 2 - 18, 0, Math.PI * 2);
      ctx.fillStyle = ink;
      ctx.fill();
    }
  }
  const s = canvasSprite(canvas, height);
  s.renderOrder = 11;
  return s;
}

/** The pill's bottom sits this many pill heights above its anchor. */
const PILL_LIFT = 0.35;

// ── the scene graph ───────────────────────────────────────────────────────────

interface Built {
  scene: Scene;
  /** Wall nodes by id, with whether they are shown before any cut. */
  walls: Map<string, { node: Object3D; shown: boolean }>;
  radius: number;
  /** Top-level nodes by `spec.objects` index (the meshes physics moves). */
  tops: (Object3D | undefined)[];
  /** Every measure (lines + their text): shown only with `marks.measures`. */
  dims: Group;
  /** The view's labels: the pill (above the anchor), its anchor dot, its collapsed ring. */
  labels: BuiltLabel[];
}

interface BuiltLabel {
  pill: Sprite;
  anchor: Sprite;
  ring: Sprite;
  at: Vector3;
  /** World height of the pill (its gap to the anchor included) and its width / height. */
  height: number;
  aspect: number;
}

const emptyBuilt = (): Built => ({
  scene: new Scene(),
  walls: new Map(),
  radius: 1,
  tops: [],
  dims: new Group(),
  labels: [],
});

const DEG = Math.PI / 180;

function buildScene(spec: SceneSpec, view: SceneView, background: string): Built {
  const scene = new Scene();
  scene.background = new Color(background);
  const b = sceneBounds(spec, view.visible);
  const centre = b
    ? new Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2)
    : new Vector3();
  const radius = b
    ? Math.max(0.25, Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2)
    : 1;
  addLights(scene, view, centre, radius);
  const walls: Built["walls"] = new Map();
  const cut = new Set(view.cutaway);
  const tops: Built["tops"] = [];
  const add = (list: readonly SceneObject[], parent: Object3D, top = false): void => {
    for (const [i, o] of list.entries()) {
      let node: Object3D;
      if (o.type === "group") {
        node = new Group();
        add(o.children ?? [], node);
      } else {
        const params = primitiveParams(o);
        if (params === null) continue;
        const mat = o.id !== undefined ? (view.materialOverrides[o.id] ?? o.material) : o.material;
        node = new Mesh(geometryFor(params), materialFor(spec, mat));
      }
      const [x, y, z] = o.at ?? [0, 0, 0];
      const [rx, ry, rz] = o.rotate ?? [0, 0, 0];
      node.position.set(x, y, z);
      node.rotation.set(rx * DEG, ry * DEG, rz * DEG, "XYZ");
      const shown = objectShown(o, view.visible);
      node.visible = shown && !(o.id !== undefined && cut.has(o.id));
      if (o.wall === true && o.id !== undefined) walls.set(o.id, { node, shown });
      if (top) tops[i] = node;
      parent.add(node);
    }
  };
  const root = new Group();
  add(spec.objects, root, true);
  scene.add(root);
  const dark = !isLight(background);
  const textH = radius * 0.07;
  const lineMat = new LineBasicMaterial({ color: dark ? "#d0d0d0" : "#404040", depthTest: false });
  const dims = new Group();
  dims.visible = false; // `applyMarks` decides, before every render
  for (const d of view.dimensions) {
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute([...d.from, ...d.to], 3));
    const line = new Line(g, lineMat);
    line.renderOrder = 9;
    dims.add(line);
    const s = textSprite(d.label, textH, dark);
    s.position.set(
      (d.from[0] + d.to[0]) / 2,
      (d.from[1] + d.to[1]) / 2 + textH * 0.6,
      (d.from[2] + d.to[2]) / 2,
    );
    dims.add(s);
  }
  scene.add(dims);
  const labels: BuiltLabel[] = [];
  for (const l of view.labels) {
    const at = new Vector3(...l.at);
    const pill = textSprite(l.text, textH, dark);
    pill.center.set(0.5, -PILL_LIFT); // the pill sits above its anchor, facing the camera
    const anchor = dotSprite(textH * 0.32, dark, false);
    const ring = dotSprite(textH * 0.6, dark, true);
    for (const s of [pill, anchor, ring]) {
      s.position.copy(at);
      s.visible = false;
      scene.add(s);
    }
    labels.push({
      pill,
      anchor,
      ring,
      at,
      height: textH * (1 + PILL_LIFT),
      aspect: pill.scale.x / (textH * (1 + PILL_LIFT)),
    });
  }
  return { scene, walls, radius, tops, dims, labels };
}

// ── marks: measures on/off, labels on/off + declutter (docs/feat/scene3d-labels.md) ──

const LABEL_PAD = 4;
const _v = new Vector3();
const _size = new Vector2();

/** Each label on screen, CSS px (the page's drawing-buffer size, pixel ratio aside). */
function labelBoxes(b: Built, camera: PerspectiveCamera, r: WebGLRenderer): LabelBox[] {
  r.getSize(_size);
  const halfTan = Math.tan((camera.fov * DEG) / 2) / camera.zoom;
  camera.updateMatrixWorld();
  return b.labels.map((l) => {
    const ahead = -_v.copy(l.at).applyMatrix4(camera.matrixWorldInverse).z;
    _v.copy(l.at).project(camera);
    const onScreen = ahead > camera.near && Math.abs(_v.x) <= 1 && Math.abs(_v.y) <= 1;
    const h = (l.height * _size.y) / (2 * Math.max(ahead, 1e-6) * halfTan);
    return {
      x: ((_v.x + 1) / 2) * _size.x,
      y: ((1 - _v.y) / 2) * _size.y,
      w: h * l.aspect,
      h,
      depth: ahead,
      onScreen,
    };
  });
}

/** Measures per `marks`; labels hidden, or decluttered for this camera. Returns the layout. */
function applyMarks(
  b: Built,
  marks: Scene3dMarks,
  focus: number | null,
  camera: PerspectiveCamera,
  r: WebGLRenderer,
): Layout {
  b.dims.visible = marks.measures;
  const items = marks.labels ? labelBoxes(b, camera, r) : [];
  const modes = marks.labels ? declutterLabels(items, { focus, pad: LABEL_PAD }) : [];
  for (const [i, l] of b.labels.entries()) {
    const m = modes[i] ?? "off";
    l.pill.visible = m === "full";
    l.anchor.visible = m === "full";
    l.ring.visible = m === "dot";
  }
  return { items, modes };
}

interface Layout {
  items: LabelBox[];
  modes: LabelMode[];
}

function dispose(scene: Scene): void {
  scene.traverse((o) => {
    const m = o as Partial<Mesh>;
    m.geometry?.dispose();
    const mats =
      m.material === undefined ? [] : Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      (mat as { map?: { dispose(): void } | null }).map?.dispose();
      mat.dispose();
    }
  });
}

function placeCamera(camera: PerspectiveCamera, view: SceneView): number {
  const [px, py, pz] = view.camera.position;
  const [tx, ty, tz] = view.camera.target;
  const dist = Math.hypot(px - tx, py - ty, pz - tz);
  const vertical = Math.abs(py - ty) / (dist || 1) > 0.999;
  camera.up.set(0, vertical ? 0 : 1, vertical ? -1 : 0);
  camera.position.set(px, py, pz);
  camera.near = Math.max(0.01, dist / 100);
  camera.far = dist * 20;
  camera.lookAt(tx, ty, tz);
  camera.updateProjectionMatrix();
  return dist;
}

// ── app mode: posters ─────────────────────────────────────────────────────────

function poster(req: Record<string, unknown>): void {
  const id = req.id;
  if (!okId(id)) return;
  try {
    const spec = parseScene(req.scene);
    const w = Math.round(Number(req.width));
    const h = Math.round(Number(req.height));
    const inRange = (n: number): boolean => n >= SCENE3D_POSTER_MIN && n <= SCENE3D_POSTER_MAX;
    if (!(inRange(w) && inRange(h))) throw new Fail("invalid");
    const r = getRenderer();
    if (shown !== null) throw new Fail("render"); // one WebGL context per page: posters are the hidden page's job
    r.setPixelRatio(1);
    r.setSize(w, h, false);
    const view = sceneView(spec, variantArg(req.variant), { aspect: w / h });
    const built = buildScene(spec, view, bg(req.background));
    // A motion scene's poster is its t = 0 pose: pistons and rods on the crank.
    for (const p of motionRestPoses(spec)) {
      const node = built.tops[p.index];
      if (node !== undefined) applyPose(node, p);
    }
    const camera = new PerspectiveCamera(SCENE3D_FOV_DEG, w / h);
    placeCamera(camera, view);
    applyMarks(built, SCENE3D_MARKS_DEFAULT, null, camera, r); // a poster is always the default look (D2)
    r.render(built.scene, camera);
    const png = r.domElement.toDataURL("image/png");
    dispose(built.scene);
    post({ t: "poster", id, png });
  } catch (e) {
    post({ t: "failed", id, code: e instanceof Fail ? e.code : "render" });
  }
}

// ── interactive mode (app `show`, standalone) ─────────────────────────────────

interface Shown {
  id: string;
  spec: SceneSpec;
  variant: number | null;
  background: string;
  camera: PerspectiveCamera;
  controls: OrbitControls;
  view: SceneView;
  built: Built;
  render(): void;
  /** The physics run (null: a static scene, Rapier still loading, or unavailable). */
  run: PhysicsRun | MotionRun | null;
  /** The last state posted (null: a static scene). */
  physics: Scene3dPhysicsState | null;
  /** Which marks are drawn (kept across variant / reset / resize). */
  marks: Scene3dMarks;
  /** The label a tap on its dot brought forward; `hover`: the mouse's (wins). Cleared on a rebuild. */
  focus: number | null;
  hover: number | null;
  /** The last render's label layout (the tap / hover hit-test). */
  layout: Layout;
}
let shown: Shown | null = null;

// ── physics (docs/feat/scene3d-physics.md OD6/OD7) ────────────────────────────

let rapier: Rapier | null = null;
/** A motion scene's selected speed (kept across a variant switch's new run). */
let motionSpeed: Scene3dMotionSpeed = "normal";

/** `{op:"speed"}`: a motion run's time scale; no reply (the host has the spec). */
function setSpeed(speed: unknown): void {
  if (!(SCENE3D_MOTION_SPEEDS as readonly unknown[]).includes(speed)) return;
  motionSpeed = speed as Scene3dMotionSpeed;
  const s = shown;
  if (s?.run instanceof MotionRun) s.run.speed = motionSpeed;
  toolbarRefresh?.();
}
let frame: number | null = null;
let lastT: number | null = null;

/** Post `physics` ONLY on a change (never per frame); refresh the toolbar. */
function setPhysics(s: Shown, state: Scene3dPhysicsState): void {
  if (s.physics === state) return;
  s.physics = state;
  post({ t: "physics", id: s.id, state });
  toolbarRefresh?.();
}

/** Meshes ← the world (after a step, a restart, or a rebuild by ↺/resize). */
function syncMeshes(s: Shown): void {
  if (s.run === null) return;
  for (const p of s.run.poses()) {
    const node = s.built.tops[p.index];
    if (node !== undefined) applyPose(node, p);
  }
}

/** A fresh world for the current view (show, variant switch): idle at t = 0. */
function newRun(s: Shown): void {
  s.run?.free();
  s.run = null;
  if (s.spec.motion !== undefined) {
    // Kinematic (docs/eval/scene3d-motion.md): no Rapier, never `unavailable`.
    s.run = new MotionRun(s.spec, s.view.visible, motionSpeed);
    syncMeshes(s);
    setPhysics(s, "idle");
    return;
  }
  if (rapier === null) return;
  const desc = physicsWorldDesc(s.spec, s.view.visible);
  if (desc === null) return;
  s.run = new PhysicsRun(rapier, desc);
  setPhysics(s, "idle");
}

function startPhysics(s: Shown): void {
  loadRapier().then(
    (R) => {
      if (shown !== s) return;
      rapier = R;
      try {
        newRun(s);
      } catch {
        setPhysics(s, "unavailable");
      }
    },
    () => {
      if (shown === s) setPhysics(s, "unavailable");
    },
  );
}

function loop(t: number): void {
  frame = null;
  const s = shown;
  if (s === null || s.run === null || s.run.state !== "running" || lost) {
    lastT = null;
    return;
  }
  const dt = lastT === null ? 0 : (t - lastT) / 1000;
  lastT = t;
  s.run.advance(dt);
  syncMeshes(s);
  s.render();
  if (s.run.state !== "running") {
    lastT = null;
    setPhysics(s, s.run.state); // auto-pause after 30 s
    return;
  }
  frame = requestAnimationFrame(loop);
}

function physicsAction(action: unknown): void {
  const s = shown;
  if (
    s === null ||
    s.run === null ||
    !(SCENE3D_PHYSICS_ACTIONS as readonly unknown[]).includes(action)
  )
    return;
  s.run.act(action as Scene3dPhysicsAction);
  if (action === "restart") {
    syncMeshes(s);
    s.render();
  }
  if (s.run.state === "running" && frame === null) {
    lastT = null;
    frame = requestAnimationFrame(loop);
  }
  setPhysics(s, s.run.state);
}

/** Pause a running world (page hidden, context lost): never runs unseen. */
function pausePhysics(): void {
  const s = shown;
  if (s?.run?.state === "running") physicsAction("pause");
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") pausePhysics();
});

function applyView(s: Shown): void {
  const r = getRenderer();
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  if (s.built.scene.children.length > 0) dispose(s.built.scene);
  s.view = sceneView(s.spec, s.variant, { aspect });
  s.built = buildScene(s.spec, s.view, s.background);
  s.focus = null; // label indices are per view: a focus never survives a rebuild
  s.hover = null;
  s.camera.aspect = aspect;
  const dist = placeCamera(s.camera, s.view);
  s.controls.target.set(...s.view.camera.target);
  s.controls.minDistance = dist * 0.3;
  s.controls.maxDistance = dist * 4;
  s.controls.update();
  r.setSize(window.innerWidth, window.innerHeight, false);
}

function recut(s: Shown): void {
  const p = s.camera.position;
  const cut = new Set(cutawayAt(s.spec, s.view, [p.x, p.y, p.z] as Vec3));
  for (const [id, w] of s.built.walls) w.node.visible = w.shown && !cut.has(id);
}

/** A tap moves less than this (CSS px) and lasts less than this (ms); a drag rotates. */
const TAP_SLOP = 6;
const TAP_MS = 500;
/** How near a dot a tap (finger) / the mouse must be, CSS px. */
const TAP_RADIUS = 22;
const HOVER_RADIUS = 12;

/**
 * A tap on a collapsed label's dot brings it forward (a tap elsewhere clears it);
 * the mouse hovering a dot does the same while it stays there. Page-local: no
 * reply, never a camera move (OrbitControls still sees every event).
 */
function watchLabelPointer(s: Shown, canvas: HTMLCanvasElement): void {
  const at = (e: PointerEvent): { x: number; y: number } => {
    const b = canvas.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  let down: { x: number; y: number; t: number } | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    down = { ...at(e), t: performance.now() };
  });
  canvas.addEventListener("pointerup", (e) => {
    const d = down;
    down = null;
    if (shown !== s || d === null || !s.marks.labels) return;
    const p = at(e);
    if (Math.hypot(p.x - d.x, p.y - d.y) >= TAP_SLOP || performance.now() - d.t >= TAP_MS) return;
    const hit = dotAt(s.layout.items, s.layout.modes, p.x, p.y, TAP_RADIUS);
    if (hit === s.focus) return;
    s.focus = hit;
    s.render();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (shown !== s || e.pointerType !== "mouse" || e.buttons !== 0 || !s.marks.labels) return;
    const p = at(e);
    const hover = hoverAt(s.layout.items, s.layout.modes, s.hover, p.x, p.y, {
      radius: HOVER_RADIUS,
      pad: LABEL_PAD,
    });
    if (hover === s.hover) return;
    s.hover = hover;
    s.render();
  });
  canvas.addEventListener("pointerleave", () => {
    if (shown !== s || s.hover === null) return;
    s.hover = null;
    s.render();
  });
}

/** Labels / measures on or off: no rebuild, the focus kept (`marks` op, the page's keys). */
function setMarks(marks: Scene3dMarks): void {
  const s = shown;
  if (s === null) return;
  s.marks = marks;
  s.render();
  toolbarRefresh?.();
}

function show(
  id: string,
  spec: SceneSpec,
  variant: number | null,
  background: string,
  marks: Scene3dMarks,
): void {
  const r = getRenderer();
  r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 3));
  const canvas = r.domElement;
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  if (canvas.parentElement === null) document.body.appendChild(canvas);
  const camera = new PerspectiveCamera(SCENE3D_FOV_DEG, 1);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  const s: Shown = {
    id,
    spec,
    variant: variantIndex(spec, variant),
    background,
    camera,
    controls,
    view: sceneView(spec, null, { aspect: 1 }),
    built: emptyBuilt(),
    run: null,
    physics: null,
    marks,
    focus: null,
    hover: null,
    layout: { items: [], modes: [] },
    render: () => {
      if (lost) return;
      recut(s);
      s.layout = applyMarks(s.built, s.marks, s.hover ?? s.focus, camera, r);
      r.render(s.built.scene, camera);
    },
  };
  shown = s;
  watchLabelPointer(s, canvas);
  // `moved` once per gesture that actually moved the camera (never per frame,
  // never for a bare tap): the host shows ↺ after a rotation.
  let gesture = false;
  controls.addEventListener("start", () => {
    gesture = true;
  });
  controls.addEventListener("end", () => {
    gesture = false;
  });
  controls.addEventListener("change", () => {
    s.render();
    if (gesture) {
      gesture = false;
      post({ t: "moved", id });
    }
  });
  window.addEventListener("resize", () => {
    applyView(s);
    syncMeshes(s); // a rebuild draws t = 0: put the meshes back where the world is
    s.render();
  });
  applyView(s);
  s.render();
}

function showRequest(req: Record<string, unknown>): void {
  const id = req.id;
  if (!okId(id) || shown !== null) return;
  try {
    const spec = parseScene(req.scene);
    show(id, spec, variantArg(req.variant), bg(req.background), parseMarks(req.marks));
    post({ t: "ready", id });
  } catch (e) {
    post({ t: "failed", id, code: e instanceof Fail ? e.code : "render" });
    return;
  }
  const s = shown as Shown | null; // set by show() (TS narrowed it to null above)
  if (s !== null && s.spec.physics !== undefined)
    startPhysics(s); // lazy: only a SHOWN physics scene
  else if (s !== null && s.spec.motion !== undefined) startMotion(s);
}

/** A shown motion scene: idle at its t = 0 pose (never auto-started). */
function startMotion(s: Shown): void {
  newRun(s);
  s.render();
}

function setVariant(variant: number | null): void {
  const s = shown;
  if (s === null) return;
  s.variant = variantIndex(s.spec, variant);
  applyView(s); // a cut, never animated (OD6)
  if (s.run !== null) newRun(s); // a new visible set: restart to idle at t = 0
  s.render();
  toolbarRefresh?.();
}

/** ↺: the camera only; a running world keeps running (meshes re-synced after the rebuild). */
function reset(): void {
  const s = shown;
  if (s === null) return;
  applyView(s);
  syncMeshes(s);
  s.render();
}

function dispatch(req: unknown): void {
  if (typeof req !== "object" || req === null) return;
  const r = req as Record<string, unknown>;
  if (r.op === "poster") poster(r);
  else if (r.op === "show") showRequest(r);
  else if (r.op === "variant") setVariant(variantArg(r.variant));
  else if (r.op === "reset") reset();
  else if (r.op === "marks") setMarks(parseMarks(r.marks));
  else if (r.op === "physics") physicsAction(r.action);
  else if (r.op === "speed") setSpeed(r.speed);
}

(window as unknown as Record<string, unknown>)[SCENE3D_GLOBAL] = dispatch;

// The web app's sandboxed frame (OD3): requests arrive as messages from the parent only.
window.addEventListener("message", (e) => {
  const req = frameInbound(e, window);
  if (req !== null) dispatch(req);
});

// ── standalone mode (the TUI's browser) ───────────────────────────────────────

let toolbarRefresh: (() => void) | null = null;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  css: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.style.cssText = css;
  if (text !== undefined) e.textContent = text;
  return e;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** A 16 px stroke glyph drawn in the page (no DOM from the model): the tag (struck = labels off), the ruler. */
function glyph(kind: "tag" | "tag.slash" | "ruler"): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "vertical-align:-3px;margin-right:6px";
  const path = (d: string): void => {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", "1.5");
    p.setAttribute("stroke-linejoin", "round");
    p.setAttribute("stroke-linecap", "round");
    svg.appendChild(p);
  };
  if (kind === "ruler") {
    path("M1.5 10.5 10.5 1.5l4 4-9 9z");
    path("M4.5 7.5l1.5 1.5M6.5 5.5l1 1M8.5 3.5l1.5 1.5");
  } else {
    path("M2 2.5h5.5l6.5 6.5-5 5L2.5 7.5z");
    path("M5.2 5.2h.01");
    if (kind === "tag.slash") path("M1.5 14.5 14.5 1.5");
  }
  return svg;
}

/** A key cap after a control's word: the browser page's keys (D5). */
const keyCap = (k: string): HTMLElement =>
  el(
    "kbd",
    "font:11px ui-monospace,monospace;border:1px solid currentColor;border-radius:4px;padding:0 4px;margin-left:6px;opacity:0.6",
    k,
  );

function standalone(): void {
  const node = document.getElementById(SCENE3D_STANDALONE_ID);
  if (node === null) return;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(node.textContent ?? "") as Record<string, unknown>;
  } catch {
    return;
  }
  const locale = data.locale === "it" ? "it" : "en";
  const words = (data.words ?? {}) as Record<string, unknown>;
  const word = (k: keyof Scene3dStandaloneWords, fallback: string): string =>
    typeof words[k] === "string" ? (words[k] as string) : fallback;
  const resetWord = word("reset", "Reset view");
  const actionWord: Record<Scene3dPhysicsAction, string> = {
    start: word("start", "Start"),
    pause: word("pause", "Pause"),
    restart: word("restart", "Restart"),
  };
  const noticeWord = { unavailable: word("unavailable", "—"), newer: word("newer", "—") };
  const marksWord = {
    on: word("labelsOn", "Labels on"),
    off: word("labelsOff", "Labels off"),
    measures: word("measures", "Measures"),
    keys: word("keysHint", "L labels · M measures"),
  };
  const background = bg(data.background);
  let spec: SceneSpec;
  let dropped: ScenePhysicsDropped | undefined;
  try {
    const parsed = parseSceneFull(data.scene);
    spec = parsed.spec;
    dropped = parsed.dropped ?? parsed.motionDropped;
    show("standalone", spec, variantArg(data.variant), background, { ...SCENE3D_MARKS_DEFAULT });
  } catch {
    document.body.appendChild(el("p", "font:16px system-ui;padding:24px", "—"));
    return;
  }
  const fg = isLight(background) ? "#1a1a1a" : "#f2f2f2";
  const bar = el(
    "div",
    `position:fixed;top:12px;left:12px;right:12px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;font:14px -apple-system,system-ui,sans-serif;color:${fg}`,
  );
  document.body.appendChild(bar);
  toolbarRefresh = () => {
    const s = shown;
    if (s === null) return;
    bar.replaceChildren();
    bar.appendChild(el("strong", "margin-right:8px", spec.title));
    const litBg = isLight(background) ? "#d8d8d8" : "#4a4a4a";
    for (const c of sceneChips(spec, s.variant, locale)) {
      const b = el(
        "button",
        `font:inherit;color:inherit;border:1px solid currentColor;border-radius:14px;padding:4px 12px;background:${c.lit ? litBg : "transparent"};font-weight:${c.lit ? 700 : 400}`,
        c.lit ? `✓ ${c.label}` : c.label,
      );
      b.addEventListener("click", () => setVariant(c.variant));
      bar.appendChild(b);
    }
    const marks = markControls(sceneMarkCounts(spec), s.marks);
    if (marks.measures !== null) {
      const lit = marks.measures.lit;
      const mb = el(
        "button",
        `font:inherit;color:inherit;border:1px solid currentColor;border-radius:14px;padding:4px 12px;margin-left:8px;background:${lit ? litBg : "transparent"};font-weight:${lit ? 700 : 400}`,
        lit ? "✓ " : "",
      );
      mb.setAttribute("aria-pressed", String(lit));
      mb.append(glyph("ruler"), marksWord.measures, keyCap("M"));
      mb.addEventListener("click", () => setMarks(toggleMarks(s.marks, "measures")));
      bar.appendChild(mb);
    }
    if (marks.labels !== null) {
      const lb = el(
        "button",
        "font:inherit;color:inherit;border:1px solid currentColor;border-radius:14px;padding:4px 12px;background:transparent;margin-left:auto",
      );
      lb.setAttribute("aria-pressed", String(marks.labels.on));
      lb.append(
        glyph(marks.labels.icon),
        marks.labels.on ? marksWord.on : marksWord.off,
        keyCap("L"),
      );
      lb.addEventListener("click", () => setMarks(toggleMarks(s.marks, "labels")));
      bar.appendChild(lb);
    }
    const rb = el(
      "button",
      `font:inherit;color:inherit;border:1px solid currentColor;border-radius:14px;padding:4px 12px;background:transparent${marks.labels === null ? ";margin-left:auto" : ""}`,
      `↺ ${resetWord}`,
    );
    rb.addEventListener("click", reset);
    bar.appendChild(rb);
    const controls = motionControls(spec, s.physics, motionSpeed, locale, dropped);
    for (const c of controls.buttons) {
      const pb = el(
        "button",
        "font:inherit;color:inherit;border:1px solid currentColor;border-radius:14px;padding:4px 12px;background:transparent",
        `${c.glyph} ${actionWord[c.action]}`,
      );
      pb.addEventListener("click", () => physicsAction(c.action));
      bar.appendChild(pb);
    }
    // A motion scene: ONE cycling «Speed: Normal» button (the TUI page), then the caption.
    const lit = controls.speeds.find((c) => c.lit);
    if (lit !== undefined) {
      const sb = el(
        "button",
        "font:inherit;color:inherit;border:1px solid currentColor;border-radius:14px;padding:4px 12px;background:transparent",
        `${MOTION_SPEED_WORDS[locale].speed}: ${lit.label}`,
      );
      sb.addEventListener("click", () => setSpeed(motionNextSpeed(motionSpeed)));
      bar.appendChild(sb);
    }
    if (controls.caption !== null) {
      bar.appendChild(el("span", "flex-basis:100%;opacity:0.6;font-size:12px", controls.caption));
    }
    if (controls.notice !== null) {
      bar.appendChild(el("span", "flex-basis:100%;opacity:0.6", noticeWord[controls.notice]));
    }
    if (marks.labels !== null || marks.measures !== null) {
      bar.appendChild(el("span", "flex-basis:100%;opacity:0.6;font-size:12px", marksWord.keys));
    }
  };
  toolbarRefresh();
  window.addEventListener("keydown", (e) => {
    const s = shown;
    if (s === null || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const t = e.target as HTMLElement | null;
    if (t !== null && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const which = marksKey(e.key);
    if (which === null || markControls(sceneMarkCounts(spec), s.marks)[which] === null) return;
    e.preventDefault();
    setMarks(toggleMarks(s.marks, which));
  });
  if (spec.physics !== undefined && shown !== null) startPhysics(shown);
  else if (spec.motion !== undefined && shown !== null) startMotion(shown);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", standalone);
} else {
  standalone();
}
