/**
 * D8 (docs/feat/subagent-harness-runners.md): every harness run works in a
 * git worktree that is a SNAPSHOT of the user's tree — HEAD + staged/unstaged
 * changes (`git diff --binary HEAD`) + untracked non-ignored files — committed
 * as a baseline on `harness/<id>`. At the end a run that changed nothing has
 * its worktree and branch removed; one that changed something keeps both and
 * reports the diffstat. Never merged by us. Git is an injected runner.
 */

import { copyFile, lstat, mkdir, readlink, realpath, symlink } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { repositorySettingsRefused, runOwnGit } from "@tentacle/core";
import { gitEntryFolder, repositoryConfigRaw } from "@tentacle/core/git-files";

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
      /**
       * Set when the end was refused (fix round 6): one sentence for the person
       * saying why, and that everything the run did is kept, and where.
       */
      readonly kept?: string;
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
 * Refuse, BEFORE anything is written, a repository whose own configuration the
 * new worktree would read in a way tentacle cannot follow
 * (docs/fix/compiled-autoload.md, fix round 4): `repositorySettingsRefused` on
 * its configuration files read raw. A filter is refused even if no file uses it
 * now (the agent may add one); without it its files would be stored in clear.
 * What to do instead of refusing is the owner's to decide.
 */
async function refuseRepositorySettings(cwd: string, what: string): Promise<void> {
  const raw = await repositoryConfigRaw(cwd);
  if ("none" in raw) return; // not a repository: `rev-parse` says so in its words
  if ("refusal" in raw && raw.sentence) throw new WorktreeError(`${what}: ${raw.refusal}`);
  if ("refusal" in raw) {
    throw new WorktreeError(
      `${what}: ${raw.refusal}, so tentacle does not trust git's settings here for an external agent; open tentacle in the repository's own folder, or use a built-in sub-agent`,
    );
  }
  const found = repositorySettingsRefused(raw.listing);
  if (found.length === 0) return;
  const shown = found.slice(0, 3).map((f) => f.slice(0, 60));
  if (found.length > 3) shown.push("…");
  throw new WorktreeError(
    `${what}: this repository's own git settings hold ${shown.join(", ")}, which could run a program of the repository or leave files unencrypted, so tentacle does not use them for an external agent; if you trust them, move them to your global git configuration, or use a built-in sub-agent`,
  );
}

/**
 * The folder git works on must be the one that holds the `.git` tentacle finds
 * from where it was opened: a repository's `core.worktree` can point git at any
 * other folder, which the snapshot would then copy. A linked worktree and a
 * submodule (where git itself sets `core.worktree`) pass: their work tree is the
 * folder of their `.git` file.
 */
async function refuseOtherFolder(cwd: string, top: string): Promise<void> {
  const real = (p: string) => realpath(p).catch(() => resolve(p));
  const entry = await gitEntryFolder(await real(cwd));
  if (entry !== undefined && (await real(entry)) === (await real(top))) return;
  throw new WorktreeError(
    `not started: git's settings here point it at another folder (${top}), so tentacle would copy that folder instead of this one; open tentacle in that folder, or remove \`core.worktree\` from this repository's settings`,
  );
}

/** A record of the new worktree must not be there before git makes it. */
async function refusePrepared(git: GitRunner, root: string, id: string): Promise<void> {
  const common = (
    await must(git, ["rev-parse", "--path-format=absolute", "--git-common-dir"], root)
  ).trim();
  if (
    (await lstat(join(common, "worktrees", `harness-${id}`)).catch(() => undefined)) === undefined
  ) {
    return;
  }
  throw new WorktreeError(
    `not started: a worktree record named harness-${id} is already in this repository, and tentacle does not use one it did not make; run the agent again`,
  );
}

/** The folders below the repository root the new worktree is written into. */
function worktreeParts(id: string): string[] {
  return [".tentacle", "worktrees", `harness-${id}`];
}

/** The first of `parts` under `root` that is there and is not a real folder (`a/b`). */
async function notRealFolder(root: string, parts: readonly string[]): Promise<string | undefined> {
  let dir = root;
  for (const [i, part] of parts.entries()) {
    dir = join(dir, part);
    const st = await lstat(dir).catch(() => undefined);
    if (st === undefined) return undefined; // not there yet: git makes real folders
    if (!st.isDirectory()) return parts.slice(0, i + 1).join("/");
  }
  return undefined;
}

/**
 * The worktree is written at `<root>/.tentacle/worktrees/harness-<id>`, and git
 * follows a link anywhere on that path (fix round 5): a repository can ship
 * `.tentacle/worktrees` as a link, and the checkout, the run's commit included,
 * would land in any folder it names. Every part below the root must be a real
 * folder or not there yet. The root itself may be reached through a link.
 */
async function refuseLinkedPath(root: string, id: string, what: string): Promise<void> {
  const bad = await notRealFolder(root, worktreeParts(id));
  if (bad === undefined) return;
  // Say what is in the way and how to clear it (fix round 6): after a swap
  // tentacle could not stop, the next run is where the person learns of it.
  const target = await readlink(join(root, bad)).catch(() => undefined);
  throw new WorktreeError(
    target === undefined
      ? `${what}: ${bad} in this repository is a file, not a folder, so the external agent's worktree cannot be made there; move that file away, or use a built-in sub-agent`
      : `${what}: ${bad} in this repository is a link to ${target}, so the external agent's worktree would be written outside the repository; delete that link (what it points to is not touched) and run \`git worktree prune\`, or use a built-in sub-agent`,
  );
}

/**
 * Remove a worktree and its branch (best effort, never throws). Not when a part
 * of its path has become a link or is not where tentacle made it: git would
 * delete the folder at the other end, outside the repository; it is kept.
 */
export async function removeWorktree(
  wt: Pick<SnapshotWorktree, "path" | "branch" | "repoRoot">,
  deps: SnapshotDeps = {},
): Promise<void> {
  const git = deps.git ?? DEFAULT_GIT;
  const parts = relative(wt.repoRoot, wt.path).split(/[\\/]/);
  const ours =
    parts.length === 3 &&
    parts[0] === ".tentacle" &&
    parts[1] === "worktrees" &&
    /^harness-/.test(parts[2] ?? "");
  if (!ours || (await notRealFolder(wt.repoRoot, parts)) !== undefined) return;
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
  // Refusals first, before git opens the repository at all: any git command
  // inside it reads its settings, includes too.
  await refuseRepositorySettings(opts.cwd, "not started");
  const top = await git(["rev-parse", "--show-toplevel"], { cwd: opts.cwd });
  if (top.code !== 0) {
    throw new WorktreeError(
      `not a git repository (${opts.cwd}): a harness run needs one for its worktree`,
    );
  }
  const repoRoot = top.stdout.trim();
  // Read-only so far; nothing is written before these two either.
  await refuseOtherFolder(opts.cwd, repoRoot);
  await refusePrepared(git, repoRoot, opts.id);
  await refuseLinkedPath(repoRoot, opts.id, "not started");
  const head = await git(["rev-parse", "--verify", "HEAD"], { cwd: repoRoot });
  if (head.code !== 0) throw new WorktreeError("the repository has no commits yet");

  const patch = await must(git, ["diff", "--binary", "HEAD"], repoRoot);
  const untracked = (
    await must(git, ["ls-files", "--others", "--exclude-standard", "-z"], repoRoot)
  )
    .split("\0")
    .filter((p) => p !== "");

  const path = resolve(repoRoot, ".tentacle", "worktrees", `harness-${opts.id}`);
  const branch = `harness/${opts.id}`;
  const handle = { path, branch, repoRoot };
  // Again right before git writes there: the first check ran before the diff.
  await refuseLinkedPath(repoRoot, opts.id, "not started");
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
    // The run may have set a filter up, or swapped a folder of the path for a
    // link, meanwhile: then nothing is stored and nothing removed.
    await refuseLinkedPath(wt.repoRoot, wt.id, "not committed");
    await refuseRepositorySettings(wt.path, "not committed");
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
    // Cannot tell: keep everything rather than lose the run's work, and say so.
    const why = (e instanceof Error ? e.message : String(e)).replace(/^not committed: /, "");
    return {
      changed: true,
      committed: false,
      branch: wt.branch,
      path: wt.path,
      diffstat: "(diffstat unavailable)",
      kept: `Not committed (${why}); everything the run did is kept as it is in the worktree at ${wt.path}, on branch ${wt.branch}, never merged by tentacle.`,
    };
  }
}
