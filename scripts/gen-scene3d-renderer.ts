/**
 * Writes `apps/mobile/assets/scene3d/renderer.html` (docs/feat/scene3d-phone-viewer.md):
 * the scene3d viewer page — `packages/core/scene3d-viewer/driver.ts` with the
 * pinned three.js and Rapier (`@tentacle/core` devDependencies; Rapier's compat
 * build inlines its wasm, docs/feat/scene3d-physics.md) bundled in, offline, no CDN.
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
  const rapier = join(ROOT, "packages/core/node_modules/@dimforge/rapier3d-compat");
  const rapierPkg = JSON.parse(readFileSync(join(rapier, "package.json"), "utf8")) as {
    version: string;
    license: string;
  };
  if (rapierPkg.license !== "Apache-2.0") throw new Error(`Rapier licence is ${rapierPkg.license}`);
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
  return scene3dPage({
    js,
    threeVersion: version,
    sha,
    license,
    rapierVersion: rapierPkg.version,
    rapierLicense: RAPIER_NOTICE,
  });
}

/** The pinned compat package ships no LICENSE file (0.19.x); its notice, per Apache-2.0 §4. */
const RAPIER_NOTICE = [
  "Copyright 2020 Dimforge EURL",
  "",
  'Licensed under the Apache License, Version 2.0 (the "License"); you may not use',
  "this file except in compliance with the License. You may obtain a copy of the",
  "License at http://www.apache.org/licenses/LICENSE-2.0",
  "",
  "Unless required by applicable law or agreed to in writing, software distributed",
  'under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR',
  "CONDITIONS OF ANY KIND, either express or implied. See the License for the",
  "specific language governing permissions and limitations under the License.",
].join("\n");

if (import.meta.main) {
  const page = await buildScene3dPage();
  const file = join(ROOT, SCENE3D_RENDERER_PATH);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, page);
  console.log(`wrote ${SCENE3D_RENDERER_PATH} (${page.length} chars)`);
}
