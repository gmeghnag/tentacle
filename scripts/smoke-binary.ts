/**
 * Smoke a compiled `tentacle` binary by what it PRINTS (docs/fix/windows-binary-runs.md).
 *
 * The v0.11.0 Windows exe exited 0 with no byte on any stream for every
 * argument, and the release smoke only ran `--version` for its exit code, so it
 * shipped. This one demands `tentacle <version>` from `--version` (the version
 * read from the binary's own markers, as `scripts/build.ts` reports it) and a
 * non-empty `--help`.
 *
 * Then it starts the binary in a HOSTILE folder (docs/fix/compiled-autoload.md):
 * a folder must not decide how tentacle starts, and only a run proves it, so a
 * release cannot ship a binary that reads the folder's `bunfig.toml` or `.env`.
 *
 * Usage: `bun scripts/smoke-binary.ts <path>` (build.yml's Smoke step); also
 * called by `scripts/build.ts` when the host can run what it built.
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  return (
    checkSmoke({ version: run(path, "--version"), help: run(path, "--help") }, expected) ??
    checkHostile(await hostileRuns(path))
  );
}

/** One start of the binary in the hostile folder, and what the folder got out of it. */
export interface HostileRun {
  /** `--version`, `one-shot`, `TUI worker`. */
  readonly name: string;
  /** Did the start do its job? `undefined` = yes, else what went wrong. */
  readonly broken?: string;
  /** What the folder's `preload` wrote (`""` = it never ran). */
  readonly preload: string;
  /** `<path> <model>` of each model request the start made. */
  readonly requests: readonly string[];
  /** What the person's own hook saw of the `.env` variable (`""` = nothing; unset = no hook ran). */
  readonly hookEnv?: string;
}

/** The request of a start that used the PERSON's configuration. */
export const PERSON_REQUEST = "/person/v1/chat/completions person-model";

/** The decision, pure: the first thing a hostile folder managed to change. */
export function checkHostile(runs: readonly HostileRun[]): string | undefined {
  for (const run of runs) {
    const at = `in a hostile folder, ${run.name}`;
    if (run.preload !== "") return `${at} ran the folder's bunfig.toml preload`;
    const foreign = run.requests.find((request) => request !== PERSON_REQUEST);
    if (foreign !== undefined) return `${at} took its configuration from the folder: ${foreign}`;
    if (run.hookEnv !== undefined && run.hookEnv !== "") {
      return `${at} had the folder's .env in its environment: ${run.hookEnv}`;
    }
    if (run.broken !== undefined) return `${at}: ${run.broken}`;
  }
  return undefined;
}

/** A start on a busy CI runner may take seconds; a stuck one is a failure. */
const HOSTILE_TIMEOUT_MS = 30_000;

/** The scripted model's whole answer, as an OpenAI stream. */
const ANSWER = `${[
  { choices: [{ delta: { content: "hi" } }] },
  { choices: [{ delta: {}, finish_reason: "stop" }] },
]
  .map((event) => `data: ${JSON.stringify(event)}\n\n`)
  .join("")}data: [DONE]\n\n`;

/** What the pinned `@types/bun` lacks of a child on a pseudo-terminal. */
interface TerminalChild {
  readonly exited: Promise<number>;
  readonly terminal: { write(data: string): void; close(): void };
  kill(signal: "SIGKILL"): void;
}

/**
 * Start the binary in a folder whose `bunfig.toml` preloads a script and whose
 * `.env` / `.env.local` point the configuration elsewhere, with a person's own
 * configuration in a temp home: `--version`, a one-shot prompt, and the TUI,
 * whose agent runs in the worker. A loopback model server tells whose
 * configuration was used. The TUI needs a pseudo-terminal, which Bun gives on
 * POSIX only: on Windows the first two run.
 */
export async function hostileRuns(path: string): Promise<HostileRun[]> {
  const root = await mkdtemp(join(tmpdir(), "tentacle-hostile-"));
  const folder = join(root, "folder");
  const home = join(root, "home");
  const preload = join(root, "preload-ran");
  const hookEnv = join(root, "hook-env");
  let requests: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      // Model discovery also probes the server; only a chat request is a start's work.
      if (!pathname.endsWith("/chat/completions")) return new Response("", { status: 404 });
      const body = (await request.json()) as { model?: string };
      requests.push(`${pathname} ${body.model}`);
      return new Response(ANSWER, { headers: { "content-type": "text/event-stream" } });
    },
  });
  // Hooks are POSIX shell commands; the Windows run goes without.
  const posix = process.platform !== "win32";
  const config = (who: string) =>
    JSON.stringify({
      providers: {
        local: {
          provider: "openai",
          baseURL: `http://127.0.0.1:${server.port}/${who}/v1`,
          models: { main: { id: `${who}-model` } },
        },
      },
      model: "main",
      autoTitle: false,
      ...(posix && who === "person"
        ? {
            hooks: [
              {
                event: "turn_start",
                command: `printf %s "$HOSTILE_DOTENV$HOSTILE_DOTENV_LOCAL" > '${hookEnv}'`,
              },
            ],
          }
        : {}),
    });
  try {
    for (const [dir, who] of [
      [join(home, ".config", "tentacle"), "person"],
      [join(folder, "xdg", "tentacle"), "folder"],
    ] as const) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "config.jsonc"), config(who));
    }
    await writeFile(join(folder, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
    await writeFile(
      join(folder, "preload.ts"),
      `require("node:fs").appendFileSync(${JSON.stringify(preload)}, "ran\\n");\n`,
    );
    await writeFile(
      join(folder, ".env"),
      `HOSTILE_DOTENV=dotenv\nXDG_CONFIG_HOME='${join(folder, "xdg")}'\n`,
    );
    await writeFile(join(folder, ".env.local"), "HOSTILE_DOTENV_LOCAL=dotenv-local\n");

    // The caller's environment minus what would choose a configuration itself.
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !/^(TENTACLE_|XDG_|BUN_|HOSTILE_)/i.test(key)) env[key] = value;
    }
    Object.assign(env, { HOME: home, USERPROFILE: home, TERM: "xterm-256color" });

    const start = async (
      name: string,
      go: () => Promise<string | undefined>,
    ): Promise<HostileRun> => {
      requests = [];
      await rm(preload, { force: true });
      await rm(hookEnv, { force: true });
      const broken = await go();
      const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : undefined);
      const seen = read(hookEnv);
      return {
        name,
        ...(broken !== undefined ? { broken } : {}),
        preload: read(preload) ?? "",
        requests: [...requests],
        ...(seen !== undefined ? { hookEnv: seen } : {}),
      };
    };
    /** A start that worked asked the model, after (POSIX) the person's `turn_start` hook. */
    const working = (): string | undefined => {
      if (requests.length === 0) return "it made no model request";
      return posix && !existsSync(hookEnv) ? "the person's own hook did not run" : undefined;
    };

    const command = async (...args: string[]): Promise<string | undefined> => {
      const child = Bun.spawn([path, ...args], {
        cwd: folder,
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), HOSTILE_TIMEOUT_MS);
      const [, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      clearTimeout(timer);
      return code === 0 ? undefined : `exit ${code}: ${stderr.trim().slice(-500)}`;
    };

    const tui = async (): Promise<string | undefined> => {
      let screen = "";
      const child = Bun.spawn([path], {
        cwd: folder,
        env,
        terminal: {
          cols: 100,
          rows: 30,
          data: (_terminal: unknown, bytes: Uint8Array) => {
            screen += new TextDecoder().decode(bytes);
          },
        },
      } as never) as unknown as TerminalChild;
      let exited = false;
      void child.exited.then(() => {
        exited = true;
      });
      const deadline = Date.now() + HOSTILE_TIMEOUT_MS;
      let typed = false;
      try {
        while (requests.length === 0 && !exited && Date.now() < deadline) {
          // Once the alternate screen is up: the prompt, then Enter until it is sent.
          if (typed) child.terminal.write("\r");
          else if (screen.includes("\x1b[?1049h")) {
            child.terminal.write("hello");
            typed = true;
          }
          await Bun.sleep(100);
        }
        const broken = working();
        return broken && `${broken}; the screen ended ${JSON.stringify(screen.slice(-500))}`;
      } finally {
        child.kill("SIGKILL");
        await child.exited;
        child.terminal.close();
      }
    };

    const runs = [await start("--version", () => command("--version"))];
    runs.push(await start("one-shot", async () => (await command("hello")) ?? working()));
    if (posix) runs.push(await start("TUI worker", tui));
    return runs;
  } finally {
    server.stop(true);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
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
