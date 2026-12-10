/** The gallery's scene3d tile (docs/feat/scene3d-gallery.md): which artifact gets a poster, and the job it asks for. */
import { describe, expect, test } from "bun:test";
import { canonicalSceneJson, validateScene } from "@tentacle/core";
import type { ArtifactMeta } from "@tentacle/protocol";
import { SCENE3D_CACHE_MAX, scene3dPosterKey } from "../src/scene3d-cache.ts";
import { scene3dThumbJob, scene3dThumbMetas, wantsScene3dThumbnail } from "../src/scene3d-thumb.ts";
import { darkPalette, lightPalette } from "../src/theme.ts";

const SCENE = {
  v: 1,
  title: "Balcone",
  objects: [{ id: "slab", type: "box", size: [4.2, 0.2, 1.3], at: [0, 0.1, 0] }],
  variants: [{ name: "Sera", lights: { preset: "evening" } }],
};
const bytes = (value: unknown): Uint8Array =>
  new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
const meta = (over: Partial<ArtifactMeta> = {}): ArtifactMeta => ({
  artifactId: "a1",
  version: 1,
  sha256: "0".repeat(64),
  size: 1000,
  mimeType: "application/vnd.tentacle.scene3d+json",
  kind: "scene3d",
  title: "Balcone",
  callId: "c1",
  createdAt: 0,
  ...over,
});
const OPTS = {
  box: { width: 160, height: 120 },
  pixelRatio: 3,
  palette: lightPalette,
  background: "#F4F4F2",
};

describe("wantsScene3dThumbnail", () => {
  test("a scene3d artifact up to the 64 KiB cap, nothing else", () => {
    expect(wantsScene3dThumbnail(meta({ size: 65536 }))).toBe(true);
    expect(wantsScene3dThumbnail(meta({ size: 65537 }))).toBe(false);
    expect(wantsScene3dThumbnail(meta({ kind: "chart" }))).toBe(false);
    expect(wantsScene3dThumbnail(meta({ kind: "Scene3d" }))).toBe(false);
  });
});

describe("scene3dThumbMetas: which scenes get a poster", () => {
  test("the newest version of each scene, newest first, at most `max`; nothing else", () => {
    const list = [
      meta({ artifactId: "a1", version: 1, createdAt: 1, sha256: "1".repeat(64) }),
      meta({ artifactId: "a1", version: 2, createdAt: 5, sha256: "2".repeat(64) }),
      meta({ artifactId: "a2", createdAt: 3, sha256: "3".repeat(64) }),
      meta({ artifactId: "a3", createdAt: 4, sha256: "4".repeat(64), kind: "chart" }),
      meta({ artifactId: "a4", createdAt: 9, sha256: "5".repeat(64), size: 70_000 }),
      meta({ artifactId: "a5", createdAt: 2, sha256: "6".repeat(64) }),
    ];
    expect(scene3dThumbMetas(list).map((m) => m.sha256[0])).toEqual(["2", "3", "6"]);
    expect(scene3dThumbMetas(list, 2).map((m) => m.sha256[0])).toEqual(["2", "3"]);
    expect(scene3dThumbMetas([])).toEqual([]);
  });

  test("the default cap is the poster LRU's (32)", () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      meta({ artifactId: `a${i}`, createdAt: i, sha256: i.toString(16).padStart(64, "0") }),
    );
    const picked = scene3dThumbMetas(many);
    expect(picked).toHaveLength(SCENE3D_CACHE_MAX);
    expect(picked[0]?.createdAt).toBe(39);
  });
});

describe("scene3dThumbJob", () => {
  test("a valid scene: the BASE preset, at the tile's own box, re-validated canonical bytes", () => {
    const job = scene3dThumbJob(meta(), bytes(SCENE), OPTS);
    const v = validateScene(SCENE, { mode: "client" });
    expect(v.ok).toBe(true);
    if (job === null || !v.ok) throw new Error("expected a job");
    expect(job.variant).toBeNull();
    expect(job.width).toBe(480);
    expect(job.height).toBe(360);
    expect(job.canonical).toBe(canonicalSceneJson(v.spec));
    expect(job.background).toBe("#f4f4f2");
    expect(job.key).toBe(
      scene3dPosterKey({
        canonical: job.canonical,
        scheme: "light",
        background: "#f4f4f2",
        variant: null,
        width: 480,
        height: 360,
      }),
    );
  });

  test("junk, non-JSON, a newer spec, an invalid scene, a wrong kind → null", () => {
    expect(scene3dThumbJob(meta(), new Uint8Array([0xff, 0xfe, 0x00]), OPTS)).toBeNull();
    expect(scene3dThumbJob(meta(), bytes("{not json"), OPTS)).toBeNull();
    expect(scene3dThumbJob(meta(), bytes({ ...SCENE, v: 2 }), OPTS)).toBeNull();
    expect(scene3dThumbJob(meta(), bytes({ v: 1, title: "", objects: "x" }), OPTS)).toBeNull();
    expect(scene3dThumbJob(meta({ kind: "chart" }), bytes(SCENE), OPTS)).toBeNull();
  });

  test("the key: equal for equal bytes+box+scheme, different on scheme or box", () => {
    const a = scene3dThumbJob(meta(), bytes(SCENE), OPTS);
    const b = scene3dThumbJob(meta({ artifactId: "a2" }), bytes(SCENE), OPTS);
    const dark = scene3dThumbJob(meta(), bytes(SCENE), {
      ...OPTS,
      palette: darkPalette,
      background: "#101010",
    });
    const darkSameBg = scene3dThumbJob(meta(), bytes(SCENE), { ...OPTS, palette: darkPalette });
    const grid = scene3dThumbJob(meta(), bytes(SCENE), { ...OPTS, box: { width: 52, height: 52 } });
    expect(a?.key).toBe(b?.key ?? "");
    expect(dark?.key).not.toBe(a?.key ?? "");
    expect(darkSameBg?.key).not.toBe(a?.key ?? "");
    expect(grid?.key).not.toBe(a?.key ?? "");
    expect(grid?.width).toBe(156);
  });

  test("the background goes through the HEX guard (it reaches the page)", () => {
    const evil = scene3dThumbJob(meta(), bytes(SCENE), { ...OPTS, background: "red;}<x>" });
    expect(evil?.background).toMatch(/^#[0-9a-f]{6}$/);
    expect(evil?.background).not.toContain("red");
  });

  test("the pixel ratio and box are clamped like the row's poster", () => {
    const huge = scene3dThumbJob(meta(), bytes(SCENE), { ...OPTS, pixelRatio: 9 });
    expect(huge?.width).toBe(480);
    const bad = scene3dThumbJob(meta(), bytes(SCENE), { ...OPTS, pixelRatio: Number.NaN });
    expect(bad?.width).toBe(160);
    const tiny = scene3dThumbJob(meta(), bytes(SCENE), { ...OPTS, box: { width: 1, height: 1 } });
    expect(tiny?.width).toBe(16);
    expect(tiny?.height).toBe(16);
  });
});
