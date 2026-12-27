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

  test("publish: environment npm, no checkout, no bun, only the sha check and npm publish --ignore-scripts", () => {
    const publish = jobs.publish;
    const env = publish?.environment;
    expect(typeof env === "string" ? env : env?.name).toBe("npm");
    const steps = publish?.steps ?? [];
    expect(steps.some((s) => s.uses?.startsWith("actions/checkout"))).toBe(false);
    expect(steps.some((s) => /\bbun\b/.test(`${s.uses ?? ""} ${s.run ?? ""}`))).toBe(false);
    const uses = steps.flatMap((s) => (s.uses ? [s.uses.split("@")[0]] : []));
    expect(uses.sort()).toEqual(["actions/download-artifact", "actions/setup-node"]);
    const runs = steps.flatMap((s) => (s.run ? [s.run.trim()] : []));
    expect(runs.some((r) => r.includes("sha256sum -c"))).toBe(true);
    const publishes = runs.filter((r) => r.includes("npm publish"));
    expect(publishes).toHaveLength(1);
    expect(publishes[0]).toContain("--ignore-scripts");
    for (const r of runs) {
      // The only commands: a version assert, the sha check, the publish.
      expect(/sha256sum -c|npm publish|npm --version|node --version/.test(r)).toBe(true);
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

  test("the consumer matrix covers Node 20/22/24, Bun and workerd", () => {
    expect(text).toContain("devkit:pack");
    for (const runtime of ["node-20", "node-22", "node-24", "bun", "workerd"]) {
      expect(text).toContain(runtime);
    }
  });
});
