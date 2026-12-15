/**
 * docs/fix/heic-linux.md T1–T13: HEIC → JPEG on a Linux host, with a decoder
 * the user installed — over a fake spawner, so argv, confinement and cleanup
 * are pinned without running anything.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HEIC_NO_DECODER_LINUX } from "@tentacle/core";
import {
  type HeicSpawn,
  type HeicSpawnOptions,
  createHeicConverter,
  createLinuxHeicConverter,
} from "../src/heic-convert.ts";
import { createJpegEncoder } from "../src/image-codecs.ts";

const baseline = new Uint8Array(
  await Bun.file(
    `${import.meta.dir}/../../core/test/fixtures/jpeg/small-baseline.jpg`,
  ).arrayBuffer(),
);
/** A real HEIC (64×48, orientation 1): the size comes from its boxes, in-process. */
const heic = new Uint8Array(
  await Bun.file(
    `${import.meta.dir}/../../core/test/fixtures/heic/small-orient-1.heic`,
  ).arrayBuffer(),
);
/** The same picture turned a quarter by `irot`: stored 64×48, displayed 48×64. */
const turned = new Uint8Array(
  await Bun.file(
    `${import.meta.dir}/../../core/test/fixtures/heic/small-orient-6.heic`,
  ).arrayBuffer(),
);
const HEIF = "/usr/bin/heif-dec";
const HEIF_CONVERT = "/usr/bin/heif-convert";
const FFMPEG = "/usr/bin/ffmpeg";
const BWRAP = "/usr/bin/bwrap";
const LIMITS = { maxEdge: 4032, maxBytes: 1_000_000 };
const PATH_ENV = "/usr/bin:/bin";
const VERSION = "ffmpeg version 8.1.2 Copyright (c) 2000-2026 the FFmpeg developers\n";

/** The 64×48 fixture with another size written into its frame header. */
const jpegOf = (width: number, height: number): Uint8Array => {
  const out = new Uint8Array(baseline);
  const at = out.findIndex((b, i) => b === 0xff && out[i + 1] === 0xc0) + 5;
  out.set([height >> 8, height & 0xff, width >> 8, width & 0xff], at);
  return out;
};

const stream = (text: string): ReadableStream<Uint8Array> =>
  new Response(text).body as ReadableStream<Uint8Array>;

interface Call {
  readonly argv: readonly string[];
  readonly options: HeicSpawnOptions;
}

interface Script {
  /** What `<ffmpeg> -version` prints. */
  readonly version?: string;
  /** May `bwrap` start at all? (`false` → a namespace refusal) */
  readonly bwrap?: boolean;
  /** Can the namespace exec the decoder? (`false` → `bwrap: execvp …`) */
  readonly bwrapExec?: boolean;
  /** A conversion child that exits non-zero with this stderr. */
  readonly fail?: string;
  /** Write the output this way instead of the default whole JPEG. */
  readonly convert?: (out: string, argv: readonly string[], edge: number | undefined) => void;
}

/** The decoder + its args, inside the `/bin/sh -c '…' <decoder> <args…>` wrapper. */
function unwrap(argv: readonly string[]): { decoder: string; args: readonly string[] } {
  const sh = argv.indexOf("/bin/sh");
  return { decoder: argv[sh + 3] ?? "", args: argv.slice(sh + 4) };
}

function fakeSpawn(script: Script = {}) {
  const calls: Call[] = [];
  const spawn: HeicSpawn = (argv, options) => {
    calls.push({ argv, options });
    const isVersion = argv.includes("-version") && !argv.includes(BWRAP);
    const isProbe = isProbeCall(argv);
    if (isVersion || isProbe) {
      const out = (code: number, stdout = "", stderr = "") => ({
        exited: Promise.resolve(code),
        stdout: stream(stdout),
        stderr: stream(stderr),
        kill: () => {},
      });
      if (isVersion) return out(0, script.version ?? VERSION);
      if (script.bwrap === false) {
        return out(1, "", "bwrap: No permissions to creating new namespace");
      }
      // The probe of the OLD code (`/bin/true`) still works here: only the decoder is unreachable.
      if (script.bwrapExec === false && argv.at(-1) !== "/bin/true") {
        return out(1, "", `bwrap: execvp ${argv.at(-2) ?? ""}: No such file or directory`);
      }
      // A usage error inside the namespace still proves the binary ran there.
      return argv.at(-1) === "/bin/true" ? out(0) : out(1, "", "usage: heif-dec");
    }
    const { decoder, args } = unwrap(argv);
    // As a real child would: relative paths are the cwd's.
    const out = resolve(options.cwd, args.at(-1) ?? "");
    if (script.fail !== undefined) {
      return {
        exited: Promise.resolve(2),
        stdout: stream(""),
        stderr: stream(script.fail),
        kill: () => {},
      };
    }
    const s = args.indexOf("-s");
    const edge =
      s === -1
        ? undefined
        : (() => {
            const [w, h] = (args[s + 1] ?? "").split("x").map(Number);
            return Math.max(w ?? 0, h ?? 0);
          })();
    if (script.convert !== undefined) {
      script.convert(out, args, edge);
    } else if (s !== -1) {
      const [w, h] = (args[s + 1] ?? "").split("x").map(Number);
      writeFileSync(out, jpegOf(w ?? 64, h ?? 48));
    } else if (decoder === FFMPEG) {
      writeFileSync(out, jpegOf(64, 48));
    } else {
      writeFileSync(out, baseline);
    }
    return {
      exited: Promise.resolve(0),
      stdout: stream(""),
      stderr: stream(""),
      kill: () => {},
    };
  };
  return { calls, spawn };
}

let root = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "heic-linux-test-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const present =
  (...paths: string[]) =>
  (path: string) =>
    paths.includes(path);

const linuxWith = (
  spawn: HeicSpawn,
  more: {
    exists?: (path: string) => boolean;
    pathEnv?: string;
    timeoutMs?: number;
    encode?: ReturnType<typeof createJpegEncoder>;
    realpath?: (path: string) => string | undefined;
  } = {},
) =>
  createLinuxHeicConverter({
    platform: "linux",
    exists: present(HEIF),
    spawn,
    tmpRoot: root,
    pathEnv: PATH_ENV,
    ...more,
  });

/** The usability probe: bwrap running the decoder (or `/bin/true`), never a conversion. */
const isProbeCall = (argv: readonly string[]): boolean =>
  argv.includes(BWRAP) &&
  (argv.at(-1) === "--help" || argv.at(-1) === "-version" || argv.at(-1) === "/bin/true");

const conversions = (calls: readonly Call[]) =>
  calls.filter((call) => call.argv.includes("/bin/sh") && !isProbeCall(call.argv));

describe("the Linux decoder's argv", () => {
  test("heif-dec: our copy in, `-q 80`, out in our temp dir, under ulimit", async () => {
    const { calls, spawn } = fakeSpawn();
    const result = await linuxWith(spawn)(heic, LIMITS);
    expect(result).toMatchObject({ width: 64, height: 48, sourceWidth: 64, sourceHeight: 48 });
    const [call] = conversions(calls);
    const { argv } = call ?? { argv: [] };
    expect(argv.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
    expect(argv[2]).toBe('ulimit -v 4194304 && exec "$0" "$@"');
    const { decoder, args } = unwrap(argv);
    expect(decoder).toBe(HEIF);
    expect(args.slice(0, 3)).toEqual(["-q", "80", "in.heic"]);
    expect(args[3]).toMatch(/^out-\d+\.jpg$/);
    expect(call?.options.cwd).toContain("tentacle-heic-");
    expect(call?.options.env).toEqual({});
    expect(await readdir(root)).toEqual([]);
  });

  test("heif-convert is used the same way", async () => {
    const { calls, spawn } = fakeSpawn();
    const convert = linuxWith(spawn, { exists: present(HEIF_CONVERT) });
    expect(await convert(heic, LIMITS)).toMatchObject({ width: 64, height: 48 });
    expect(unwrap(conversions(calls)[0]?.argv ?? []).decoder).toBe(HEIF_CONVERT);
  });

  test("ffmpeg: no resize without a shrink; `-s` with displayed dims for one", async () => {
    const convert = (spawn: HeicSpawn) => linuxWith(spawn, { exists: present(FFMPEG) });
    const whole = fakeSpawn();
    expect(await convert(whole.spawn)(heic, LIMITS)).toMatchObject({ width: 64, height: 48 });
    const wholeArgs = unwrap(conversions(whole.calls)[0]?.argv ?? []).args;
    expect(wholeArgs).toContain("-protocol_whitelist");
    expect(wholeArgs).toContain("file");
    expect(wholeArgs).not.toContain("-s");

    const shrunk = fakeSpawn();
    expect(await convert(shrunk.spawn)(heic, { ...LIMITS, maxEdge: 32 })).toMatchObject({
      width: 32,
      height: 24,
    });
    const args = unwrap(conversions(shrunk.calls)[0]?.argv ?? []).args;
    expect(args.slice(args.indexOf("-s"), args.indexOf("-s") + 2)).toEqual(["-s", "32x24"]);
  });

  test("the `irot` quarter turn is in the `-s` box, not only the stored size", async () => {
    const { calls, spawn } = fakeSpawn();
    const convert = linuxWith(spawn, { exists: present(FFMPEG) });
    // Displayed 48×64: edge 32 is 24×32, not the stored 64×48's 32×24.
    await convert(turned, { ...LIMITS, maxEdge: 32 });
    const args = unwrap(conversions(calls)[0]?.argv ?? []).args;
    expect(args.slice(args.indexOf("-s"), args.indexOf("-s") + 2)).toEqual(["-s", "24x32"]);
  });

  test("heif-dec outranks ffmpeg, whatever the directory order", async () => {
    const { calls, spawn } = fakeSpawn();
    const convert = linuxWith(spawn, { exists: present(FFMPEG, "/bin/heif-dec") });
    await convert(heic, LIMITS);
    expect(unwrap(conversions(calls)[0]?.argv ?? []).decoder).toBe("/bin/heif-dec");
  });
});

describe("where no decoder can be used", () => {
  test("none installed: one sentence, not a child", async () => {
    const { calls, spawn } = fakeSpawn();
    const result = await linuxWith(spawn, { exists: () => false })(heic, LIMITS);
    expect(result).toEqual({ refused: HEIC_NO_DECODER_LINUX });
    expect(HEIC_NO_DECODER_LINUX).toContain("install libheif");
    expect(calls).toEqual([]);
    expect(await readdir(root)).toEqual([]);
  });

  test("a relative or empty PATH entry never runs a workspace binary", async () => {
    const { calls, spawn } = fakeSpawn();
    const convert = linuxWith(spawn, {
      exists: (path) => path === "heif-dec" || path === "relative/bin/heif-dec",
      pathEnv: ".:relative/bin:",
    });
    expect(await convert(heic, LIMITS)).toEqual({ refused: HEIC_NO_DECODER_LINUX });
    expect(calls).toEqual([]);
  });

  test("an ffmpeg below 8.1 is no decoder, and its version is asked once", async () => {
    const { calls, spawn } = fakeSpawn({ version: "ffmpeg version 8.0 Copyright\n" });
    const convert = linuxWith(spawn, { exists: present(FFMPEG) });
    expect(await convert(heic, LIMITS)).toEqual({ refused: HEIC_NO_DECODER_LINUX });
    expect(await convert(heic, LIMITS)).toEqual({ refused: HEIC_NO_DECODER_LINUX });
    expect(calls.filter((call) => call.argv.includes("-version"))).toHaveLength(1);
    expect(conversions(calls)).toEqual([]);
  });
});

describe("the child", () => {
  test("a hang is killed at the timeout and its directory removed", async () => {
    const signals: string[] = [];
    const spawn: HeicSpawn = () => {
      let exit: (code: number) => void = () => {};
      return {
        exited: new Promise<number>((resolve) => {
          exit = resolve;
        }),
        stdout: new ReadableStream<Uint8Array>(),
        stderr: new ReadableStream<Uint8Array>(),
        kill: (signal) => {
          signals.push(signal);
          exit(137);
        },
      };
    };
    const result = await linuxWith(spawn, { timeoutMs: 20 })(heic, LIMITS);
    expect(result).toEqual({ refused: "the HEIC took over 0.02 s to decode" });
    expect(signals).toEqual(["SIGKILL"]);
    expect(await readdir(root)).toEqual([]);
  });

  test("a refused ulimit (the shell stops) is a refusal quoting it", async () => {
    const { spawn } = fakeSpawn({ fail: "sh: 1: ulimit: not found" });
    const result = await linuxWith(spawn)(heic, LIMITS);
    expect(result).toEqual({ refused: "the HEIC could not be decoded (sh: 1: ulimit: not found)" });
  });

  test("no argv names the user's path, and nothing outside our temp dir", async () => {
    const { calls, spawn } = fakeSpawn();
    await linuxWith(spawn)(heic, { ...LIMITS, maxEdge: 32 });
    const allowed = new Set([
      "/bin/sh",
      HEIF,
      "/usr/bin/sips",
      "/usr/bin/sandbox-exec",
      "/bin/true",
    ]);
    for (const { argv } of conversions(calls)) {
      for (const arg of argv) {
        if (!arg.startsWith("/")) continue;
        const isBinary = allowed.has(arg);
        const isOurs = arg.includes("/tentacle-heic-") && arg.includes(root);
        expect(isBinary || isOurs).toBe(true);
      }
    }
  });

  test("bwrap when its probe works: every run is namespaced, probed once", async () => {
    const { calls, spawn } = fakeSpawn();
    const convert = linuxWith(spawn, { exists: present(HEIF, BWRAP) });
    expect(await convert(heic, LIMITS)).toMatchObject({ width: 64, height: 48 });
    expect(await convert(heic, LIMITS)).toMatchObject({ width: 64, height: 48 });
    const [first] = conversions(calls);
    expect(first?.argv[0]).toBe(BWRAP);
    expect(first?.argv).toContain("--unshare-all");
    expect(first?.argv).toContain("--clearenv");
    expect(first?.argv).toContain("--die-with-parent");
    expect(first?.options.env).toEqual({});
    // The probe runs THE DECODER, not `/bin/true`: that is what a namespace must prove.
    const probes = calls.filter((call) => isProbeCall(call.argv));
    expect(probes).toHaveLength(1);
    expect(probes[0]?.argv).toContain(HEIF);
    expect(probes[0]?.argv.at(-1)).toBe("--help");
  });

  test("a namespace that cannot exec the decoder falls back to unconfined", async () => {
    const { calls, spawn } = fakeSpawn({ bwrapExec: false });
    const convert = linuxWith(spawn, { exists: present(HEIF, BWRAP) });
    expect(await convert(heic, LIMITS)).toMatchObject({ width: 64, height: 48 });
    const [call] = conversions(calls);
    expect(call?.argv[0]).toBe("/bin/sh");
    expect(call?.argv).not.toContain("--unshare-all");
  });

  test("a Linuxbrew decoder takes its whole tree into the namespace", async () => {
    const brew = "/home/linuxbrew/.linuxbrew";
    const decoder = `${brew}/bin/heif-dec`;
    const real = `${brew}/Cellar/libheif/1.19.5/bin/heif-dec`;
    const { calls, spawn } = fakeSpawn();
    const convert = linuxWith(spawn, {
      exists: present(decoder, BWRAP),
      pathEnv: `${brew}/bin`,
      realpath: (path) => (path === decoder ? real : path),
    });
    expect(await convert(heic, LIMITS)).toMatchObject({ width: 64, height: 48 });
    const [call] = conversions(calls);
    expect(call?.argv[0]).toBe(BWRAP);
    const argv = call?.argv ?? [];
    expect(argv).toContain(`${brew}/bin`);
    // Its libraries and the Cellar the bin symlink points into come along.
    expect(argv).toContain(`${brew}/Cellar/libheif/1.19.5/bin`);
    expect(argv).toContain(brew);
  });

  test("/snap/bin is not searched: a snap wrapper cannot run confined", async () => {
    const { calls, spawn } = fakeSpawn();
    const convert = linuxWith(spawn, {
      exists: (path) => path === "/snap/bin/heif-dec",
      pathEnv: "/snap/bin",
    });
    expect(await convert(heic, LIMITS)).toEqual({ refused: HEIC_NO_DECODER_LINUX });
    expect(calls).toEqual([]);
  });

  test("bwrap present but unusable: no prefix, still converts", async () => {
    const { calls, spawn } = fakeSpawn({ bwrap: false });
    const convert = linuxWith(spawn, { exists: present(HEIF, BWRAP) });
    expect(await convert(heic, LIMITS)).toMatchObject({ width: 64, height: 48 });
    const [call] = conversions(calls);
    expect(call?.argv[0]).toBe("/bin/sh");
    expect(call?.argv).not.toContain("--unshare-all");
  });
});

describe("heif-dec's shrink", () => {
  test("downscales in-process to the planned edge, as a JPEG", async () => {
    const { calls, spawn } = fakeSpawn();
    const result = await linuxWith(spawn)(heic, { ...LIMITS, maxEdge: 32 });
    expect(result).toMatchObject({ width: 32, height: 24, sourceWidth: 64, sourceHeight: 48 });
    const jpeg = "bytes" in result ? result.bytes : new Uint8Array();
    expect(jpeg[0]).toBe(0xff);
    expect(jpeg[1]).toBe(0xd8);
    // One child only: the shrink is ours.
    expect(conversions(calls)).toHaveLength(1);
  });

  test("no JPEG encoder is a refusal, never a PNG labelled JPEG", async () => {
    const { spawn } = fakeSpawn();
    const result = await linuxWith(spawn, { encode: createJpegEncoder(null) })(heic, {
      ...LIMITS,
      maxEdge: 32,
    });
    expect(result).toEqual({ refused: "the HEIC could not be converted (no JPEG encoder)" });
  });
});

describe("dispatch", () => {
  test("linux converts, darwin stays sips, anything else has none", () => {
    const exists = present("/usr/bin/sips", "/usr/bin/sandbox-exec");
    expect(
      createHeicConverter({ platform: "linux", exists, spawn: fakeSpawn().spawn }),
    ).toBeFunction();
    expect(
      createHeicConverter({ platform: "darwin", exists, spawn: fakeSpawn().spawn }),
    ).toBeFunction();
    expect(createHeicConverter({ platform: "win32", exists })).toBeUndefined();
  });
});

describe("the shared gate", () => {
  test("at most two conversions at once", async () => {
    const releases: (() => void)[] = [];
    let alive = 0;
    let most = 0;
    let spawned = 0;
    const spawn: HeicSpawn = (argv) => {
      // The size needs no child, so every child here is a conversion.
      if (!argv.includes("/bin/sh")) {
        return {
          exited: Promise.resolve(0),
          stdout: stream(""),
          stderr: stream(""),
          kill: () => {},
        };
      }
      alive += 1;
      spawned += 1;
      most = Math.max(most, alive);
      let exit: (code: number) => void = () => {};
      const exited = new Promise<number>((resolve) => {
        exit = resolve;
      });
      releases.push(() => {
        alive -= 1;
        exit(1);
      });
      return { exited, stdout: stream(""), stderr: stream(""), kill: () => {} };
    };
    const convert = linuxWith(spawn);
    const all = [0, 1, 2].map(() => convert(heic, LIMITS));
    const until = async (condition: () => boolean) => {
      const end = Date.now() + 5000;
      while (!condition()) {
        if (Date.now() > end) throw new Error("timed out");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    };
    await until(() => spawned === 2);
    for (let i = 0; i < 20; i += 1) await readdir(root);
    expect(spawned).toBe(2);
    releases.shift()?.();
    await until(() => spawned === 3);
    for (const release of releases.splice(0)) release();
    for (const result of await Promise.all(all)) expect(result).toHaveProperty("refused");
    expect(most).toBe(2);
  });
});
