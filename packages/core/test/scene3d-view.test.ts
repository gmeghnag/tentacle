/** scene3d view (S2a): variant visibility, measures tied to objects, framing, cutaway, chips, a11y. */
import { describe, expect, test } from "bun:test";
import {
  SCENE3D_FOV_DEG,
  type SceneSpec,
  type Vec3,
  objectBounds,
  sceneA11y,
  sceneChips,
  sceneView,
  summarizeScene,
  validateScene,
} from "../src/scene3d/index.ts";

const spec = (raw: unknown): SceneSpec => {
  const r = validateScene(raw, { mode: "client" });
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};

/** A bench-shaped room: floor, a front (+z) and back (−z) wall, a table, an awning shown by a variant. */
const ROOM = (camera?: { position: Vec3; target: Vec3 }): SceneSpec =>
  spec({
    v: 1,
    title: "Stanza",
    objects: [
      { id: "floor", type: "box", size: [4, 0.1, 4], at: [0, 0.05, 0] },
      { id: "front", type: "box", size: [4, 2.5, 0.1], at: [0, 1.25, 2], wall: true },
      { id: "back", type: "box", size: [4, 2.5, 0.1], at: [0, 1.25, -2], wall: true },
      { id: "table", type: "box", size: [1.2, 0.75, 0.6], at: [0, 0.375, 0] },
      { id: "awning", type: "box", size: [4, 0.05, 1], at: [0, 2.6, 2.6], hidden: true },
    ],
    dimensions: [
      { from: [-2, 0, 2.2], to: [2, 0, 2.2], label: "4 m" },
      { from: [-0.6, 0.8, 0], to: [0.6, 0.8, 0], label: "1,2 m", for: "table" },
      { from: [-2, 2.7, 3.1], to: [2, 2.7, 3.1], label: "tenda 4 m", for: "awning" },
    ],
    labels: [{ at: [0, 0.9, 0], text: "Tavolo", for: "table" }],
    ...(camera ? { camera } : {}),
    variants: [
      { name: "Sera", lights: { preset: "evening" } },
      { name: "Tenda", show: ["awning"], hide: ["table"] },
      { name: "Dall'alto", camera: { position: [0, 10, 0], target: [0, 0, 0] } },
    ],
  });

/** Build a Vec3 from a per-axis function. */
const v3 = (g: (i: 0 | 1 | 2) => number): Vec3 => [g(0), g(1), g(2)];

/** Project a world point with a look-at camera; true when inside the frustum. */
function inFrustum(cam: { position: Vec3; target: Vec3 }, p: Vec3, aspect: number): boolean {
  const f = v3((i) => cam.target[i] - cam.position[i]);
  const fl = Math.hypot(...f);
  const fw = v3((i) => f[i] / fl);
  let up: Vec3 = [0, 1, 0];
  if (Math.abs(fw[1]) > 0.999) up = [0, 0, -1];
  const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const r0 = cross(fw, up);
  const rl = Math.hypot(...r0);
  const right = v3((i) => r0[i] / rl);
  const u = cross(right, fw);
  const d = v3((i) => p[i] - cam.position[i]);
  const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = dot(d, fw);
  if (z <= 0) return false;
  const t = Math.tan((SCENE3D_FOV_DEG * Math.PI) / 360);
  return Math.abs(dot(d, u) / z) <= t + 1e-9 && Math.abs(dot(d, right) / z) <= t * aspect + 1e-9;
}

function cornersVisible(s: SceneSpec, variant: number | null, aspect: number): boolean {
  const v = sceneView(s, variant, { aspect });
  for (const o of objectBounds(s, v.visible)) {
    if (o.type === "group") continue;
    for (const x of [o.box.min[0], o.box.max[0]])
      for (const y of [o.box.min[1], o.box.max[1]])
        for (const z of [o.box.min[2], o.box.max[2]])
          if (!inFrustum(v.camera, [x, y, z], aspect)) return false;
  }
  return true;
}

describe("sceneView", () => {
  test("a variant's show/hide decides the visible ids", () => {
    const s = ROOM();
    expect(sceneView(s, null, { aspect: 4 / 3 }).visible.has("awning")).toBe(false);
    const tenda = sceneView(s, 1, { aspect: 4 / 3 });
    expect(tenda.visible.has("awning")).toBe(true);
    expect(tenda.visible.has("table")).toBe(false);
  });

  test("a measure or label tied to a hidden object vanishes, and returns when shown", () => {
    const s = ROOM();
    const base = sceneView(s, null, { aspect: 1 });
    expect(base.dimensions.map((d) => d.label)).toEqual(["4 m", "1,2 m"]);
    expect(base.labels.map((l) => l.text)).toEqual(["Tavolo"]);
    const tenda = sceneView(s, 1, { aspect: 1 });
    expect(tenda.dimensions.map((d) => d.label)).toEqual(["4 m", "tenda 4 m"]);
    expect(tenda.labels).toEqual([]);
  });

  test("the camera frames the whole visible scene: a cropping model camera, a top view", () => {
    const cropping = ROOM({ position: [0.3, 0.9, 0.6], target: [0, 0.4, 0] });
    for (const aspect of [4 / 3, 0.5, 2]) {
      expect(cornersVisible(cropping, null, aspect)).toBe(true);
      expect(cornersVisible(cropping, 1, aspect)).toBe(true);
      expect(cornersVisible(cropping, 2, aspect)).toBe(true);
    }
  });

  test("a camera outside the front wall cuts it; the opposite camera cuts the back one", () => {
    const front = sceneView(ROOM({ position: [0, 2, 8], target: [0, 1, 0] }), null, { aspect: 1 });
    expect(front.cutaway).toEqual(["front"]);
    const back = sceneView(ROOM({ position: [0, 2, -8], target: [0, 1, 0] }), null, { aspect: 1 });
    expect(back.cutaway).toEqual(["back"]);
  });

  test("preset: the variant's, else the base's, else day (an unknown one maps to day)", () => {
    const s = ROOM();
    expect(sceneView(s, null, { aspect: 1 }).preset).toBe("day");
    expect(sceneView(s, 0, { aspect: 1 }).preset).toBe("evening");
    const odd = spec({
      v: 1,
      title: "x",
      objects: [{ type: "box", size: [1, 1, 1] }],
      lights: { preset: "sunset" },
    });
    expect(sceneView(odd, null, { aspect: 1 }).preset).toBe("day");
  });

  test("an out-of-range variant is the base scene", () => {
    const s = ROOM();
    expect(sceneView(s, 9, { aspect: 1 }).visible).toEqual(
      sceneView(s, null, { aspect: 1 }).visible,
    );
  });
});

describe("sceneChips / sceneA11y", () => {
  test("a base chip then one per variant, exactly one lit", () => {
    const s = ROOM();
    const base = sceneChips(s, null, "it");
    expect(base.map((c) => c.label)).toEqual(["Base", "Sera", "Tenda", "Dall'alto"]);
    expect(base.filter((c) => c.lit).map((c) => c.variant)).toEqual([null]);
    const sera = sceneChips(s, 0, "en");
    expect(sera[0]?.label).toBe("Default");
    expect(sera.filter((c) => c.lit).map((c) => c.variant)).toEqual([0]);
    expect(
      sceneChips(s, 7, "it")
        .filter((c) => c.lit)
        .map((c) => c.variant),
    ).toEqual([null]);
  });

  test("the a11y label uses the locale's decimal mark and the summary's numbers", () => {
    const s = spec({
      v: 1,
      title: "Balcone",
      objects: [{ type: "box", size: [4.2, 1.3, 2.6], at: [0, 0.65, 0] }],
    });
    expect(sceneA11y(s, summarizeScene(s), "it")).toBe(
      "Scena 3D, Balcone, 1 oggetto, 4,2 per 1,3 per 2,6 metri",
    );
    expect(sceneA11y(s, summarizeScene(s), "en")).toBe(
      "3D scene, Balcone, 1 object, 4.2 by 1.3 by 2.6 metres",
    );
  });
});
