/**
 * docs/fix/compiled-autoload.md: a folder must not decide how a compiled
 * tentacle starts. Bun's standalone executables read the current folder's
 * `bunfig.toml` (its `preload` runs) and `.env*` unless told not to. From
 * source nothing of this shows, so these tests compile and RUN real programs.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { binaryOutfile } from "../../../scripts/binary-outfile.ts";
import {
  type HostileRun,
  PERSON_REQUEST,
  checkHostile,
  hostileRuns,
} from "../../../scripts/smoke-binary.ts";
import { buildBinary } from "../src/pod-binary-build.ts";
import { NO_AUTOLOAD, standaloneCompile } from "../src/standalone-compile.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "tentacle-standalone-"));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the real tentacle in a hostile folder", () => {
  // Mutation: `autoloadBunfig: true` → `preload` is "ran"; `autoloadDotenv: true`
  // → the requests go to the folder's configuration.
  test("--version, a one-shot start and the TUI's worker get nothing from it", async () => {
    const outfile = join(root, "tentacle.exe");
    expect(await buildBinary(outfile, undefined, undefined)).toBe(true);
    const runs = await hostileRuns(binaryOutfile(outfile, undefined, process.platform));
    const worked = {
      preload: "",
      requests: [PERSON_REQUEST],
      ...(process.platform === "win32" ? {} : { hookEnv: "" }),
    };
    const expected: HostileRun[] = [
      { name: "--version", preload: "", requests: [] },
      { name: "one-shot", ...worked },
      // A pseudo-terminal, so POSIX only.
      ...(process.platform === "win32" ? [] : [{ name: "TUI worker", ...worked }]),
    ];
    expect(runs).toEqual(expected);
    expect(checkHostile(runs)).toBeUndefined();
  }, 120_000);
});

describe("standaloneCompile", () => {
  /** What a small program compiled with `compile` picks up from the folder it starts in. */
  async function pickedUp(name: string, compile: object): Promise<string[]> {
    const dir = join(root, name);
    const folder = join(dir, "folder");
    const dep = join(folder, "node_modules", "pkg-dep");
    await mkdir(dep, { recursive: true });
    await writeFile(
      join(dir, "probe.ts"),
      `const loads = async (name: string) => import(name).then(() => [name], () => []);
      const found = [
        ...(process.env.FROM_DOTENV ? ["dotenv"] : []),
        ...((globalThis as { preloaded?: boolean }).preloaded ? ["bunfig"] : []),
        ...(await loads("tsconfig-alias")),
        ...(await loads("pkg-dep")),
      ];
      console.log(JSON.stringify(found));`,
    );
    await writeFile(join(folder, ".env"), "FROM_DOTENV=1\n");
    await writeFile(join(folder, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
    await writeFile(join(folder, "preload.ts"), "globalThis.preloaded = true;\n");
    await writeFile(join(folder, "target.ts"), "export default 1;\n");
    await writeFile(
      join(folder, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { paths: { "tsconfig-alias": ["./target.ts"] } } }),
    );
    await writeFile(join(dep, "package.json"), '{"name":"pkg-dep","main":"entry.js"}');
    await writeFile(join(dep, "entry.js"), "export default 1;\n");

    const outfile = join(dir, "probe.exe");
    const built = await Bun.build({
      entrypoints: [join(dir, "probe.ts")],
      // @ts-expect-error - `compile` is supported by the Bun bundler
      compile: { ...compile, outfile },
    });
    expect(built.success).toBe(true);
    const run = Bun.spawnSync([binaryOutfile(outfile, undefined, process.platform)], {
      cwd: folder,
    });
    return JSON.parse(run.stdout.toString()) as string[];
  }

  // Mutation: any ONE of the four back to `true` → its name is in the list.
  test("a program built with it picks up nothing from its folder", async () => {
    expect(await pickedUp("ours", standaloneCompile("", undefined))).toEqual([]);
  }, 60_000);

  // The control: the same folder does reach a program built with the four on, so
  // the empty list above is the options' doing, and their names are Bun's.
  test("the same program with all four on picks up all four", async () => {
    const on = Object.fromEntries(Object.keys(NO_AUTOLOAD).map((key) => [key, true]));
    expect(await pickedUp("control", on)).toEqual([
      "dotenv",
      "bunfig",
      "tsconfig-alias",
      "pkg-dep",
    ]);
  }, 60_000);

  test("keeps the outfile and the target; no target is this host's", () => {
    expect(standaloneCompile("out", "bun-linux-x64")).toEqual({
      outfile: "out",
      target: "bun-linux-x64",
      ...NO_AUTOLOAD,
    });
    expect(standaloneCompile("out", undefined)).not.toHaveProperty("target");
  });
});

// Mutation: a build script with its own `compile: { … }`, or a `--compile` command.
test("every standalone binary of the repo is built with standaloneCompile", async () => {
  const builders: string[] = [];
  const offenders: string[] = [];
  for (const pattern of [
    "scripts/**/*.{ts,sh,ps1}",
    "packages/*/src/**/*.ts",
    "apps/*/{src,deploy,build}/**/*.ts",
    ".github/workflows/*.yml",
    "package.json",
    "{packages,apps}/*/package.json",
  ]) {
    const glob = new Bun.Glob(pattern);
    for (const file of glob.scanSync({ cwd: REPO_ROOT, dot: true, onlyFiles: true })) {
      const path = file.replaceAll("\\", "/");
      if (path.includes("node_modules/") || path.startsWith("scripts/test/")) continue;
      const code = (await Bun.file(join(REPO_ROOT, file)).text())
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\/?\*|#)/.test(line))
        .join("\n");
      if (/["'\s]--compile\b/.test(code)) offenders.push(path);
      if (!code.includes("Bun.build(")) continue;
      for (const [, value] of code.matchAll(/\bcompile\b\s*(?::\s*([\w.]+)?|[,}])/g)) {
        (value === "standaloneCompile" ? builders : offenders).push(path);
      }
    }
  }
  expect(offenders).toEqual([]);
  expect(builders.sort()).toEqual([
    "apps/apps-host/deploy/build.ts",
    "apps/relay/deploy/build.ts",
    "packages/cli/src/pod-binary-build.ts",
  ]);
});
