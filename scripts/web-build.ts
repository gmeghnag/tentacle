/**
 * `bun run web:build` (docs/feat/web-app-chat.md §10, H1 — code and build only,
 * never deployed): `vite build` of `apps/web`, then the pure hardening on
 * `dist/index.html` (SRI on every script/stylesheet/modulepreload, the CSP
 * meta, a hard fail on inline script/style), then the build digest — sha256
 * over the sorted `(path, sha256(file))` list of `dist/` — printed and written
 * to `dist/BUILD-SHA256`.
 *
 * `--verify` builds twice into two fresh directories and fails unless the two
 * digests match (the reproducibility check).
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { RENDERER_PAGE_PATH } from "../apps/mobile/src/diagram-renderer-page.ts";
import {
  buildDigest,
  diagramCspHashes,
  harden,
  scene3dCspHashes,
  webCsp,
} from "../apps/web/build/harden.ts";
import { SCENE3D_RENDERER_PATH } from "../packages/core/src/scene3d/page.ts";

const ROOT = resolve(import.meta.dir, "..");
const APP = join(ROOT, "apps/web");
const SCRATCH = join(ROOT, ".tentacle/tmp/web-build");

function filesOf(dir: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const walk = (at: string): void => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else out.set(relative(dir, path).split("\\").join("/"), new Uint8Array(readFileSync(path)));
    }
  };
  walk(dir);
  return out;
}

async function buildInto(outDir: string): Promise<string> {
  const vite = Bun.spawnSync(
    ["bunx", "--bun", "vite", "build", "--outDir", outDir, "--emptyOutDir"],
    {
      cwd: APP,
      stdout: "inherit",
      stderr: "inherit",
      env: { ...process.env, NODE_ENV: "production" },
    },
  );
  if (vite.exitCode !== 0) {
    throw new Error(`vite build failed (exit ${vite.exitCode})`);
  }
  const indexPath = join(outDir, "index.html");
  const before = filesOf(outDir);
  // The scene3d frame's two hashes, from the SAME committed page the lazy chunk embeds.
  // …and the diagram page's two scripts (docs/feat/web-inline-visuals.md OD3).
  const csp = webCsp(
    scene3dCspHashes(readFileSync(join(ROOT, SCENE3D_RENDERER_PATH), "utf8")),
    diagramCspHashes(readFileSync(join(ROOT, RENDERER_PAGE_PATH), "utf8")),
  );
  const html = harden({ html: readFileSync(indexPath, "utf8"), files: before, csp });
  writeFileSync(indexPath, html);
  const digest = buildDigest(filesOf(outDir));
  writeFileSync(join(outDir, "BUILD-SHA256"), `${digest}\n`);
  return digest;
}

async function main(): Promise<void> {
  if (process.argv.includes("--verify")) {
    rmSync(SCRATCH, { recursive: true, force: true });
    mkdirSync(SCRATCH, { recursive: true });
    const digests: string[] = [];
    for (const n of [1, 2]) {
      const dir = mkdtempSync(join(SCRATCH, `run-${n}-`));
      digests.push(await buildInto(dir));
      rmSync(dir, { recursive: true, force: true });
    }
    console.log(`web build sha256 (run 1): ${digests[0]}`);
    console.log(`web build sha256 (run 2): ${digests[1]}`);
    if (digests[0] !== digests[1]) {
      console.error("web build is NOT reproducible: the two digests differ");
      process.exit(1);
    }
    console.log("web build reproducible: OK");
    return;
  }
  const digest = await buildInto(join(APP, "dist"));
  console.log(`web build sha256: ${digest}`);
}

await main();
