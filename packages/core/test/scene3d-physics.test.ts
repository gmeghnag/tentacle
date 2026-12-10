/** scene3d S5 physics: validator, canonical form, caps, client drops, notes, guide (docs/feat/scene3d-physics.md). */
import { describe, expect, test } from "bun:test";
import {
  PHYSICS_EXAMPLE,
  PHYSICS_GUIDE,
  PHYSICS_POINTER,
  SCENE3D_PHYSICS_CAPS,
  type Scene3dPhysicsState,
  canonicalSceneJson,
  physicsControls,
  physicsNext,
  physicsWorldDesc,
  sceneA11y,
  sceneSpecBytes,
  summarizeScene,
  validateScene,
  visibleIds,
} from "../src/scene3d/index.ts";

const base = (physics: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  v: 1,
  title: "t",
  objects: [
    { type: "plane", size: [6, 6] },
    { id: "ball", type: "sphere", radius: 0.1, at: [0, 1, 0] },
    { id: "box", type: "box", size: [0.2, 0.2, 0.2], at: [1, 0.5, 0] },
    { id: "door", type: "box", size: [0.9, 2, 0.04], at: [-1.5, 1.01, 0] },
    { id: "g", type: "group", children: [{ id: "kid", type: "box", size: [0.1, 0.1, 0.1] }] },
    { id: "ghost", type: "box", size: [0.1, 0.1, 0.1], hidden: true },
    { id: "late", type: "box", size: [0.1, 0.1, 0.1], at: [0.5, 0.3, 0], hidden: true },
  ],
  variants: [{ name: "Con extra", show: ["late"] }],
  physics,
  ...extra,
});
const ok = (raw: unknown, mode: "tool" | "client" = "tool") => {
  const r = validateScene(raw, { mode });
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r;
};
const errorsOf = (raw: unknown): string[] => {
  const r = validateScene(raw, { mode: "tool" });
  if (r.ok) throw new Error("expected errors");
  return r.errors;
};

describe("validate (tool mode)", () => {
  test("a valid block is kept in the spec, with only what was written", () => {
    const r = ok(
      base({
        v: 1,
        bodies: [
          { id: "ball", type: "dynamic", mass: 0.4, velocity: [1, 0, 0], bounce: 0.6 },
          { id: "box", friction: 0.2 },
          { id: "late", type: "fixed" },
          { id: "door", spin: [0, 0, 0] },
        ],
        joints: [{ type: "hinge", a: "door", anchor: [-1.05, 1, 0], limits: [-90, 90] }],
      }),
    );
    expect(r.spec.physics).toEqual({
      v: 1,
      bodies: [
        { id: "ball", type: "dynamic", mass: 0.4, velocity: [1, 0, 0], bounce: 0.6 },
        { id: "box", type: "dynamic", friction: 0.2 },
        { id: "late", type: "fixed" },
        { id: "door", type: "dynamic", spin: [0, 0, 0] },
      ],
      joints: [{ type: "hinge", a: "door", anchor: [-1.05, 1, 0], limits: [-90, 90] }],
    });
  });

  test("a joint's `a` must be a dynamic body (door is not listed)", () => {
    const e = errorsOf(
      base({
        v: 1,
        bodies: [{ id: "ball" }],
        joints: [{ type: "hinge", a: "door", anchor: [0, 1, 0] }],
      }),
    );
    expect(e).toContain(
      'physics.joints[0].a: "door" must be a "dynamic" body — list it in bodies with "type":"dynamic"',
    );
  });

  test("every error carries its fix, and the pointer to the guide comes once, last", () => {
    const e = errorsOf(
      base({
        v: 2,
        extra: 1,
        gravity: [0, -99, 0],
        bodies: [
          { id: "nope" },
          { id: "kid" },
          { id: "ghost" },
          { id: "ball", type: "rock" },
          { id: "box", type: "fixed", mass: 3 },
          { id: "box" },
          {
            id: "door",
            mass: -1,
            velocity: [99, 0, 0],
            spin: [1, 2],
            bounce: 2,
            friction: 3,
            colour: 1,
          },
          { id: "late", type: "none", bounce: 0.5 },
        ],
        joints: [
          { type: "rope", a: "ball", anchor: [0, 1, 0] },
          { type: "ball", a: "box", b: "box", anchor: [0, 1, 0], axis: [0, 1, 0] },
          {
            type: "hinge",
            a: "door",
            b: "late",
            anchor: [0, 1],
            axis: [0, 0, 0],
            limits: [90, -90],
            x: 1,
          },
        ],
      }),
    );
    expect(e.at(-1)).toBe(PHYSICS_POINTER);
    expect(e.filter((m) => m === PHYSICS_POINTER).length).toBe(1);
    const fix =
      /e\.g\.|use one of|drop|make it|list it|give that|move them|from -?\d|takes|must be|one entry|not all 0|call it/;
    for (const m of e) expect(m).toMatch(fix);
    expect(e).toEqual(
      expect.arrayContaining([
        "physics.v: must be 1",
        'physics.bodies[1].id: "kid" is inside a group — make it a top-level object (move it out of "children")',
        'physics.bodies[2].id: "ghost" is hidden and no variant shows it — drop it from physics or show it',
        'physics.bodies[5].id: "box" is listed twice — one entry per object',
        'physics.bodies[4].mass: only a "dynamic" body moves — drop "mass" or make it dynamic',
        'physics.bodies[7].bounce: a "none" body has no collider — drop "bounce"',
        'physics.joints[1].axis: only a "hinge" has an axis — drop it',
        'physics.joints[2].b: "late" is "none" (no collider) — joint it to another object or drop "b"',
      ]),
    );
    expect(
      e.some((m) => m.startsWith('physics.bodies[0].id: "nope" is not a top-level object id')),
    ).toBe(true);
    expect(e.some((m) => m.startsWith("physics.extra: unknown key"))).toBe(true);
    expect(e.some((m) => m.startsWith("physics.bodies[6].colour: unknown key"))).toBe(true);
    expect(e.some((m) => m.startsWith("physics.joints[2].limits:"))).toBe(true);
    expect(e.some((m) => m.startsWith("physics.joints[2].x: unknown key"))).toBe(true);
  });

  test("a body hidden in the base but shown by a variant is fine", () => {
    expect(ok(base({ v: 1, bodies: [{ id: "late" }] })).spec.physics?.bodies[0]?.id).toBe("late");
  });

  test("physics errors do not mask scene errors (all come back at once)", () => {
    const e = errorsOf(base({ v: 1, bodies: [{ id: "nope" }] }, { title: "" }));
    expect(e.some((m) => m.startsWith("title:"))).toBe(true);
    expect(e.some((m) => m.startsWith("physics.bodies[0].id"))).toBe(true);
  });

  test("caps: 200 bodies, 20 joints (counted from length)", () => {
    const objects = Array.from({ length: 201 }, (_, i) => ({
      id: `b${i}`,
      type: "box",
      size: [0.1, 0.1, 0.1],
      at: [i * 0.2, 0.05, 0],
    }));
    const bodies = (n: number) => objects.slice(0, n).map((o) => ({ id: o.id }));
    const scene = (physics: unknown) => ({ v: 1, title: "t", objects, physics });
    expect(
      ok(scene({ v: 1, bodies: bodies(SCENE3D_PHYSICS_CAPS.maxBodies) })).spec.physics?.bodies
        .length,
    ).toBe(200);
    expect(errorsOf(scene({ v: 1, bodies: bodies(201) }))[0]).toBe(
      "physics.bodies: 201 bodies, the cap is 200 — merge or drop some",
    );
    const joints = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ type: "ball", a: `b${i}`, anchor: [0, 1, 0] }));
    expect(
      ok(scene({ v: 1, bodies: bodies(20), joints: joints(20) })).spec.physics?.joints?.length,
    ).toBe(20);
    expect(errorsOf(scene({ v: 1, bodies: bodies(21), joints: joints(21) }))[0]).toBe(
      "physics.joints: 21 joints, the cap is 20 — drop some",
    );
  });

  test("empty or missing bodies, non-object block", () => {
    expect(errorsOf(base({ v: 1, bodies: [] }))[0]).toStartWith(
      "physics.bodies: a non-empty array",
    );
    expect(errorsOf(base({ v: 1 }))[0]).toStartWith("physics.bodies: a non-empty array");
    expect(errorsOf(base([1]))[0]).toStartWith("physics: an object like");
  });
});

describe("client mode (a pod can forge it)", () => {
  test("an invalid block → the scene is static, physicsDropped:invalid", () => {
    const r = ok(base({ v: 1, bodies: [{ id: "nope" }] }), "client");
    expect(r.spec.physics).toBeUndefined();
    expect(r.physicsDropped).toBe("invalid");
    expect(r.spec.objects.length).toBe(7);
  });
  test("a forged huge block is bounded by the same caps", () => {
    const r = ok(
      base({ v: 1, bodies: Array.from({ length: 1e6 }, () => ({ id: "ball" })) }),
      "client",
    );
    expect(r.physicsDropped).toBe("invalid");
  });
  test("a newer physics.v → static, physicsDropped:newer", () => {
    const r = ok(base({ v: 2, bodies: [{ id: "ball", bounce: 7, wings: true }] }), "client");
    expect(r.spec.physics).toBeUndefined();
    expect(r.physicsDropped).toBe("newer");
  });
  test("unknown keys are stripped, the rest kept", () => {
    const r = ok(base({ v: 1, future: 1, bodies: [{ id: "ball", wings: true }] }), "client");
    expect(r.spec.physics).toEqual({ v: 1, bodies: [{ id: "ball", type: "dynamic" }] });
    expect(r.physicsDropped).toBeUndefined();
  });
});

describe("canonical", () => {
  test("physics is LAST, rounded, and round-trips", () => {
    const r = ok(
      base({
        joints: [],
        bodies: [{ bounce: 0.123456, id: "ball", velocity: [-0, 1e-9, 2] }],
        v: 1,
        gravity: [0, -9.81, 0],
      }),
    );
    const c = canonicalSceneJson(r.spec);
    expect(
      c.endsWith(
        ',"physics":{"v":1,"gravity":[0,-9.81,0],"bodies":[{"id":"ball","type":"dynamic","velocity":[0,0,2],"bounce":0.1235}],"joints":[]}}',
      ),
    ).toBe(true);
    expect(canonicalSceneJson(ok(JSON.parse(c)).spec)).toBe(c);
  });
  test("the 64 KiB cap counts the physics bytes", () => {
    const profile = Array.from({ length: 16 }, (_, j) => [
      j * 0.1234 + 0.0001,
      (j % 3) * 0.5678 + 0.0001,
    ]);
    const objects = Array.from({ length: 160 }, (_, i) => ({
      id: `object_with_a_long_id_${i}`,
      type: "extrusion",
      profile,
      depth: 0.1,
      at: [i * 2.2, 0.05, 0],
    }));
    const scene = { v: 1, title: "t", objects };
    const before = sceneSpecBytes(ok(scene).spec);
    const physics = {
      v: 1,
      bodies: objects.map((o) => ({
        id: o.id,
        type: "dynamic",
        velocity: [1.2345, 2.3456, 3.4567],
        spin: [10.5, 20.5, 30.5],
        bounce: 0.55,
        friction: 0.45,
        mass: 1.25,
      })),
    };
    expect(before).toBeLessThan(65536);
    const e = errorsOf({ ...scene, physics });
    expect(e.some((m) => m.startsWith("scene is ") && m.includes("over the 65536 cap"))).toBe(true);
  });
});

describe("tool-mode notes (OD10)", () => {
  test("two dynamic bodies overlapping at the start", () => {
    const r = ok({
      v: 1,
      title: "t",
      objects: [
        { type: "plane", size: [4, 4] },
        { id: "a", type: "box", size: [1, 1, 1], at: [0, 0.5, 0] },
        { id: "b", type: "box", size: [1, 1, 1], at: [0.5, 0.5, 0] },
        { id: "c", type: "box", size: [1, 1, 1], at: [1.995, 0.5, 0] },
      ],
      physics: { v: 1, bodies: [{ id: "a" }, { id: "b" }, { id: "c" }] },
    });
    expect(r.notes).toEqual([
      'physics: "a" and "b" overlap at the start — they will jump apart; move them apart',
    ]);
  });
  test("gravity and nothing under a body; none with zero gravity or a joint", () => {
    const scene = (physics: Record<string, unknown>) => ({
      v: 1,
      title: "t",
      objects: [
        { type: "box", size: [1, 0.1, 1], at: [0, 0, 0] },
        { id: "on", type: "sphere", radius: 0.1, at: [0, 1, 0] },
        { id: "off", type: "sphere", radius: 0.1, at: [3, 1, 0] },
      ],
      physics,
    });
    expect(ok(scene({ v: 1, bodies: [{ id: "on" }, { id: "off" }] })).notes).toEqual([
      'physics: nothing is under "off" — it will fall for ever: add a floor (e.g. a "plane")',
    ]);
    expect(
      ok(scene({ v: 1, gravity: [0, 0, 0], bodies: [{ id: "on" }, { id: "off" }] })).notes,
    ).toEqual([]);
    expect(
      ok(
        scene({
          v: 1,
          bodies: [{ id: "on" }, { id: "off" }],
          joints: [{ type: "ball", a: "off", anchor: [3, 2, 0] }],
        }),
      ).notes,
    ).toEqual([]);
  });
  test("client mode adds no notes", () => {
    expect(ok(base({ v: 1, bodies: [{ id: "ball" }, { id: "box" }] }), "client").notes).toEqual([]);
  });
});

describe("the guide (on demand)", () => {
  test("its example validates in tool mode with no notes (no drift)", () => {
    const r = ok(PHYSICS_EXAMPLE);
    expect(r.notes).toEqual([]);
    expect(r.spec.physics?.bodies.length).toBe(2);
    expect(PHYSICS_GUIDE).toContain(JSON.stringify(PHYSICS_EXAMPLE));
  });
});

describe("colliders (OD5)", () => {
  const scene = {
    v: 1,
    title: "t",
    objects: [
      { type: "plane", size: [4, 2], at: [0, 0, 0] },
      { id: "ball", type: "sphere", radius: 0.1, at: [0, 1, 0] },
      { id: "crate", type: "box", size: [0.2, 0.4, 0.6], at: [1, 0.2, 0], rotate: [0, 90, 0] },
      { id: "can", type: "cylinder", radius: 0.1, height: 0.3, at: [-1, 0.15, 0] },
      {
        id: "cone",
        type: "cylinder",
        radiusTop: 0,
        radiusBottom: 0.2,
        height: 0.3,
        at: [-1, 1, 0],
      },
      {
        id: "wall",
        type: "extrusion",
        profile: [
          [0, 0],
          [2, 0],
          [2, 2],
          [0, 2],
        ],
        holes: [
          [
            [0.5, 0.5],
            [1, 0.5],
            [1, 1],
          ],
        ],
        depth: 0.1,
      },
      {
        id: "vase",
        type: "lathe",
        profile: [
          [0.1, 0],
          [0.2, 0.3],
        ],
        at: [2, 0, 0],
      },
      {
        id: "cart",
        type: "group",
        at: [0, 0.5, 1],
        rotate: [0, 0, 90],
        children: [
          { type: "box", size: [1, 0.1, 0.5] },
          { type: "sphere", radius: 0.05, at: [0.4, -0.1, 0] },
          { id: "flag", type: "box", size: [0.1, 0.1, 0.1], hidden: true },
        ],
      },
      { id: "ghost", type: "box", size: [1, 1, 1], at: [5, 0.5, 0] },
      { type: "box", size: [1, 1, 1], at: [9, 9, 9], hidden: true },
    ],
    physics: {
      v: 1,
      gravity: [0, -5, 0],
      bodies: [
        { id: "ball", mass: 2, spin: [0, 180, 0], bounce: 0.9 },
        { id: "cone" },
        { id: "vase" },
        { id: "cart" },
        { id: "wall", type: "fixed", friction: 1.5 },
        { id: "ghost", type: "none" },
      ],
      joints: [{ type: "hinge", a: "cart", anchor: [0, 1, 1], axis: [0, 0, 2], limits: [-45, 45] }],
    },
  };
  const spec = ok(scene).spec;
  const world = physicsWorldDesc(spec, visibleIds(spec));
  const body = (id: string | undefined, index?: number) =>
    world?.bodies.find((b) => (id === undefined ? b.index === index : b.id === id));
  test("a static scene has no world", () => {
    const st = ok({ v: 1, title: "t", objects: [{ type: "box", size: [1, 1, 1] }] }).spec;
    expect(physicsWorldDesc(st, new Set())).toBeNull();
  });
  test("per primitive, and unlisted visible objects are fixed", () => {
    expect(world?.gravity).toEqual([0, -5, 0]);
    expect(body(undefined, 0)).toMatchObject({
      dynamic: false,
      colliders: [{ shape: { kind: "cuboid", half: [2, 0.005, 1] }, at: [0, -0.005, 0] }],
    });
    expect(body("ball")).toMatchObject({
      dynamic: true,
      mass: 2,
      bounce: 0.9,
      friction: 0.6,
      ccd: true,
      colliders: [{ shape: { kind: "ball", radius: 0.1 } }],
    });
    expect(body("ball")?.spin[1]).toBeCloseTo(Math.PI, 10);
    expect(body("crate")).toMatchObject({
      dynamic: false,
      density: 500,
      bounce: 0.3,
      ccd: false,
      colliders: [{ shape: { kind: "cuboid", half: [0.1, 0.2, 0.3] } }],
    });
    expect(body("crate")?.rotation[1]).toBeCloseTo(Math.SQRT1_2, 10);
    expect(body("can")?.colliders[0]?.shape).toEqual({
      kind: "cylinder",
      halfHeight: 0.15,
      radius: 0.1,
    });
    expect(body("cone")?.colliders[0]?.shape.kind).toBe("hull");
    expect(body("wall")).toMatchObject({
      dynamic: false,
      friction: 1.5,
      colliders: [{ shape: { kind: "trimesh" } }],
    });
    expect(body("vase")?.colliders[0]?.shape.kind).toBe("hull");
  });
  test("none and hidden objects have no collider; a group is a compound of its visible children", () => {
    expect(body("ghost")).toBeUndefined();
    expect(world?.bodies.some((b) => b.index === 9)).toBe(false);
    const cart = body("cart");
    expect(cart?.colliders.length).toBe(2);
    expect(cart?.colliders[1]?.at).toEqual([0.4, -0.1, 0]);
  });
  test("a hinge: anchor and axis in a's frame, limits in radians, b null = world", () => {
    const j = world?.joints[0];
    expect(j?.b).toBeNull();
    expect(j?.anchorB).toEqual([0, 1, 1]);
    // world +y 0.5 above the cart, which is rotated 90° about z → local +x
    expect(j?.anchorA[0]).toBeCloseTo(0.5, 10);
    expect(j?.anchorA[1]).toBeCloseTo(0, 10);
    expect(j?.axis[2]).toBeCloseTo(1, 10);
    expect(j?.limits?.[0]).toBeCloseTo(-Math.PI / 4, 10);
  });
  test("a variant that hides a jointed body drops the joint", () => {
    const shown = visibleIds(spec);
    shown.delete("cart");
    const w = physicsWorldDesc(spec, shown);
    expect(w?.joints).toEqual([]);
    expect(w?.bodies.some((b) => b.id === "cart")).toBe(false);
  });
});

describe("physicsControls / physicsNext (OD9)", () => {
  const glyphs = (s: Scene3dPhysicsState | null) =>
    physicsControls(s).buttons.map((b) => `${b.glyph} ${b.action}`);
  test("buttons per state", () => {
    expect(glyphs("idle")).toEqual(["▶ start"]);
    expect(glyphs("running")).toEqual(["❚❚ pause", "↻ restart"]);
    expect(glyphs("paused")).toEqual(["▶ start", "↻ restart"]);
    expect(physicsControls("unavailable")).toEqual({ buttons: [], notice: "unavailable" });
    expect(physicsControls(null)).toEqual({ buttons: [], notice: null });
  });
  test("a dropped block: no buttons, its notice", () => {
    expect(physicsControls(null, "newer")).toEqual({ buttons: [], notice: "newer" });
    expect(physicsControls("idle", "invalid")).toEqual({ buttons: [], notice: "unavailable" });
  });
  test("transitions", () => {
    expect(physicsNext("idle", "start")).toBe("running");
    expect(physicsNext("running", "pause")).toBe("paused");
    expect(physicsNext("idle", "pause")).toBe("idle");
    expect(physicsNext("paused", "start")).toBe("running");
    expect(physicsNext("running", "restart")).toBe("idle");
    expect(physicsNext("unavailable", "start")).toBe("unavailable");
  });
});

describe("summary and a11y", () => {
  test("the physics part only when present", () => {
    const s = ok(
      base({ v: 1, bodies: [{ id: "ball" }, { id: "box" }, { id: "late", type: "fixed" }] }),
    ).spec;
    expect(summarizeScene(s).line).toEndWith(", physics: 2 bodies");
    expect(sceneA11y(s, summarizeScene(s), "it")).toEndWith(", con fisica");
    expect(sceneA11y(s, summarizeScene(s), "en")).toEndWith(", with physics");
    const st = ok({ v: 1, title: "t", objects: [{ type: "box", size: [1, 1, 1] }] }).spec;
    expect(summarizeScene(st).line).not.toContain("physics");
    expect(sceneA11y(st, summarizeScene(st), "it")).not.toContain("fisica");
  });
});
