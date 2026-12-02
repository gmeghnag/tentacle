import { describe, expect, test } from "bun:test";
/**
 * The test env guard's engine endpoints (docs/feat/windows-containers OD11):
 * every test process must be pointed at a local endpoint that does not exist,
 * on the platform's OWN transport — on win32 a `unix://` URL is not even
 * resolvable (a drive path is not `/`-absolute), so the guard would fail every
 * CLI test at resolve time instead of at the dial.
 */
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
