/**
 * Does git's ignore rules cover a path of the project? Answered without git
 * opening the project's repository (docs/fix/compiled-autoload.md, fix round 3): this runs
 * when tentacle opens in a folder, before anybody typed anything, and a
 * repository's configuration can make git start a program in more ways than can
 * be listed. So git gets a repository of OURS, empty, made for this one call,
 * and the folder only as its work tree: git never opens the folder's
 * configuration, index, objects, hooks or remotes. tentacle itself reads, as
 * text, the `.git` entry (in a linked worktree its `gitdir:` line and
 * `commondir`), `HEAD` and `info/exclude`: nothing in them can run. What is left to read is ignore
 * rules, which are only patterns: the `.gitignore` files (git itself), the
 * person's own excludes file (their global configuration still applies), and the
 * repository's `info/exclude`, copied in here.
 *
 * Not seen: whether a file under an ignored folder is tracked all the same, and
 * a `core.excludesFile` set in the repository.
 */
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { runOwnGit } from "@tentacle/core";
import {
  gitDirsOf,
  gitEntryFolder,
  smallFile,
  withEmptyRepository,
} from "@tentacle/core/git-files";

/** An exclude file larger than this is not a list of patterns a person wrote. */
const EXCLUDE_MAX_BYTES = 1024 * 1024;

/** The repository's `info/exclude`, also from a linked worktree (`.git` is a file there). */
async function infoExclude(root: string): Promise<string> {
  const dirs = await gitDirsOf(root);
  if (dirs === undefined) return "";
  return (await smallFile(join(dirs.commonDir, "info", "exclude"), EXCLUDE_MAX_BYTES)) ?? "";
}

/**
 * `true` / `false`, or `undefined` when there is no telling: not a repository, no
 * git, a hang. `path` is relative to `cwd`.
 */
export async function ignoredByGit(
  cwd: string,
  path: string,
  timeoutMs: number,
  /** Added to git's environment (a test's own global file). */
  env?: Readonly<Record<string, string>>,
): Promise<boolean | undefined> {
  try {
    const folder = await realpath(cwd);
    const root = await gitEntryFolder(folder);
    if (root === undefined) return undefined;
    const exclude = await infoExclude(root);
    const r = await withEmptyRepository(
      (gitDir) =>
        runOwnGit(["check-ignore", "--no-index", "-q", "--", path], {
          cwd: folder,
          timeoutMs,
          ...(env ? { env } : {}),
          apart: { gitDir, workTree: root },
        }),
      { exclude },
    );
    return r.code === 0 ? true : r.code === 1 ? false : undefined;
  } catch {
    return undefined;
  }
}
