/**
 * HEIC/HEIF → JPEG, the ONE effectful edge (docs/feat/image-heic.md D3): the
 * OS's own decoder, in a child process. On macOS that is `sips` (ImageIO),
 * under `sandbox-exec`; on Linux it is a decoder the user installed,
 * `heif-dec`/`heif-convert` or `ffmpeg` (docs/fix/heic-linux.md). No codec
 * ships with tentacle, and where there is no confined/enough decoder there is
 * no converter at all — never an unconfined `sips` run.
 *
 * The bytes are untrusted: the decoder is handed only OUR copy of them, has no
 * network, reads nothing of the user's, writes only in the temp dir it is put
 * in, and is bounded in time, memory, output and number. What it writes is
 * believed only after core's strict checks (`convertHeicWith`).
 */
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  HEIC_CONVERT_TIMEOUT_MS,
  HEIC_JPEG_QUALITY,
  type HeicConverter,
  type HeicRefusal,
  type HeicSize,
  convertHeicWith,
} from "@tentacle/core";
import {
  type HeicChild,
  type HeicSpawn,
  type HeicSpawnOptions,
  errorLine,
  gated,
  readOutput,
  runChild,
} from "./heic-child.ts";
import { type LinuxDeps, createLinuxHeicConverter } from "./heic-convert-linux.ts";

export type { HeicChild, HeicSpawn, HeicSpawnOptions } from "./heic-child.ts";
export { createLinuxHeicConverter } from "./heic-convert-linux.ts";
export type { LinuxDeps } from "./heic-convert-linux.ts";

const SIPS = "/usr/bin/sips";
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export interface SipsDeps {
  readonly platform?: string;
  readonly exists?: (path: string) => boolean;
  readonly spawn?: HeicSpawn;
  /** Where the work happens, and the ONE place the child may write. */
  readonly tmpRoot?: string;
  readonly timeoutMs?: number;
}

/** `sips -g pixelWidth -g pixelHeight`'s answer; `<nil>` or a missing side is none. */
export function parseSipsSize(stdout: string): HeicSize | undefined {
  const side = (key: string): number | undefined => {
    const found = new RegExp(`^\\s+${key}: (\\d+)\\s*$`, "m").exec(stdout)?.[1];
    return found === undefined ? undefined : Number(found);
  };
  const w = side("pixelWidth");
  const h = side("pixelHeight");
  return w === undefined || h === undefined ? undefined : { w, h };
}

/**
 * The sandbox profile: all allowed but the network, reads of the user's files,
 * writes elsewhere, forking, and running any program but `sips` itself.
 */
export function sipsSandboxProfile(writable: string): string {
  const quoted = writable.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `(version 1)(allow default)(deny network*)(deny file-read* (subpath "/Users") (subpath "/Volumes"))(deny file-write* (require-not (subpath "${quoted}")))(deny process-fork)(deny process-exec* (require-not (literal "${SIPS}")))`;
}

/**
 * The per-user temp dir. `sips` writes its own scratch there whatever `TMPDIR`
 * says (our environment's or the empty one we give it), so it — never
 * `os.tmpdir()`, which follows `TMPDIR` — is what the sandbox leaves writable.
 */
async function userTempDir(): Promise<string> {
  const child = Bun.spawn(["/usr/bin/getconf", "DARWIN_USER_TEMP_DIR"], {
    env: {},
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  const dir = (await new Response(child.stdout).text()).trim();
  if ((await child.exited) !== 0 || !dir.startsWith("/")) {
    throw new Error("no user temp directory");
  }
  return dir;
}

/** One confined `sips` run in `dir`: its stdout, or why there is none. */
async function runSips(
  spawn: HeicSpawn,
  profile: string,
  dir: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<{ readonly stdout: string } | HeicRefusal> {
  return runChild(spawn, [SANDBOX_EXEC, "-p", profile, SIPS, ...args], dir, timeoutMs);
}

/**
 * The converter, or `undefined` where there is no confined decoder: not macOS,
 * or `sips` / `sandbox-exec` is missing (fail closed).
 */
export function createSipsHeicConverter(deps: SipsDeps = {}): HeicConverter | undefined {
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? existsSync;
  if (platform !== "darwin" || !exists(SIPS) || !exists(SANDBOX_EXEC)) {
    return undefined;
  }
  const spawn: HeicSpawn = deps.spawn ?? ((argv, options) => Bun.spawn(argv, options));
  const timeoutMs = deps.timeoutMs ?? HEIC_CONVERT_TIMEOUT_MS;
  return (bytes, limits) =>
    gated(async () => {
      let dir: string | undefined;
      try {
        // Resolved, as the sandbox sees it.
        const root = await realpath(deps.tmpRoot ?? (await userTempDir()));
        const work = await mkdtemp(join(root, "tentacle-heic-"));
        dir = work;
        const input = join(work, "in.heic");
        await writeFile(input, bytes);
        const profile = sipsSandboxProfile(root);
        const sips = (args: readonly string[]) => runSips(spawn, profile, work, args, timeoutMs);
        let outputs = 0;
        return await convertHeicWith(limits, {
          size: async () => {
            const ran = await sips(["-g", "pixelWidth", "-g", "pixelHeight", input]);
            return "refused" in ran ? ran : parseSipsSize(ran.stdout);
          },
          toJpeg: async (edge) => {
            const output = join(work, `out-${outputs}.jpg`);
            outputs += 1;
            const ran = await sips([
              "-s",
              "format",
              "jpeg",
              "-s",
              "formatOptions",
              String(HEIC_JPEG_QUALITY),
              ...(edge === undefined ? [] : ["-Z", String(edge)]),
              input,
              "--out",
              output,
            ]);
            return "refused" in ran ? ran : readOutput(output);
          },
        });
      } catch (error) {
        const why = errorLine(error instanceof Error ? error.message : String(error));
        return { refused: `the HEIC could not be converted (${why})` };
      } finally {
        if (dir !== undefined) {
          await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      }
    });
}

/** One factory's dependencies, both hosts' (the dispatch reads only `platform`). */
export type HeicConverterDeps = SipsDeps & LinuxDeps;

/**
 * The host's converter: macOS's confined `sips` (unchanged), a Linux host's
 * own decoder, `undefined` anywhere else (Windows keeps today's refusal).
 */
export function createHeicConverter(deps: HeicConverterDeps = {}): HeicConverter | undefined {
  const platform = deps.platform ?? process.platform;
  if (platform === "darwin") {
    return createSipsHeicConverter(deps);
  }
  if (platform === "linux") {
    return createLinuxHeicConverter(deps);
  }
  return undefined;
}

let memo: { readonly converter: HeicConverter | undefined } | undefined;

/** This host's converter, made once per process. */
export function defaultHeicConverter(): HeicConverter | undefined {
  memo ??= { converter: createHeicConverter() };
  return memo.converter;
}
