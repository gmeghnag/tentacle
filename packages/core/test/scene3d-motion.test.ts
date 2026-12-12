/** scene3d motion: validator, canonical, client drops, the V8 property, gears, swing, time scale, guide (docs/eval/scene3d-motion.md). */
import { describe, expect, test } from "bun:test";
import {
  MOTION_EXAMPLE,
  MOTION_GUIDE,
  MOTION_POINTER,
  type SceneSpec,
  canonicalSceneJson,
  motionPoses,
  motionTimeScale,
  pistonState,
  sceneA11y,
  summarizeScene,
  validateScene,
} from "../src/scene3d/index.ts";

type Raw = Record<string, unknown>;
const ok = (raw: unknown, mode: "tool" | "client" = "tool"): SceneSpec => {
  const r = validateScene(raw, { mode });
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};
const errs = (raw: unknown): string[] => {
  const r = validateScene(raw, { mode: "tool" });
  return r.ok ? [] : r.errors;
};

/** A fan + a door + a drawer: one part of each simple verb. */
const simple = (motion: unknown, extra: Raw = {}): Raw => ({
  v: 1,
  title: "t",
  objects: [
    { id: "fan", type: "box", size: [1, 0.02, 0.1], at: [0, 2.5, 0] },
    { id: "door", type: "box", size: [0.9, 2.1, 0.04], at: [0, 1.05, 1] },
    { id: "drawer", type: "box", size: [0.4, 0.2, 0.4], at: [2, 0.5, 0] },
    { id: "g", type: "group", children: [{ id: "inner", type: "box", size: [1, 1, 1] }] },
  ],
  motion,
  ...extra,
});
const FAN = { id: "fan", spin: { pivot: [0, 2.5, 0], axis: [0, 1, 0], rpm: 120 } };
const DOOR = {
  id: "door",
  swing: { pivot: [0.45, 1.05, 1], axis: [0, 1, 0], from: 0, to: 90, seconds: 4 },
};

/** A cross-plane V8: crank along z, banks ±45°, throws 0/90/270/180, two rods per throw. */
function v8(): Raw {
  const objects: Raw[] = [
    { id: "crank", type: "cylinder", radius: 0.02, height: 0.5, rotate: [90, 0, 0] },
  ];
  const parts: Raw[] = [{ id: "crank", spin: { pivot: [0, 0, 0], axis: [0, 0, 1], rpm: 3000 } }];
  const throws = [0, 90, 270, 180];
  let n = 0;
  throws.forEach((phase, k) => {
    for (const bank of [-45, 45]) {
      n++;
      const z = -0.2 + k * 0.1 + (bank > 0 ? 0.02 : 0);
      objects.push({ id: `p${n}`, type: "cylinder", radius: 0.045, height: 0.05, at: [0, 0.2, z] });
      objects.push({ id: `r${n}`, type: "box", size: [0.02, 0.15, 0.01], at: [0, 0.1, z] });
      parts.push({
        id: `p${n}`,
        piston: { crank: "crank", throw: 0.043, length: 0.15, bank, phase, rod: `r${n}` },
      });
    }
  });
  return { v: 1, title: "V8", objects, motion: { v: 1, parts } };
}

const dist = (a: readonly number[], b: readonly number[]): number =>
  Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0), (a[2] ?? 0) - (b[2] ?? 0));

describe("validator (tool mode)", () => {
  test("a valid fan + door + drawer validates; motion is kept on the spec", () => {
    const spec = ok(
      simple({
        v: 1,
        parts: [
          FAN,
          DOOR,
          { id: "drawer", slide: { dir: [0, 0, 1], from: 0, to: 0.4, seconds: 3 } },
        ],
      }),
    );
    expect(spec.motion?.parts.map((p) => p.id)).toEqual(["fan", "door", "drawer"]);
  });

  test("the guide's example validates with no notes (it cannot drift)", () => {
    const r = validateScene(MOTION_EXAMPLE, { mode: "tool" });
    expect(r.ok && r.notes).toEqual([]);
    expect(MOTION_GUIDE).toContain(JSON.stringify(MOTION_EXAMPLE));
  });

  test("a nested id names its parent and says to move it out", () => {
    const e = errs(
      simple({
        v: 1,
        parts: [{ id: "inner", spin: { pivot: [0, 0, 0], axis: [0, 1, 0], rpm: 1 } }],
      }),
    );
    expect(e[0]).toContain('"inner" is inside the children of "g"');
    expect(e[0]).toContain('move it out to the top-level "objects" list');
    expect(e.at(-1)).toBe(MOTION_POINTER);
  });

  test("an unknown id lists the known ones", () => {
    const e = errs(
      simple({
        v: 1,
        parts: [{ id: "nope", spin: { pivot: [0, 0, 0], axis: [0, 1, 0], rpm: 1 } }],
      }),
    );
    expect(e[0]).toContain('"nope" is not a top-level object id');
    expect(e[0]).toContain("fan, door, drawer");
  });

  test("motion + physics → one error with the fix", () => {
    const e = errs(simple({ v: 1, parts: [FAN] }, { physics: { v: 1, bodies: [{ id: "door" }] } }));
    expect(e.some((m) => m.includes("motion OR physics, keep one"))).toBe(true);
  });

  const cases: [string, unknown, string][] = [
    ["not an object", 3, "motion: an object like"],
    [
      "sent as a string (the stringified-objects class)",
      '{"v":1,"parts":[]}',
      "motion: arrived as a string — send the object itself",
    ],
    ["wrong v", { v: 2, parts: [FAN] }, "motion.v: must be 1"],
    ["no parts", { v: 1, parts: [] }, "motion.parts: a non-empty array"],
    ["too many parts", { v: 1, parts: Array.from({ length: 65 }, () => FAN) }, "the cap is 64"],
    ["unknown key", { v: 1, parts: [FAN], speed: 2 }, "motion.speed: unknown key"],
    ["two verbs", { v: 1, parts: [{ ...FAN, swing: DOOR.swing }] }, "exactly one of spin, swing"],
    ["moves twice", { v: 1, parts: [FAN, FAN] }, '"fan" moves twice'],
    [
      "rpm over cap",
      { v: 1, parts: [{ id: "fan", spin: { ...FAN.spin, rpm: 20001 } }] },
      "-20000 to 20000",
    ],
    [
      "zero axis",
      { v: 1, parts: [{ id: "fan", spin: { ...FAN.spin, axis: [0, 0, 0] } }] },
      "not all 0",
    ],
    [
      "rpm and follow",
      { v: 1, parts: [{ id: "fan", spin: { ...FAN.spin, follow: "door", ratio: 1 } }] },
      'exactly one of "rpm"',
    ],
    [
      "seconds too short",
      { v: 1, parts: [{ id: "door", swing: { ...DOOR.swing, seconds: 0.1 } }] },
      "0.2 to 120",
    ],
    [
      "follow a non-spin",
      {
        v: 1,
        parts: [
          DOOR,
          { id: "fan", spin: { pivot: [0, 0, 0], axis: [0, 1, 0], follow: "door", ratio: 1 } },
        ],
      },
      '"door" is not a spin part',
    ],
    [
      "follow loop",
      {
        v: 1,
        parts: [
          { id: "fan", spin: { pivot: [0, 0, 0], axis: [0, 1, 0], follow: "door", ratio: 1 } },
          { id: "door", spin: { pivot: [0, 0, 0], axis: [0, 1, 0], follow: "fan", ratio: 1 } },
        ],
      },
      "a loop or a chain deeper than 4",
    ],
    [
      "geared over the rpm cap",
      {
        v: 1,
        parts: [
          { id: "fan", spin: { ...FAN.spin, rpm: 10000 } },
          { id: "door", spin: { pivot: [0, 0, 0], axis: [0, 1, 0], follow: "fan", ratio: 3 } },
        ],
      },
      "over 20000",
    ],
    [
      "length ≤ throw",
      {
        v: 1,
        parts: [
          FAN,
          { id: "door", piston: { crank: "fan", throw: 0.1, length: 0.1, bank: 0, phase: 0 } },
        ],
      },
      "longer than throw",
    ],
    [
      "piston on a non-spin crank",
      {
        v: 1,
        parts: [
          DOOR,
          { id: "fan", piston: { crank: "door", throw: 0.1, length: 0.3, bank: 0, phase: 0 } },
        ],
      },
      "is not a spin part — give the crankshaft",
    ],
    [
      "rod that moves on its own",
      {
        v: 1,
        parts: [
          FAN,
          DOOR,
          {
            id: "drawer",
            piston: { crank: "fan", throw: 0.1, length: 0.3, bank: 0, phase: 0, rod: "door" },
          },
        ],
      },
      "also has its own motion",
    ],
    [
      "rod nested in a group",
      {
        v: 1,
        parts: [
          FAN,
          {
            id: "drawer",
            piston: { crank: "fan", throw: 0.1, length: 0.3, bank: 0, phase: 0, rod: "inner" },
          },
        ],
      },
      'inside the children of "g"',
    ],
  ];
  for (const [name, motion, want] of cases) {
    test(`${name} → an error with its fix + the pointer`, () => {
      const e = errs(simple(motion));
      expect(e.some((m) => m.includes(want))).toBe(true);
      expect(e.at(-1)).toBe(MOTION_POINTER);
    });
  }

  test("a rod shared by two pistons is refused", () => {
    const raw = v8();
    const parts = (raw.motion as { parts: { piston?: { rod?: string } }[] }).parts;
    const second = parts[2]?.piston;
    if (second) second.rod = "r1";
    expect(errs(raw).some((m) => m.includes('"r1" is already the rod of "p1"'))).toBe(true);
  });

  test("crank pins drawn off their phase → a NOTE, not an error", () => {
    const raw = MOTION_EXAMPLE as unknown as Raw;
    const wrong = JSON.parse(JSON.stringify(raw)) as Raw;
    const crank = (wrong.objects as Raw[])[1] as { children: Raw[] };
    const pin = crank.children[1];
    if (pin) pin.at = [0, -0.03, -0.06];
    const r = validateScene(wrong, { mode: "tool" });
    expect(r.ok).toBe(true);
    expect(r.ok && r.notes.some((n) => n.includes('crank pin of "p1"'))).toBe(true);
  });
});

describe("base path unchanged, canonical, client mode", () => {
  test("a scene without motion keeps its bytes (motion absent from the canonical)", () => {
    const raw = simple(undefined);
    expect(canonicalSceneJson(ok(raw))).not.toContain("motion");
  });

  test("canonical: motion LAST, fixed key order, unknown keys stripped (client), round-trips", () => {
    const spec = ok(
      simple({
        v: 1,
        parts: [{ spin: { rpm: 120, axis: [0, 1, 0], pivot: [0, 2.5, 0] }, id: "fan" }],
      }),
    );
    const json = canonicalSceneJson(spec);
    expect(
      json.endsWith(
        '"motion":{"v":1,"parts":[{"id":"fan","spin":{"pivot":[0,2.5,0],"axis":[0,1,0],"rpm":120}}]}}',
      ),
    ).toBe(true);
    const again = ok(JSON.parse(json), "client");
    expect(canonicalSceneJson(again)).toBe(json);
    const stray = ok(simple({ v: 1, parts: [{ ...FAN, extra: 1 }], x: 2 }), "client");
    expect(canonicalSceneJson(stray)).toBe(json);
  });

  test("client: a newer motion.v → drawn static, `newer`", () => {
    const r = validateScene(simple({ v: 2, parts: [FAN] }), { mode: "client" });
    expect(r.ok && r.motionDropped).toBe("newer");
    expect(r.ok && r.spec.motion).toBeUndefined();
  });

  test("client: an invalid block → drawn static, `invalid`, never an error", () => {
    const r = validateScene(simple({ v: 1, parts: [{ id: "nope", spin: {} }] }), {
      mode: "client",
    });
    expect(r.ok && r.motionDropped).toBe("invalid");
  });

  test("client: motion + physics → physics wins, motion dropped `invalid`", () => {
    const r = validateScene(
      simple({ v: 1, parts: [FAN] }, { physics: { v: 1, bodies: [{ id: "door" }] } }),
      {
        mode: "client",
      },
    );
    expect(r.ok && r.spec.physics !== undefined && r.spec.motion === undefined).toBe(true);
    expect(r.ok && r.motionDropped).toBe("invalid");
  });

  test("summary and a11y say it moves, how fast and how slowed", () => {
    const spec = ok(v8());
    expect(summarizeScene(spec).line).toContain("motion: 9 parts");
    expect(sceneA11y(spec, summarizeScene(spec), "it")).toContain(
      "in movimento, 3000 giri al minuto, rallentato 25 volte",
    );
    expect(sceneA11y(spec, summarizeScene(spec), "en")).toContain(
      "in motion, 3000 rpm, slowed 25 times",
    );
  });
});

describe("poses (closed forms)", () => {
  test("the V8 property: travel = 2·throw, rod = length at every step, TDCs 90° apart in phase order", () => {
    const spec = ok(v8());
    const m = spec.motion;
    if (m === undefined) throw new Error("no motion");
    const pistons = m.parts.filter((p) => p.piston !== undefined);
    expect(pistons.length).toBe(8);
    const steps = 720;
    const rev = 60 / 3000; // one revolution in seconds
    const tdc = new Map<string, number>();
    for (const p of pistons) {
      const pi = p.piston;
      if (pi === undefined) continue;
      const axial = (spec.objects.find((o) => o.id === p.id)?.at ?? [0, 0, 0])[2] ?? 0;
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      let best = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < steps; i++) {
        const t = (rev * i) / steps;
        const s = pistonState(m, pi, t, axial);
        if (s === null) throw new Error("no state");
        const x = dist(s.wristpin, [0, 0, axial]);
        expect(Math.abs(dist(s.wristpin, s.crankpin) - pi.length)).toBeLessThan(1e-9);
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
        if (x > best) {
          best = x;
          tdc.set(p.id, (360 * i) / steps);
        }
      }
      expect(Math.abs(hi - lo - 2 * pi.throw)).toBeLessThan(1e-9);
    }
    // TDC crank angle = bank − phase (mod 360): distinct, 90° multiples, as the phases imply.
    for (const p of pistons) {
      const pi = p.piston;
      if (pi === undefined) continue;
      const want = (((pi.bank - pi.phase) % 360) + 360) % 360;
      expect(tdc.get(p.id)).toBeCloseTo(want, 6);
    }
    const order = [...tdc.values()].map((a) => Math.round(a) % 90);
    expect(order.every((r) => r === 45)).toBe(true); // banks ±45: every TDC on a 90° grid
    // Per revolution: two TDCs every 90° (one firing, one overlap, in a 4-stroke).
    const counts = new Map<number, number>();
    for (const a of tdc.values()) counts.set(Math.round(a), (counts.get(Math.round(a)) ?? 0) + 1);
    expect([...counts.keys()].sort((a, b) => a - b)).toEqual([45, 135, 225, 315]);
    expect([...counts.values()].every((c) => c === 2)).toBe(true);
  });

  test("the rod pose sits between the two pins (centre + direction)", () => {
    const spec = ok(v8());
    const poses = motionPoses(spec, 0.0037);
    const idx = (id: string) => spec.objects.findIndex((o) => o.id === id);
    const piston = poses.find((p) => p.index === idx("p3"));
    const rod = poses.find((p) => p.index === idx("r3"));
    const m = spec.motion;
    const pi = m?.parts.find((p) => p.id === "p3")?.piston;
    if (!piston || !rod || !m || !pi) throw new Error("missing");
    const s = pistonState(m, pi, 0.0037, spec.objects[idx("p3")]?.at?.[2] ?? 0);
    if (s === null) throw new Error("no state");
    expect(dist(piston.position, s.wristpin)).toBeLessThan(1e-12);
    expect(
      dist(rod.position, [
        (s.crankpin[0] + s.wristpin[0]) / 2,
        (s.crankpin[1] + s.wristpin[1]) / 2,
        (s.crankpin[2] + s.wristpin[2]) / 2,
      ]),
    ).toBeLessThan(1e-12);
  });

  test("gears: the follower turns opposite at the teeth ratio", () => {
    const spec = ok(MOTION_EXAMPLE);
    const idx = (id: string) => spec.objects.findIndex((o) => o.id === id);
    const angleZ = (t: number, id: string): number => {
      const q = motionPoses(spec, t).find((p) => p.index === idx(id))?.quaternion;
      if (!q) throw new Error("no pose");
      // rotate = [90,0,0] at rest; the extra spin is about world z: compare the
      // image of local +x, which stays in the xy plane.
      const [x, y, z, w] = q;
      const vx = 1 - 2 * (y * y + z * z);
      const vy = 2 * (x * y + w * z);
      return Math.atan2(vy, vx) * (180 / Math.PI);
    };
    const t = 0.002; // crank 600 rpm → 7.2° ; gearA ratio 1 ; gearB ratio -2
    expect(angleZ(t, "gearA")).toBeCloseTo(7.2, 6);
    expect(angleZ(t, "gearB")).toBeCloseTo(-14.4, 6);
  });

  test("a swing is at `from` at t = 0 and at `to` at seconds/2; a slide likewise", () => {
    const spec = ok(
      simple({
        v: 1,
        parts: [DOOR, { id: "drawer", slide: { dir: [0, 0, 2], from: 0, to: 0.4, seconds: 3 } }],
      }),
    );
    const door = (t: number) => motionPoses(spec, t).find((p) => p.index === 1);
    const drawer = (t: number) => motionPoses(spec, t).find((p) => p.index === 2);
    expect(dist(door(0)?.position ?? [], [0, 1.05, 1])).toBeLessThan(1e-12);
    // 90° about +y through the hinge at x=0.45: the centre (0,·,1) goes to (0.45, ·, 1.45).
    expect(dist(door(2)?.position ?? [], [0.45, 1.05, 1.45])).toBeLessThan(1e-9);
    expect(dist(drawer(0)?.position ?? [], [2, 0.5, 0])).toBeLessThan(1e-12);
    expect(dist(drawer(1.5)?.position ?? [], [2, 0.5, 0.4])).toBeLessThan(1e-12);
  });

  test("frozen ids (a hidden crank) keep their pistons at t = 0", () => {
    const spec = ok(v8());
    const at0 = motionPoses(spec, 0);
    expect(motionPoses(spec, 0.003, new Set(["crank"]))).toEqual(at0);
    expect(motionPoses(spec, 0.003)).not.toEqual(at0);
  });

  test("motionTimeScale: real time up to 120 rpm, snapped below (3000 → 1/25, 20000 → 1/200)", () => {
    const at = (rpm: number) =>
      motionTimeScale(ok(simple({ v: 1, parts: [{ id: "fan", spin: { ...FAN.spin, rpm } }] })));
    expect(at(120)).toBe(1);
    expect(at(-120)).toBe(1);
    expect(at(200)).toBe(1 / 2);
    expect(at(3000)).toBe(1 / 25);
    expect(at(20000)).toBe(1 / 200);
    expect(motionTimeScale(ok(simple(undefined)))).toBe(1);
  });
});
