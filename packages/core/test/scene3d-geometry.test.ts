/** scene3d geometry: bounds under the spec's conventions, camera framing, cutaway walls. */
import { describe, expect, test } from "bun:test";
import {
  type SceneSpec,
  cutawayWalls,
  fitCamera,
  objectBounds,
  sceneBounds,
  validateScene,
  visibleIds,
} from "../src/scene3d/index.ts";

const spec = (raw: unknown): SceneSpec => {
  const r = validateScene(raw, { mode: "client" });
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};

const BALCONY = (): SceneSpec =>
  spec({
    v: 1,
    title: "B",
    objects: [
      { id: "slab", type: "box", size: [4, 0.2, 2], at: [0, 0.1, 0] },
      { id: "awning", type: "box", size: [4, 0.02, 2], at: [0, 6, 0], hidden: true },
    ],
    variants: [{ name: "Awning", show: ["awning"] }],
  });

const angle = (a: readonly number[], b: readonly number[]): number => {
  const dot = (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);
  return Math.acos(
    Math.min(
      1,
      dot /
        (Math.hypot(...(a as [number, number, number])) *
          Math.hypot(...(b as [number, number, number]))),
    ),
  );
};

describe("bounds", () => {
  test("a box's AABB is at ± size/2 around `at`", () => {
    const b = sceneBounds(
      spec({ v: 1, title: "t", objects: [{ type: "box", size: [2, 1, 4], at: [1, 0.5, 0] }] }),
    );
    expect(b).toEqual({ min: [0, 0, -2], max: [2, 1, 2] });
  });
  test("Euler XYZ degrees: a 90° turn about y swaps x and z extents", () => {
    const b = sceneBounds(
      spec({ v: 1, title: "t", objects: [{ type: "box", size: [2, 1, 4], rotate: [0, 90, 0] }] }),
    );
    expect(b?.max[0]).toBeCloseTo(2, 9);
    expect(b?.max[2]).toBeCloseTo(1, 9);
  });
  test("an extrusion runs along +z from the profile origin; a lathe's `at` is its base centre", () => {
    const b = sceneBounds(
      spec({
        v: 1,
        title: "t",
        objects: [
          {
            type: "extrusion",
            profile: [
              [0, 0],
              [2, 0],
              [2, 1],
            ],
            depth: 0.5,
          },
          {
            type: "lathe",
            profile: [
              [0.2, 0],
              [0.3, 1],
            ],
            at: [10, 0, 0],
          },
        ],
      }),
    );
    expect(b).toEqual({ min: [0, 0, -0.3], max: [10.3, 1, 0.5] });
  });
  test("groups compose their transform over the children", () => {
    const s = spec({
      v: 1,
      title: "t",
      objects: [
        {
          type: "group",
          at: [5, 0, 0],
          children: [{ type: "box", size: [2, 2, 2], at: [1, 1, 0] }],
        },
      ],
    });
    expect(sceneBounds(s)).toEqual({ min: [5, 0, -1], max: [7, 2, 1] });
  });
  test("hidden objects (and the children of a hidden group) are excluded; a variant's show/hide decide", () => {
    const s = BALCONY();
    expect(sceneBounds(s, visibleIds(s))?.max[1]).toBeCloseTo(0.2, 9);
    expect(sceneBounds(s, visibleIds(s, s.variants?.[0]))?.max[1]).toBeCloseTo(6.01, 9);
    expect(objectBounds(s, undefined, true).some((o) => o.id === "awning")).toBe(true);
  });
  test("nothing visible → null", () => {
    expect(
      sceneBounds(
        spec({ v: 1, title: "t", objects: [{ type: "box", size: [1, 1, 1], hidden: true }] }),
      ),
    ).toBeNull();
  });
});

describe("fitCamera", () => {
  const OPTS = { aspect: 1.5 };
  test("keeps the model's direction (angle equal within 1e-6)", () => {
    const s = BALCONY();
    const cam = { position: [3, 2, 4] as const, target: [0, 0.8, 0] as const };
    const f = fitCamera(s, cam, visibleIds(s), OPTS);
    const want = [3, 1.2, 4];
    const got = f.position.map((v, i) => v - (f.target[i] ?? 0));
    expect(angle(got, want)).toBeLessThan(1e-6);
  });
  test("contains the visible bounding sphere", () => {
    const s = BALCONY();
    const f = fitCamera(s, undefined, visibleIds(s), OPTS);
    const b = sceneBounds(s, visibleIds(s));
    if (!b) throw new Error("no bounds");
    const r = Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2;
    const dist = Math.hypot(
      ...(f.position.map((v, i) => v - (f.target[i] ?? 0)) as [number, number, number]),
    );
    const half = (45 * Math.PI) / 360;
    expect(dist).toBeGreaterThanOrEqual(r / Math.sin(half));
  });
  test("shrinks when the awning is hidden (distance follows the VISIBLE set)", () => {
    const s = BALCONY();
    const dist = (vis: Set<string>): number => {
      const f = fitCamera(s, undefined, vis, OPTS);
      return Math.hypot(
        ...(f.position.map((v, i) => v - (f.target[i] ?? 0)) as [number, number, number]),
      );
    };
    expect(dist(visibleIds(s))).toBeLessThan(dist(visibleIds(s, s.variants?.[0])) * 0.8);
  });
  test("degenerate input: empty scene, zero direction → default direction, finite numbers", () => {
    const s = spec({ v: 1, title: "t", objects: [{ type: "box", size: [1, 1, 1], hidden: true }] });
    const f = fitCamera(s, { position: [1, 1, 1], target: [1, 1, 1] }, visibleIds(s), {
      aspect: 0,
    });
    expect([...f.position, ...f.target].every(Number.isFinite)).toBe(true);
    expect(f.position[0]).toBeGreaterThan(0);
  });
  test("a narrow (portrait) viewport backs off further than a wide one", () => {
    const s = BALCONY();
    const d = (aspect: number): number => {
      const f = fitCamera(s, undefined, visibleIds(s), { aspect });
      return Math.hypot(
        ...(f.position.map((v, i) => v - (f.target[i] ?? 0)) as [number, number, number]),
      );
    };
    expect(d(0.5)).toBeGreaterThan(d(2));
  });
});

describe("cutawayWalls", () => {
  const ROOM = spec({
    v: 1,
    title: "room",
    objects: [
      { id: "north", type: "box", size: [4, 2.5, 0.1], at: [0, 1.25, -2], wall: true },
      { id: "south", type: "box", size: [4, 2.5, 0.1], at: [0, 1.25, 2], wall: true },
      { id: "west", type: "box", size: [0.1, 2.5, 4], at: [-2, 1.25, 0], wall: true },
      { id: "east", type: "box", size: [0.1, 2.5, 4], at: [2, 1.25, 0], wall: true },
      { id: "floor", type: "plane", size: [4, 4] },
    ],
  });
  test("exactly the camera-facing wall for each of 4 cameras around the room", () => {
    expect(cutawayWalls(ROOM, [0, 3, 8])).toEqual(["south"]);
    expect(cutawayWalls(ROOM, [0, 3, -8])).toEqual(["north"]);
    expect(cutawayWalls(ROOM, [8, 3, 0])).toEqual(["east"]);
    expect(cutawayWalls(ROOM, [-8, 3, 0])).toEqual(["west"]);
  });
  test("a corner camera cuts the two facing walls; a camera inside cuts none", () => {
    expect(cutawayWalls(ROOM, [8, 3, 8]).sort()).toEqual(["east", "south"]);
    expect(cutawayWalls(ROOM, [0.5, 1.5, 0.5])).toEqual([]);
  });
  test("objects not flagged `wall` are never cut", () => {
    const s = spec({
      v: 1,
      title: "t",
      objects: [
        { id: "w", type: "box", size: [4, 2.5, 0.1], at: [0, 1, 2] },
        { type: "box", size: [4, 1, 4] },
      ],
    });
    expect(cutawayWalls(s, [0, 2, 9])).toEqual([]);
  });
});
