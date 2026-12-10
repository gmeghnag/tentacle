/**
 * Host execution environment — runs tool side-effects directly on the OS where
 * the harness process lives (ADR-005). A container-backed implementation will
 * satisfy the same `ExecutionEnvironment` contract later without changing callers.
 *
 * `exec` combines an optional caller `signal` with an optional `timeoutMs` into a
 * single abort signal so a runaway command is always killed.
 *
 * Writes are confined to the workspace `root` (the launch directory by default)
 * plus any `writableDirs` (absolute; the config gives the system temp dirs by
 * default, docs/feat/write-tmpdir.md): `writeFile` refuses any path that
 * resolves — after following symlinks — outside all of them, and any dangling
 * or looping link. It replaces the file atomically (temp + rename, never a
 * write through an existing inode). Reads are intentionally unconfined. The shell (`exec`) cannot be confined at
 * the filesystem level on the host; that is gated by the permission engine instead
 * (and fully sandboxed once the container environment lands).
 */
import { randomBytes } from "node:crypto";
import {
  accessSync,
  existsSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { type FileHandle, open, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isSecretPath, scrubSensitiveEnv } from "@tentacle/core";
import type {
  BackgroundHandle,
  ExecOptions,
  ExecResult,
  ExecutionEnvironment,
  ReadBytesOptions,
} from "@tentacle/core";
import { FileTooLargeError } from "@tentacle/core";
import type { Subprocess } from "bun";
import {
  type GroupRef,
  isLingering,
  killGroup,
  releaseGroup,
  trackGroup,
} from "./process-group.ts";
import {
  type HostShell,
  NoPosixShellError,
  POSIX_SH,
  hostShell,
  requirePosixShell,
  shellArgv,
  shellEnv,
} from "./shell.ts";

/** Grace between SIGTERM and SIGKILL when killing a command's process group. */
export const KILL_GRACE_MS = 2000;

/** The exit code a killed command reports (`exec`; a background job keeps `null`). */
export const KILLED_EXIT_CODE = 124;

/** POSIX spawns each command into its own process group; win32 uses a job object (D7). */
const IS_WINDOWS = process.platform === "win32";

export interface HostExecutionConfig {
  /** Default working directory for commands and relative file paths. */
  readonly cwd?: string;
  /** Workspace root that writes are confined to (defaults to `cwd`). */
  readonly root?: string;
  readonly id?: string;
  /** SIGTERM → SIGKILL grace when killing a command (default `KILL_GRACE_MS`). */
  readonly killGraceMs?: number;
  /**
   * Explains a missing file: given the absolute path of a read that hit
   * `ENOENT`, text to say instead of the bare OS error (e.g. a spilled tool
   * output that was removed with its session). `undefined` → the OS error.
   */
  readonly readHint?: (absPath: string) => string | undefined;
  /**
   * Directories writable besides `root` (docs/feat/write-tmpdir.md): absolute
   * paths, matched by realpath. An entry that is not absolute (`~` must be
   * expanded by the caller) or that resolves to the filesystem root is dropped
   * and listed in `droppedWritableDirs`. Absent → `root` only.
   */
  readonly writableDirs?: readonly string[];
  /**
   * TEST SEAM ONLY: runs between the confinement check and the `open` of a
   * write (or of a `readBytes`), with the checked real path — where a race test
   * swaps in a link.
   */
  readonly beforeOpen?: (realPath: string) => void | Promise<void>;
  /**
   * TEST SEAM ONLY: runs after `readBytes` opened the file and every check
   * passed (type, size, re-confinement) — immediately before the bytes are read.
   */
  readonly beforeRead?: (realPath: string) => void | Promise<void>;
  /**
   * TEST SEAM ONLY: runs after the temp file is written and chmodded and the
   * last re-checks passed — immediately before the `rename`.
   */
  readonly beforeRename?: (realPath: string) => void | Promise<void>;
  /** TEST SEAM ONLY: runs right before the in-place fallback opens the target. */
  readonly beforeInPlaceOpen?: (realPath: string) => void | Promise<void>;
  /**
   * TEST SEAM ONLY: stands in for the kernel's `realpath(2)` when a path is
   * resolved (default `canonicalRealpath`); it may throw like the kernel. Its
   * failure is classified as the kernel's is: `ENOENT`/`ENOTDIR` → the path
   * unchanged (lexical), anything else → refused (`PathResolveError`). A test
   * uses it to return the name an OS can give for a hard link that is not the
   * one asked about (see `realEntryPath`), or to inject an errno.
   */
  readonly realpath?: (path: string) => string;
  /**
   * TEST SEAM ONLY: the host's preferred shell for a model-written command
   * (default `hostShell()`, resolved once per process). Wiring never sets it —
   * a test does, to pin the no-bash fallback on a host that has bash.
   */
  readonly shell?: HostShell;
  /**
   * TEST SEAM ONLY: the POSIX role's shell (default `posixShell()`); `null` =
   * this host has none (win32 without Git Bash), so a non-model command throws
   * `NoPosixShellError`. Wiring never sets it.
   */
  readonly posixShell?: HostShell | null;
}

/** Thrown when a write would escape the workspace root. */
export class WorkspaceWriteError extends Error {
  override readonly name = "WorkspaceWriteError";
  /** The OS errno behind a permission refusal (`EACCES`, `EPERM`), as an in-place write reported it. */
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Why a confined binary read (`readBytes`, docs/feat/model-artifacts.md D3) was
 * refused. The message is model-actionable; `reason` is for callers and tests.
 */
export type WorkspaceReadReason =
  | "outside"
  | "secret"
  | "too_large"
  | "not_file"
  | "unresolvable"
  | "missing"
  | "changed";

/** Thrown when `readBytes` refuses a path. */
export class WorkspaceReadError extends Error {
  override readonly name = "WorkspaceReadError";
  readonly reason: WorkspaceReadReason;
  constructor(reason: WorkspaceReadReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

/** `3.2 MiB`, `20 MiB` — for a size refusal the model can act on. */
function mib(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MiB`;
}

/**
 * The canonical path of `p` as the FILESYSTEM names it. On win32 the JS
 * `realpathSync` keeps the caller's case (and 8.3 spelling) while the volume is
 * case-insensitive, so a case variant of the writable dir would be refused as
 * "outside"; `realpathSync.native` asks the OS (case, short names, junctions).
 * A `native` failure (some network / RAM-disk drivers) falls back to the JS form:
 * that may over-refuse, never over-allow. Roots and targets MUST go through this
 * one function, or a root in one spelling and a target in another refuse every write.
 */
export function canonicalRealpath(p: string): string {
  if (process.platform === "win32") {
    try {
      return realpathSync.native(p);
    } catch {
      // The JS form below: same answer as before this helper existed.
    }
  }
  return realpathSync(p);
}

/**
 * Thrown when a confinement check cannot tell where a path is: the filesystem
 * failed with an errno that does NOT mean "it does not exist" (`EMFILE`,
 * `EACCES`, `EIO`, …). A lexical answer would be unsound there — the name can
 * hide a symlink — so the op is refused (docs/fix/confinement-emfile.md).
 */
export class PathResolveError extends Error {
  override readonly name = "PathResolveError";
  readonly path: string;
  readonly code: string | undefined;
  constructor(path: string, code: string | undefined) {
    super(`could not tell where ${path} is (${code ?? "unknown error"})`);
    this.path = path;
    this.code = code;
  }
}

/**
 * Whether a resolve failure says the path does not exist — the ONLY case a
 * lexical answer is sound (nothing there to follow): a missing component
 * (`ENOENT`) or a non-directory prefix (`ENOTDIR`).
 */
function isAbsent(error: unknown): boolean {
  const code = errnoOf(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * `kernel(p)`, or `p` unchanged when `p` does not exist (normalized by caller);
 * any other failure is a `PathResolveError`, never a lexical answer.
 */
function resolverOf(kernel: (path: string) => string): (path: string) => string {
  return (p) => {
    try {
      return kernel(p);
    } catch (error) {
      if (isAbsent(error)) {
        return p;
      }
      throw new PathResolveError(p, errnoOf(error));
    }
  };
}

/** Realpath `p` if it exists, `p` if it does not; a `PathResolveError` if it cannot tell. */
const safeRealpath = resolverOf(canonicalRealpath);

/** The one refusal text for a path a confinement check could not resolve (model-actionable). */
function unresolvedText(error: PathResolveError, path: string): string {
  return `refused: cannot resolve ${error.path} (${error.code ?? "unknown error"}) — try again: ${path}`;
}

/** `check()`, a `PathResolveError` surfaced as the write refusal naming the errno. */
function writeChecked<T>(path: string, check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (error instanceof PathResolveError) {
      throw new WorkspaceWriteError(unresolvedText(error, path), error.code);
    }
    throw error;
  }
}

/** How many links `realEntryPath` follows before it gives up (a loop is refused elsewhere). */
const MAX_LINK_HOPS = 40;

/**
 * The canonical path of an EXISTING entry — corrected for the one question the
 * kernel cannot answer: a file with several names (a hard link). `realpath(2)`
 * reports the canonical path of the INODE, which on macOS is intermittently a
 * DIFFERENT one of its names (measured: ~3 in 20 000 calls for one hard link),
 * and a confined write adopts that answer as its target — so a legitimate
 * in-root name is refused as "outside the workspace", or the wrong name of the
 * inode is replaced (R2-4, gate `F2: a hard link to a file outside every root`).
 * A file with one name, and a directory, are unambiguous: the kernel's answer
 * stands (it also canonicalises the case on a case-insensitive filesystem). A
 * several-named file is resolved from its parent instead: the parent is a
 * directory (canonicalised), the last component is kept as asked. A link at the
 * last component is followed by name (`readlink`, never ambiguous), so the
 * correction also reaches a hard link behind a symlink.
 */
function realEntryPath(path: string, resolvePath: (path: string) => string): string {
  let at = path;
  for (let hop = 0; hop <= MAX_LINK_HOPS; hop += 1) {
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(at);
    } catch (error) {
      if (!isAbsent(error)) {
        throw new PathResolveError(at, errnoOf(error));
      }
      return resolvePath(at);
    }
    if (!st.isSymbolicLink()) {
      if (st.isDirectory() || st.nlink === 1) {
        return resolvePath(at);
      }
      return join(resolvePath(dirname(at)), basename(at));
    }
    let dest: string;
    try {
      dest = readlinkSync(at);
    } catch (error) {
      if (!isAbsent(error)) {
        throw new PathResolveError(at, errnoOf(error));
      }
      return resolvePath(at);
    }
    at = resolve(resolvePath(dirname(at)), dest);
  }
  return resolvePath(at);
}

/**
 * Whether `p` exists as a directory entry — a dangling symlink counts (no
 * follow). `false` only when the errno says it does not exist; any other
 * failure is a `PathResolveError` (it may exist: "missing" would be lexical).
 */
function entryExists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch (error) {
    if (isAbsent(error)) {
      return false;
    }
    throw new PathResolveError(p, errnoOf(error));
  }
}

/** A path's real location, or the dangling link that stops it (docs/feat/write-tmpdir.md F1). */
type RealTarget =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly dangling: string; readonly loop: boolean };

/**
 * Resolve `abs` to its real location, following symlinks on the deepest existing
 * entry (the kernel's realpath: physical, never lexical) and re-appending the
 * not-yet-existing tail (which, having been through `path.resolve`, contains no
 * `..`). A DANGLING link at that entry (or a loop — `lstat` finds it, `stat`
 * does not) is NOT resolved: the write would create its target wherever the
 * kernel takes it, which only the kernel can say. It is refused, whatever it
 * points at (review F1: a hand-written `readlink` walk got `..` wrong).
 */
function realTarget(abs: string, resolvePath: (path: string) => string = safeRealpath): RealTarget {
  let existing = abs;
  const tail: string[] = [];
  while (!entryExists(existing)) {
    const parent = dirname(existing);
    if (parent === existing) {
      break;
    }
    tail.unshift(basename(existing));
    existing = parent;
  }
  if (entryExists(existing) && !existsSync(existing)) {
    let loop = false;
    try {
      statSync(existing);
    } catch (error) {
      loop = errnoOf(error) === "ELOOP";
    }
    return { ok: false, dangling: existing, loop };
  }
  const real = realEntryPath(existing, resolvePath);
  return { ok: true, path: tail.length > 0 ? resolve(real, ...tail) : real };
}

/**
 * `open(2)` flags of the temp file a confined write creates (see
 * `HostExecution.writeFile`): a NEW file only, never a link.
 */
const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fsConstants;
const OPEN_TEMP = O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW;
/** `readBytes`' open: never through a final-component link, never blocking on a FIFO. */
const OPEN_READ = fsConstants.O_RDONLY | O_NOFOLLOW | fsConstants.O_NONBLOCK;
/** The in-place fallback's open: an existing file only, never a link, never blocking on a FIFO. */
const OPEN_IN_PLACE = O_WRONLY | O_NOFOLLOW | fsConstants.O_NONBLOCK;
/** Temp-create errors after which an EXISTING writable target is written in place (fix round 5). */
const IN_PLACE_FALLBACK = new Set(["EACCES", "EPERM", "EROFS"]);

/** What `finalNameMode` saw of an existing target: its permission bits and its inode. */
interface CheckedTarget {
  readonly mode: number;
  readonly dev: number;
  readonly ino: number;
}

function errnoOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/**
 * Whether `target` is `root` or inside it (`/tmpfoo` is not inside `/tmp`). A
 * root of `/` matches only itself (`"//"` prefix), as before: a writable `/` is
 * dropped at construction, and a project at `/` stays as confined as it was.
 */
function within(root: string, target: string): boolean {
  return target === root || target.startsWith(root + sep);
}

/**
 * The extra writable roots, realpath'd and de-duplicated; an entry that is not
 * absolute, that resolves to the filesystem root (it would make "confined"
 * meaningless), or that is a dangling link or a loop, is dropped and reported.
 */
function writableRootsOf(
  dirs: readonly string[],
  resolvePath: (path: string) => string,
): {
  readonly roots: readonly string[];
  readonly dropped: readonly string[];
} {
  const roots: string[] = [];
  const dropped: string[] = [];
  for (const dir of dirs) {
    if (!isAbsolute(dir)) {
      dropped.push(dir);
      continue;
    }
    // Canonicalised like a target: a dir that does not exist yet still gets its
    // existing ancestors realpath'd (`/var/…` → `/private/var/…` on macOS).
    // A dir it cannot resolve (`PathResolveError`) is dropped like a dangling
    // link: not writable, but start-up goes on (docs/fix/confinement-emfile.md D3).
    let resolved: RealTarget | undefined;
    try {
      resolved = realTarget(resolve(dir), resolvePath);
    } catch (error) {
      if (!(error instanceof PathResolveError)) {
        throw error;
      }
    }
    const real = resolved?.ok ? resolved.path : undefined;
    if (real === undefined || dirname(real) === real) {
      dropped.push(dir);
      continue;
    }
    if (!roots.includes(real)) {
      roots.push(real);
    }
  }
  return { roots, dropped };
}

export class HostExecution implements ExecutionEnvironment {
  readonly id: string;
  private readonly defaultCwd: string;
  private readonly root: string;
  /** Writable besides `root`: realpaths (docs/feat/write-tmpdir.md). */
  private readonly writableRoots: readonly string[];
  /** `writableDirs` entries refused at construction (not absolute, or `/`): for a daemon log. */
  readonly droppedWritableDirs: readonly string[];
  private readonly killGraceMs: number;
  private readonly readHint: ((absPath: string) => string | undefined) | undefined;
  private readonly beforeOpen: ((realPath: string) => void | Promise<void>) | undefined;
  private readonly beforeRename: ((realPath: string) => void | Promise<void>) | undefined;
  private readonly beforeInPlaceOpen: ((realPath: string) => void | Promise<void>) | undefined;
  private readonly beforeRead: ((realPath: string) => void | Promise<void>) | undefined;
  /** How a resolved path's canonical form is asked for (the kernel, or a test's stand-in). */
  private readonly resolvePath: (path: string) => string;
  /** The shell a MODEL-written command runs in; the POSIX role for everything else. */
  private readonly shell: HostShell;
  /** The POSIX role, when a test pinned it (`undefined` = `requirePosixShell()`). */
  private readonly posixShellOverride: HostShell | null | undefined;
  /** Commands whose leader exited (their group was handed to `releaseGroup`). */
  private readonly released = new WeakSet<Subprocess>();
  /**
   * Each command's kill-unit ref (`trackGroup`'s, never the pid: win32 recycles
   * a pid, on POSIX they coincide — docs/feat/windows-shell.md, Review round 1
   * finding 2), so a stop can only ever reach that command's own tree.
   */
  private readonly groups = new WeakMap<Subprocess, GroupRef>();
  /**
   * Commands THIS instance killed where the OS no longer reports it (win32: a
   * `TerminateJobObject` yields a plain exit code, D6), so they are reported as
   * killed — `exec` → 124, a background job → `null`.
   */
  private readonly killed = new WeakSet<Subprocess>();

  constructor(config?: HostExecutionConfig) {
    this.id = config?.id ?? "host";
    this.killGraceMs = config?.killGraceMs ?? KILL_GRACE_MS;
    this.readHint = config?.readHint;
    this.beforeOpen = config?.beforeOpen;
    this.beforeRename = config?.beforeRename;
    this.beforeInPlaceOpen = config?.beforeInPlaceOpen;
    this.beforeRead = config?.beforeRead;
    // The seam stands in for the KERNEL and is always wrapped: no seam can
    // bypass the absent-vs-unresolvable classification.
    this.resolvePath = config?.realpath ? resolverOf(config.realpath) : safeRealpath;
    this.shell = config?.shell ?? hostShell();
    this.posixShellOverride = config?.posixShell;
    this.defaultCwd = resolve(config?.cwd ?? process.cwd());
    this.root = realEntryPath(resolve(config?.root ?? this.defaultCwd), this.resolvePath);
    const writable = writableRootsOf(config?.writableDirs ?? [], this.resolvePath);
    this.writableRoots = writable.roots.filter((r) => r !== this.root);
    this.droppedWritableDirs = writable.dropped;
  }

  async exec(command: string, options?: ExecOptions): Promise<ExecResult> {
    const proc = this.spawnShell(command, options);

    const kill = (): void => {
      this.terminate(proc);
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    if (options?.timeoutMs !== undefined) {
      timer = setTimeout(kill, options.timeoutMs);
    }
    const signal = options?.signal;
    if (signal) {
      if (signal.aborted) {
        kill();
      } else {
        signal.addEventListener("abort", kill, { once: true });
      }
    }

    try {
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      await proc.exited;
      // A process killed by a signal reports a null exit code; surface it as a
      // non-zero failure so callers can treat timeout/abort as an error.
      const exitCode = this.killed.has(proc)
        ? KILLED_EXIT_CODE
        : (proc.exitCode ?? KILLED_EXIT_CODE);
      return { stdout, stderr, exitCode };
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      if (signal) {
        signal.removeEventListener("abort", kill);
      }
    }
  }

  /**
   * Start a command in the background. Unlike `exec`, this does not read the
   * pipes to EOF — it hands the live streams to the caller and resolves
   * `exited` when the process ends, so a server keeps running while the agent
   * continues. `timeoutMs` is ignored here (a background job runs until it
   * exits or is killed).
   */
  spawnBackground(command: string, options?: ExecOptions): BackgroundHandle {
    // Always the host's preferred shell: this serves only the shell tool's
    // background jobs (docs/fix/shell-bash.md D2).
    const proc = this.spawnShell(command, { ...options, stdin: undefined, modelShell: true });
    return {
      pid: proc.pid,
      stdout: proc.stdout,
      stderr: proc.stderr,
      // proc.exited resolves with the exit code; a signal-killed process reports
      // a null exitCode, which we preserve to distinguish it from a clean exit
      // (on win32 a killed job reports a plain code instead, hence `killed`).
      exited: proc.exited.then(() => (this.killed.has(proc) ? null : proc.exitCode)),
      kill: () => this.terminate(proc),
    };
  }

  /**
   * `<shell> -c command` as the leader of its OWN kill unit: on POSIX a process
   * group (`detached`, so a kill reaches everything it starts); on win32 a Job
   * Object assigned to it right after the spawn (`trackGroup`, D3). The unit is
   * registered with the process-exit net until it is empty (see `releaseGroup`).
   *
   * The shell is the POSIX role (`posixShell()`; `/bin/sh` on POSIX, Git Bash on
   * win32 — where its absence is a typed `NoPosixShellError`) unless the caller
   * says the command is a model shell call (`modelShell`), in which case it is
   * the host's preferred shell (docs/fix/shell-bash.md D1/D2).
   */
  private spawnShell(
    command: string,
    options?: ExecOptions,
  ): Subprocess<"ignore" | Uint8Array, "pipe", "pipe"> {
    const shell = options?.modelShell === true ? this.shell : this.posixRole();
    const proc = Bun.spawn(shellArgv(shell, command), {
      cwd: options?.cwd ?? this.defaultCwd,
      env: this.childEnv(options, shell),
      // Bytes are written to the child's stdin, which is then closed (EOF).
      stdin: options?.stdin !== undefined ? new TextEncoder().encode(options.stdin) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // Both options are accepted but not in Bun's TS types. POSIX: `detached`
      // gives the child pgid = its pid, the kill unit. win32: `detached` is
      // `DETACHED_PROCESS`, which makes every console grandchild open a window —
      // the job object replaces it, and the child stays hidden instead (D7).
      ...(IS_WINDOWS ? ({ windowsHide: true } as object) : ({ detached: true } as object)),
    });
    const group = trackGroup(proc.pid);
    if (group !== undefined) {
      this.groups.set(proc, group);
    }
    void proc.exited.then(() => {
      if (group !== undefined) {
        releaseGroup(group);
      }
      this.released.add(proc);
    });
    return proc;
  }

  /**
   * SIGTERM the command's whole group, then SIGKILL it after the grace period
   * — unconditionally, since `sh` may die on TERM while a grandchild that
   * ignores it lives on. A group with members keeps its pgid, so the KILL can
   * only miss-hit if the group emptied AND its pgid was recycled within the
   * grace window (needs pid wrap-around); an emptied group just returns ESRCH.
   *
   * After the leader exited the pgid is only ours while the group lingers
   * (still has members); a released, empty group is never signalled — its
   * pgid may already be recycled. True if anything was signalled.
   */
  private terminate(proc: Subprocess): boolean {
    const group = this.groups.get(proc);
    if (group === undefined) {
      return false;
    }
    if (this.released.has(proc) && !isLingering(group)) {
      return false;
    }
    if (!killGroup(group, "SIGTERM")) {
      return false;
    }
    if (IS_WINDOWS) {
      // D6: no SIGTERM to catch on a console-less child — the job kill is hard
      // and immediate, so there is no grace window and nothing to escalate to.
      // `TerminateJobObject` still reports a plain exit code: record the kill.
      this.killed.add(proc);
      return true;
    }
    setTimeout(() => killGroup(group, "SIGKILL"), this.killGraceMs).unref();
    return true;
  }

  /**
   * The env handed to a spawned child: the host env minus secret-looking vars
   * (a model-run `echo $TENTACLE_MODEL_API_KEY` must not read the user's keys
   * out of the inherited env), with the caller's explicit `options.env` overlaid
   * unscrubbed — an explicit value is an opt-in, same policy as the MCP stdio
   * transport (`mcp/transport.ts`).
   *
   * `shellEnv` then shapes it for the shell: an inherited `BASH_ENV` is dropped
   * for bash (a non-interactive bash sources that file before the command, and
   * `/bin/sh` never did), Git Bash gets Git's own bin dirs on PATH
   * (docs/feat/windows-shell.md Design 1).
   */
  /** The POSIX role's shell, or `NoPosixShellError` where the host has none (D1). */
  private posixRole(): HostShell {
    if (this.posixShellOverride === undefined) {
      return requirePosixShell();
    }
    if (this.posixShellOverride === null) {
      throw new NoPosixShellError();
    }
    return this.posixShellOverride;
  }

  private childEnv(options?: ExecOptions, shell: HostShell = POSIX_SH): Record<string, string> {
    const base = shellEnv(shell, scrubSensitiveEnv(process.env));
    return options?.env ? { ...base, ...options.env } : base;
  }

  /** The `ENOENT` explanation: the config's `readHint`, on every read path. */
  private readError(abs: string, error: unknown): unknown {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      const hint = this.readHint?.(abs);
      if (hint !== undefined) {
        return new Error(`${abs}: ${hint}`);
      }
    }
    return error;
  }

  async readFile(path: string): Promise<string> {
    // Reads are unconfined (by design).
    const abs = resolve(this.defaultCwd, path);
    try {
      return await Bun.file(abs).text();
    } catch (error) {
      throw this.readError(abs, error);
    }
  }

  /**
   * A byte read for the PDF tools (docs/feat/pdf-read.md D3): the same path
   * resolution and `readHint` as `readFile`, plus a SIZE refusal decided by
   * `stat` BEFORE the content is touched — a hostile 4 GiB `.pdf` costs one
   * `stat`, never 4 GiB of RSS. `readLimitBytes` bounds a head sniff.
   */
  async readBytes(path: string, options?: ReadBytesOptions): Promise<Uint8Array> {
    const abs = resolve(this.defaultCwd, path);
    let size: number;
    try {
      const st = statSync(abs);
      if (!st.isFile()) {
        throw new Error(`${abs}: not a regular file`);
      }
      size = st.size;
    } catch (error) {
      throw this.readError(abs, error);
    }
    const maxBytes = options?.maxBytes;
    if (maxBytes !== undefined && size > maxBytes) {
      throw new FileTooLargeError(abs, size, maxBytes);
    }
    const limit = options?.readLimitBytes;
    try {
      const file = Bun.file(abs);
      const bounded = limit !== undefined && limit < size ? file.slice(0, limit) : file;
      return new Uint8Array(await bounded.arrayBuffer());
    } catch (error) {
      throw this.readError(abs, error);
    }
  }

  /**
   * A CONFINED binary read, for `present` (docs/feat/model-artifacts.md D3) —
   * unlike `readFile`, what it returns may leave the workspace (shown on a
   * phone, opened in a browser), so:
   * 1. the REAL path (symlinks followed; dangling/looping refused) must be
   *    inside the workspace `root` — `writableDirs` do not count;
   * 2. its workspace-relative path must not look secret (`isSecretPath`);
   * 3. it is opened `O_NOFOLLOW|O_NONBLOCK` (a link swapped in at the final name
   *    is refused; a FIFO never blocks) and must be a regular file;
   * 4. the path is RE-confined after the open and must still name the opened
   *    inode (a parent directory swapped for a link to outside is caught);
   * 5. `size > maxBytes` is refused BEFORE reading; a length that differs from
   *    the `fstat` size when read (grown or shrunk) is refused, never truncated.
   * Residual (as for writes): a swap and swap-back between steps 4 and 5 by a
   * user who can write a directory on the path.
   */
  async readConfinedBytes(
    path: string,
    options: { readonly maxBytes: number },
  ): Promise<{ readonly bytes: Uint8Array; readonly realPath: string }> {
    const abs = resolve(this.defaultCwd, path);
    const real = this.confineRead(abs, path);
    await this.beforeOpen?.(real);
    let handle: FileHandle;
    try {
      handle = await open(real, OPEN_READ);
    } catch (error) {
      const code = errnoOf(error);
      if (code === "ENOENT") {
        throw new WorkspaceReadError("missing", `no such file: ${path}`);
      }
      if (code === "ELOOP" || code === "EMLINK") {
        throw new WorkspaceReadError("unresolvable", `refused: the file is now a symlink: ${path}`);
      }
      throw error;
    }
    try {
      const st = await handle.stat();
      if (!st.isFile()) {
        throw new WorkspaceReadError("not_file", `not a regular file: ${path}`);
      }
      const again = this.confineRead(abs, path);
      const now = statSync(again, { throwIfNoEntry: false });
      if (now === undefined || now.dev !== st.dev || now.ino !== st.ino) {
        throw new WorkspaceReadError(
          "changed",
          `the file changed while it was opened — try again: ${path}`,
        );
      }
      if (st.size > options.maxBytes) {
        throw new WorkspaceReadError(
          "too_large",
          `file too large (${mib(st.size)} > ${mib(options.maxBytes)}): ${path}`,
        );
      }
      await this.beforeRead?.(real);
      // One byte more than announced: a file that grew is seen, not cut.
      const cap = st.size + 1;
      const buffer = new Uint8Array(cap);
      let total = 0;
      while (total < cap) {
        const { bytesRead } = await handle.read(buffer, total, cap - total, total);
        if (bytesRead === 0) {
          break;
        }
        total += bytesRead;
      }
      if (total !== st.size) {
        throw new WorkspaceReadError(
          "changed",
          `the file changed while it was read — try again: ${path}`,
        );
      }
      return { bytes: buffer.subarray(0, total), realPath: real };
    } finally {
      await handle.close();
    }
  }

  /**
   * The checked REAL read path for `readConfinedBytes`, or a `WorkspaceReadError`:
   * inside `root` (only), not secret-looking (judged workspace-relative).
   */
  private confineRead(abs: string, path: string): string {
    let target: RealTarget;
    try {
      target = realTarget(abs, this.resolvePath);
    } catch (error) {
      if (error instanceof PathResolveError) {
        throw new WorkspaceReadError("unresolvable", unresolvedText(error, path));
      }
      throw error;
    }
    if (!target.ok) {
      throw new WorkspaceReadError(
        "unresolvable",
        target.loop
          ? `refused: symlink loop at ${target.dangling}: ${path}`
          : `refused: dangling symlink ${target.dangling}: ${path}`,
      );
    }
    if (!within(this.root, target.path)) {
      throw new WorkspaceReadError(
        "outside",
        `outside the workspace (${this.root}) — copy it into the workspace first: ${path}`,
      );
    }
    if (isSecretPath(relative(this.root, target.path))) {
      throw new WorkspaceReadError(
        "secret",
        `looks like a secret file (${basename(target.path)}) — refused: ${path}`,
      );
    }
    return target.path;
  }

  /**
   * A confined write (docs/feat/write-tmpdir.md, fix round 2): an atomic
   * replace, never a write through an existing inode.
   * 1. The CHECKED REAL path (`confineWrite`; links present at check time are
   *    already followed, so in-root links keep working).
   * 2. `dirChain`: every directory below the containing root, down to the
   *    parent, is a real directory (missing ones created, umask-respecting).
   * 3. The final name, if present, must be a regular file we could write in
   *    place (`access(W_OK)`: a read-only or another user's file is refused, as
   *    an in-place write was); a symlink there appeared after the check:
   *    refused, never replaced. Its permission bits are kept.
   * 4. A temp file `.tt-<hex>.tentacle-tmp` (short, not from the basename) is
   *    created in the parent with mode `0600` (`O_CREAT|O_EXCL|O_NOFOLLOW`), the
   *    chain and the parent's realpath re-checked, the content written and
   *    `fsync`ed, THEN `fchmod`ed to the final bits (the target's, or `0666`
   *    minus the umask), re-checked again with the final name, then `rename`d
   *    over the target. A hard link at the target only loses this name; its
   *    other names keep the old bytes. Owner, group, ACLs and xattrs are not
   *    kept (as in an editor's atomic save). `EACCES`/`EPERM` on the create or
   *    the rename is a refusal naming the directory — except that when the
   *    directory takes no new file (`EACCES`/`EPERM`/`EROFS` on the temp) and
   *    the target EXISTS, it is written in place instead (`writeInPlace`, fix
   *    round 5). Any failure unlinks the temp; if even that fails, the error
   *    says where it was left.
   * Residual (fix round 3): the re-checks narrow but cannot close a race by a
   * user who can write a directory on the path (e.g. one they made in `/tmp`):
   * docs/feat/write-tmpdir.md "Fix round 3".
   */
  async writeFile(path: string, contents: string): Promise<void> {
    await this.writeContents(path, contents);
  }

  /**
   * Save bytes without replacing anything (`ExecutionEnvironment.placeFile`):
   * a missing file is written like `writeFile` (confined, atomic); a file with
   * the same bytes is `same`; anything else there is `taken` and untouched.
   */
  async placeFile(path: string, bytes: Uint8Array): Promise<"written" | "same" | "taken"> {
    const target = this.confineWrite(path);
    if (writeChecked(path, () => entryExists(target))) {
      try {
        const { bytes: there } = await this.readConfinedBytes(path, {
          maxBytes: bytes.length + 1,
        });
        return there.length === bytes.length && there.every((b, i) => b === bytes[i])
          ? "same"
          : "taken";
      } catch {
        return "taken";
      }
    }
    await this.writeContents(path, bytes);
    return "written";
  }

  private async writeContents(path: string, contents: string | Uint8Array): Promise<void> {
    const target = this.confineWrite(path);
    const root = this.rootOf(target);
    if (target === root) {
      throw new WorkspaceWriteError(`refused: not a regular file: ${path}`);
    }
    const parent = dirname(target);
    if (!writeChecked(path, () => entryExists(root))) {
      // A configured writable dir that does not exist yet (its realpath'd
      // ancestors were pinned at construction; if it is later created as a
      // link outward, `confineWrite` resolves through it and refuses).
      mkdirSync(root, { recursive: true });
    }
    this.dirChain(path, root, parent, "create");
    await this.beforeOpen?.(target);
    this.dirChain(path, root, parent, "recheck");
    const existing = this.finalNameMode(path, target);
    const mode = existing?.mode;
    // Short and never derived from the basename: a name near NAME_MAX still works.
    const temp = join(parent, `.tt-${randomBytes(8).toString("hex")}.tentacle-tmp`);
    let fd: FileHandle | undefined;
    try {
      try {
        // 0600 while the content is written: never more readable than the target.
        fd = await open(temp, OPEN_TEMP, 0o600);
      } catch (error) {
        if (existing !== undefined && IN_PLACE_FALLBACK.has(errnoOf(error) ?? "")) {
          // Fix round 5 (owner A): the directory takes no new file, but the
          // EXISTING target is writable — write it in place, as `main` did.
          await this.writeInPlace(path, root, parent, target, existing, contents);
          return;
        }
        throw this.dirError(error, path, parent, "cannot create a file in");
      }
      this.dirChain(path, root, parent, "recheck");
      await fd.writeFile(contents);
      await fd.sync();
      // The final permission bits only now: the target's, or a new file's default.
      await fd.chmod(mode ?? 0o666 & ~process.umask());
      await fd.close();
      fd = undefined;
      this.dirChain(path, root, parent, "recheck");
      this.finalNameMode(path, target);
      await this.beforeRename?.(target);
      try {
        await rename(temp, target);
      } catch (error) {
        throw this.dirError(error, path, parent, "cannot replace the file in");
      }
    } catch (error) {
      await fd?.close().catch(() => undefined);
      const left = await unlink(temp).then(
        () => undefined,
        (e: unknown) => (errnoOf(e) === "ENOENT" ? undefined : e),
      );
      if (left !== undefined) {
        const why = errnoOf(left) ?? String(left);
        const message = `${error instanceof Error ? error.message : String(error)} (temp file left at ${temp}: ${why})`;
        throw error instanceof WorkspaceWriteError
          ? new WorkspaceWriteError(message, error.code)
          : Object.assign(new Error(message), { code: errnoOf(error) });
      }
      throw error;
    }
  }

  /**
   * The in-place fallback (fix round 5, owner A): only for an EXISTING file whose
   * directory refused the temp. `O_WRONLY|O_NOFOLLOW|O_NONBLOCK` — no `O_CREAT`
   * (it never creates), no `O_TRUNC` (nothing is cut before the checks), a
   * symlink at the final name is refused by the kernel, a FIFO fails at once.
   * On the descriptor: a regular file, `nlink === 1` (a hard link's other name
   * may be outside every root — written in place it would change), and the very
   * inode `finalNameMode` checked (dev + ino); the chain and the name are
   * re-checked. Only then truncate and write through the descriptor.
   */
  private async writeInPlace(
    path: string,
    root: string,
    parent: string,
    target: string,
    checked: CheckedTarget,
    contents: string | Uint8Array,
  ): Promise<void> {
    await this.beforeInPlaceOpen?.(target);
    let fd: FileHandle;
    try {
      fd = await open(target, OPEN_IN_PLACE);
    } catch (error) {
      const code = errnoOf(error);
      if (code === "ELOOP" || code === "EMLINK") {
        // EMLINK: FreeBSD's O_NOFOLLOW errno; Linux and macOS say ELOOP.
        throw new WorkspaceWriteError(
          `refused: a symlink at the final path (it appeared after the check): ${path}`,
        );
      }
      if (code === "ENXIO") {
        throw new WorkspaceWriteError(`refused: not a regular file: ${path}`);
      }
      if (code === "ENOENT") {
        throw new WorkspaceWriteError(
          `refused: the path moved during the write (${target} is gone): ${path}`,
        );
      }
      throw error;
    }
    try {
      const st = await fd.stat();
      if (!st.isFile()) {
        throw new WorkspaceWriteError(`refused: not a regular file: ${path}`);
      }
      if (st.nlink !== 1) {
        throw new WorkspaceWriteError(
          `refused: hard link (${st.nlink} names; its directory takes no new file, so it could only be written in place, through every name): ${path}`,
        );
      }
      if (st.dev !== checked.dev || st.ino !== checked.ino) {
        throw new WorkspaceWriteError(
          `refused: the path moved during the write (another file is at ${target}): ${path}`,
        );
      }
      this.dirChain(path, root, parent, "recheck");
      const named = lstatSync(target);
      if (named.dev !== st.dev || named.ino !== st.ino) {
        throw new WorkspaceWriteError(
          `refused: the path moved during the write (another file is at ${target}): ${path}`,
        );
      }
      await fd.truncate(0);
      await fd.writeFile(contents);
      await fd.sync();
    } finally {
      await fd.close();
    }
  }

  /**
   * `EACCES`/`EPERM` from the temp create or the `rename` → a refusal naming
   * the directory (not the hidden temp). Other errors pass through.
   */
  private dirError(error: unknown, path: string, parent: string, what: string): unknown {
    const code = errnoOf(error);
    if (code !== "EACCES" && code !== "EPERM") {
      return error;
    }
    return new WorkspaceWriteError(
      `refused: ${what} ${parent} (${code}: the directory is not writable for you, or it is sticky and the file is another user's): ${path}`,
      code,
    );
  }

  /**
   * The permission bits (`0o777`; no setuid/setgid/sticky) to keep from an
   * existing target, `undefined` when there is none. Refuses a non-regular file,
   * a symlink (the checked real path had none: it appeared after the check), and
   * a file we could not write in place (`access(W_OK)`: read-only, or another
   * user's) — a `rename` would replace it anyway, so parity with an in-place
   * write is enforced here (review round 3 F2).
   */
  private finalNameMode(path: string, target: string): CheckedTarget | undefined {
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(target);
    } catch (error) {
      if (errnoOf(error) === "ENOENT") {
        return undefined;
      }
      throw error;
    }
    if (st.isSymbolicLink()) {
      throw new WorkspaceWriteError(
        `refused: a symlink at the final path (it appeared after the check): ${path}`,
      );
    }
    if (!st.isFile()) {
      throw new WorkspaceWriteError(`refused: not a regular file: ${path}`);
    }
    try {
      accessSync(target, fsConstants.W_OK);
    } catch (error) {
      const code = errnoOf(error) ?? "EACCES";
      throw new WorkspaceWriteError(
        `refused: read-only file (${code}: permission denied; it is read-only or another user's): ${path}`,
        code,
      );
    }
    return { mode: st.mode & 0o777, dev: st.dev, ino: st.ino };
  }

  /**
   * Every directory strictly below `root`, down to `parent` (see `writeFile`),
   * must be a real directory (not a symlink). `create`: a missing one is made
   * (default mode: `0777` minus the umask). `recheck` (after the check): every one must exist, and
   * the parent's realpath must still be `parent` — any failure is "moved".
   * No owner/mode rule (fix round 3, owner): `umask 002` and pod `fsGroup`
   * make group-writable project dirs normal.
   */
  private dirChain(path: string, root: string, parent: string, phase: "create" | "recheck"): void {
    const rel = relative(root, parent);
    const parts = rel === "" ? [] : rel.split(sep);
    let dir = root;
    const moved = (why: string): WorkspaceWriteError =>
      new WorkspaceWriteError(`refused: the path moved during the write (${why}): ${path}`);
    const refused = (why: string): WorkspaceWriteError =>
      phase === "recheck" ? moved(why) : new WorkspaceWriteError(`refused: ${why}: ${path}`);
    for (const part of parts) {
      dir = join(dir, part);
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(dir);
      } catch (error) {
        if (errnoOf(error) !== "ENOENT" || phase === "recheck") {
          throw moved(`${dir} is gone`);
        }
        try {
          mkdirSync(dir);
        } catch (mkdirError) {
          if (errnoOf(mkdirError) !== "EEXIST") {
            throw mkdirError;
          }
        }
        st = lstatSync(dir);
      }
      if (!st.isDirectory()) {
        throw refused(`${dir} is not a directory (a symlink or a file)`);
      }
    }
    if (phase === "recheck") {
      let real: string;
      try {
        real = canonicalRealpath(parent);
      } catch {
        throw moved(`${parent} is gone`);
      }
      if (real !== parent) {
        throw moved(`${parent} now resolves to ${real}`);
      }
    }
  }

  /** The most specific root (project or writable dir) that holds the real path `target`. */
  private rootOf(target: string): string {
    let best = this.root;
    let found = within(this.root, target);
    for (const root of this.writableRoots) {
      if (within(root, target) && (!found || root.length > best.length)) {
        best = root;
        found = true;
      }
    }
    return best;
  }

  /** Whether the real path `target` is inside the project or a writable dir. */
  private isAllowed(target: string): boolean {
    return [this.root, ...this.writableRoots].some((root) => within(root, target));
  }

  /** The checked REAL write path, or throw if it escapes the workspace root and every writable dir. */
  private confineWrite(path: string): string {
    const abs = resolve(this.defaultCwd, path);
    const target = writeChecked(path, () => realTarget(abs, this.resolvePath));
    if (!target.ok) {
      throw new WorkspaceWriteError(
        target.loop
          ? `refused: symlink loop at ${target.dangling}: ${path}`
          : `refused: dangling symlink ${target.dangling} (its target does not exist; create it first): ${path}`,
      );
    }
    if (!this.isAllowed(target.path)) {
      const allowed =
        this.writableRoots.length > 0 ? `; writable dirs: ${this.writableRoots.join(", ")}` : "";
      throw new WorkspaceWriteError(
        `refusing to write outside the workspace (${this.root}${allowed}): ${path}`,
      );
    }
    return target.path;
  }
}
