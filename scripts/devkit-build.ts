/**
 * Build the PUBLISHED @tentacle-so/devkit into `packages/kernel/.publish/`
 * (docs/feat/tentacle-devkit.md «Design — S3b» 6). Tentacle never consumes
 * this: it imports the workspace TypeScript source. The workspace
 * `packages/kernel/package.json` stays `private`; the publish manifest is
 * generated here from `publish.json` + the fixed fields below.
 *
 *   bun run devkit:build                 compiled ESM + .d.ts, LICENSE, NOTICE, README
 *   bun run devkit:build --placeholder   a README-only 0.0.0 (the one-time name bootstrap)
 *
 * Never publishes anything.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "..");
export const KERNEL = resolve(ROOT, "packages/kernel");
export const OUT = resolve(KERNEL, ".publish");

/**
 * The repository URL exactly as provenance needs it (case-sensitive, it must
 * match the GitHub repository — npm trusted publishing). The build asserts the
 * checkout's `origin` normalises to it.
 */
export const REPOSITORY_URL = "git+https://github.com/gmeghnag/tentacle.git";
const WEB = REPOSITORY_URL.replace(/^git\+/, "").replace(/\.git$/, "");

export interface PublishJson {
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly keywords?: readonly string[];
}

export function readPublishJson(): PublishJson {
  return JSON.parse(readFileSync(resolve(KERNEL, "publish.json"), "utf8")) as PublishJson;
}

function workspacePeers(): {
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional: boolean }>;
} {
  const pkg = JSON.parse(readFileSync(resolve(KERNEL, "package.json"), "utf8")) as {
    peerDependencies: Record<string, string>;
    peerDependenciesMeta: Record<string, { optional: boolean }>;
  };
  return { peerDependencies: pkg.peerDependencies, peerDependenciesMeta: pkg.peerDependenciesMeta };
}

/** The published `package.json`. No `dependencies`, ever (asserted by the test and the build). */
export function publishManifest(publish: PublishJson): Record<string, unknown> {
  return {
    name: publish.name,
    version: publish.version,
    description: publish.description,
    ...(publish.keywords !== undefined ? { keywords: publish.keywords } : {}),
    license: "Apache-2.0",
    type: "module",
    types: "./dist/index.d.ts",
    exports: {
      ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
      "./zod": { types: "./dist/zod.d.ts", default: "./dist/zod.js" },
      "./package.json": "./package.json",
    },
    sideEffects: false,
    files: ["dist", "NOTICE"],
    engines: { node: ">=20" },
    repository: { type: "git", url: REPOSITORY_URL, directory: "packages/kernel" },
    homepage: `${WEB}/tree/main/packages/kernel#readme`,
    bugs: { url: `${WEB}/issues` },
    ...workspacePeers(),
    publishConfig: { access: "public", provenance: true },
  };
}

/** The README-only `0.0.0` that bootstraps the npm name (owner step, «First publish» 1b). */
export function placeholderManifest(publish: PublishJson): Record<string, unknown> {
  return {
    name: publish.name,
    version: "0.0.0",
    description: `Placeholder for ${publish.name}: the first real version is published from CI with provenance.`,
    license: "Apache-2.0",
    files: ["NOTICE"],
    repository: { type: "git", url: REPOSITORY_URL, directory: "packages/kernel" },
    publishConfig: { access: "public" },
  };
}

/** A git remote URL → the manifest form (`git+https://github.com/<o>/<r>.git`); case is kept. */
export function repositoryFromRemote(remote: string): string {
  const trimmed = remote.trim().replace(/\/$/, "");
  const ssh = /^git@github\.com:(.+?)(?:\.git)?$/.exec(trimmed);
  const https = /^(?:git\+)?https:\/\/(?:[^@/]+@)?github\.com\/(.+?)(?:\.git)?$/.exec(trimmed);
  const path = ssh?.[1] ?? https?.[1];
  return path === undefined ? trimmed : `git+https://github.com/${path}.git`;
}

function run(cmd: string, args: readonly string[], cwd = ROOT): string {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed (${r.status}):\n${r.stdout}${r.stderr}`);
  }
  return r.stdout;
}

/** Every `.js` under `dir`, recursively. */
export function jsFiles(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".js"))
    .map((f) => join(dir, f));
}

/** Build into `.publish/`; returns the manifest written. */
export function build(options: { readonly placeholder?: boolean } = {}): Record<string, unknown> {
  const publish = readPublishJson();
  const remote = repositoryFromRemote(run("git", ["remote", "get-url", "origin"]));
  if (remote !== REPOSITORY_URL) {
    throw new Error(
      `origin (${remote}) does not match REPOSITORY_URL (${REPOSITORY_URL}): provenance would fail`,
    );
  }
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  let manifest: Record<string, unknown>;
  if (options.placeholder === true) {
    manifest = placeholderManifest(publish);
    writeFileSync(
      resolve(OUT, "README.md"),
      `# ${publish.name}\n\nPlaceholder. The first real version is published from CI with provenance; see ${WEB}/tree/main/packages/kernel.\n`,
    );
  } else {
    manifest = publishManifest(publish);
    if ("dependencies" in manifest) {
      throw new Error("the devkit has no dependencies");
    }
    // Two passes: JS without comments (tentacle's internal notes are not shipped),
    // then the declarations alone, keeping their JSDoc for the consumer's editor.
    const tsc = resolve(ROOT, "node_modules/.bin/tsc");
    const config = resolve(KERNEL, "tsconfig.build.json");
    run(tsc, ["-p", config, "--removeComments", "--declaration", "false"]);
    run(tsc, ["-p", config, "--emitDeclarationOnly"]);
    // `rewriteRelativeImportExtensions` rewrites JS only: no `.ts` specifier may be left in it.
    for (const file of jsFiles(resolve(OUT, "dist"))) {
      const text = readFileSync(file, "utf8");
      if (/(?:from|import)\s*\(?\s*["'][^"']+\.ts["']/.test(text)) {
        throw new Error(`${file}: a .ts specifier survived the build`);
      }
      // tentacle's internal comments (design-doc and test citations) are not shipped in JS.
      if (/docs\/(?:feat|fix|eval)\//.test(text)) {
        throw new Error(`${file}: an internal docs/ reference survived the build`);
      }
    }
    cpSync(resolve(KERNEL, "README.md"), resolve(OUT, "README.md"));
  }
  cpSync(resolve(ROOT, "LICENSE"), resolve(OUT, "LICENSE"));
  cpSync(resolve(ROOT, "NOTICE"), resolve(OUT, "NOTICE"));
  writeFileSync(resolve(OUT, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (import.meta.main) {
  const manifest = build({ placeholder: process.argv.includes("--placeholder") });
  console.log(`built ${String(manifest.name)}@${String(manifest.version)} → ${OUT}`);
}
