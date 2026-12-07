import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SidecarExec, buildSidecar, sidecarBuildPlan } from "../desktop-sidecar";

const base = { goPath: "/opt/go/bin/go", universal: false, pkg: "/pkg", target: "/out/side" };

function recorder(code = 0) {
  const calls: { argv: string[]; env: Record<string, string> }[] = [];
  const exec: SidecarExec = async (argv, env) => {
    calls.push({ argv, env });
    return code;
  };
  return { calls, exec };
}

async function withStale(run: (outDir: string, target: string) => Promise<void>) {
  const outDir = await mkdtemp(join(tmpdir(), "sidecar-"));
  const target = join(outDir, "tentacle-media-sidecar");
  try {
    await writeFile(target, "stale");
    await run(outDir, target);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

describe("sidecarBuildPlan", () => {
  test("skips under CI even when go is there", () => {
    expect(sidecarBuildPlan({ ...base, ci: "true" }).kind).toBe("skip");
  });

  test("skips without go", () => {
    expect(sidecarBuildPlan({ ...base, ci: undefined, goPath: null }).kind).toBe("skip");
  });

  test("builds with the local toolchain, readonly modules and no build paths", () => {
    const plan = sidecarBuildPlan({ ...base, ci: "" });
    if (plan.kind !== "build") throw new Error(`expected a build, got ${plan.reason}`);
    expect(plan.steps).toHaveLength(1);
    const step = plan.steps[0];
    expect(step?.env).toMatchObject({
      CGO_ENABLED: "0",
      GOTOOLCHAIN: "local",
      GOFLAGS: "-mod=readonly",
    });
    expect(step?.argv).toContain("-trimpath");
    expect(step?.argv).toContain("-ldflags=-s -w");
    expect(step?.argv[0]).toBe("/opt/go/bin/go");
  });

  test("universal is two arches and a lipo", () => {
    const plan = sidecarBuildPlan({ ...base, ci: undefined, universal: true });
    if (plan.kind !== "build") throw new Error(`expected a build, got ${plan.reason}`);
    expect(plan.steps.map((step) => step.env.GOARCH)).toEqual(["arm64", "amd64", undefined]);
    expect(plan.steps[2]?.argv.slice(0, 2)).toEqual(["lipo", "-create"]);
    expect(plan.steps[2]?.argv).toContain("/out/side.arm64");
    expect(plan.steps[2]?.argv).toContain("/out/side.amd64");
  });
});

describe("buildSidecar", () => {
  test("a skip says why, runs nothing and removes a stale binary", async () => {
    for (const facts of [
      { ci: "1", goPath: "/opt/go/bin/go" },
      { ci: undefined, goPath: null },
    ]) {
      await withStale(async (outDir, target) => {
        const { calls, exec } = recorder();
        const lines: string[] = [];
        await buildSidecar({
          ...facts,
          universal: false,
          root: "/repo",
          outDir,
          exec,
          log: (line) => lines.push(line),
        });
        expect(calls).toEqual([]);
        expect(existsSync(target)).toBe(false);
        expect(lines.join("\n")).toContain("skipped");
      });
    }
  });

  test("a build is signed under its own identifier", async () => {
    await withStale(async (outDir, target) => {
      const { calls, exec } = recorder();
      await buildSidecar({
        ci: undefined,
        goPath: "/opt/go/bin/go",
        universal: false,
        root: "/repo",
        outDir,
        exec,
        log: () => {},
      });
      const sign = calls.at(-1)?.argv;
      expect(sign?.[0]).toBe("codesign");
      expect(sign).toContain("dev.tentacle.desktop.media");
      expect(sign?.at(-1)).toBe(target);
    });
  });

  test("a failed build fails loudly and leaves no stale binary", async () => {
    await withStale(async (outDir, target) => {
      const { exec } = recorder(1);
      const built = buildSidecar({
        ci: undefined,
        goPath: "/opt/go/bin/go",
        universal: false,
        root: "/repo",
        outDir,
        exec,
        log: () => {},
      });
      await expect(built).rejects.toThrow("media sidecar");
      expect(existsSync(target)).toBe(false);
    });
  });
});
