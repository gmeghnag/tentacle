/**
 * Writes `apps/mobile/assets/scene3d/renderer.html` (docs/feat/scene3d-phone-viewer.md):
 * the scene3d viewer page — `packages/core/scene3d-viewer/driver.ts` with the
 * pinned three.js (`@tentacle/core` devDependency) bundled in, offline, no CDN.
 * ONE page for the phone (a Metro asset) and the TUI's browser (imported as text).
 *
 *   bun scripts/gen-scene3d-renderer.ts
 *
 * Run it after changing the driver, `scene3d/` or bumping `three`;
 * `packages/core/test/scene3d-renderer-page.test.ts` fails until the asset matches.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SCENE3D_RENDERER_PATH, scene3dPage } from "../packages/core/src/scene3d/page.ts";

const ROOT = join(import.meta.dir, "..");

/** The page a fresh build produces (deterministic: two builds are byte-identical). */
export async function buildScene3dPage(): Promise<string> {
  const three = join(ROOT, "packages/core/node_modules/three");
  const { version } = JSON.parse(readFileSync(join(three, "package.json"), "utf8")) as {
    version: string;
  };
  const license = readFileSync(join(three, "LICENSE"), "utf8");
  const out = await Bun.build({
    entrypoints: [join(ROOT, "packages/core/scene3d-viewer/driver.ts")],
    target: "browser",
    format: "iife",
    minify: true,
  });
  if (!out.success) throw new Error(out.logs.map(String).join("\n"));
  const js = await out.outputs[0]?.text();
  if (js === undefined) throw new Error("the scene3d bundle produced no output");
  const sha = createHash("sha256").update(js).digest("hex");
  return scene3dPage({ js, threeVersion: version, sha, license });
}

if (import.meta.main) {
  const page = await buildScene3dPage();
  const file = join(ROOT, SCENE3D_RENDERER_PATH);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, page);
  console.log(`wrote ${SCENE3D_RENDERER_PATH} (${page.length} chars)`);
}
