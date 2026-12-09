/** scene3d canonical form + summary line. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type SceneSpec,
  canonicalSceneJson,
  sceneSpecBytes,
  summarizeScene,
  validateScene,
} from "../src/scene3d/index.ts";

const FIX = join(import.meta.dir, "fixtures/scene3d/valid");
const spec = (raw: unknown): SceneSpec => {
  const r = validateScene(raw);
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return r.spec;
};
const fixture = (f: string): unknown => JSON.parse(readFileSync(join(FIX, f), "utf8"));

describe("canonical", () => {
  test("idempotent: canonical(parse(canonical(x))) === canonical(x) for every fixture", () => {
    for (const f of [
      "balcony-qwen4.json",
      "balcony-sonnet.json",
      "staircase-qwen4.json",
      "vases-qwen4.json",
    ]) {
      const c = canonicalSceneJson(spec(fixture(f)));
      expect(canonicalSceneJson(spec(JSON.parse(c)))).toBe(c);
    }
  });
  test("key-order independent (materials and object keys)", () => {
    const a = {
      v: 1,
      title: "t",
      objects: [{ type: "box", size: [1, 1, 1], id: "a", material: "x" }],
      materials: { x: { color: "#fff" }, b: { color: "#000", roughness: 0.5 } },
    };
    const b = {
      materials: { b: { roughness: 0.5, color: "#000" }, x: { color: "#fff" } },
      objects: [{ id: "a", material: "x", size: [1, 1, 1], type: "box" }],
      title: "t",
      v: 1,
    };
    expect(canonicalSceneJson(spec(a))).toBe(canonicalSceneJson(spec(b)));
  });
  test("-0 → 0 and 1e-9 noise rounds away; 4 decimals kept", () => {
    const c = canonicalSceneJson(
      spec({
        v: 1,
        title: "t",
        objects: [{ type: "box", size: [1.00000001, 1, 1], at: [-0, 0.123456, 1e-9] }],
      }),
    );
    expect(c).toContain('"at":[0,0.1235,0]');
    expect(c).toContain('"size":[1,1,1]');
    expect(c).not.toContain("-0");
  });
  test("no whitespace, UTF-8 byte length", () => {
    const s = spec({ v: 1, title: "Scalà — è", objects: [{ type: "box", size: [1, 1, 1] }] });
    expect(canonicalSceneJson(s)).not.toMatch(/\s(?=[{"[])/);
    expect(sceneSpecBytes(s)).toBe(new TextEncoder().encode(canonicalSceneJson(s)).length);
    expect(sceneSpecBytes(s)).toBeGreaterThan(canonicalSceneJson(s).length);
  });
});

describe("summary", () => {
  test("the line, plural forms, size of the visible base", () => {
    const s = spec({
      v: 1,
      title: "Balcony",
      objects: [
        { type: "box", size: [4.2, 1.3, 2.6], at: [0, 0.65, 0] },
        { type: "box", size: [1, 9, 1], hidden: true },
      ],
      variants: [{ name: "A" }, { name: "B" }],
    });
    const r = summarizeScene(s);
    expect(r.line).toBe('Scene "Balcony": 2 objects, 2 variants, 4.2 × 1.3 × 2.6 m');
    expect(r).toMatchObject({ objects: 2, variants: 2 });
    expect(r.size?.map((n) => Number(n.toFixed(2)))).toEqual([4.2, 1.3, 2.6]);
  });
  test("children count; one object, no variants, notes appended", () => {
    const s = spec({
      v: 1,
      title: "t",
      objects: [{ type: "group", children: [{ type: "box", size: [1, 1, 1] }] }],
    });
    expect(summarizeScene(s).objects).toBe(2);
    const one = spec({ v: 1, title: "t", objects: [{ type: "sphere", radius: 0.5 }] });
    expect(summarizeScene(one, { notes: ["a", "b"] }).line).toBe(
      'Scene "t": 1 object, 1 × 1 × 1 m. Notes: a; b',
    );
  });
  test("nothing visible → no size", () => {
    const s = spec({ v: 1, title: "t", objects: [{ type: "box", size: [1, 1, 1], hidden: true }] });
    const r = summarizeScene(s);
    expect(r.size).toBeNull();
    expect(r.line).toBe('Scene "t": 1 object');
  });
});
