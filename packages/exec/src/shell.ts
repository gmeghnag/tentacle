/**
 * Which shell a model-written command runs in (docs/fix/shell-bash.md D1).
 *
 * The model writes bash — arrays, `[[ ]]`, `set -o pipefail`, brace expansion —
 * and on Debian `/bin/sh` is dash, which dies on all of it. So a command that
 * the model wrote (or the user approved as a shell call) runs in bash when the
 * host has it, and falls back to `/bin/sh` when it does not (Alpine, busybox).
 *
 * The candidates are a FIXED list, never a `PATH` search: a predictable answer,
 * and a `bash` planted in a workspace through `PATH` can never be picked.
 * Resolution happens ONCE per process (`hostShell()`), which is correct because
 * the process that describes the shell tool is the process that spawns its
 * commands — a pod's own daemon probes the pod's own filesystem (AGENTS §7,
 * "compute next to the code").
 *
 * W3 seam (docs/eval/windows-support.md): `resolveShell` and `shellArgv` are the
 * only places a Windows `shell.program` would extend. It is NOT implemented
 * here.
 *
 * This module is deliberately free of `process-group.ts`'s FFI: `@tentacle/tools`
 * imports it through the `@tentacle/exec/shell` subpath, so describing the tool
 * does not `dlopen` anything.
 */
import { accessSync, constants as fsConstants, statSync } from "node:fs";

/** The shell resolved for this host: `path` to spawn, and what it is. */
export interface HostShell {
  readonly path: string;
  readonly kind: "bash" | "sh";
}

/** The fixed probe order — first executable wins (`/usr/local/bin` is the official `bash` image). */
const BASH_CANDIDATES: readonly string[] = ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"];

/** The fallback shell, and the shell everything that is not a model shell gets. */
export const POSIX_SH: HostShell = { path: "/bin/sh", kind: "sh" };

/**
 * The first candidate `isExecutable` accepts, else `/bin/sh`. Pure: the probe is
 * injected, so a test can answer for a host without bash.
 */
export function resolveShell(isExecutable: (path: string) => boolean): HostShell {
  for (const path of BASH_CANDIDATES) {
    if (isExecutable(path)) {
      return { path, kind: "bash" };
    }
  }
  return POSIX_SH;
}

let resolved: HostShell | undefined;

/** This host's preferred shell, resolved once per process (errors → not a candidate). */
export function hostShell(): HostShell {
  resolved ??= resolveShell(executableFile);
  return resolved;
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
 * the point is bash, not a caricature of sh.
 */
export function shellArgv(shell: HostShell, command: string): string[] {
  return shell.kind === "bash"
    ? [shell.path, "--noprofile", "--norc", "-c", command]
    : [shell.path, "-c", command];
}
