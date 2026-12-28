/**
 * The PUBLISHED manifest of @tentacle-so/devkit (docs/feat/tentacle-devkit.md
 * «Design — S3b» 6, 8; decision 4): built as a function, no tsc and no npm, so
 * it runs in `bun run check`. The npm-backed contents check (`bun run
 * devkit:pack`) runs in the devkit CI and the release build.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type PublishJson,
  REPOSITORY_URL,
  publishManifest,
  repositoryFromRemote,
} from "../devkit-build.ts";

const KERNEL = resolve(import.meta.dir, "../../packages/kernel");
const publish = JSON.parse(readFileSync(resolve(KERNEL, "publish.json"), "utf8")) as PublishJson;
const workspace = JSON.parse(readFileSync(resolve(KERNEL, "package.json"), "utf8")) as {
  peerDependencies?: Record<string, string>;
};

describe("devkit publish manifest", () => {
  const m = publishManifest(publish) as Record<string, unknown>;

  test("name and version come from publish.json; the workspace package stays private", () => {
    expect(m.name).toBe("@tentacle-so/devkit");
    expect(m.version).toBe(publish.version);
    expect(m.private).toBeUndefined();
    expect(
      (JSON.parse(readFileSync(resolve(KERNEL, "package.json"), "utf8")) as { private?: boolean })
        .private,
    ).toBe(true);
  });

  test("exports: exactly `.`, `./zod` and `./package.json` — never ./internal (decision 4)", () => {
    const exports = m.exports as Record<string, unknown>;
    expect(Object.keys(exports).sort()).toEqual([".", "./package.json", "./zod"]);
    expect(exports["."]).toEqual({ types: "./dist/index.d.ts", default: "./dist/index.js" });
    expect(exports["./zod"]).toEqual({ types: "./dist/zod.d.ts", default: "./dist/zod.js" });
    expect(m.types).toBe("./dist/index.d.ts");
    expect(m.type).toBe("module");
  });

  test("no dependencies; Zod an optional peer with the workspace's range", () => {
    expect(m.dependencies).toBeUndefined();
    expect(m.peerDependencies).toEqual(workspace.peerDependencies);
    expect(m.peerDependencies).toEqual({ zod: "^3.25.0 || ^4.0.0" });
    expect(m.peerDependenciesMeta).toEqual({ zod: { optional: true } });
  });

  test("engines, files, sideEffects, licence, publishConfig", () => {
    expect(m.engines).toEqual({ node: ">=20" });
    expect(m.files).toEqual(["dist", "NOTICE"]);
    expect(m.sideEffects).toBe(false);
    expect(m.license).toBe("Apache-2.0");
    expect(m.publishConfig).toEqual({ access: "public", provenance: true });
  });

  test("repository: the exact, case-sensitive GitHub URL provenance needs, and the directory", () => {
    expect(m.repository).toEqual({
      type: "git",
      url: REPOSITORY_URL,
      directory: "packages/kernel",
    });
    expect(REPOSITORY_URL).toMatch(/^git\+https:\/\/github\.com\/[^/]+\/tentacle\.git$/);
  });

  test("a git remote normalises to the manifest URL; a case change does not", () => {
    const https = REPOSITORY_URL.replace(/^git\+/, "");
    const ssh = https.replace(/^https:\/\/github\.com\//, "git@github.com:");
    expect(repositoryFromRemote(https)).toBe(REPOSITORY_URL);
    expect(repositoryFromRemote(https.replace(/\.git$/, ""))).toBe(REPOSITORY_URL);
    expect(repositoryFromRemote(ssh)).toBe(REPOSITORY_URL);
    expect(repositoryFromRemote(https.toUpperCase())).not.toBe(REPOSITORY_URL);
  });
});
