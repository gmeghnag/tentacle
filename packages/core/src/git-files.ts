/**
 * The files of a repository that tentacle reads ITSELF, as text, before git may
 * open the repository (docs/fix/compiled-autoload.md, fix round 4). Apart from
 * `git.ts` because it needs `node:fs`, and `@tentacle/core`'s main entry is
 * reached by the phone's bundle, which carries no Node built-in.
 */
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runOwnGit } from "./git.ts";

/**
 * The folder that holds the nearest `.git` from `cwd` up, as git looks for it
 * (an empty `.git` folder is not one); no git asked, nothing of it run.
 */
export async function gitEntryFolder(cwd: string): Promise<string | undefined> {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const st = await lstat(join(dir, ".git")).catch(() => undefined);
    if (st?.isDirectory() ? await isFile(join(dir, ".git", "HEAD")) : st) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

async function isFile(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => undefined))?.isFile() === true;
}

async function isDirectory(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => undefined))?.isDirectory() === true;
}

/** The text of a small REGULAR file (no link, no pipe), else `undefined`. */
export async function smallFile(path: string, max: number): Promise<string | undefined> {
  try {
    const st = await lstat(path);
    return st.isFile() && st.size <= max ? await readFile(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

/** A path written in the repository; a network one (`//host`) is not followed. */
function localPath(base: string, text: string | undefined): string | undefined {
  const path = text?.trim();
  return !path || /^[\\/]{2}/.test(path) ? undefined : resolve(base, path);
}

/**
 * The git directory of the `.git` in `root`, and the shared one (they differ in
 * a linked worktree and where `commondir` says so), read as text, as git does.
 */
export async function gitDirsOf(
  root: string,
): Promise<{ gitDir: string; commonDir: string } | undefined> {
  const dotGit = join(root, ".git");
  let gitDir: string | undefined = dotGit;
  if (!(await isDirectory(dotGit))) {
    const link = await smallFile(dotGit, 4096);
    gitDir = localPath(root, /^gitdir: (.*)/.exec(link ?? "")?.[1]);
  }
  if (gitDir === undefined) return undefined;
  const shared = await smallFile(join(gitDir, "commondir"), 4096);
  const commonDir = shared === undefined ? gitDir : localPath(gitDir, shared);
  return commonDir === undefined ? undefined : { gitDir, commonDir };
}

/**
 * Run `fn` with an empty repository of tentacle's own, made for it and removed
 * after: git started with it as `GIT_DIR` (`apart`) opens none of the folder's
 * files. Written here, not by `git init`, which copies the person's template.
 */
export async function withEmptyRepository<T>(
  fn: (gitDir: string) => Promise<T>,
  info?: { readonly exclude?: string },
): Promise<T> {
  const own = await mkdtemp(join(tmpdir(), "tentacle-git-"));
  try {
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
    await writeFile(join(own, "info", "exclude"), info?.exclude ?? "");
    return await fn(own);
  } finally {
    await rm(own, { recursive: true, force: true }).catch(() => {});
  }
}

/** The repository's own settings, raw, or why they cannot be read safely. */
export type RepositoryConfig =
  | { readonly root: string; readonly listing: string }
  | { readonly refusal: string }
  | { readonly none: true };

/**
 * The repository's OWN configuration files, read RAW (fix round 4): found as git
 * finds them, from `cwd` up, and each read with `git config --file <it>
 * --no-includes` in an empty repository of ours. Any command run INSIDE the
 * repository would first read its settings with their includes (measured: even
 * `git config --no-includes` follows an include to a pipe and waits), so this is
 * the one way to look at them before trusting them. The listing has the shape of
 * `git config --list --show-scope -z`: `local` for `config`, `worktree` for
 * `config.worktree`.
 *
 * Refused: a folder on the way up that git would itself take for a repository
 * (HEAD, objects, refs: a project can ship one), and a settings file that is not
 * a regular file.
 */
export async function repositoryConfigRaw(
  cwd: string,
  env?: Readonly<Record<string, string>>,
): Promise<RepositoryConfig> {
  const folder = await realpath(cwd);
  const root = await gitEntryFolder(folder);
  for (let dir = folder; root === undefined || dir !== root; dir = dirname(dir)) {
    if (
      (await isFile(join(dir, "HEAD"))) &&
      (await isDirectory(join(dir, "objects"))) &&
      (await isDirectory(join(dir, "refs")))
    ) {
      return { refusal: `the folder ${dir} is laid out like a repository of its own` };
    }
    if (dirname(dir) === dir) break;
  }
  if (root === undefined) return { none: true };
  const dirs = await gitDirsOf(root);
  if (dirs === undefined) return { refusal: `the .git entry in ${root} cannot be followed` };
  const files: [string, string][] = [
    ["local", join(dirs.commonDir, "config")],
    ["worktree", join(dirs.gitDir, "config.worktree")],
  ];
  let listing = "";
  for (const [scope, file] of files) {
    const st = await lstat(file).catch(() => undefined);
    if (st === undefined) continue;
    if (!st.isFile()) return { refusal: `${file} is not a regular file` };
    const r = await withEmptyRepository((gitDir) =>
      runOwnGit(["config", "--file", file, "--no-includes", "--list", "-z"], {
        cwd: gitDir,
        ...(env ? { env } : {}),
        apart: { gitDir, workTree: gitDir },
      }),
    );
    if (r.code !== 0 && !(r.code === 1 && r.stdout === "")) {
      return { refusal: `${file} cannot be read (${r.stderr.trim().slice(0, 200)})` };
    }
    for (const entry of r.stdout.split("\0")) if (entry !== "") listing += `${scope}\0${entry}\0`;
  }
  return { root, listing };
}
