/**
 * HEIC/HEIF → JPEG on a Linux host, with a decoder the user installed
 * (docs/fix/heic-linux.md). No codec ships with tentacle: `heif-dec` /
 * `heif-convert` (libheif) are preferred, `ffmpeg` 8.1+ works (older versions
 * cannot compose a tiled HEIC), and where neither is usable there is no
 * converter at all — the one sentence of `HEIC_NO_DECODER_LINUX`.
 *
 * The size needs no decoder: core's `readHeifSize` reads the primary item's
 * `ispe` + `irot` in-process. The child is confined where the host allows it
 * (`bwrap`, probed once), always bounded in memory (`ulimit -v`), in time, and
 * handed only OUR copy of the bytes, in a temp dir it is put in.
 */
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  HEIC_CONVERT_TIMEOUT_MS,
  HEIC_DECODER_MEMORY_BYTES,
  HEIC_JPEG_QUALITY,
  HEIC_NO_DECODER_LINUX,
  type HeicConverter,
  type HeicRefusal,
  type HeicSize,
  convertHeicWith,
  readHeifSize,
} from "@tentacle/core";
import { type HeicSpawn, errorLine, gated, readOutput, runChild } from "./heic-child.ts";
import { type PictureEncoder, createJpegEncoder } from "./image-codecs.ts";
import { downscaleJpeg } from "./image-view.ts";

/** The decoders, best first: a name order that outranks the directory order. */
const DECODERS = ["heif-dec", "heif-convert", "ffmpeg"] as const;
type Decoder = (typeof DECODERS)[number];

/** Where a decoder is looked for when `PATH` does not say: absolute only, never relative. */
const SEARCH_DIRS = [
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/home/linuxbrew/.linuxbrew/bin",
  "/snap/bin",
];

/** ffmpeg composes a tiled HEIC from 8.1 on (8.0 shows one tile, ignores `irot`). */
const FFMPEG_FLOOR: readonly [number, number] = [8, 1];

const BWRAP = "bwrap";

/** `ulimit -v` counts KiB; the decode child never sees more than this. */
const ULIMIT_KIB = HEIC_DECODER_MEMORY_BYTES / 1024;

/** `sh -c` guard, then the decoder: the shell is the only confined-by-nothing part. */
const ULIMIT_SCRIPT = `ulimit -v ${ULIMIT_KIB} && exec "$0" "$@"`;

export interface LinuxDeps {
  readonly platform?: string;
  readonly exists?: (path: string) => boolean;
  readonly spawn?: HeicSpawn;
  /** Where the work happens, and the ONE place the child may write. */
  readonly tmpRoot?: string;
  readonly timeoutMs?: number;
  /** The `PATH` searched for a decoder (absolute entries only). */
  readonly pathEnv?: string;
  /** Our pixels → a file: JPEG where possible, PNG when there is no encoder. */
  readonly encode?: PictureEncoder;
}

const absoluteDirs = (...lists: readonly (readonly string[])[]): string[] => {
  const seen = new Set<string>();
  for (const list of lists) {
    for (const dir of list) {
      if (dir.startsWith("/")) {
        seen.add(dir);
      }
    }
  }
  return [...seen];
};

/** The first `name` found in `dirs`, in `dirs` order. */
function find(
  name: string,
  dirs: readonly string[],
  exists: (p: string) => boolean,
): string | undefined {
  for (const dir of dirs) {
    const path = join(dir, name);
    if (exists(path)) {
      return path;
    }
  }
  return undefined;
}

/** `ffmpeg version 8.1.2 …` → `[8, 1]`; anything else is no version at all. */
function ffmpegVersion(stdout: string): readonly [number, number] | undefined {
  const found = /^ffmpeg version (\d+)\.(\d+)/m.exec(stdout);
  return found === null ? undefined : [Number(found[1]), Number(found[2])];
}

const atLeast = (found: readonly [number, number], floor: readonly [number, number]): boolean =>
  found[0] > floor[0] || (found[0] === floor[0] && found[1] >= floor[1]);

/** The displayed size: `irot` turns the stored box by a quarter. */
function displayed(size: HeicSize & { readonly rotation: number }): HeicSize {
  return size.rotation === 90 || size.rotation === 270
    ? { w: size.h, h: size.w }
    : { w: size.w, h: size.h };
}

/** The displayed box at a longest side of `edge`, never upscaled by `edge` alone. */
function sized(size: HeicSize, edge: number): HeicSize {
  const long = Math.max(size.w, size.h);
  if (edge >= long) {
    return size;
  }
  const scale = edge / long;
  return { w: Math.max(1, Math.round(size.w * scale)), h: Math.max(1, Math.round(size.h * scale)) };
}

/**
 * The narrow namespace: no network, no environment, no writes outside `work`,
 * and only the decoder's own directory added to what a program needs to run.
 */
function bwrapPrefix(bwrap: string, decoder: string, work: string): string[] {
  const decoderDir = dirname(decoder);
  return [
    bwrap,
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--ro-bind",
    "/usr",
    "/usr",
    "--ro-bind-try",
    "/bin",
    "/bin",
    "--ro-bind-try",
    "/lib",
    "/lib",
    "--ro-bind-try",
    "/lib64",
    "/lib64",
    "--ro-bind-try",
    "/etc/ld.so.cache",
    "/etc/ld.so.cache",
    "--ro-bind-try",
    decoderDir,
    decoderDir,
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--bind",
    work,
    work,
    "--chdir",
    work,
    "--",
  ];
}

const conversionArgs = (decoder: Decoder, out: string, size: HeicSize | undefined): string[] => {
  if (decoder === "ffmpeg") {
    return [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-protocol_whitelist",
      "file",
      "-i",
      "in.heic",
      ...(size === undefined ? [] : ["-s", `${size.w}x${size.h}`]),
      "-frames:v",
      "1",
      "-q:v",
      "3",
      "-y",
      out,
    ];
  }
  // libheif has no resize option: the whole picture, then our own shrink.
  return ["-q", String(HEIC_JPEG_QUALITY), "in.heic", out];
};

/**
 * This host's converter from the decoders the user installed, or `undefined`
 * where none of them can read a HEIC (Windows, a bare host): a refusal, never a
 * decoder we do not have. The lookup and the `ffmpeg -version` probe happen on
 * call, once per resolved path.
 */
export function createLinuxHeicConverter(deps: LinuxDeps = {}): HeicConverter {
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? existsSync;
  const spawn: HeicSpawn = deps.spawn ?? ((argv, options) => Bun.spawn(argv, options));
  const timeoutMs = deps.timeoutMs ?? HEIC_CONVERT_TIMEOUT_MS;
  const encode = deps.encode ?? createJpegEncoder();
  const root = deps.tmpRoot ?? tmpdir();
  /** Per resolved path: is this `ffmpeg` new enough? One child per path, ever. */
  const versions = new Map<string, Promise<readonly [number, number] | undefined>>();
  /** Once per converter: can `bwrap` actually unshare here? */
  let confined: Promise<boolean> | undefined;

  /** Is the sandbox usable? Probed on the FIRST conversion, in its own work dir. */
  const canConfine = (bwrap: string, decoder: string, work: string): Promise<boolean> => {
    confined ??= (async () => {
      const ran = await runChild(
        spawn,
        [...bwrapPrefix(bwrap, decoder, work), "/bin/true"],
        work,
        timeoutMs,
      );
      return !("refused" in ran);
    })();
    return confined;
  };

  const version = (ffmpeg: string): Promise<readonly [number, number] | undefined> => {
    let known = versions.get(ffmpeg);
    if (known === undefined) {
      known = (async () => {
        const ran = await runChild(spawn, [ffmpeg, "-hide_banner", "-version"], root, timeoutMs);
        return "refused" in ran ? undefined : ffmpegVersion(ran.stdout);
      })();
      versions.set(ffmpeg, known);
    }
    return known;
  };

  /** The decoder to use, or none: absolute paths only, name order first. */
  const pick = async (): Promise<
    { decoder: Decoder; path: string; bwrap?: string } | undefined
  > => {
    const dirs = absoluteDirs((deps.pathEnv ?? process.env.PATH ?? "").split(":"), SEARCH_DIRS);
    const bwrap = find(BWRAP, dirs, exists);
    for (const decoder of DECODERS) {
      const path = find(decoder, dirs, exists);
      if (path === undefined) {
        continue;
      }
      if (decoder !== "ffmpeg") {
        return { decoder, path, ...(bwrap === undefined ? {} : { bwrap }) };
      }
      const found = await version(path);
      if (found !== undefined && atLeast(found, FFMPEG_FLOOR)) {
        return { decoder, path, ...(bwrap === undefined ? {} : { bwrap }) };
      }
    }
    return undefined;
  };

  return (bytes, limits) =>
    gated(async () => {
      const decoder = await pick();
      if (decoder === undefined) {
        return { refused: HEIC_NO_DECODER_LINUX };
      }
      let dir: string | undefined;
      try {
        // No `realpath`: the paths we pass stay literally under the root we were given.
        const work = await mkdtemp(join(root, "tentacle-heic-"));
        dir = work;
        const input = join(work, "in.heic");
        await writeFile(input, bytes);
        const sandboxed =
          decoder.bwrap !== undefined && (await canConfine(decoder.bwrap, decoder.path, work));
        // The boxes declare the size (and the quarter turn): no child, no cost.
        const declared = readHeifSize(bytes);
        const box = declared === undefined ? undefined : displayed(declared);
        let outputs = 0;
        return await convertHeicWith(limits, {
          size: async () => declared,
          toJpeg: async (edge) => {
            const name = `out-${outputs}.jpg`;
            outputs += 1;
            // ffmpeg resizes itself; libheif cannot, so it gets the whole picture.
            const wanted =
              edge === undefined || box === undefined || decoder.decoder !== "ffmpeg"
                ? undefined
                : sized(box, edge);
            const argv = [
              "/bin/sh",
              "-c",
              ULIMIT_SCRIPT,
              decoder.path,
              ...conversionArgs(decoder.decoder, name, wanted),
            ];
            const ran = await runChild(
              spawn,
              sandboxed && decoder.bwrap !== undefined
                ? [...bwrapPrefix(decoder.bwrap, decoder.path, work), ...argv]
                : argv,
              work,
              timeoutMs,
            );
            if ("refused" in ran) {
              return ran;
            }
            const jpeg = await readOutput(join(work, name));
            if (!(jpeg instanceof Uint8Array)) {
              return jpeg;
            }
            if (edge === undefined || decoder.decoder === "ffmpeg") {
              return jpeg;
            }
            const shrunk = await downscaleJpeg(jpeg, edge, encode);
            return "refused" in shrunk
              ? {
                  refused: `the HEIC could not be converted (${shrunk.refused})`,
                }
              : shrunk.bytes;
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
