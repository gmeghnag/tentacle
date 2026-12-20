/**
 * Does git's ignore rules cover a path of the project? Answered WITHOUT the
 * project's repository (docs/fix/compiled-autoload.md, fix round 3): this runs
 * when tentacle opens in a folder, before anybody typed anything, and a
 * repository's configuration can make git start a program in more ways than can
 * be listed. So git gets a repository of OURS, empty, made for this one call,
 * and the folder only as its work tree: the folder's configuration, index,
 * objects, hooks and remotes are never opened. What is left to read is ignore
 * rules, which are only patterns: the `.gitignore` files (git itself), the
 * person's own excludes file (their global configuration still applies), and the
 * repository's `info/exclude`, copied in here.
 *
 * Not seen: whether a file under an ignored folder is tracked all the same, and
 * a `core.excludesFile` set in the repository.
 */
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runOwnGit } from "@tentacle/core";

/** An exclude file larger than this is not a list of patterns a person wrote. */
const EXCLUDE_MAX_BYTES = 1024 * 1024;

/** The text of a small REGULAR file (no link, no pipe), else `undefined`. */
async function smallFile(path: string, max: number): Promise<string | undefined> {
  try {
    const st = await lstat(path);
    return st.isFile() && st.size <= max ? await readFile(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

/** The nearest folder from `cwd` up that holds a `.git`, as git looks for it; no git asked. */
async function repositoryRoot(cwd: string): Promise<string | undefined> {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const st = await lstat(join(dir, ".git")).catch(() => undefined);
    // An empty `.git` folder is not a repository: git goes on looking, so do we.
    if (st?.isDirectory() ? await smallFile(join(dir, ".git", "HEAD"), 4096) : st) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/** A path written in the repository; a network one (`//host`) is not followed. */
function localPath(base: string, text: string | undefined): string | undefined {
  const path = text?.trim();
  return !path || /^[\\/]{2}/.test(path) ? undefined : resolve(base, path);
}

/** The repository's `info/exclude`, also from a linked worktree (`.git` is a file there). */
async function infoExclude(root: string): Promise<string> {
  const dotGit = join(root, ".git");
  let common: string | undefined = dotGit;
  const link = await smallFile(dotGit, 4096);
  if (link !== undefined) {
    const own = localPath(root, /^gitdir: (.*)/.exec(link)?.[1]);
    if (own === undefined) return "";
    const shared = await smallFile(join(own, "commondir"), 4096);
    common = shared === undefined ? own : localPath(own, shared);
  }
  if (common === undefined) return "";
  return (await smallFile(join(common, "info", "exclude"), EXCLUDE_MAX_BYTES)) ?? "";
}

/**
 * `true` / `false`, or `undefined` when there is no telling: not a repository, no
 * git, a hang. `path` is relative to `cwd`.
 */
export async function ignoredByGit(
  cwd: string,
  path: string,
  timeoutMs: number,
): Promise<boolean | undefined> {
  let own: string | undefined;
  try {
    const folder = await realpath(cwd);
    const root = await repositoryRoot(folder);
    if (root === undefined) return undefined;
    own = await mkdtemp(join(tmpdir(), "tentacle-git-"));
    // The least git accepts as a repository. Written here, not by `git init`,
    // which would copy the person's template (hooks included).
    const ignoreCase = process.platform === "darwin" || process.platform === "win32";
    await Promise.all([
      mkdir(join(own, "objects")),
      mkdir(join(own, "refs")),
      mkdir(join(own, "info")),
      writeFile(join(own, "HEAD"), "ref: refs/heads/main\n"),
      writeFile(
        join(own, "config"),
        `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tignorecase = ${ignoreCase}\n`,
      ),
    ]);
    await writeFile(join(own, "info", "exclude"), await infoExclude(root));
    const r = await runOwnGit(["check-ignore", "--no-index", "-q", "--", path], {
      cwd: folder,
      timeoutMs,
      apart: { gitDir: own, workTree: root },
    });
    return r.code === 0 ? true : r.code === 1 ? false : undefined;
  } catch {
    return undefined;
  } finally {
    if (own !== undefined) await rm(own, { recursive: true, force: true }).catch(() => {});
  }
}
