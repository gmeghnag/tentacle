/**
 * scene3d validator (docs/feat/scene3d-core.md, S1): the bench's known answers
 * (fixtures copied from the S0 run), every limit, the two modes, and the S0 fix
 * list (combined presets, measures tied to objects, walls).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { validateScene } from "../src/scene3d/index.ts";

const FIX = join(import.meta.dir, "fixtures/scene3d");
const load = (dir: string, f: string): unknown =>
  JSON.parse(readFileSync(join(FIX, dir, f), "utf8"));

// biome-ignore lint/suspicious/noExplicitAny: scene fixtures are mutated freely
type Any = Record<string, any>;
const base = (): Any => ({
  v: 1,
  title: "T",
  objects: [{ id: "a", type: "box", size: [1, 1, 1], at: [0, 0.5, 0], material: "m" }],
  materials: { m: { color: "#ffffff" } },
});
const errorsOf = (raw: unknown, mode: "tool" | "client" = "tool"): string[] => {
  const r = validateScene(raw, { mode });
  return r.ok ? [] : r.errors;
};

describe("known answers from the S0 bench", () => {
  for (const f of readdirSync(join(FIX, "valid"))) {
    test(`valid: ${f}`, () => {
      const r = validateScene(load("valid", f));
      expect(r.ok).toBe(true);
    });
  }
  test('the " ferro" miss gets its dedicated sentence, and only it', () => {
    expect(errorsOf(load("invalid", "ferro-space.json"))).toEqual([
      `objects[1].material: ' ferro' has a stray space — write "ferro"`,
    ]);
  });
});

describe("hand-broken scenes: each error carries its fix", () => {
  const cases: [string, (s: Any) => void, RegExp][] = [
    [
      "missing material",
      (s) => {
        s.objects[0].material = "wood";
      },
      /objects\[0\]\.material: "wood" is not in materials — .*use one of m/,
    ],
    [
      "duplicate id",
      (s) => s.objects.push({ ...s.objects[0] }),
      /objects\[1\]\.id: "a" is used twice/,
    ],
    [
      "show unknown id",
      (s) => {
        s.variants = [{ name: "X", show: ["nope"] }];
      },
      /variants\[0\]\.show: "nope" is not an object id — give that object "id":"nope"/,
    ],
    [
      "65-point profile",
      (s) =>
        s.objects.push({
          type: "extrusion",
          depth: 1,
          profile: Array.from({ length: 65 }, (_, i) => [i, i % 2]),
        }),
      /objects\[1\]\.profile: 3–64 points/,
    ],
    [
      "segments 200",
      (s) => s.objects.push({ type: "sphere", radius: 1, segments: 200 }),
      /objects\[1\]\.segments: a whole number from 3 to 64/,
    ],
    [
      "NaN coordinate",
      (s) => {
        s.objects[0].at = [0, Number.NaN, 0];
      },
      /objects\[0\]\.at: 3 numbers in metres/,
    ],
    [
      "beyond 10 km",
      (s) => {
        s.objects[0].at = [0, 20000, 0];
      },
      /objects\[0\]\.at: 3 numbers in metres/,
    ],
    [
      "texture key",
      (s) => {
        s.materials.m.map = "x.png";
      },
      /materials\.m\.map: unknown key .*no textures/,
    ],
    [
      "position alias",
      (s) => {
        s.objects[0] = { ...s.objects[0], at: undefined, position: [0, 0, 0] };
      },
      /objects\[0\]\.position: unknown key — use "at"/,
    ],
    [
      "unknown primitive",
      (s) => s.objects.push({ type: "torus" }),
      /objects\[1\]\.type: "torus" is not a primitive/,
    ],
    [
      "unknown preset",
      (s) => {
        s.lights = { preset: "dawn" };
      },
      /lights\.preset: "dawn" is not a preset — use one of day, evening, night, studio/,
    ],
    [
      "Default variant",
      (s) => {
        s.variants = [{ name: "default" }];
      },
      /base scene is already the default button/,
    ],
    [
      "duplicate variant name",
      (s) => {
        s.variants = [{ name: "Sera" }, { name: "sera" }];
      },
      /variants\[1\]\.name: "sera" is used twice/,
    ],
    [
      "13 variants",
      (s) => {
        s.variants = Array.from({ length: 13 }, (_, i) => ({ name: `v${i}` }));
      },
      /variants: an array of at most 12/,
    ],
    [
      "51 labels",
      (s) => {
        s.labels = Array.from({ length: 51 }, () => ({ at: [0, 0, 0], text: "x" }));
      },
      /labels: an array of at most 50/,
    ],
    [
      "text over 80",
      (s) => {
        s.labels = [{ at: [0, 0, 0], text: "x".repeat(81) }];
      },
      /labels\[0\]\.text: a text of 1–80/,
    ],
    [
      "9 extra lights",
      (s) => {
        s.lights = { extra: Array.from({ length: 9 }, () => ({ type: "point", at: [0, 1, 0] })) };
      },
      /lights\.extra: up to 8 lights/,
    ],
    [
      "for unknown id",
      (s) => {
        s.labels = [{ at: [0, 0, 0], text: "x", for: "ghost" }];
      },
      /labels\[0\]\.for: "ghost" is not an object id/,
    ],
  ];
  for (const [name, mutate, re] of cases) {
    test(name, () => {
      const s = base();
      mutate(s);
      const errs = errorsOf(s);
      expect(errs.some((e) => re.test(e))).toBe(true);
    });
  }

  test("501 objects → the cap error says how many to drop", () => {
    const s = base();
    s.objects = Array.from({ length: 501 }, () => ({ type: "box", size: [1, 1, 1] }));
    expect(errorsOf(s)).toContain(
      "objects: 501 objects (children included), the cap is 500 — merge or drop 1",
    );
  });

  test("nesting: 8 levels pass, the 9th is an error", () => {
    const nest = (levels: number): Any => {
      let node: Any = { type: "box", size: [1, 1, 1] };
      for (let i = 1; i < levels; i++) node = { type: "group", children: [node] };
      return node;
    };
    const ok = base();
    ok.objects = [nest(8)];
    expect(validateScene(ok).ok).toBe(true);
    const deep = base();
    deep.objects = [nest(9)];
    expect(errorsOf(deep).some((e) => e.includes("groups nest at most 8 deep"))).toBe(true);
  });

  test("the whole list at once, each with its fix (full list)", () => {
    const s = base();
    s.title = "";
    s.objects = [
      { id: "a", type: "box", size: [1, 1, 1], position: [0, 0, 0], material: "wood" },
      { id: "a", type: "cylinder", radius: -1, height: 1 },
    ];
    s.variants = [{ name: "X", show: ["zz"] }];
    expect(errorsOf(s)).toEqual([
      'title: a short text (1–80 chars), e.g. "Balcony"',
      'objects[0].position: unknown key — use "at"',
      'objects[0].material: "wood" is not in materials — define it there or use one of m',
      'objects[1].id: "a" is used twice — ids must be unique',
      "objects[1].radius: a positive number in metres, e.g. 0.35",
      'variants[0].show: "zz" is not an object id — give that object "id":"zz" or use one of a',
    ]);
  });

  test("non-object input and absurd shapes never throw", () => {
    for (const raw of [
      null,
      7,
      "x",
      [],
      { v: 1, title: "t", objects: "no" },
      { v: 1, title: "t", objects: [null, 3, []] },
    ]) {
      expect(() => validateScene(raw)).not.toThrow();
      expect(validateScene(raw).ok).toBe(false);
    }
  });

  test("a 2 000 000-element objects array is counted, not walked", () => {
    const s = base();
    s.objects = new Array(2_000_000).fill(0);
    const t0 = Date.now();
    const errs = errorsOf(s);
    expect(errs.some((e) => e.startsWith("objects: "))).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  test("triangle cap", () => {
    const s = base();
    s.objects = Array.from({ length: 60 }, () => ({ type: "sphere", radius: 1, segments: 64 }));
    expect(errorsOf(s).some((e) => e.includes("triangles, the cap is 200000"))).toBe(true);
  });
});

describe("the 64 KiB cap is measured on the canonical bytes", () => {
  test("a pretty-printed scene over the cap whose canonical form fits is accepted", () => {
    const s = base();
    s.objects = Array.from({ length: 300 }, (_, i) => ({
      type: "box",
      size: [1, 1, 1],
      at: [i, 0.5, 0],
    }));
    const pretty = JSON.stringify(s, null, 12);
    expect(pretty.length).toBeGreaterThan(65536);
    expect(validateScene(JSON.parse(pretty)).ok).toBe(true);
  });
  test("over the cap in canonical bytes → the error names the bytes to cut", () => {
    const s = base();
    s.objects = Array.from({ length: 450 }, (_, i) => ({
      type: "extrusion",
      depth: 1,
      profile: Array.from({ length: 10 }, (_, j) => [i + j * 0.123456, j * 0.5]),
    }));
    const errs = errorsOf(s);
    expect(
      errs.some((e) =>
        /^scene is \d+ bytes, over the 65536 cap: cut \d+ bytes \(fewer objects, shorter profiles\)$/.test(
          e,
        ),
      ),
    ).toBe(true);
  });
});

describe("modes", () => {
  const messy = (): Any => {
    const s = base();
    s.extra = 1;
    s.objects.push({ type: "torus", id: "t" }, { type: "box", size: [1, 1, 1], colour: "red" });
    s.lights = { preset: "dawn" };
    return s;
  };
  test("tool mode: the same input is errors", () => {
    expect(errorsOf(messy(), "tool").length).toBeGreaterThanOrEqual(4);
  });
  test("client mode: unknown keys stripped, unknown primitive skipped and counted, preset → day", () => {
    const r = validateScene(messy(), { mode: "client" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.skipped).toBe(1);
      expect(r.spec.objects.length).toBe(2);
      expect(r.spec.lights?.preset).toBe("day");
      expect("extra" in r.spec).toBe(false);
      expect("colour" in (r.spec.objects[1] ?? {})).toBe(false);
    }
  });
  test("client mode: a ref to a skipped object does not fail the scene", () => {
    const s = messy();
    s.variants = [{ name: "T", show: ["t"] }];
    expect(validateScene(s, { mode: "client" }).ok).toBe(true);
  });
  test("v:2 → newer in both modes (draw nothing)", () => {
    const s = base();
    s.v = 2;
    for (const mode of ["tool", "client"] as const) {
      const r = validateScene(s, { mode });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe("newer");
    }
  });
  test('client mode: a stored "v":"1" is still refused — only the tool path repairs', () => {
    const s = base();
    s.v = "1";
    const r = validateScene(s, { mode: "client" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join("\n")).toContain("v: must be the number 1");
  });
  test("client mode keeps the limits: a forged 501-object scene is refused", () => {
    const s = base();
    s.objects = Array.from({ length: 501 }, () => ({ type: "box", size: [1, 1, 1] }));
    expect(errorsOf(s, "client").length).toBeGreaterThan(0);
  });
});

describe("S0 fix list", () => {
  const variantsScene = (variants: Any[]): Any => {
    const s = base();
    s.objects.push({ id: "awn", type: "box", size: [1, 0.1, 1], at: [0, 2, 0], hidden: true });
    s.variants = variants;
    return s;
  };
  const notesOf = (raw: unknown): string[] => {
    const r = validateScene(raw);
    return r.ok ? r.notes : [`ERRORS ${r.errors.join("|")}`];
  };

  test("a variant that is the union of two others → a note, still ok", () => {
    const notes = notesOf(
      variantsScene([
        { name: "Tenda", show: ["awn"] },
        { name: "Sera", lights: { preset: "evening" } },
        { name: "Tutto", show: ["awn"], lights: { preset: "evening" } },
      ]),
    );
    expect(notes).toEqual([
      'variant "Tutto" combines "Tenda" and "Sera" — keep it only if the user asked for the combination, else remove it',
    ]);
  });
  test("a combined variant recognised by its name (`A + B`) even with different overrides", () => {
    const notes = notesOf(
      variantsScene([
        { name: "Tenda", show: ["awn"] },
        { name: "Sera", lights: { preset: "evening" } },
        { name: "Tenda + sera", show: ["awn"], lights: { preset: "night" } },
      ]),
    );
    expect(
      notes.some((n) => n.startsWith('variant "Tenda + sera" combines "Tenda" and "Sera"')),
    ).toBe(true);
  });
  test("independent variants → no note", () => {
    expect(
      notesOf(
        variantsScene([
          { name: "Tenda", show: ["awn"] },
          { name: "Sera", lights: { preset: "evening" } },
        ]),
      ),
    ).toEqual([]);
  });
  test("show of an already-visible object → note", () => {
    expect(notesOf(variantsScene([{ name: "A", show: ["a"] }]))).toEqual([
      '"a" is already visible in the base (variants[0].show)',
    ]);
  });

  test("`for` on a dimension / label is validated", () => {
    const s = variantsScene([]);
    s.dimensions = [{ from: [0, 0, 0], to: [1, 0, 0], label: "1 m", for: "awn" }];
    s.labels = [{ at: [0, 0, 0], text: "x", for: "awn" }];
    const r = validateScene(s);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.spec.dimensions?.[0]?.for).toBe("awn");
      expect(r.spec.labels?.[0]?.for).toBe("awn");
    }
    s.dimensions[0].for = "awm";
    expect(
      errorsOf(s).some((e) => e.startsWith('dimensions[0].for: "awm" is not an object id')),
    ).toBe(true);
  });
  test("a dimension without `for` lying on a hidden object → note naming the fix", () => {
    const s = variantsScene([]);
    s.dimensions = [{ from: [-0.5, 2, 0], to: [0.5, 2, 0], label: "1 m" }];
    expect(notesOf(s)).toEqual([
      'dimensions[0] looks like the measure of "awn": add "for":"awn" so it hides with it',
    ]);
    s.dimensions[0].for = "awn";
    expect(notesOf(s)).toEqual([]);
  });

  const room = (flag: boolean): Any => {
    const s = base();
    s.objects = [
      { id: "w1", type: "box", size: [4, 2.5, 0.1], at: [0, 1.25, -2], wall: flag || undefined },
      { id: "w2", type: "box", size: [0.1, 2.5, 4], at: [-2, 1.25, 0] },
      { id: "w3", type: "box", size: [0.1, 2.5, 4], at: [2, 1.25, 0] },
    ];
    s.materials = undefined;
    return s;
  };
  test("three wall-like objects, none flagged → note; flagged → none", () => {
    expect(notesOf(room(false))).toEqual([
      'looks like a room: mark its walls with "wall":true so they are cut away when they face the viewer',
    ]);
    expect(notesOf(room(true))).toEqual([]);
  });
});

describe("a stringified objects / variants (docs/fix/scene3d-stringified-objects.md)", () => {
  const asString = (): Any => ({ ...base(), objects: JSON.stringify(base().objects) });

  test("tool mode says exactly what happened and what to resend", () => {
    const line = errorsOf(asString()).find((e) => e.startsWith("objects:"));
    expect(line).toContain("arrived as a string");
    expect(line).toContain("top-level");
  });

  test("tool mode: variants as a string gets its own message", () => {
    const errs = errorsOf({ ...base(), variants: JSON.stringify([{ name: "A" }]) });
    const line = errs.find((e) => e.startsWith("variants:"));
    expect(line).toContain("arrived as a string");
    expect(line).toContain("top-level");
  });

  test("client mode keeps the generic line (a viewer never explains or repairs)", () => {
    expect(errorsOf(asString(), "client")).toContain("objects: a non-empty array of objects");
    expect(errorsOf({ ...base(), variants: "[]" }, "client")).toContain(
      "variants: an array of at most 12",
    );
  });

  test("a group's children as a string keep the generic line", () => {
    const g = { ...base(), objects: [{ type: "group", children: "[]" }] };
    expect(errorsOf(g).join("\n")).toContain("children: a non-empty array of objects");
  });
});
