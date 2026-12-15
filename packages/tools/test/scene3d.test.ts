/**
 * The `scene3d` tool (docs/feat/scene3d-core.md, S1): the result line is the
 * shared summary, every error comes back at once with `isError`, the tool is a
 * pure-data one (no permission; a valid scene is also presented as a `scene3d`
 * artifact, docs/feat/scene3d-gallery.md), and the model-facing text carries
 * the bench's rules.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ArtifactPresentInput,
  type ExecutionEnvironment,
  SCENE3D_JSON_SCHEMA,
  SCENE3D_MIME_TYPE,
  type ToolContext,
  canonicalSceneJson,
  summarizeScene,
  toolLabel,
  validateScene,
  validateSceneCall,
} from "@tentacle/core";
import { ToolRegistry } from "../src/index.ts";
import { SCENE3D_TOOL_NAME, scene3dArgumentsHint, scene3dTool } from "../src/scene3d.ts";

const env: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};
const ctx = (extra: Partial<ToolContext> = {}): ToolContext => ({
  sessionId: "s1",
  signal: new AbortController().signal,
  env,
  toolCallId: "c1",
  ...extra,
});

const SCENE = {
  v: 1,
  title: "Balcony",
  objects: [
    { id: "slab", type: "box", size: [4.2, 0.15, 1.3], at: [0, 0.075, 0] },
    { id: "awning", type: "box", size: [4.2, 0.02, 1.4], at: [0, 2.6, 0.1], hidden: true },
  ],
  variants: [{ name: "Awning", show: ["awning"] }],
};

describe("result", () => {
  test("a valid call answers with the shared summary line (one wording)", async () => {
    const reg = new ToolRegistry().register(scene3dTool);
    const result = await reg.execute(SCENE3D_TOOL_NAME, JSON.stringify(SCENE), ctx());
    expect(result.isError).toBeUndefined();
    const v = validateScene(SCENE);
    expect(v.ok).toBe(true);
    if (v.ok) expect(result.content).toBe(summarizeScene(v.spec, { notes: v.notes }).line);
    expect(result.content).toBe('Scene "Balcony": 2 objects, 1 variant, 4.2 × 0.15 × 1.3 m');
  });
  test("notes ride the line", async () => {
    const s = { ...SCENE, variants: [{ name: "A", show: ["slab"] }] };
    const result = await scene3dTool.execute(s, ctx());
    expect(result.content).toContain('. Notes: "slab" is already visible in the base');
  });
  test("every error at once, joined by newlines, isError", async () => {
    const result = await scene3dTool.execute(
      { v: 1, title: "", objects: [{ type: "torus" }, { type: "box", size: [1, 1], colour: 1 }] },
      ctx(),
    );
    expect(result.isError).toBe(true);
    const lines = result.content.split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines[0]).toStartWith("title:");
  });
  test("tool mode is strict: an unknown key is an error, not stripped", async () => {
    const result = await scene3dTool.execute({ ...SCENE, extra: 1 }, ctx());
    expect(result.isError).toBe(true);
    expect(result.content).toContain("extra: unknown top-level key");
  });
});

describe("the scene is also an artifact (docs/feat/scene3d-gallery.md)", () => {
  const spy = (fail?: Error) => {
    const calls: ArtifactPresentInput[] = [];
    const artifacts = {
      present: (i: ArtifactPresentInput) => {
        calls.push(i);
        return fail ? Promise.reject(fail) : Promise.resolve({} as never);
      },
    };
    return { calls, artifacts };
  };

  test("a valid call presents ONCE: kind, mime, callId, title, CANONICAL bytes", async () => {
    const { calls, artifacts } = spy();
    // Key order and spacing differ from the canonical form on purpose.
    const raw = {
      title: SCENE.title,
      variants: SCENE.variants,
      v: SCENE.v,
      objects: SCENE.objects,
    };
    const result = await scene3dTool.execute(raw, ctx({ artifacts }));
    expect(result.isError).toBeUndefined();
    expect(calls.length).toBe(1);
    const call = calls[0];
    const v = validateScene(raw, { mode: "tool" });
    expect(v.ok).toBe(true);
    if (call === undefined || !v.ok) return;
    expect(call.kind).toBe("scene3d");
    expect(call.mimeType).toBe(SCENE3D_MIME_TYPE);
    expect(call.callId).toBe("c1");
    expect(call.title).toBe("Balcony");
    expect(new TextDecoder().decode(call.bytes)).toBe(canonicalSceneJson(v.spec));
    expect(result.content).toBe(summarizeScene(v.spec, { notes: v.notes }).line);
  });

  test("no toolCallId: the callId falls back to the tool name", async () => {
    const { calls, artifacts } = spy();
    await scene3dTool.execute(SCENE, ctx({ artifacts, toolCallId: undefined }));
    expect(calls[0]?.callId).toBe(SCENE3D_TOOL_NAME);
  });

  test("an invalid call presents nothing", async () => {
    const { calls, artifacts } = spy();
    const result = await scene3dTool.execute({ ...SCENE, extra: 1 }, ctx({ artifacts }));
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  test("a throwing sink is a NOTE, never isError: the row still draws", async () => {
    const { calls, artifacts } = spy(new Error("store full"));
    const result = await scene3dTool.execute(SCENE, ctx({ artifacts }));
    expect(calls.length).toBe(1);
    expect(result.isError).toBeUndefined();
    expect(result.content).toStartWith('Scene "Balcony": ');
    expect(result.content).toContain(
      "Notes: not added to the gallery (the scene is still shown): store full",
    );
  });

  test("no sink (one-shot, older daemon): today's line exactly", async () => {
    const result = await scene3dTool.execute(SCENE, ctx());
    expect(result.content).toBe('Scene "Balcony": 2 objects, 1 variant, 4.2 × 0.15 × 1.3 m');
  });

  /**
   * docs/fix/scene3d-repaired-scene-rows.md, the load-bearing property: a row
   * derives the scene from the stored raw args with the SAME repair, so the
   * bytes it would hand a viewer are exactly the ones the tool presented.
   */
  test("a repaired call: the row's scene IS the presented bytes", async () => {
    const dir = join(import.meta.dir, "../../core/test/fixtures/scene3d/stringified");
    for (const file of ["string-version.json", "swallowing.json"]) {
      const raw = JSON.parse(readFileSync(join(dir, file), "utf8")) as Record<string, unknown>;
      const { calls, artifacts } = spy();
      const result = await scene3dTool.execute(raw, ctx({ artifacts }));
      expect(result.isError).toBeUndefined();
      const derived = validateSceneCall(raw);
      expect(derived.ok).toBe(true);
      const call = calls[0];
      if (!derived.ok || call === undefined) continue;
      expect(canonicalSceneJson(derived.spec)).toBe(new TextDecoder().decode(call.bytes));
    }
  });
});

describe("definition", () => {
  test("a showing tool: no permission, no resource conflicts, hand-written schema", () => {
    expect(scene3dTool.permission).toBe("none");
    const c = scene3dTool.concurrency;
    expect(typeof c === "function" ? c({}) : c).toEqual([]);
    expect(scene3dTool.jsonSchema).toBe(SCENE3D_JSON_SCHEMA);
    expect(toolLabel("scene3d")).toBe("Scene");
  });
  test("the description carries the balcony example and the bench rules", () => {
    const d = scene3dTool.description;
    expect(d).toContain('{"v":1,"title":"Balcony"');
    expect(d).toContain("One preset per view the user asked for");
    expect(d).toContain('"for"');
    expect(d).toContain('"wall":true');
    expect(d).toContain("no textures");
    // The example itself must be a valid scene, with no note (it teaches by example).
    const json = /\nExample:\n(\{.*\})\n/.exec(d)?.[1];
    expect(json).toBeDefined();
    const v = validateScene(JSON.parse(json ?? "null"));
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.notes).toEqual([]);
  });
  test("the schema offers the new keys: for, wall, English presets", () => {
    const text = JSON.stringify(SCENE3D_JSON_SCHEMA);
    expect(text).toContain('"wall"');
    expect(text).toContain('"for"');
    expect(text).toContain('"day","evening","night","studio"');
  });
});

describe("arguments hint", () => {
  test("only when the raw text wears NaN / Infinity / undefined", async () => {
    expect(scene3dArgumentsHint('{"at":[NaN,0,0]}')).toContain("NaN/Infinity are not JSON");
    expect(scene3dArgumentsHint('{"at":[Infinity,0,0]}')).toBeDefined();
    expect(scene3dArgumentsHint("{not json")).toBeUndefined();
    const reg = new ToolRegistry().register(scene3dTool);
    const bad = await reg.execute(SCENE3D_TOOL_NAME, '{"v":1,"objects":[{"at":[NaN]}]}', ctx());
    expect(bad.isError).toBe(true);
    expect(bad.content).toContain("NaN/Infinity are not JSON");
    const plain = await reg.execute(SCENE3D_TOOL_NAME, "{not json", ctx());
    expect(plain.content).toBe("invalid JSON arguments for scene3d");
  });
});

describe("the base surface is byte-identical across S5 (docs/feat/scene3d-physics.md)", () => {
  // Owner constraint 2: the physics format is loaded on demand (scene3d_physics),
  // never in the base description or schema. Measured on the branch point.
  const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
  test("description: 3431 bytes, pinned sha256", () => {
    expect(Buffer.byteLength(scene3dTool.description)).toBe(3431);
    expect(sha(scene3dTool.description)).toBe(
      "ccf093752c3e658c730abb254f5bc4ae49a9e7b097699bddd6077cefe106e6f7",
    );
  });
  test("JSON schema: 4798 bytes, pinned sha256", () => {
    const s = JSON.stringify(scene3dTool.jsonSchema);
    expect(Buffer.byteLength(s)).toBe(4798);
    expect(sha(s)).toBe("dcfe1f1911b7986a8469edf0c6214ec6bacd16d659aaaf67638154349cd6e2bb");
  });
});

describe("a stringified objects (docs/fix/scene3d-stringified-objects.md)", () => {
  const intended = {
    v: 1,
    title: "Desk",
    units: "m",
    objects: [
      { id: "top", type: "box", size: [1.4, 0.03, 0.7], at: [0, 0.725, 0], material: "wood" },
    ],
    materials: { wood: { color: "#8b5a2b" } },
    lights: { preset: "day" },
  };
  // the model closed the string late: it holds the rest of the object body
  const swallowing = (): Record<string, unknown> => ({
    v: 1,
    title: "Desk",
    units: "m",
    objects: JSON.stringify({
      objects: intended.objects,
      materials: intended.materials,
      lights: intended.lights,
    }).replace(/^\{"objects":/, ""),
  });

  test("a swallowing call is recovered: not an error, the note is on the line, bytes are canonical", async () => {
    const calls: ArtifactPresentInput[] = [];
    const artifacts = {
      present: (i: ArtifactPresentInput) => {
        calls.push(i);
        return Promise.resolve({} as never);
      },
    };
    const result = await scene3dTool.execute(swallowing(), ctx({ artifacts }));
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("arrived as a string");
    const v = validateScene(intended, { mode: "tool" });
    expect(v.ok).toBe(true);
    const call = calls[0];
    if (call === undefined || !v.ok) return;
    expect(calls.length).toBe(1);
    expect(new TextDecoder().decode(call.bytes)).toBe(canonicalSceneJson(v.spec));
  });

  test("an unrecoverable string is an error with the precise text", async () => {
    const result = await scene3dTool.execute({ v: 1, title: "D", objects: '[{"id":"a",' }, ctx());
    expect(result.isError).toBe(true);
    expect(result.content).toContain("arrived as a string");
    expect(result.content).toContain("top-level");
  });

  test("a decoded scene with another error carries the decode note too", async () => {
    const s = swallowing();
    s.bogus = 1;
    const result = await scene3dTool.execute(s, ctx());
    expect(result.isError).toBe(true);
    expect(result.content).toContain("arrived as a string");
    expect(result.content).toContain("bogus");
  });
});

describe("a version sent as a string (docs/fix/scene3d-version-string.md)", () => {
  const stringVersion = JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../core/test/fixtures/scene3d/stringified/string-version.json"),
      "utf8",
    ),
  ) as Record<string, unknown>;

  test('"v": "1" is repaired: not an error, the note is on the line, the bytes carry "v":1', async () => {
    const calls: ArtifactPresentInput[] = [];
    const artifacts = {
      present: (i: ArtifactPresentInput) => {
        calls.push(i);
        return Promise.resolve({} as never);
      },
    };
    const result = await scene3dTool.execute(stringVersion, ctx({ artifacts }));
    expect(result.isError).toBeUndefined();
    expect(result.content).toContain('arrived as the string "1"');
    const call = calls[0];
    if (call === undefined) return;
    const text = new TextDecoder().decode(call.bytes);
    expect(text).toContain('"v":1');
    expect(text).not.toContain('"v":"1"');
    const v = validateScene(JSON.parse(text));
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.notes).toEqual([]);
  });

  test('"v": "1.0" likewise; every other version is refused as today', async () => {
    const ok = await scene3dTool.execute({ ...stringVersion, v: "1.0" }, ctx());
    expect(ok.isError).toBeUndefined();
    expect(ok.content).toContain("arrived as the string");
    for (const bad of ["2", "one", "1.5", " 1", "", null] as unknown[]) {
      const r = await scene3dTool.execute({ ...stringVersion, v: bad }, ctx());
      expect(r.isError).toBe(true);
      expect(r.content).toContain("v: must be the number 1");
    }
    const newer = await scene3dTool.execute({ ...stringVersion, v: 2 }, ctx());
    expect(newer.isError).toBe(true);
    expect(newer.content).toContain("is newer than this client understands");
  });

  test("the repair note comes before the remaining errors", async () => {
    const r = await scene3dTool.execute({ ...stringVersion, v: "1", bogus: 1 }, ctx());
    expect(r.isError).toBe(true);
    const lines = r.content.split("\n");
    expect(lines[0]).toContain("arrived as the string");
    expect(r.content).toContain("bogus");
  });

  test("the schema pins v as the integer 1 (not just a const)", () => {
    const props = SCENE3D_JSON_SCHEMA.properties as Record<string, Record<string, unknown>>;
    expect(props.v?.type).toBe("integer");
    expect(props.v?.const).toBe(1);
  });
});
