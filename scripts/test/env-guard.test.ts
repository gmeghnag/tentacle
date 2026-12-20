import { describe, expect, test } from "bun:test";
/**
 * The test env guard's engine endpoints (docs/feat/windows-containers OD11):
 * every test process must be pointed at a local endpoint that does not exist,
 * on the platform's OWN transport — on win32 a `unix://` URL is not even
 * resolvable (a drive path is not `/`-absolute), so the guard would fail every
 * CLI test at resolve time instead of at the dial.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveEngineEndpoint } from "../../packages/docker/src/engine-endpoint.ts";
import { NONEXISTENT, applyTestEnvGuard, guardedEngineUrl } from "../test-env-guard.ts";

const env = (): Record<string, string | undefined> => ({
  DOCKER_HOST: "tcp://real.example:2375",
  CONTAINER_HOST: "unix:///real.sock",
  DOCKER_CONTEXT: "real",
});

describe("the guard's engine endpoints", () => {
  test("win32: both engines point at a nonexistent named pipe", () => {
    const guarded = env();
    applyTestEnvGuard(guarded, "/scratch", "win32");
    expect(guarded.DOCKER_HOST).toBe("npipe:////./pipe/tentacle-test-guard-nonexistent");
    expect(guarded.CONTAINER_HOST).toBe("npipe:////./pipe/tentacle-test-guard-nonexistent");
    expect(guarded.DOCKER_CONTEXT).toBeUndefined();
  });

  test("win32: that value RESOLVES (to the npipe endpoint), so no test dies at resolve", () => {
    const resolved = resolveEngineEndpoint({
      env: { DOCKER_HOST: guardedEngineUrl("win32", "docker") },
      platform: "win32",
      readFile: () => undefined,
    });
    expect(resolved).toEqual({
      kind: "npipe",
      path: "\\\\.\\pipe\\tentacle-test-guard-nonexistent",
      local: true,
      source: "DOCKER_HOST",
    });
  });

  test("POSIX: byte-for-byte today's values (a nonexistent unix socket each)", () => {
    for (const platform of ["linux", "darwin"]) {
      const guarded = env();
      applyTestEnvGuard(guarded, "/scratch", platform);
      expect(guarded.DOCKER_HOST).toBe(`unix://${NONEXISTENT}/docker.sock`);
      expect(guarded.CONTAINER_HOST).toBe(`unix://${NONEXISTENT}/podman.sock`);
    }
  });

  test("git's global file is in the scratch, also with live docker (which keeps HOME)", () => {
    for (const docker of [undefined, "1"]) {
      const guarded: Record<string, string | undefined> = {
        HOME: "/home/person",
        GIT_CONFIG_GLOBAL: "/home/person/.gitconfig",
        ...(docker ? { TENTACLE_DOCKER_TESTS: docker } : {}),
      };
      applyTestEnvGuard(guarded, "/scratch", "linux");
      expect(guarded.GIT_CONFIG_GLOBAL).toBe(join("/scratch", "gitconfig"));
    }
  });

  test("the default platform is the host's own", () => {
    const guarded = env();
    applyTestEnvGuard(guarded, "/scratch");
    expect(guarded.DOCKER_HOST).toBe(guardedEngineUrl(process.platform, "docker"));
  });
});

// docs/fix/ci-test-green-2.md group A: GitHub sets `CI=true`, under which Ink
// (`is-in-ci`) writes no frame while mounted and `@colors/colors` turns colour off.
describe("the guard's CI mode", () => {
  test("removes every variable `is-in-ci` reads, and nothing else", () => {
    const guarded: Record<string, string | undefined> = {
      CI: "true",
      CONTINUOUS_INTEGRATION: "1",
      CI_JOB_ID: "9",
      GITHUB_ACTIONS: "true",
    };
    applyTestEnvGuard(guarded, "/scratch");
    expect(Object.keys(guarded).filter((key) => key === "CI" || key.startsWith("CI_"))).toEqual([]);
    expect(guarded.CONTINUOUS_INTEGRATION).toBeUndefined();
    expect(guarded.GITHUB_ACTIONS).toBe("true");
  });
});

// docs/fix/process-tests-parallel-flake.md T3: the preload's scratch (HOME and
// the temp dir every test's `mkdtemp` lands in) is REMOVED after its file, under
// the parallel gate's own runner. Leaking one per file per run is what grew the
// system temp dir to 2.4 M entries and made every Bun child boot for a minute.
describe("the guard's scratch is removed after its file", () => {
  test("a file's tmpdir() and HOME exist while it runs and are gone after", async () => {
    const proc = Bun.spawn(
      ["bun", "run", "test", "--", "./scripts/test/fixtures/env-guard/scratch.fixture.ts"],
      { cwd: join(import.meta.dir, "..", ".."), stdout: "pipe", stderr: "pipe" },
    );
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const code = await proc.exited;
    const line = `${out}\n${err}`.split("\n").find((l) => l.includes("SCRATCH-SEEN "));
    expect(line).toBeDefined();
    expect(code).toBe(0);
    const seen = JSON.parse((line ?? "").slice((line ?? "").indexOf("{"))) as {
      tmp: string;
      home: string;
    };
    if (process.env.TENTACLE_DOCKER_TESTS !== "1") expect(existsSync(seen.home)).toBe(false);
    expect(seen.tmp).toContain("tentacle-test-home-");
    expect(existsSync(seen.tmp)).toBe(false);
  }, 60_000);
});

// Bun stores an assignment of `undefined` to an env name as the STRING
// "undefined": a truthy value that outlives the test that set it and reaches
// every later file in the same test process (the serial runner shares one
// `process.env`). A `TENTACLE_PROVIDER` left that way made `loadConfig` refuse
// the next file's first-run config (`"home" is a provider name…`).
describe("no test restores an env variable with `= undefined`", () => {
  test("no test source assigns `undefined` to `process.env.<NAME>`", async () => {
    const pattern = /process\.env\.[A-Za-z_$][A-Za-z0-9_$]*\s*=\s*undefined\b/;
    const roots: readonly [string, string][] = [
      ["packages", "*/test/**/*.test.{ts,tsx}"],
      ["apps", "*/test/**/*.test.{ts,tsx}"],
      ["scripts", "test/**/*.test.{ts,tsx}"],
    ];
    const offenders: string[] = [];
    for (const [root, files] of roots) {
      const glob = new Bun.Glob(files);
      for await (const path of glob.scan({ cwd: root })) {
        const source = await readFile(`${root}/${path}`, "utf8");
        for (const [index, line] of source.split("\n").entries()) {
          if (pattern.test(line)) offenders.push(`${root}/${path}:${index + 1}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
