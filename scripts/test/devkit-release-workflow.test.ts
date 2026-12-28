/**
 * The devkit release workflow (docs/feat/tentacle-devkit.md «Design — S3b»
 * 11, R2–R4) is a file, so it is testable: three jobs; the OIDC token only in
 * `publish`, which runs no repo code and is gated by the `npm` environment;
 * no secret or token anywhere; every action pinned by commit SHA; tag-only.
 * The consumer CI (`devkit.yml`) is read-only and SHA-pinned too.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const RELEASE = join(ROOT, ".github", "workflows", "devkit-release.yml");
const CI = join(ROOT, ".github", "workflows", "devkit.yml");

interface Step {
  readonly name?: string;
  readonly run?: string;
  readonly uses?: string;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, unknown>;
}
interface Job {
  readonly "runs-on"?: string;
  readonly needs?: string | readonly string[];
  readonly environment?: string | { readonly name?: string };
  readonly permissions?: Record<string, string>;
  readonly env?: Record<string, string>;
  readonly steps?: readonly Step[];
}
interface Workflow {
  readonly on?: unknown;
  readonly permissions?: Record<string, string>;
  readonly env?: Record<string, string>;
  readonly jobs?: Record<string, Job>;
}

/** `Bun.YAML` is on the runtime but not in the pinned `@types/bun` (as in ci-workflow.test.ts). */
const yaml = (Bun as unknown as { YAML: { parse(text: string): unknown } }).YAML;

/** The publish job's version assert, verbatim (npm ≥ 11.5.1, Node ≥ 22.14.0; asserted, never upgraded). */
const PUBLISH_VERSION_ASSERT = [
  "node --version",
  "npm --version",
  `node -e 'const [a,b,c]=process.argv[1].split(".").map(Number);const [x,y]=process.versions.node.split(".").map(Number);if(a<11||(a===11&&(b<5||(b===5&&c<1)))||x<22||(x===22&&y<14)){console.error("npm/node too old");process.exit(1)}' "$(npm --version)"`,
].join("\n");

const load = (path: string): { text: string; wf: Workflow } => {
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  return { text, wf: (text === "" ? {} : yaml.parse(text)) as Workflow };
};

const usesOf = (wf: Workflow): string[] =>
  Object.values(wf.jobs ?? {}).flatMap((j) =>
    (j.steps ?? []).flatMap((s) => (s.uses ? [s.uses] : [])),
  );

describe("devkit-release.yml", () => {
  const { text, wf } = load(RELEASE);
  const jobs = wf.jobs ?? {};

  test("the trigger is a devkit-v* tag push only", () => {
    expect(wf.on).toEqual({ push: { tags: ["devkit-v*"] } });
  });

  test("three jobs: build → publish → release; workflow-level permissions are empty", () => {
    expect(Object.keys(jobs).sort()).toEqual(["build", "publish", "release"]);
    expect(wf.permissions).toEqual({});
    expect(jobs.publish?.needs).toEqual("build");
    expect([jobs.release?.needs].flat()).toContain("publish");
  });

  test("id-token: write ONLY in publish; contents: write ONLY in release", () => {
    for (const [name, job] of Object.entries(jobs)) {
      expect([name, job.permissions?.["id-token"]]).toEqual([
        name,
        name === "publish" ? "write" : undefined,
      ]);
      expect([name, job.permissions?.contents === "write"]).toEqual([name, name === "release"]);
    }
    expect(jobs.publish?.permissions).toEqual({ "id-token": "write" });
  });

  test("publish: environment npm; its steps are EXACTLY setup-node → version assert → download → sha check → publish", () => {
    const publish = jobs.publish;
    const env = publish?.environment;
    expect(typeof env === "string" ? env : env?.name).toBe("npm");
    // Whole-step allowlist, in order: the only job holding `id-token: write`
    // runs nothing else (a substring match let `curl … | sh; npm --version` in —
    // Review — S3 finding 1). The sha check precedes the one publish.
    const steps = (publish?.steps ?? []).map((st) =>
      st.uses !== undefined ? `uses ${st.uses.split("@")[0]}` : `run ${(st.run ?? "").trim()}`,
    );
    expect(steps).toEqual([
      "uses actions/setup-node",
      `run ${PUBLISH_VERSION_ASSERT}`,
      "uses actions/download-artifact",
      'run echo "$SHA256  $TARBALL" | sha256sum -c',
      'run npm publish "./$TARBALL" --access public --ignore-scripts',
    ]);
    // Every value a step reads comes from `build`'s outputs or the pinned env, never a secret.
    for (const st of publish?.steps ?? []) {
      for (const value of Object.values(st.env ?? {})) {
        expect(value).toMatch(/^\$\{\{ needs\.build\.outputs\.(sha256|tarball) \}\}$/);
      }
    }
  });

  test("build installs with --frozen-lockfile --ignore-scripts and checks main ancestry", () => {
    const runs = (jobs.build?.steps ?? []).flatMap((s) => (s.run ? [s.run] : []));
    expect(runs.some((r) => r.includes("bun install --frozen-lockfile --ignore-scripts"))).toBe(
      true,
    );
    expect(runs.some((r) => r.includes("merge-base --is-ancestor"))).toBe(true);
  });

  test("no secrets and no npm token; the one *_TOKEN is release's own GH_TOKEN; GitHub-hosted runners", () => {
    expect(text.includes("secrets.")).toBe(false);
    // `gh release create` needs the job's own token (contents: write, no id-token).
    expect([...text.matchAll(/\b[A-Z_]*_TOKEN\b/g)].map((m) => m[0])).toEqual(["GH_TOKEN"]);
    const holders = Object.entries(jobs).flatMap(([name, job]) =>
      (job.steps ?? []).flatMap((st) =>
        st.env?.GH_TOKEN !== undefined ? [[name, st.env.GH_TOKEN]] : [],
      ),
    );
    expect(holders).toEqual([["release", "${{ github.token }}"]]);
    for (const job of Object.values(jobs)) {
      expect(job["runs-on"]).toBe("ubuntu-latest");
    }
  });

  test("every action is pinned by a 40-hex commit SHA", () => {
    const uses = usesOf(wf);
    expect(uses.length).toBeGreaterThan(0);
    expect(uses.filter((u) => !/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/.test(u))).toEqual([]);
  });
});

describe("devkit.yml (consumer CI)", () => {
  const { text, wf } = load(CI);

  test("read-only, SHA-pinned, no secrets", () => {
    expect(wf.permissions).toEqual({ contents: "read" });
    const uses = usesOf(wf);
    expect(uses.length).toBeGreaterThan(0);
    expect(uses.filter((u) => !/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/.test(u))).toEqual([]);
    expect(text.includes("secrets.")).toBe(false);
    expect(text.includes("id-token")).toBe(false);
    expect(/\b[A-Z_]*_TOKEN\b/.test(text)).toBe(false);
  });

  test("its path filter covers everything that shapes the package (Review — S3 nit 3)", () => {
    const on = wf.on as Record<string, { paths?: readonly string[] }>;
    const want = [
      ".github/workflows/devkit.yml",
      "LICENSE",
      "NOTICE",
      "bun.lock",
      "package.json",
      "packages/kernel/**",
      "scripts/devkit-*",
      "tsconfig.json",
    ];
    expect([...(on.push?.paths ?? [])].sort()).toEqual(want);
    expect([...(on.pull_request?.paths ?? [])].sort()).toEqual(want);
  });

  test("the consumer matrix covers Node 20/22/24, Bun and workerd", () => {
    expect(text).toContain("devkit:pack");
    for (const runtime of ["node-20", "node-22", "node-24", "bun", "workerd"]) {
      expect(text).toContain(runtime);
    }
  });
});
