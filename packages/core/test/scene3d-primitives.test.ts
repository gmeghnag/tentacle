/**
 * Drawing and framing agree (S2a): for each primitive, the three.js geometry the
 * viewer page builds from `primitiveParams` has the local bounds `objectBounds`
 * computes (an object at the origin, no rotation).
 */
import { describe, expect, test } from "bun:test";
import { geometryFor } from "../scene3d-viewer/geometry-three.ts";
import {
  type SceneObject,
  objectBounds,
  primitiveParams,
  validateScene,
} from "../src/scene3d/index.ts";

const CASES: Record<string, SceneObject> = {
  box: { type: "box", size: [1.2, 0.4, 0.6] },
  plane: { type: "plane", size: [4, 3] },
  sphere: { type: "sphere", radius: 0.3, segments: 32 },
  cylinder: { type: "cylinder", radius: 0.35, height: 0.72, segments: 32 },
  cone: { type: "cylinder", radiusTop: 0, radiusBottom: 0.3, height: 1, segments: 32 },
  extrusion: {
    type: "extrusion",
    profile: [
      [0, 0],
      [1, 0],
      [1, 0.5],
      [0.2, 0.8],
    ],
    holes: [
      [
        [0.4, 0.1],
        [0.6, 0.1],
        [0.6, 0.3],
      ],
    ],
    depth: 0.05,
  },
  lathe: {
    type: "lathe",
    profile: [
      [0.12, 0],
      [0.16, 0.35],
      [0.05, 0.5],
    ],
    segments: 32,
  },
};

describe("primitiveParams → three geometry has objectBounds' box", () => {
  for (const [name, object] of Object.entries(CASES)) {
    test(name, () => {
      const r = validateScene({ v: 1, title: name, objects: [object] }, { mode: "client" });
      if (!r.ok) throw new Error(r.errors.join("\n"));
      const o = r.spec.objects[0];
      if (o === undefined) throw new Error("no object");
      const params = primitiveParams(o);
      if (params === null) throw new Error("no params");
      const g = geometryFor(params);
      g.computeBoundingBox();
      const bb = g.boundingBox;
      if (bb === null) throw new Error("no bounding box");
      const want = objectBounds(r.spec)[0]?.box;
      if (want === undefined) throw new Error("no bounds");
      const got = [bb.min.x, bb.min.y, bb.min.z, bb.max.x, bb.max.y, bb.max.z];
      const exp = [...want.min, ...want.max];
      for (let i = 0; i < 6; i++) {
        expect(got[i] ?? Number.NaN).toBeCloseTo(exp[i] ?? Number.NaN, 6);
      }
    });
  }

  test("a group or an incomplete primitive has no params (never drawn)", () => {
    expect(primitiveParams({ type: "group", children: [] })).toBeNull();
    expect(primitiveParams({ type: "box", size: [1, Number.NaN, 1] })).toBeNull();
    expect(primitiveParams({ type: "sphere" })).toBeNull();
    expect(
      primitiveParams({
        type: "lathe",
        profile: [
          [-1, 0],
          [1, 1],
        ],
      }),
    ).toBeNull();
  });
});
