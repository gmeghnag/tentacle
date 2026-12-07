/**
 * Build the media sidecar (docs/feat/live-lv1b.md D): the pion binary the desktop
 * helper spawns from its own directory. Called by `desktop-build.ts` after the
 * helper. EXPERIMENTAL: skipped under CI (the release assets are unchanged) and
 * where there is no `go`.
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";

export type SidecarExec = (argv: string[], env: Record<string, string>) => Promise<number>;

export interface SidecarStep {
  argv: string[];
  env: Record<string, string>;
}

export type SidecarPlan =
  | { kind: "build"; steps: SidecarStep[] }
  | { kind: "skip"; reason: string };

const SIDECAR_NAME = "tentacle-media-sidecar";
const SIDECAR_IDENTIFIER = "dev.tentacle.desktop.media";
const UNIVERSAL_ARCHES = ["arm64", "amd64"];

export function sidecarBuildPlan(facts: {
  ci: string | undefined;
  goPath: string | null;
  universal: boolean;
  pkg: string;
  target: string;
}): SidecarPlan {
  const { ci, goPath, universal, pkg, target } = facts;
  if (ci) return { kind: "skip", reason: "CI is set (the sidecar is experimental)" };
  if (goPath === null) return { kind: "skip", reason: "no `go` on PATH" };
  const env = {
    CGO_ENABLED: "0",
    GOOS: "darwin",
    // Never fetch another toolchain, never rewrite go.mod.
    GOTOOLCHAIN: "local",
    GOFLAGS: "-mod=readonly",
  };
  // `-trimpath`: no build paths (and so no user name) in the binary.
  const build = (out: string, arch?: string): SidecarStep => ({
    argv: [goPath, "-C", pkg, "build", "-trimpath", "-ldflags=-s -w", "-o", out, "."],
    env: arch === undefined ? env : { ...env, GOARCH: arch },
  });
  if (!universal) return { kind: "build", steps: [build(target)] };
  const slices = UNIVERSAL_ARCHES.map((arch) => `${target}.${arch}`);
  return {
    kind: "build",
    steps: [
      ...UNIVERSAL_ARCHES.map((arch) => build(`${target}.${arch}`, arch)),
      { argv: ["lipo", "-create", ...slices, "-output", target], env: {} },
    ],
  };
}

const spawn: SidecarExec = async (argv, env) =>
  Bun.spawn(argv, { env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit" }).exited;

export async function buildSidecar(options: {
  ci: string | undefined;
  goPath: string | null;
  universal: boolean;
  signingIdentity?: string;
  root: string;
  outDir: string;
  exec?: SidecarExec;
  log?: (line: string) => void;
}): Promise<void> {
  const { ci, goPath, universal, signingIdentity, root, outDir } = options;
  const exec = options.exec ?? spawn;
  const log = options.log ?? ((line: string) => console.log(line));
  const target = join(outDir, SIDECAR_NAME);
  const pkg = join(root, "native", "media-sidecar");
  const plan = sidecarBuildPlan({ ci, goPath, universal, pkg, target });
  // Removed either way: a skipped or failed build must not leave an older one
  // beside the new helper.
  await rm(target, { force: true });
  if (plan.kind === "skip") {
    log(`desktop:build: media sidecar skipped: ${plan.reason}`);
    return;
  }
  const sign =
    signingIdentity === undefined
      ? ["--sign", "-"]
      : ["--sign", signingIdentity, "--options", "runtime", "--timestamp"];
  const steps = [
    ...plan.steps,
    { argv: ["codesign", "--force", ...sign, "--identifier", SIDECAR_IDENTIFIER, target], env: {} },
  ];
  try {
    for (const step of steps) {
      const code = await exec(step.argv, step.env);
      if (code !== 0) {
        await rm(target, { force: true });
        throw new Error(`media sidecar: \`${step.argv[0]}\` exited with ${code}`);
      }
    }
  } finally {
    for (const arch of UNIVERSAL_ARCHES) await rm(`${target}.${arch}`, { force: true });
  }
  log(`desktop:build: wrote ${target}`);
}
