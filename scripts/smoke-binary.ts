/**
 * Smoke a compiled `tentacle` binary by what it PRINTS (docs/fix/windows-binary-runs.md).
 *
 * The v0.11.0 Windows exe exited 0 with no byte on any stream for every
 * argument, and the release smoke only ran `--version` for its exit code, so it
 * shipped. This one demands `tentacle <version>` from `--version` (the version
 * read from the binary's own markers, as `scripts/build.ts` reports it) and a
 * non-empty `--help`.
 *
 * Usage: `bun scripts/smoke-binary.ts <path>` (build.yml's Smoke step); also
 * called by `scripts/build.ts` when the host can run what it built.
 */
import { findAllBuildMarkers, readBinaryVersion } from "../packages/cli/src/version-marker.ts";
import { devBuildVersion } from "../packages/cli/src/version.ts";

/** One run of the binary: what `checkSmoke` decides on. */
export interface RunResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly timedOut?: boolean;
}

export interface SmokeResults {
  readonly version: RunResult;
  readonly help: RunResult;
}

/** A run that hangs (e.g. waits on stdin) is a failure, not a stuck CI job. */
export const SMOKE_TIMEOUT_MS = 10_000;

const timedOut = (flag: string): string =>
  `${flag} did not exit within ${SMOKE_TIMEOUT_MS / 1000} s`;

/**
 * The decision, pure: `undefined` when the binary answered as a working
 * tentacle, else one line naming what came back. A `\r\n` (Windows console)
 * is normalised; any other byte difference is a real failure.
 */
export function checkSmoke(results: SmokeResults, expected: string): string | undefined {
  const wanted = `tentacle ${expected}`;
  const version = results.version;
  if (version.timedOut === true) return timedOut("--version");
  if (version.exitCode !== 0 || version.stdout.replace(/\r\n/g, "\n") !== `${wanted}\n`) {
    return `--version printed ${JSON.stringify(version.stdout)} (exit ${version.exitCode}), expected ${JSON.stringify(wanted)}`;
  }
  const help = results.help;
  if (help.timedOut === true) return timedOut("--help");
  if (help.exitCode !== 0 || help.stdout.trim() === "") {
    return `--help printed ${JSON.stringify(help.stdout)} (exit ${help.exitCode}), expected a non-empty help text`;
  }
  return undefined;
}

/**
 * Can this host execute a build for `target`? An unset target is a native
 * build; otherwise only the exact `bun-<os>-<arch>` of the host (a `-baseline`
 * or `-musl` variant, or another os/arch, is not run).
 */
export function nativeTarget(target: string | undefined, platform: string, arch: string): boolean {
  if (target === undefined || target === "") return true;
  const os = platform === "win32" ? "windows" : platform;
  return target === `bun-${os}-${arch}`;
}

function run(path: string, flag: string): RunResult {
  const proc = Bun.spawnSync([path, flag], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: SMOKE_TIMEOUT_MS,
  });
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString(),
    // Set by Bun on a `timeout` kill, but not in the pinned `@types/bun`.
    timedOut: (proc as { exitedDueToTimeout?: boolean }).exitedDueToTimeout === true,
  };
}

/**
 * Run the binary at `path` and check it. The expected version comes from the
 * binary's own markers (exactly as `scripts/build.ts` prints it): a release
 * build expects the plain version, a dev build `+<id>`.
 */
export async function smokeBinary(path: string): Promise<string | undefined> {
  const marked = await readBinaryVersion(path);
  if (marked === undefined) return `${path} carries no version marker`;
  const builds = findAllBuildMarkers(new Uint8Array(await Bun.file(path).arrayBuffer()));
  if (builds.length > 1) return `${path} carries ${builds.length} build markers`;
  const expected = devBuildVersion(marked, builds[0]);
  return checkSmoke({ version: run(path, "--version"), help: run(path, "--help") }, expected);
}

if (import.meta.main) {
  const path = process.argv[2];
  if (path === undefined) {
    console.error("usage: bun scripts/smoke-binary.ts <path to a compiled tentacle>");
    process.exit(2);
  }
  const failure = await smokeBinary(path);
  if (failure !== undefined) {
    console.error(`error: ${failure}`);
    process.exit(1);
  }
  console.log(`smoke ok: ${path}`);
}
