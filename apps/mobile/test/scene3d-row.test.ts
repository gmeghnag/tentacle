/** The scene3d row decision (docs/feat/scene3d-phone-viewer.md): the diagram row's rules + newer/skipped. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SCENE3D_VERSION, summarizeScene, validateScene } from "@tentacle/core";
import { SCENE_MOTION_SPEC } from "../e2e/mock-model.ts";
import { type Scene3dToolRow, scene3dRowView } from "../src/scene3d-row.ts";
import { darkPalette, lightPalette } from "../src/theme.ts";

const SCENE = {
  v: 1,
  title: "Balcone",
  objects: [
    { id: "slab", type: "box", size: [4.2, 0.2, 1.3], at: [0, 0.1, 0] },
    { id: "rail", type: "box", size: [4.2, 1, 0.05], at: [0, 0.7, 0.6] },
  ],
  variants: [{ name: "Sera", lights: { preset: "evening" } }, { name: "Tenda" }],
};
const line = (raw: unknown): string => {
  const r = validateScene(raw, { mode: "tool" });
  if (!r.ok) throw new Error(r.errors.join("\n"));
  return summarizeScene(r.spec).line;
};
const row = (over: Partial<Scene3dToolRow> = {}): Scene3dToolRow => ({
  name: "scene3d",
  args: JSON.stringify(SCENE),
  status: "ok",
  output: line(SCENE),
  ...over,
});
const OPTS = { palette: lightPalette, width: 360, pixelRatio: 3, locale: "it-IT", selected: null };

/**
 * docs/fix/scene3d-repaired-scene-rows.md: the tool repaired the call and said
 * so; the phone row derives the same scene from the stored raw args.
 */
describe("a scene the tool repaired still draws", () => {
  const DIR = join(import.meta.dir, "../../../packages/core/test/fixtures/scene3d/stringified");
  const repairedArgs = (file: string): string => readFileSync(join(DIR, file), "utf8");
  const settled = (args: string, title: string): Scene3dToolRow =>
    row({ args, output: `Scene "${title}": 1 object` });

  test("both repaired fixtures draw, as the canonical `v`:1 scene", () => {
    const version = scene3dRowView(settled(repairedArgs("string-version.json"), "Block"), OPTS);
    expect(version?.kind).toBe("scene");
    if (version?.kind !== "scene") return;
    expect(version.title).toBe("Block");
    expect(version.caption).toBe("Block · 3D");
    expect((JSON.parse(version.canonical) as { v?: unknown }).v).toBe(1);

    const swallowing = scene3dRowView(settled(repairedArgs("swallowing.json"), "Desk"), OPTS);
    expect(swallowing?.kind).toBe("scene");
    if (swallowing?.kind !== "scene") return;
    expect(swallowing.title).toBe("Desk");
    expect(swallowing.chips.map((c) => c.label)).toEqual(["Base", "Top view"]);
  });

  test("a scene that stays invalid after the repair → the generic row", () => {
    const broken = JSON.stringify({
      v: "1",
      title: "B",
      units: "m",
      objects: [{ id: "b", type: "box" }],
      materials: { m: { color: "#888888" } },
    });
    expect(scene3dRowView(settled(broken, "B"), OPTS)).toBeNull();
  });
});

describe("scene3dRowView: when the row is a scene", () => {
  test("a settled call with the summary output draws as a scene", () => {
    const v = scene3dRowView(row(), OPTS);
    expect(v?.kind).toBe("scene");
    if (v?.kind !== "scene") return;
    expect(v.caption).toBe("Balcone · 3D");
    expect(v.chips.map((c) => [c.label, c.lit])).toEqual([
      ["Base", true],
      ["Sera", false],
      ["Tenda", false],
    ]);
    expect(v.a11yLabel).toBe("Scena 3D, Balcone, 2 oggetti, 4,2 per 1,2 per 1,3 metri");
    expect(v.a11yActions.map((a) => a.label)).toEqual([
      "Schermo intero",
      "Apri: Base",
      "Apri: Sera",
      "Apri: Tenda",
      "Mostra descrizione",
    ]);
    expect(v.poster).toMatchObject({ width: 1080, height: 810, variant: null });
    expect(v.skippedNote).toBeNull();
  });

  test("running, queued, failed, denied → the generic row", () => {
    for (const status of ["running", "queued", "error", "denied"]) {
      expect(scene3dRowView(row({ status }), OPTS)).toBeNull();
    }
  });

  test("a reopened call whose output is not the summary line → the generic row", () => {
    expect(scene3dRowView(row({ output: "objects[0].size: …" }), OPTS)).toBeNull();
    expect(scene3dRowView(row({ output: undefined }), OPTS)).toBeNull();
  });

  test("another tool, broken JSON or forged args that do not re-validate → the generic row", () => {
    expect(scene3dRowView(row({ name: "chart" }), OPTS)).toBeNull();
    expect(scene3dRowView(row({ args: "{" }), OPTS)).toBeNull();
    const forged = { ...SCENE, objects: [{ type: "box", size: [Number.MAX_VALUE, 1, 1] }] };
    expect(scene3dRowView(row({ args: JSON.stringify(forged) }), OPTS)).toBeNull();
  });

  test("a newer spec version: caption + update line, no scene", () => {
    const newer = { ...SCENE, v: SCENE3D_VERSION + 1 };
    const v = scene3dRowView(row({ args: JSON.stringify(newer) }), OPTS);
    expect(v).toEqual({
      kind: "newer",
      caption: "Balcone · 3D",
      message: "Questa scena richiede una versione più recente dell'app",
    });
  });

  test("an unknown primitive is counted in a note (singular and plural)", () => {
    const one = { ...SCENE, objects: [...SCENE.objects, { type: "torus", radius: 1 }] };
    const v1 = scene3dRowView(row({ args: JSON.stringify(one) }), OPTS);
    expect(v1?.kind === "scene" ? v1.skippedNote : "").toBe(
      "1 oggetto non mostrato: aggiorna l'app",
    );
    const two = { ...one, objects: [...one.objects, { type: "torus", radius: 2 }] };
    const v2 = scene3dRowView(row({ args: JSON.stringify(two) }), { ...OPTS, locale: "en" });
    expect(v2?.kind === "scene" ? v2.skippedNote : "").toBe("2 objects not shown: update the app");
  });

  test("physics (docs/feat/scene3d-physics.md OD8): a dropped block is drawn static, flagged", () => {
    const view = (physics: unknown) => {
      const v = scene3dRowView(row({ args: JSON.stringify({ ...SCENE, physics }) }), OPTS);
      return v?.kind === "scene" ? v : null;
    };
    const id = SCENE.objects.find((o) => "id" in o)?.id ?? "missing";
    expect(view({ v: 1, bodies: [{ id }] })?.physicsDropped).toBeNull();
    expect(view({ v: 1, bodies: [{ id }] })?.a11yLabel).toEndWith(", con fisica");
    expect(view({ v: 2, bodies: [] })?.physicsDropped).toBe("newer");
    expect(view({ v: 1, bodies: [{ id: "nope" }] })?.physicsDropped).toBe("invalid");
    expect(scene3dRowView(row(), OPTS)).toMatchObject({ kind: "scene", physicsDropped: null });
  });

  test("motion (docs/feat/scene3d-motion-phone.md): the drop is carried; VoiceOver says it moves", () => {
    const view = (raw: object) => {
      const v = scene3dRowView(row({ args: JSON.stringify(raw), output: line(SCENE) }), OPTS);
      return v?.kind === "scene" ? v : null;
    };
    const v8 = view(SCENE_MOTION_SPEC);
    expect(v8?.motionDropped).toBeNull();
    expect(v8?.a11yLabel).toContain("in movimento");
    expect(v8?.a11yLabel).toContain("rallentato 25 volte");
    expect(view({ ...SCENE_MOTION_SPEC, motion: { v: 2, parts: [] } })?.motionDropped).toBe(
      "newer",
    );
    expect(
      view({ ...SCENE, motion: { v: 1, parts: [{ id: "nope", spin: { rpm: 1 } }] } })
        ?.motionDropped,
    ).toBe("invalid");
    expect(scene3dRowView(row(), OPTS)).toMatchObject({ kind: "scene", motionDropped: null });
  });

  test("the selected preset lights its chip and keys its poster; scheme keys it too", () => {
    const base = scene3dRowView(row(), OPTS);
    const sera = scene3dRowView(row(), { ...OPTS, selected: 0 });
    const dark = scene3dRowView(row(), { ...OPTS, palette: darkPalette });
    if (base?.kind !== "scene" || sera?.kind !== "scene" || dark?.kind !== "scene") {
      throw new Error("not scenes");
    }
    expect(sera.chips.filter((c) => c.lit).map((c) => c.label)).toEqual(["Sera"]);
    expect(sera.poster.variant).toBe(0);
    expect(sera.poster.key).not.toBe(base.poster.key);
    expect(dark.poster.key).not.toBe(base.poster.key);
    expect(dark.scheme).toBe("dark");
  });
});
