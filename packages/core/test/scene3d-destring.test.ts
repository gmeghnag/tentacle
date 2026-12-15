/**
 * docs/fix/scene3d-stringified-objects.md: the model sometimes sends `objects`
 * as a JSON string (that may also hold the rest of the scene). The pure decode
 * recovers it, says so in a note, and never touches anything else.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SCENE3D_CAPS,
  canonicalSceneJson,
  decodeStringifiedFields,
  validateScene,
  validateSceneCall,
} from "../src/scene3d/index.ts";

const FIX = join(import.meta.dir, "fixtures/scene3d/stringified");
const swallowing = JSON.parse(readFileSync(join(FIX, "swallowing.json"), "utf8")) as Record<
  string,
  unknown
>;

const box = { id: "b", type: "box", size: [1, 1, 1], at: [0, 0.5, 0], material: "m" };

describe("decodeStringifiedFields", () => {
  test("a string that swallowed the rest of the scene is re-wrapped and merged", () => {
    const d = decodeStringifiedFields(swallowing);
    expect(Array.isArray(d.input.objects)).toBe(true);
    expect((d.input.objects as unknown[]).length).toBe(2);
    expect(Object.keys(d.input).sort()).toEqual(
      ["lights", "materials", "objects", "title", "units", "v", "variants"].sort(),
    );
    expect(d.input.title).toBe("Desk");
    expect(d.notes.length).toBe(1);
    expect(d.notes[0]).toContain("arrived as a string");
    const r = validateScene(d.input, { mode: "tool" });
    expect(r.ok).toBe(true);
  });

  test("a plain stringified array is decoded with a note", () => {
    const d = decodeStringifiedFields({ v: 1, objects: JSON.stringify([box]) });
    expect(d.input.objects).toEqual([box]);
    expect(d.notes[0]).toContain("send the array itself");
  });

  test("an unparseable string is left unchanged, no note", () => {
    const input = { v: 1, objects: '[{"id":"b", "type":' };
    const d = decodeStringifiedFields(input);
    expect(d.input.objects).toBe(input.objects);
    expect(d.notes).toEqual([]);
  });

  test("a string that parses to a non-array is left unchanged", () => {
    for (const s of ["{}", "5", '"x"', "null"]) {
      const input = { v: 1, objects: s };
      const d = decodeStringifiedFields(input);
      expect(d.input.objects).toBe(s);
      expect(d.notes).toEqual([]);
    }
  });

  test("a key the outer input already has blocks the re-wrap", () => {
    const input = {
      v: 1,
      materials: { m: { color: "#fff" } },
      objects: `[${JSON.stringify(box)}],"materials":{"m":{"color":"#000"}}}`,
    };
    const d = decodeStringifiedFields(input);
    expect(d.input.objects).toBe(input.objects);
    expect(d.notes).toEqual([]);
  });

  test("a wrong-typed objects inside the re-wrap is unrecoverable", () => {
    const d = decodeStringifiedFields({ v: 1, objects: '5,"title":"x"}' });
    expect(typeof d.input.objects).toBe("string");
  });

  test("an oversized string is never parsed", () => {
    const big = `[${JSON.stringify(box)}${`,${JSON.stringify(box)}`.repeat(SCENE3D_CAPS.maxBytes / 20)}]`;
    expect(big.length).toBeGreaterThan(SCENE3D_CAPS.maxBytes);
    const d = decodeStringifiedFields({ v: 1, objects: big });
    expect(d.input.objects).toBe(big);
    expect(d.notes).toEqual([]);
  });

  test("a stringified variants array is decoded; a junk one is left alone", () => {
    const variants = [{ name: "A", show: ["b"] }];
    const d = decodeStringifiedFields({ v: 1, objects: [box], variants: JSON.stringify(variants) });
    expect(d.input.variants).toEqual(variants);
    expect(d.notes[0]).toContain("variants");
    const junk = decodeStringifiedFields({ v: 1, objects: [box], variants: "nope" });
    expect(junk.input.variants).toBe("nope");
    expect(junk.notes).toEqual([]);
  });

  describe("a version sent as a string (docs/fix/scene3d-version-string.md)", () => {
    const scene = (v: unknown): Record<string, unknown> => ({
      v,
      title: "Block",
      units: "m",
      objects: [box],
      materials: { m: { color: "#888888" } },
    });

    test('"1", "1.0" and "1.000" become the number 1, with a note; the input is not mutated', () => {
      for (const s of ["1", "1.0", "1.000"]) {
        const input = scene(s);
        const d = decodeStringifiedFields(input);
        expect(d.input.v).toBe(1);
        expect(d.input).not.toBe(input);
        expect(input.v).toBe(s);
        expect(d.notes.length).toBe(1);
        expect(d.notes[0]).toContain(`arrived as the string "${s}"`);
        expect(d.notes[0]).toContain("number 1");
        expect(validateScene(d.input, { mode: "tool" }).ok).toBe(true);
      }
    });

    test("anything else is left unchanged, with no note", () => {
      for (const v of ["2", "2.0", "one", "1.5", " 1", "01", "1e0", "", 1, 2, null, [1], {}]) {
        const input = scene(v);
        const d = decodeStringifiedFields(input);
        expect(d.input.v).toBe(v);
        expect(d.notes).toEqual([]);
        expect(d.input).toBe(input);
      }
    });

    test("with a stringified objects both repairs apply and the notes accumulate", () => {
      const d = decodeStringifiedFields({
        v: "1",
        title: "B",
        materials: { m: { color: "#888888" } },
        objects: JSON.stringify([box]),
      });
      expect(d.input.v).toBe(1);
      expect(d.input.objects).toEqual([box]);
      expect(d.notes.length).toBe(2);
      expect(validateScene(d.input, { mode: "tool" }).ok).toBe(true);
    });
  });

  test("arrays and objects are never touched", () => {
    const input = { v: 1, objects: [box], variants: [{ name: "A" }] };
    const d = decodeStringifiedFields(input);
    expect(d.input).toBe(input);
    expect(d.notes).toEqual([]);
  });
});

/**
 * docs/fix/scene3d-repaired-scene-rows.md: the rows derive their scene from the
 * stored raw args with the SAME repair the tool applies, so a call the tool
 * accepted after a repair is never a plain row. The result is still validated in
 * `client` mode: nothing wider than the two repairs is accepted.
 */
describe("validateSceneCall", () => {
  const FIXTURES = join(import.meta.dir, "fixtures/scene3d/stringified");
  const fixture = (file: string): Record<string, unknown> =>
    JSON.parse(readFileSync(join(FIXTURES, file), "utf8")) as Record<string, unknown>;

  test("both repaired fixtures validate, with the canonical `v`:1", () => {
    for (const [file, title] of [
      ["string-version.json", "Block"],
      ["swallowing.json", "Desk"],
    ] as const) {
      const r = validateSceneCall(fixture(file));
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(r.spec.title).toBe(title);
      expect((JSON.parse(canonicalSceneJson(r.spec)) as { v?: unknown }).v).toBe(1);
    }
  });

  test("client mode stays strict: a version the repair does not cover is refused, not newer", () => {
    for (const v of ["2", "2.0", " 1", "01", "1.5"]) {
      const r = validateSceneCall({ ...fixture("string-version.json"), v });
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.reason).toBeUndefined();
    }
  });

  test("a scene that stays invalid after the repair is refused", () => {
    const r = validateSceneCall({
      v: "1",
      title: "Block",
      units: "m",
      objects: [{ id: "b", type: "box" }],
      materials: { m: { color: "#888888" } },
    });
    expect(r.ok).toBe(false);
  });

  test("non-object arguments are validated as is and never throw", () => {
    for (const raw of [[], "x", 42, null, undefined, true]) {
      const r = validateSceneCall(raw);
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.errors.length).toBeGreaterThan(0);
    }
  });
});
