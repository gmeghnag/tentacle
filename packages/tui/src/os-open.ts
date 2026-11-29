/**
 * The opener's side effects (docs/feat/model-artifacts.md D8, S6b): write the
 * planned bytes to ONE per-process `0700` temp dir under `os.tmpdir()` (removed
 * at exit; never under the config dir — nothing lasting on the laptop, which
 * matters for pod bytes), then ONE spawn of the OS opener with every stdio
 * stream ignored, so no byte reaches the terminal Ink owns (AGENTS §7). A save
 * writes to `~/Downloads` with `wx` (never overwrites).
 *
 * Every decision (name, wrap, confirm) is `artifact-open.ts`'s; this module
 * re-checks only the two names it is handed, as a last guard before a write.
 *
 * On Windows-through-WSL2 (docs/feat/windows-wsl2.md D3) the SAME one-argv
 * spawn goes to `explorer.exe` — chosen over `cmd.exe /c start`, which
 * re-parses `& | ^ %` and would let a model-supplied URL run a command — with
 * the Linux tools only as the fallback when it is missing or unrunnable (D8).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { writeFile as fsWriteFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { posix, win32 } from "node:path";
import { type ArtifactWrap, type OpenPlan, wrapArtifactBytes } from "./artifact-open.ts";
import { type HostEnv, isWsl } from "./host-env.ts";
import { normalizeUrl } from "./links.ts";

export type QuietStdio = readonly ["ignore", "ignore", "ignore"];

/** The spawn's streams: none of them is the terminal's. */
export const QUIET_STDIO: { readonly stdio: QuietStdio } = {
  stdio: ["ignore", "ignore", "ignore"],
};

export interface OsOpenDeps {
  readonly platform: string;
  readonly tmpdir: () => string;
  readonly downloads: () => string;
  /** Creates a fresh `0700` dir (`mkdtemp`'s mode) and returns its path. */
  readonly mkdtemp: (prefix: string) => string;
  readonly writeFile: (
    path: string,
    bytes: Uint8Array,
    opts: { readonly mode: number; readonly flag: "w" | "wx" },
  ) => Promise<void>;
  /** Recursive, forced, synchronous: it runs from the `exit` handler. */
  readonly rm: (path: string) => void;
  readonly spawn: (
    argv: readonly string[],
    opts: { readonly stdio: QuietStdio },
  ) => { readonly exited: Promise<number> };
  readonly onExit: (fn: () => void) => void;
  /**
   * Is this Windows seen through WSL2? (`host-env.ts`, D1) The default IS
   * `isWsl`, override and all, so a test on a non-WSL host can still pin the
   * real detector: a constant `false` would silently disable all of D3–D8.
   */
  readonly wsl: (over?: Partial<HostEnv>) => boolean;
  /**
   * The Windows form of a Linux path (`wslpath -w`), so the Windows opener can
   * reach it. Rejects on a non-zero exit or empty output; a missing binary
   * keeps `code: "ENOENT"`.
   */
  readonly winPath: (path: string) => Promise<string>;
}

export interface SaveRequest {
  readonly name: string;
  readonly wrap: ArtifactWrap;
}

export interface ArtifactOpener {
  /** Write the planned file and hand it to the OS opener. Rejects on any failure. */
  open(plan: OpenPlan, bytes: Uint8Array): Promise<void>;
  /** Write a copy to `~/Downloads` (never overwriting); resolves to its path. */
  save(request: SaveRequest, bytes: Uint8Array): Promise<string>;
}

/**
 * The production seams. Exported so a test can reach the two a fake always
 * replaced (the WSL detector and the `wslpath` converter) and pin them.
 */
export const osOpenDeps = (): OsOpenDeps => ({
  platform: process.platform,
  tmpdir,
  downloads: () => pathOf(process.platform).join(homedir(), "Downloads"),
  mkdtemp: (prefix) => mkdtempSync(prefix),
  writeFile: (path, bytes, opts) => fsWriteFile(path, bytes, opts),
  rm: (path) => rmSync(path, { recursive: true, force: true }),
  spawn: (argv, opts) => Bun.spawn([...argv], { stdio: [...opts.stdio] }),
  onExit: (fn) => void process.once("exit", fn),
  wsl: isWsl,
  winPath: wslPath,
});

/** `wslpath`'s own spawn: the one that captures stdout. Injectable, so its rows are tested. */
export type PathRunner = (
  argv: readonly string[],
) => Promise<{ readonly out: string; readonly code: number }>;

const runWslPath: PathRunner = async (argv) => {
  const proc = Bun.spawn([...argv], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  const out = await new Response(proc.stdout).text();
  return { out, code: await proc.exited };
};

/**
 * `wslpath -w <path>`: the path Windows can open (`\\wsl.localhost\…`). Its own
 * spawn, because it is the one that needs stdout; a missing binary throws with
 * `code: "ENOENT"` and is not wrapped.
 */
export async function wslPath(path: string, run: PathRunner = runWslPath): Promise<string> {
  const { out, code } = await run(["wslpath", "-w", path]);
  const converted = out.replace(/\r?\n$/, "");
  if (code !== 0) {
    throw new Error(`wslpath exited with code ${code}`);
  }
  if (converted === "") {
    throw new Error("wslpath printed no path");
  }
  return converted;
}

/** The Windows helper `explorer.exe`; never `cmd.exe /c start` (D3). */
const EXPLORER = "explorer.exe";

/** The platform's "open with the default app" command (win32: D5). */
const osOpener = (platform: string): string =>
  platform === "darwin" ? "open" : platform === "win32" ? EXPLORER : "xdg-open";

/** `<hex8>.<ext>`: what `openPlan` produces, and nothing else may be written. */
const PLAN_FILE_RE = /^[0-9a-f]{8}\.[a-z]{2,4}$/;
/** A saved name: one segment, no leading dot, the `saveName` alphabet. */
const SAVE_NAME_RE = /^[A-Za-z0-9 _-][A-Za-z0-9 ._-]*\.[a-z]{2,4}$/;
const SAVE_ATTEMPTS = 100;

export interface LinkOpener {
  /** The TUI runs over SSH: a browser would open on this host, not the person's. */
  readonly ssh: boolean;
  /** Hand an http(s) URL to the OS opener. Rejects on any failure. */
  open(url: string): Promise<void>;
}

/**
 * The path flavour of the injected platform (D5): a fake darwin/linux host on a
 * Windows machine must still join with `/`, or every saved-file row is wrong.
 */
const pathOf = (platform: string): typeof posix => (platform === "win32" ? win32 : posix);

/**
 * Is this throw "the Windows tool cannot be used here"? `ENOENT` when interop
 * leaves it off `PATH`, and `ENOEXEC` when it is on it but the `WSLInterop`
 * binfmt entry is gone — the two ways interop off presents itself (D8).
 */
const cannotRun = (error: unknown): boolean => {
  const code = (error as { code?: unknown }).code;
  return code === "ENOENT" || code === "ENOEXEC";
};

/** What `launch` is handed: a link's URL, or an artifact's Linux file path. */
type OpenTarget = { readonly url: string } | { readonly file: string };

/**
 * Hand ONE target to the OS opener: a single argv spawn, never a shell, quiet
 * stdio. Non-WSL is exactly the old single spawn (errors included, so a caller
 * can still rename `ENOENT`); WSL prefers the Windows tool and falls back to
 * the Linux one only when it is missing.
 */
async function launch(deps: OsOpenDeps, target: OpenTarget): Promise<void> {
  const local = "file" in target ? target.file : target.url;
  const opener = osOpener(deps.platform);
  if (deps.platform === "win32" && !deps.wsl()) {
    // Native win32 (D5): the WSL branch's argument rules over ONE argv, and no
    // Linux fallback — there is no `xdg-open` to fall back to. `explorer.exe`
    // exits 1 even when it worked (U3), so both 0 and 1 are success.
    const argument = "file" in target ? target.file : target.url.replaceAll(",", "%2C");
    if (argument.includes(",")) {
      throw new Error("this path holds a comma, which the Windows opener may split on");
    }
    const code = await deps.spawn([EXPLORER, argument], QUIET_STDIO).exited;
    if (code !== 0 && code !== 1) {
      throw new Error(`${EXPLORER} exited with code ${code}`);
    }
    return;
  }
  if (!deps.wsl()) {
    const code = await deps.spawn([opener, local], QUIET_STDIO).exited;
    if (code !== 0) {
      throw new Error(`${opener} exited with code ${code}`);
    }
    return;
  }
  try {
    // D4: never hand `explorer.exe` an argument it could split on.
    const argument =
      "file" in target ? await deps.winPath(target.file) : target.url.replaceAll(",", "%2C");
    if (argument.includes(",")) {
      throw new Error("this path holds a comma, which the Windows opener may split on");
    }
    const code = await deps.spawn([EXPLORER, argument], QUIET_STDIO).exited;
    // D5 (U2): explorer.exe exits 1 even when it worked.
    if (code !== 0 && code !== 1) {
      throw new Error(`${EXPLORER} exited with code ${code}`);
    }
    return;
  } catch (error) {
    // Interop off, or the Windows PATH not appended (D8): the Linux tools may
    // work. Only the Windows tool widens — a broken `xdg-open` below keeps its
    // own errno, exactly as it does off WSL.
    if (!cannotRun(error)) {
      throw error;
    }
  }
  try {
    const code = await deps.spawn([opener, local], QUIET_STDIO).exited;
    if (code !== 0) {
      throw new Error(`${opener} exited with code ${code}`);
    }
  } catch (error) {
    if ((error as { code?: unknown }).code !== "ENOENT") {
      throw error;
    }
    // `linkOpenError` names `path`: say both were tried.
    throw Object.assign(new Error(`neither ${EXPLORER} nor ${opener} on this machine`), {
      code: "ENOENT",
      path: `${EXPLORER} or ${opener}`,
    });
  }
}

/**
 * The link opener (docs/feat/tui-clickable-links.md §6): ONE argv spawn of the
 * OS opener — never a shell — with quiet stdio. The URL is re-checked here as
 * the last guard, so the one argument is http(s) and cannot start with `-`.
 */
export function createLinkOpener(
  over: Partial<OsOpenDeps & { env: Readonly<Record<string, string | undefined>> }> = {},
): LinkOpener {
  const deps = { ...osOpenDeps(), env: process.env, ...over };
  const { SSH_CONNECTION, SSH_TTY } = deps.env;
  return {
    ssh: Boolean(SSH_CONNECTION) || Boolean(SSH_TTY),
    async open(url) {
      if (normalizeUrl(url) !== url) {
        throw new Error("not an http(s) link");
      }
      const opener = osOpener(deps.platform);
      try {
        await launch(deps, { url });
      } catch (error) {
        // `linkOpenError` names the missing command from `path`; `launch` already
        // names both when neither opener exists on WSL, so only fill that in.
        const failure = error as { code?: unknown; path?: unknown };
        if (failure.code !== "ENOENT" || typeof failure.path === "string") {
          throw error;
        }
        throw Object.assign(new Error(`no ${opener}`), { code: "ENOENT", path: opener });
      }
    },
  };
}

export function createArtifactOpener(over: Partial<OsOpenDeps> = {}): ArtifactOpener {
  const deps = { ...osOpenDeps(), ...over };
  let dir: string | null = null;
  const tempDir = (): string => {
    if (dir === null) {
      const made = deps.mkdtemp(pathOf(deps.platform).join(deps.tmpdir(), "tentacle-artifacts-"));
      dir = made;
      deps.onExit(() => deps.rm(made));
    }
    return dir;
  };

  return {
    async open(plan, bytes) {
      if (plan.kind === "save-only" || plan.file === null || !PLAN_FILE_RE.test(plan.file)) {
        throw new Error("not an openable artifact");
      }
      const path = pathOf(deps.platform).join(tempDir(), plan.file);
      await deps.writeFile(path, wrapArtifactBytes(plan.wrap, plan.network, bytes), {
        mode: 0o600,
        flag: "w",
      });
      await launch(deps, { file: path });
    },

    async save(request, bytes) {
      if (!SAVE_NAME_RE.test(request.name)) {
        throw new Error("not a safe file name");
      }
      const dot = request.name.lastIndexOf(".");
      const stem = request.name.slice(0, dot);
      const ext = request.name.slice(dot);
      const data = wrapArtifactBytes(request.wrap, false, bytes);
      for (let n = 0; n < SAVE_ATTEMPTS; n++) {
        const path = pathOf(deps.platform).join(
          deps.downloads(),
          n === 0 ? request.name : `${stem} (${n})${ext}`,
        );
        try {
          await deps.writeFile(path, data, { mode: 0o600, flag: "wx" });
          return path;
        } catch (error) {
          if ((error as { code?: unknown }).code !== "EEXIST") {
            throw error;
          }
        }
      }
      throw new Error(`too many copies of ${request.name} in Downloads`);
    },
  };
}
