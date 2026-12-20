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
    // Any HEAD counts (git also takes a link): what it holds is checked by the
    // caller that needs git to agree (`repositoryConfigRaw`).
    const head =
      st?.isDirectory() && (await lstat(join(dir, ".git", "HEAD")).catch(() => undefined));
    if (st?.isDirectory() ? head : st) return dir;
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
  | { readonly refusal: string; readonly sentence?: true }
  | { readonly none: true };

/** What git writes in a HEAD it takes: a symbolic ref, or an object id (SHA-1 or SHA-256). */
const HEAD_TEXT = /^(?:ref:\s*refs\/\S+|[0-9a-f]{40}|[0-9a-f]{64})\s*$/;

/** The value of the last `key` of `scope` in a listing built by `repositoryConfigRaw`. */
function lastValue(listing: string, scope: string, key: string): string | undefined {
  let value: string | undefined;
  const parts = listing.split("\0");
  for (let i = 1; i < parts.length; i += 2) {
    if (parts[i - 1] !== scope) continue;
    const entry = parts[i] ?? "";
    const nl = entry.indexOf("\n");
    const name = nl < 0 ? entry : entry.slice(0, nl);
    if (name.toLowerCase() === key) value = nl < 0 ? "" : entry.slice(nl + 1);
  }
  return value;
}

/**
 * A boolean of `file`, read by git itself (fix round 7): raw (`--no-includes`),
 * in an empty repository of ours, the last value winning as git does. `true` /
 * `false`; `undefined` when the key is not there; a string when git rejects the
 * value (git then stops too), which the caller refuses, never takes as false.
 */
async function gitBool(
  file: string,
  key: string,
  env: Readonly<Record<string, string>> | undefined,
): Promise<boolean | undefined | string> {
  const r = await withEmptyRepository((gitDir) =>
    runOwnGit(["config", "--file", file, "--no-includes", "--type=bool", "--get", key], {
      cwd: gitDir,
      ...(env ? { env } : {}),
      apart: { gitDir, workTree: gitDir },
    }),
  );
  if (r.code === 1 && r.stdout === "") return undefined;
  const value = r.stdout.trim();
  if (r.code === 0 && (value === "true" || value === "false")) return value === "true";
  return `${file}: git does not read ${key} as true or false (${r.stderr.trim().slice(0, 120)})`;
}

/**
 * The `core.worktree` git applies in this git directory, as measured (fix round
 * 6): `config.worktree` only with `extensions.worktreeConfig`; the shared
 * `config` only in the repository's own git directory, never in a linked
 * worktree (git takes a linked worktree's folder from where its `.git` is).
 */
function appliedWorktree(
  listing: string,
  linked: boolean,
  worktreeConfig: boolean,
): string | undefined {
  const own = worktreeConfig ? lastValue(listing, "worktree", "core.worktree") : undefined;
  return own ?? (linked ? undefined : lastValue(listing, "local", "core.worktree"));
}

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
 * a regular file. And, so that git is never asked before tentacle knows it will
 * find the SAME repository and work on the SAME folder (fix round 5): a `.git`
 * that is a symbolic link, a HEAD that is not a regular file git reads, a git
 * directory without `objects` or `refs` (git would skip it and look higher), and
 * a `core.worktree` that names a folder other than the one holding the `.git`
 * (git itself sets it in a submodule to that very folder, which passes), judged
 * only where git applies it (`appliedWorktree`): a submodule's shared setting
 * does not reach the linked worktrees of that submodule, the harness's own
 * included.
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
  if ((await lstat(join(root, ".git")).catch(() => undefined))?.isSymbolicLink()) {
    return {
      refusal: `the .git in ${root} is a symbolic link, which tentacle does not follow; open tentacle in a folder whose .git is a real folder or a file, or use a built-in sub-agent`,
      sentence: true,
    };
  }
  const dirs = await gitDirsOf(root);
  if (dirs === undefined) return { refusal: `the .git entry in ${root} cannot be followed` };
  const head = join(dirs.gitDir, "HEAD");
  const headText = await smallFile(head, 4096);
  if (headText === undefined || !HEAD_TEXT.test(headText)) {
    return { refusal: `${head} is not a plain HEAD file git reads (a link, or other content)` };
  }
  if (
    !(await isDirectory(join(dirs.commonDir, "objects"))) ||
    !(await isDirectory(join(dirs.commonDir, "refs")))
  ) {
    return {
      refusal: `${dirs.commonDir} has no objects or refs folder, so git would look elsewhere`,
    };
  }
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
  const real = (p: string) => realpath(p).catch(() => resolve(p));
  const linked = (await real(dirs.gitDir)) !== (await real(dirs.commonDir));
  const shared = join(dirs.commonDir, "config");
  const worktreeConfig = (await isFile(shared))
    ? await gitBool(shared, "extensions.worktreeConfig", env)
    : undefined;
  if (typeof worktreeConfig === "string") return { refusal: worktreeConfig };
  const worktree = appliedWorktree(listing, linked, worktreeConfig === true);
  if (worktree !== undefined) {
    const named = resolve(dirs.gitDir, worktree);
    if ((await real(named)) !== (await real(root))) {
      return {
        refusal: `git's settings here point it at another folder (${named}), so tentacle would copy that folder instead of this one; open tentacle in that folder, or remove \`core.worktree\` from this repository's settings`,
        sentence: true,
      };
    }
  }
  return { root, listing };
}
