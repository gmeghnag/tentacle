/** The scene3d viewer page (S2a): the committed asset is the generator's output, and its contract. */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildScene3dPage } from "../../../scripts/gen-scene3d-renderer.ts";
import {
  SCENE3D_GLOBAL,
  SCENE3D_RENDERER_PATH,
  SCENE3D_STANDALONE_ID,
  scene3dPage,
  scene3dPageInfo,
  scene3dPageStamp,
  scene3dRequestScript,
  scene3dStandaloneBlock,
} from "../src/scene3d/index.ts";

const ROOT = join(import.meta.dir, "..", "..", "..");
const SHA = "a".repeat(64);

describe("the generated asset", () => {
  const committed = readFileSync(join(ROOT, SCENE3D_RENDERER_PATH), "utf8");
  const core = JSON.parse(readFileSync(join(ROOT, "packages/core/package.json"), "utf8")) as {
    devDependencies: Record<string, string>;
  };

  test("is a fresh build of the driver + the pinned three (never hand-edited)", async () => {
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    expect(sha(committed)).toBe(sha(await buildScene3dPage()));
  }, 60_000);

  test("its header names the exact three pin and the bundle hash", () => {
    const info = scene3dPageInfo(committed);
    expect(info?.three).toBe(core.devDependencies.three ?? "missing");
    expect(info?.sha).toMatch(/^[0-9a-f]{64}$/);
    expect(scene3dPageStamp(committed)).toBe(info?.sha.slice(0, 16) ?? "");
  });

  test("carries three's MIT notice, loads nothing, starts with its header comment", () => {
    expect(committed).toContain("The MIT License");
    expect(committed).toContain("three.js authors");
    expect(committed).not.toMatch(/<script[^>]*\ssrc=/i);
    expect(committed).not.toMatch(/<link\b/i);
    expect(committed.startsWith("<!-- tentacle scene3d viewer · three ")).toBe(true);
    expect(committed).toContain(SCENE3D_GLOBAL);
  });

  test("carries Rapier's Apache-2.0 notice at the exact pin, and stays within 4 MiB", () => {
    const pin = core.devDependencies["@dimforge/rapier3d-compat"] ?? "missing";
    expect(pin).toMatch(/^\d+\.\d+\.\d+$/); // exact, never a range
    expect(committed).toContain(
      `<!-- Rapier ${pin}, @dimforge/rapier3d-compat (bundled, minified; Apache-2.0):`,
    );
    expect(committed).toContain("Copyright 2020 Dimforge EURL");
    expect(Buffer.byteLength(committed) <= 4 * 1024 * 1024).toBe(true);
  });

  test("listens for the web frame's messages (the frame bridge is wired, web-scene3d-view OD3)", () => {
    expect(committed).toContain('addEventListener("message"');
  });
});

describe("the page contract", () => {
  test("a request is one call with a JSON literal: the scene stays data", () => {
    const scene = '{"title":"</script><script>alert(1)</script>\\u2028"}';
    const s = scene3dRequestScript({
      op: "show",
      id: "s1",
      scene,
      variant: null,
      background: "#fff",
      marks: { labels: true, measures: false },
    });
    expect(s.startsWith(`window["${SCENE3D_GLOBAL}"](`)).toBe(true);
    expect(s.endsWith(");true;")).toBe(true);
    const inner = s.slice(`window["${SCENE3D_GLOBAL}"](`.length, -");true;".length);
    expect(JSON.parse(inner)).toEqual({
      op: "show",
      id: "s1",
      scene,
      variant: null,
      background: "#fff",
      marks: { labels: true, measures: false },
    });
  });

  test("a marks request is one call with a JSON literal", () => {
    const s = scene3dRequestScript({ op: "marks", marks: { labels: false, measures: true } });
    expect(s).toBe(
      `window["${SCENE3D_GLOBAL}"]({"op":"marks","marks":{"labels":false,"measures":true}});true;`,
    );
  });

  test("the standalone block cannot be closed by its content", () => {
    const b = scene3dStandaloneBlock({
      scene: '{"title":"</script><b>x</b>"}',
      variant: 1,
      locale: "it",
      background: "#ffffff",
      words: {
        reset: "Reimposta vista",
        start: "Avvia",
        pause: "Pausa",
        restart: "Ricomincia",
        unavailable: "u",
        newer: "n",
        labelsOn: "Etichette sì",
        labelsOff: "Etichette no",
        measures: "Misure",
        keysHint: "L etichette · M misure",
      },
    });
    expect(b.startsWith(`<script type="application/json" id="${SCENE3D_STANDALONE_ID}">`)).toBe(
      true,
    );
    expect(b.slice(0, -"</script>".length)).not.toContain("</");
    const json = b.slice(b.indexOf(">") + 1, -"</script>".length);
    expect((JSON.parse(json) as { scene: string }).scene).toBe('{"title":"</script><b>x</b>"}');
  });

  test("refuses a bundle with a script tag, a bad version or sha, a comment-ending notice", () => {
    const ok = {
      js: "1",
      threeVersion: "0.187.0",
      sha: SHA,
      license: "MIT",
      rapierVersion: "0.19.3",
      rapierLicense: "Apache",
    };
    expect(() => scene3dPage(ok)).not.toThrow();
    expect(() => scene3dPage({ ...ok, js: "a='</script>'" })).toThrow();
    expect(() => scene3dPage({ ...ok, threeVersion: "1 -->" })).toThrow();
    expect(() => scene3dPage({ ...ok, rapierVersion: "1 -->" })).toThrow();
    expect(() => scene3dPage({ ...ok, sha: "xyz" })).toThrow();
    expect(() => scene3dPage({ ...ok, license: "a -- b" })).toThrow();
    expect(() => scene3dPage({ ...ok, rapierLicense: "a -- b" })).toThrow();
  });

  test("an unknown page has the 'unknown' stamp", () => {
    expect(scene3dPageInfo("<html>")).toBeNull();
    expect(scene3dPageStamp("<html>")).toBe("unknown");
  });
});
