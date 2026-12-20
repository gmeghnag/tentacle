/**
 * D8 (docs/feat/subagent-harness-runners.md): every harness run works in a
 * git worktree that is a SNAPSHOT of the user's tree — HEAD + staged/unstaged
 * changes (`git diff --binary HEAD`) + untracked non-ignored files — committed
 * as a baseline on `harness/<id>`. At the end a run that changed nothing has
 * its worktree and branch removed; one that changed something keeps both and
 * reports the diffstat. Never merged by us. Git is an injected runner.
 */

import { copyFile, lstat, mkdir, readlink, symlink } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { repositoryFilters, runOwnGit } from "@tentacle/core";

/** The baseline and run commits' author: set as variables, so no `-c` precedes the subcommand. */
const IDENTITY = {
  GIT_AUTHOR_NAME: "tentacle",
  GIT_AUTHOR_EMAIL: "tentacle@localhost",
  GIT_COMMITTER_NAME: "tentacle",
  GIT_COMMITTER_EMAIL: "tentacle@localhost",
};

export interface GitResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Run `git <args>` in `cwd`; `input` goes to stdin. Never throws on a non-zero exit. */
export type GitRunner = (
  args: readonly string[],
  opts: { cwd: string; input?: string },
) => Promise<GitResult>;

/** tentacle's own git (`runOwnGit`): nothing the repository configures runs. */
export const DEFAULT_GIT: GitRunner = (args, opts) =>
  runOwnGit(
    args,
    opts.input === undefined
      ? { cwd: opts.cwd, env: IDENTITY }
      : { cwd: opts.cwd, input: opts.input, env: IDENTITY },
  );

export interface SnapshotWorktree {
  readonly id: string;
  /** Absolute path of the worktree (the run's cwd). */
  readonly path: string;
  readonly branch: string;
  /** The baseline commit the run's changes are measured against. */
  readonly baseline: string;
  readonly repoRoot: string;
}

export type WorktreeOutcome =
  | { readonly changed: false }
  | {
      readonly changed: true;
      /**
       * The run's changes are a commit on `branch` (over the baseline). `false`:
       * they are only in the worktree at `path` — the branch tip is the baseline.
       */
      readonly committed: boolean;
      readonly branch: string;
      readonly path: string;
      readonly diffstat: string;
    };

export class WorktreeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorktreeError";
  }
}

const ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export interface SnapshotDeps {
  readonly git?: GitRunner;
}

async function must(git: GitRunner, args: string[], cwd: string, input?: string): Promise<string> {
  const r = await git(args, input === undefined ? { cwd } : { cwd, input });
  if (r.code !== 0) {
    throw new WorktreeError(`git ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
  }
  return r.stdout;
}

/**
 * Refuse where the repository's own configuration defines a filter (git-crypt,
 * git-lfs set up with `--local`). tentacle does not run a program a repository
 * names, and without it the snapshot would hold and COMMIT in clear what the
 * filter encrypts. Whether a file uses it now does not matter: the external
 * agent may add one that does. What to do instead is the owner's to decide
 * (docs/fix/compiled-autoload.md, fix round 3).
 */
async function refuseRepositoryFilters(git: GitRunner, cwd: string, what: string): Promise<void> {
  const names = repositoryFilters(await must(git, ["config", "--list", "--show-scope", "-z"], cwd));
  if (names.length === 0) return;
  const shown = names.slice(0, 3).map((n) => JSON.stringify(n.slice(0, 40)));
  if (names.length > 3) shown.push("…");
  throw new WorktreeError(
    `${what}: this repository defines its own git filter (${shown.join(", ")}), a program that changes files when git stores them, for example to encrypt them. tentacle does not run a repository's programs, and without it those files would be committed unchanged, in clear. To go on: if you trust the filter, define it in your own git configuration (\`git config --global\`) instead of the repository's, or use a built-in sub-agent, which works in the folder itself`,
  );
}

/** Remove a worktree and its branch (best effort, never throws). */
export async function removeWorktree(
  wt: Pick<SnapshotWorktree, "path" | "branch" | "repoRoot">,
  deps: SnapshotDeps = {},
): Promise<void> {
  const git = deps.git ?? DEFAULT_GIT;
  await git(["worktree", "remove", "--force", wt.path], { cwd: wt.repoRoot }).catch(() => {});
  await git(["worktree", "prune"], { cwd: wt.repoRoot }).catch(() => {});
  await git(["branch", "-D", wt.branch], { cwd: wt.repoRoot }).catch(() => {});
}

/** Copy an untracked entry (file or symlink); refuses a path escaping the tree. */
async function copyUntracked(root: string, dest: string, rel: string): Promise<void> {
  if (isAbsolute(rel) || normalize(rel).startsWith("..")) {
    throw new WorktreeError(`untracked path escapes the tree: ${rel}`);
  }
  const from = join(root, rel);
  const to = join(dest, rel);
  const st = await lstat(from);
  await mkdir(dirname(to), { recursive: true });
  if (st.isSymbolicLink()) await symlink(await readlink(from), to);
  else if (st.isFile()) await copyFile(from, to);
}

/**
 * Create `<repo>/.tentacle/worktrees/harness-<id>` on branch `harness/<id>`
 * holding the snapshot. Refuses (nothing left behind) on a non-git cwd, a repo
 * without commits, or a snapshot that does not apply.
 */
export async function createSnapshotWorktree(
  opts: { cwd: string; id: string },
  deps: SnapshotDeps = {},
): Promise<SnapshotWorktree> {
  const git = deps.git ?? DEFAULT_GIT;
  if (!ID_SHAPE.test(opts.id)) throw new WorktreeError(`bad worktree id: ${opts.id}`);
  const top = await git(["rev-parse", "--show-toplevel"], { cwd: opts.cwd });
  if (top.code !== 0) {
    throw new WorktreeError(
      `not a git repository (${opts.cwd}): a harness run needs one for its worktree`,
    );
  }
  const repoRoot = top.stdout.trim();
  const head = await git(["rev-parse", "--verify", "HEAD"], { cwd: repoRoot });
  if (head.code !== 0) throw new WorktreeError("the repository has no commits yet");

  await refuseRepositoryFilters(git, repoRoot, "not started");

  const patch = await must(git, ["diff", "--binary", "HEAD"], repoRoot);
  const untracked = (
    await must(git, ["ls-files", "--others", "--exclude-standard", "-z"], repoRoot)
  )
    .split("\0")
    .filter((p) => p !== "");

  const path = resolve(repoRoot, ".tentacle", "worktrees", `harness-${opts.id}`);
  const branch = `harness/${opts.id}`;
  const handle = { path, branch, repoRoot };
  try {
    await must(git, ["worktree", "add", "--detach", path, "HEAD"], repoRoot);
    await must(git, ["checkout", "-b", branch], path);
    if (patch !== "") await must(git, ["apply", "--index", "--binary"], path, patch);
    for (const rel of untracked) await copyUntracked(repoRoot, path, rel);
    await must(git, ["add", "-A"], path);
    await must(
      git,
      ["commit", "--allow-empty", "--no-verify", "--no-gpg-sign", "-m", "harness baseline"],
      path,
    );
    const baseline = (await must(git, ["rev-parse", "HEAD"], path)).trim();
    return { id: opts.id, ...handle, baseline };
  } catch (e) {
    await removeWorktree(handle, deps);
    throw e instanceof WorktreeError
      ? e
      : new WorktreeError(`snapshot failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * End of a run: no change since the baseline → remove worktree + branch; a
 * change → commit it on the branch, keep both and return the diffstat (never
 * merged by us). A failed commit keeps the worktree and says so (`committed`).
 */
export async function finishWorktree(
  wt: SnapshotWorktree,
  deps: SnapshotDeps = {},
): Promise<WorktreeOutcome> {
  const git = deps.git ?? DEFAULT_GIT;
  try {
    // The run may have set a filter up meanwhile: then nothing is stored.
    await refuseRepositoryFilters(git, wt.path, "not committed");
    await must(git, ["add", "-A"], wt.path);
    const stat = (await must(git, ["diff", "--cached", "--stat", wt.baseline], wt.path)).trim();
    if (stat === "") {
      await removeWorktree(wt, deps);
      return { changed: false };
    }
    // Commit it, so the kept branch holds the work (the baseline is its parent).
    const commit = await git(
      ["commit", "--no-verify", "--no-gpg-sign", "-q", "-m", `harness run ${wt.id}`],
      { cwd: wt.path },
    ).catch(() => undefined);
    const committed = commit !== undefined && commit.code === 0;
    return { changed: true, committed, branch: wt.branch, path: wt.path, diffstat: stat };
  } catch (e) {
    // Cannot tell: keep everything rather than lose the run's work.
    return {
      changed: true,
      committed: false,
      branch: wt.branch,
      path: wt.path,
      diffstat: `(diffstat unavailable: ${e instanceof Error ? e.message : String(e)})`,
    };
  }
}
