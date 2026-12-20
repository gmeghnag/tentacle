/**
 * Which shell a command runs in (docs/fix/shell-bash.md D1, docs/feat/windows-shell.md).
 *
 * The model writes bash — arrays, `[[ ]]`, `set -o pipefail`, brace expansion —
 * and on Debian `/bin/sh` is dash, which dies on all of it. So a command that
 * the model wrote (or the user approved as a shell call) runs in bash when the
 * host has it, and falls back to `/bin/sh` when it does not (Alpine, busybox).
 *
 * Two ROLES, because on Windows they differ (docs/feat/windows-shell.md D1):
 *  - the MODEL role (`hostShell()`, the shell tool and its background jobs):
 *    bash → `/bin/sh` on POSIX; Git Bash → `pwsh` → `powershell.exe` on win32;
 *  - the POSIX role (`posixShell()`, tentacle- or user-written `sh` commands:
 *    the search tool, hooks, `apiKeyCommand`, the A2A harness, the token
 *    command): unchanged on POSIX; **Git Bash only** on win32, since those
 *    commands are POSIX by contract and running them in PowerShell would
 *    silently mean something else. No Git Bash there → `undefined`, and a
 *    spawn throws `NoPosixShellError` instead of today's ENOENT.
 *
 * The candidates are a FIXED list, never a `PATH` search: a predictable answer,
 * and a `bash` planted in a workspace through `PATH` can never be picked.
 * Resolution happens ONCE per process (`hostShell()`), which is correct because
 * the process that describes the shell tool is the process that spawns its
 * commands — a pod's own daemon probes the pod's own filesystem (AGENTS §7,
 * "compute next to the code").
 *
 * Every win32 branch is unit-tested on macOS: the host (`platform` + `env`) and
 * the probe are injected.
 *
 * This module is deliberately free of `process-group.ts`'s FFI: `@tentacle/tools`
 * imports it through the `@tentacle/exec/shell` subpath, so describing the tool
 * does not `dlopen` anything.
 */
import { accessSync, constants as fsConstants, statSync } from "node:fs";
import { isOwnPathOnlyVariable } from "@tentacle/core";

/** The shell resolved for this host: `path` to spawn, and what it is. */
export interface HostShell {
  readonly path: string;
  readonly kind: "bash" | "sh" | "pwsh";
  /** For Git Bash: the Git for Windows root, whose `usr\bin` holds the POSIX tools. */
  readonly gitRoot?: string;
}

/** The host facts a resolution reads — injected, so a win32 answer is testable everywhere. */
export interface ShellHost {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** The fixed probe order — first executable wins (`/usr/local/bin` is the official `bash` image). */
const BASH_CANDIDATES: readonly string[] = ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"];

/** The fallback shell on POSIX, and the POSIX role's answer there. */
export const POSIX_SH: HostShell = { path: "/bin/sh", kind: "sh" };

/** Thrown where a command is POSIX by contract and the host has no POSIX shell. */
export class NoPosixShellError extends Error {
  override readonly name = "NoPosixShellError";
  constructor() {
    super(
      "this command needs a POSIX shell: it needs Git Bash — install Git for Windows (" +
        "winget install Git.Git), then run it again",
    );
  }
}

/** An absolute drive path (`C:\…`), the only kind of root we accept for a Git install. */
const DRIVE_PATH = /^[a-zA-Z]:[\\/]/;

/** Join Windows path parts; any missing part means the whole candidate is unusable. */
function winPath(...parts: readonly (string | undefined)[]): string | undefined {
  if (parts.some((part) => part === undefined || part === "")) {
    return undefined;
  }
  const [first = "", ...rest] = parts as readonly string[];
  return [first.replace(/[\\/]+$/, ""), ...rest].join("\\");
}

/**
 * The Git for Windows roots to probe: the 64-bit and native Program Files (the
 * SYSTEM winget/installer scope), then `%LOCALAPPDATA%\Programs\Git` (the USER
 * scope `winget install Git.Git` uses when it cannot elevate). A relative or
 * empty env value is ignored: a workspace-planted root must never be picked.
 */
function gitRoots(host: ShellHost): readonly string[] {
  const roots = [
    winPath(host.env.ProgramW6432, "Git"),
    winPath(host.env.ProgramFiles, "Git"),
    winPath(host.env.LOCALAPPDATA, "Programs", "Git"),
  ];
  return [
    ...new Set(roots.filter((root): root is string => root !== undefined && DRIVE_PATH.test(root))),
  ];
}

/**
 * Git Bash, spawned by its REAL binary `<root>\usr\bin\bash.exe` — never
 * `<root>\bin\bash.exe` (a launcher that forks the real bash at once: that
 * grandchild could start before the job-object assignment and escape it) and
 * never `%SystemRoot%\System32\bash.exe` (that is WSL, a different world).
 */
function gitBash(isExecutable: (path: string) => boolean, host: ShellHost): HostShell | undefined {
  for (const root of gitRoots(host)) {
    const path = winPath(root, "usr", "bin", "bash.exe");
    if (path !== undefined && isExecutable(path)) {
      return { path, kind: "bash", gitRoot: root };
    }
  }
  return undefined;
}

/** PowerShell 7 (`pwsh`), the preferred non-bash model shell on Windows. */
function pwshPath(host: ShellHost): string {
  return (
    winPath(host.env.ProgramFiles ?? "C:\\Program Files", "PowerShell", "7", "pwsh.exe") ??
    "C:\\Program Files\\PowerShell\\7\\pwsh.exe"
  );
}

/** Windows PowerShell 5.1 — on every Windows install, so it is the unconditional last resort. */
function windowsPowershellPath(host: ShellHost): string {
  return (
    winPath(
      host.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ) ?? "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
  );
}

/**
 * The MODEL role: the first candidate `isExecutable` accepts — bash on POSIX
 * (`/bin/sh` when there is none), Git Bash → `pwsh` → `powershell.exe` on
 * win32 (owner Q2: `powershell.exe` is always present, so there is no
 * "no shell" case). Pure: the probe and the host are injected.
 */
export function resolveShell(
  isExecutable: (path: string) => boolean,
  host: ShellHost = process,
): HostShell {
  if (host.platform === "win32") {
    const git = gitBash(isExecutable, host);
    if (git !== undefined) {
      return git;
    }
    const pwsh = pwshPath(host);
    return isExecutable(pwsh)
      ? { path: pwsh, kind: "pwsh" }
      : { path: windowsPowershellPath(host), kind: "pwsh" };
  }
  for (const path of BASH_CANDIDATES) {
    if (isExecutable(path)) {
      return { path, kind: "bash" };
    }
  }
  return POSIX_SH;
}

/**
 * The POSIX role: `/bin/sh` on POSIX (unchanged), Git Bash on win32 — and
 * `undefined` there when Git for Windows is not installed, which is a typed
 * refusal at spawn rather than a `"/bin/sh"` ENOENT.
 */
export function resolvePosixShell(
  isExecutable: (path: string) => boolean,
  host: ShellHost = process,
): HostShell | undefined {
  if (host.platform === "win32") {
    return gitBash(isExecutable, host);
  }
  return POSIX_SH;
}

let resolved: HostShell | undefined;
/** `null` records "resolved, and this host has none" (win32 without Git Bash). */
let resolvedPosix: HostShell | null | undefined;

/** This host's preferred MODEL shell, resolved once per process (errors → not a candidate). */
export function hostShell(): HostShell {
  resolved ??= resolveShell(executableFile);
  return resolved;
}

/** This host's POSIX shell, resolved once per process; `undefined` = the host has none. */
export function posixShell(): HostShell | undefined {
  resolvedPosix ??= resolvePosixShell(executableFile) ?? null;
  return resolvedPosix ?? undefined;
}

/** The POSIX shell, or a typed refusal (`NoPosixShellError`) where the host has none. */
export function requirePosixShell(): HostShell {
  const shell = posixShell();
  if (shell === undefined) {
    throw new NoPosixShellError();
  }
  return shell;
}

/** A regular, executable file — the only thing worth spawning. */
function executableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) {
      return false;
    }
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The argv that runs `command` in `shell`. Bash gets `--noprofile --norc`: the
 * child is not a login or interactive shell, and `--norc` also stops Debian's
 * bash from reading `~/.bashrc` when it thinks sshd started it. No `--posix` —
 * the point is bash, not a caricature of sh. PowerShell gets the same shape
 * (`-Command`): no logo, no profile, no interactive prompt on stdout.
 */
export function shellArgv(shell: HostShell, command: string): string[] {
  switch (shell.kind) {
    case "pwsh":
      return [shell.path, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command];
    case "bash":
      return [shell.path, "--noprofile", "--norc", "-c", command];
    default:
      return [shell.path, "-c", command];
  }
}

/**
 * The env handed to a command's shell (docs/feat/windows-shell.md Design 1).
 *
 *  - A bash child drops an INHERITED `BASH_ENV`: a non-interactive bash sources
 *    that file before the command, which `/bin/sh` never did, so leaving it
 *    would run user code the approved command never named. (An explicit
 *    `BASH_ENV` in the caller's overlay still wins — that is the opt-in.)
 *  - Git Bash gets `<root>\usr\bin;<root>\mingw64\bin` PREPENDED to PATH:
 *    `--noprofile` skips `/etc/profile`, which is what normally puts Git's own
 *    `find`/`grep`/`sed` on PATH — without it the child resolves
 *    `%SystemRoot%\System32\find.exe`, a different program with the same name.
 *    The key is found case-insensitively (`Path` on Windows): adding a second,
 *    differently-cased one would make the winner undefined for the child.
 *  - No shell gets the variable tentacle sets for its OWN command lookups on
 *    Windows (`findCommandsInPathOnly`): a command line is the person's.
 */
export function shellEnv(
  shell: HostShell,
  base: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  const dropped = shell.kind === "bash" ? "BASH_ENV" : undefined;
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && name !== dropped && !isOwnPathOnlyVariable(name, value)) {
      env[name] = value;
    }
  }
  if (shell.kind !== "bash") {
    return env;
  }
  if (shell.gitRoot !== undefined) {
    const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    const gitPath = `${shell.gitRoot}\\usr\\bin;${shell.gitRoot}\\mingw64\\bin`;
    const found = env[key];
    env[key] = found === undefined || found === "" ? gitPath : `${gitPath};${found}`;
  }
  return env;
}
