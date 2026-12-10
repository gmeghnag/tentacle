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
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { sceneBounds } from "../src/scene3d/geometry.ts";
import {
  SCENE3D_GLOBAL,
  SCENE3D_PHYSICS_ACTIONS,
  SCENE3D_POSTER_MAX,
  SCENE3D_POSTER_MIN,
  SCENE3D_STANDALONE_ID,
  type Scene3dFailCode,
  type Scene3dPhysicsAction,
  type Scene3dPhysicsState,
  type Scene3dReply,
  type Scene3dStandaloneWords,
} from "../src/scene3d/page.ts";
import { physicsWorldDesc } from "../src/scene3d/physics-colliders.ts";
import { physicsControls } from "../src/scene3d/physics-view.ts";
import {
  SCENE3D_FOV_DEG,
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
import { PhysicsRun, type Rapier, loadRapier } from "./physics.ts";

type Bridge = { postMessage(data: string): void };
const bridge = (): Bridge | undefined =>
  (window as unknown as { ReactNativeWebView?: Bridge }).ReactNativeWebView;

function post(msg: Scene3dReply): void {
  bridge()?.postMessage(JSON.stringify(msg));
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

function parseSceneFull(raw: unknown): { spec: SceneSpec; dropped?: ScenePhysicsDropped } {
  if (typeof raw !== "string" || raw.length > 65536 * 2) throw new Fail("invalid");
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Fail("invalid");
  }
  const r = validateScene(data, { mode: "client" });
  if (!r.ok) throw new Fail("invalid");
  return { spec: r.spec, dropped: r.physicsDropped };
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
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  const sprite = new Sprite(new SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set((height * canvas.width) / canvas.height, height, 1);
  sprite.renderOrder = 10;
  return sprite;
}

// ── the scene graph ───────────────────────────────────────────────────────────

interface Built {
  scene: Scene;
  /** Wall nodes by id, with whether they are shown before any cut. */
  walls: Map<string, { node: Object3D; shown: boolean }>;
  radius: number;
  /** Top-level nodes by `spec.objects` index (the meshes physics moves). */
  tops: (Object3D | undefined)[];
}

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
  for (const d of view.dimensions) {
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute([...d.from, ...d.to], 3));
    const line = new Line(g, lineMat);
    line.renderOrder = 9;
    scene.add(line);
    const s = textSprite(d.label, textH, dark);
    s.position.set(
      (d.from[0] + d.to[0]) / 2,
      (d.from[1] + d.to[1]) / 2 + textH * 0.6,
      (d.from[2] + d.to[2]) / 2,
    );
    scene.add(s);
  }
  for (const l of view.labels) {
    const s = textSprite(l.text, textH, dark);
    s.position.set(...l.at);
    scene.add(s);
  }
  return { scene, walls, radius, tops };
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
    const camera = new PerspectiveCamera(SCENE3D_FOV_DEG, w / h);
    placeCamera(camera, view);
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
  run: PhysicsRun | null;
  /** The last state posted (null: a static scene). */
  physics: Scene3dPhysicsState | null;
}
let shown: Shown | null = null;

// ── physics (docs/feat/scene3d-physics.md OD6/OD7) ────────────────────────────

let rapier: Rapier | null = null;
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
    if (node === undefined) continue;
    node.position.set(...p.position);
    node.quaternion.set(...p.quaternion);
    if (p.gone) node.visible = false;
  }
}

/** A fresh world for the current view (show, variant switch): idle at t = 0. */
function newRun(s: Shown): void {
  s.run?.free();
  s.run = null;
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

function show(id: string, spec: SceneSpec, variant: number | null, background: string): void {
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
    built: { scene: new Scene(), walls: new Map(), radius: 1, tops: [] },
    run: null,
    physics: null,
    render: () => {
      if (lost) return;
      recut(s);
      r.render(s.built.scene, camera);
    },
  };
  shown = s;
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
    show(id, spec, variantArg(req.variant), bg(req.background));
    post({ t: "ready", id });
  } catch (e) {
    post({ t: "failed", id, code: e instanceof Fail ? e.code : "render" });
    return;
  }
  const s = shown as Shown | null; // set by show() (TS narrowed it to null above)
  if (s !== null && s.spec.physics !== undefined) startPhysics(s); // lazy: only a SHOWN physics scene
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

(window as unknown as Record<string, unknown>)[SCENE3D_GLOBAL] = (req: unknown): void => {
  if (typeof req !== "object" || req === null) return;
  const r = req as Record<string, unknown>;
  if (r.op === "poster") poster(r);
  else if (r.op === "show") showRequest(r);
  else if (r.op === "variant") setVariant(variantArg(r.variant));
  else if (r.op === "reset") reset();
  else if (r.op === "physics") physicsAction(r.action);
};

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
  const background = bg(data.background);
  let spec: SceneSpec;
  let dropped: ScenePhysicsDropped | undefined;
  try {
    const parsed = parseSceneFull(data.scene);
    spec = parsed.spec;
    dropped = parsed.dropped;
    show("standalone", spec, variantArg(data.variant), background);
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
    for (const c of sceneChips(spec, s.variant, locale)) {
      const b = el(
        "button",
        `font:inherit;color:inherit;border:1px solid currentColor;border-radius:14px;padding:4px 12px;background:${c.lit ? (isLight(background) ? "#d8d8d8" : "#4a4a4a") : "transparent"};font-weight:${c.lit ? 700 : 400}`,
        c.lit ? `✓ ${c.label}` : c.label,
      );
      b.addEventListener("click", () => setVariant(c.variant));
      bar.appendChild(b);
    }
    const rb = el(
      "button",
      "font:inherit;color:inherit;border:1px solid currentColor;border-radius:14px;padding:4px 12px;background:transparent;margin-left:auto",
      `↺ ${resetWord}`,
    );
    rb.addEventListener("click", reset);
    bar.appendChild(rb);
    const controls = physicsControls(s.physics, dropped);
    for (const c of controls.buttons) {
      const pb = el(
        "button",
        "font:inherit;color:inherit;border:1px solid currentColor;border-radius:14px;padding:4px 12px;background:transparent",
        `${c.glyph} ${actionWord[c.action]}`,
      );
      pb.addEventListener("click", () => physicsAction(c.action));
      bar.appendChild(pb);
    }
    if (controls.notice !== null) {
      bar.appendChild(el("span", "flex-basis:100%;opacity:0.6", noticeWord[controls.notice]));
    }
  };
  toolbarRefresh();
  if (spec.physics !== undefined && shown !== null) startPhysics(shown);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", standalone);
} else {
  standalone();
}
