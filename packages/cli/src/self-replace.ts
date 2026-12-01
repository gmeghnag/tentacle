/**
 * Replace the file this process runs from (docs/feat/windows-distribution.md
 * D3/D4), the one step `tentacle update` and `install.ps1` cannot do the same
 * way everywhere.
 *
 * POSIX: `rename(temp, execPath)` — the directory entry is swapped, a running
 * process keeps its own inode, no aside.
 *
 * Windows: a rename OVER a running image fails (`EPERM`), but the running image
 * may be RENAMED ASIDE and the new file moved into its name, and the running
 * process survives (probe: `.tentacle/tmp/windows-distribution/probe-output.txt`
 * steps 3/4/6/7 — the plain rename is step 1's `EPERM`). The aside itself cannot
 * be deleted while any process runs from it (step 5), so it is swept later
 * (`sweepAsides`), once it is only a file.
 *
 * `platform`, `rename` and `randomHex` are seams: the Windows semantics are
 * testable on any host with a fake `rename` that refuses to replace a file
 * another process has open.
 */
import { randomBytes } from "node:crypto";
import { readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { asideName, isAside } from "./update-plan.ts";

export interface SelfReplaceDeps {
  /** `process.platform`: `win32` takes the rename-aside path. */
  readonly platform: string;
  /** The rename seam; default `fs.rename`. */
  readonly rename?: (from: string, to: string) => Promise<void>;
  /** The aside's hex part; default 6 random bytes (12 hex chars, like a temp). */
  readonly randomHex?: () => string;
}

export interface SweepAsidesDeps {
  /** The unlink seam; default `fs.rm` (which throws on an image still in use). */
  readonly remove?: (path: string) => Promise<void>;
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Move the verified `temp` into `execPath`'s place. On Windows the old image
 * is first renamed aside, and put back if the new one cannot take its place, so
 * a failed update never leaves no tentacle at all.
 */
export async function replaceExecutable(
  temp: string,
  execPath: string,
  deps: SelfReplaceDeps,
): Promise<void> {
  const doRename = deps.rename ?? rename;
  if (deps.platform !== "win32") {
    await doRename(temp, execPath);
    return;
  }
  const hex = (deps.randomHex ?? (() => randomBytes(6).toString("hex")))();
  // The aside is a sibling, so both renames are same-volume (never a copy).
  const aside = join(dirname(execPath), asideName(basename(execPath), hex));
  await doRename(execPath, aside);
  try {
    await doRename(temp, execPath);
  } catch (error) {
    try {
      await doRename(aside, execPath);
    } catch (rollback) {
      // Never silent: name both files and the one-liner that puts it back.
      throw new Error(
        `${execPath} could not be replaced (${message(error)}) and the old tentacle could not be moved back (${message(rollback)}); it is at ${aside}. Restore it with:\n  move "${aside}" "${execPath}"\n`,
      );
    }
    throw new Error(
      `${execPath} could not be replaced (${message(error)}); the old tentacle was renamed back into place. Retry the update.\n`,
    );
  }
}

/**
 * Delete the asides `base` (the executable's file name) left in `dir` by earlier
 * replacements (D4). Best effort and silent: an aside another tentacle still
 * runs from cannot be unlinked (`EFAULT`/`EPERM`/`EBUSY`) and is skipped, to be
 * swept by a later start. Only THIS executable's asides are touched: `dir` is a
 * shared user bin dir. Returns the names it removed.
 */
export async function sweepAsides(
  dir: string,
  base: string,
  deps: SweepAsidesDeps = {},
): Promise<string[]> {
  const remove = deps.remove ?? ((path: string) => rm(path, { force: true }));
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return []; // no such dir (yet): nothing to sweep
  }
  const removed: string[] = [];
  for (const name of names.filter((n) => isAside(n, base))) {
    try {
      await remove(join(dir, name));
      removed.push(name);
    } catch {
      // Held by a running old tentacle: leave it for a later start.
    }
  }
  return removed;
}
