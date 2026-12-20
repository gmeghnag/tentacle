/**
 * D8 (docs/feat/subagent-harness-runners.md): every harness run works in a
 * git worktree that is a SNAPSHOT of the user's tree — HEAD + staged/unstaged
 * changes (`git diff --binary HEAD`) + untracked non-ignored files — committed
 * as a baseline on `harness/<id>`. At the end a run that changed nothing has
 * its worktree and branch removed; one that changed something keeps both and
 * reports the diffstat. Never merged by us. Git is an injected runner.
 */

import { randomUUID } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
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
  opts: { cwd: string; input?: string; env?: Readonly<Record<string, string>> },
) => Promise<GitResult>;

/** tentacle's own git (`runOwnGit`): nothing the repository configures runs. */
export const DEFAULT_GIT: GitRunner = (args, opts) => {
  const env = { ...IDENTITY, ...opts.env };
  return runOwnGit(
    args,
    opts.input === undefined ? { cwd: opts.cwd, env } : { cwd: opts.cwd, input: opts.input, env },
  );
};

export interface SnapshotWorktree {
  readonly id: string;
  /** Absolute path of the worktree (the run's cwd). */
  readonly path: string;
  readonly branch: string;
  /** The baseline commit the run's changes are measured against. */
  readonly baseline: string;
  readonly repoRoot: string;
  /**
   * The worktree's git directory (`<common>/worktrees/harness-<id>`) and the
   * repository's shared one, taken when tentacle made it: the end names them,
   * never trusting the worktree's `.git` file or its HEAD
   * (docs/fix/external-agent-finish.md).
   */
  readonly gitDir: string;
  readonly commonDir: string;
  /**
   * git's stash list (`refs/stash`, newest first) when tentacle made the
   * worktree: an entry not in it at the end was made during the run, and a run
   * whose only work is there is kept, never removed (round 2, finding 3).
   */
  readonly stash: readonly string[];
}

export type WorktreeOutcome =
  | { readonly changed: false }
  | {
      readonly changed: true;
      /**
       * The run's work is all in commits on `branch` (tentacle's own last
       * commit included). `false`: some of it is only in the worktree at `path`,
       * or tentacle could not tell.
       */
      readonly committed: boolean;
      /** Where the work is: `harness/<id>`, or the run's own branch. */
      readonly branch: string;
      readonly path: string;
      /** `git diff --stat` from the baseline to what is kept; empty when not computed. */
      readonly diffstat: string;
      /** What the person reads: what is there, what is kept, where (`finishSummary`). */
      readonly summary: string;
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

/** Is `path` the worktree folder tentacle makes, every part of it a real folder? */
async function ourFolder(wt: Pick<SnapshotWorktree, "path" | "repoRoot">): Promise<boolean> {
  const parts = relative(wt.repoRoot, wt.path).split(/[\\/]/);
  const ours =
    parts.length === 3 &&
    parts[0] === ".tentacle" &&
    parts[1] === "worktrees" &&
    /^harness-/.test(parts[2] ?? "");
  return ours && (await notRealFolder(wt.repoRoot, parts)) === undefined;
}

/**
 * Remove a worktree tentacle has just made, when making it failed (best effort,
 * never throws). Not when a part of its path has become a link or is not where
 * tentacle made it: git would delete the folder at the other end, outside the
 * repository; it is kept. The branch is deleted only when tentacle made it
 * (`branchMade`), never following a symbolic ref; no `worktree prune`, which
 * would drop the records of the person's other worktrees too (round 2).
 */
export async function removeWorktree(
  wt: Pick<SnapshotWorktree, "path" | "branch" | "repoRoot">,
  deps: SnapshotDeps = {},
  branchMade = false,
): Promise<void> {
  const git = deps.git ?? DEFAULT_GIT;
  if (!(await ourFolder(wt))) return;
  await git(["worktree", "remove", "--force", wt.path], { cwd: wt.repoRoot }).catch(() => {});
  if (!branchMade) return;
  await git(["update-ref", "--no-deref", "-d", `refs/heads/${wt.branch}`], {
    cwd: wt.repoRoot,
  }).catch(() => {});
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
  let branchMade = false;
  try {
    await must(git, ["worktree", "add", "--detach", path, "HEAD"], repoRoot);
    // A branch of that name already there is not tentacle's: `checkout -b`
    // refuses it, and the clean-up below then leaves it alone.
    await must(git, ["checkout", "-b", branch], path);
    branchMade = true;
    if (patch !== "") await must(git, ["apply", "--index", "--binary"], path, patch);
    for (const rel of untracked) await copyUntracked(repoRoot, path, rel);
    await must(git, ["add", "-A"], path);
    await must(
      git,
      ["commit", "--allow-empty", "--no-verify", "--no-gpg-sign", "-m", "harness baseline"],
      path,
    );
    const baseline = (await must(git, ["rev-parse", "HEAD"], path)).trim();
    const gitDir = (await must(git, ["rev-parse", "--absolute-git-dir"], path)).trim();
    const commonDir = (
      await must(git, ["rev-parse", "--path-format=absolute", "--git-common-dir"], path)
    ).trim();
    const stash = await stashList((args) => git(args, { cwd: path }));
    return { id: opts.id, ...handle, baseline, gitDir, commonDir, stash };
  } catch (e) {
    await removeWorktree(handle, deps, branchMade);
    throw e instanceof WorktreeError
      ? e
      : new WorktreeError(`snapshot failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** git's stash list, newest first; empty when there is no stash. Throws when unreadable. */
async function stashList(run: (args: string[]) => Promise<GitResult>): Promise<string[]> {
  if ((await run(["rev-parse", "--verify", "-q", "refs/stash"])).code !== 0) return [];
  const r = await run(["log", "-g", "--format=%H", "refs/stash"]);
  if (r.code !== 0)
    throw new WorktreeError(`the command git log: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.split("\n").filter((h) => /^[0-9a-f]{40,64}$/.test(h));
}

/** What the end found, for the one sentence the person reads (`finishSummary`). */
export type FinishEnding =
  | { readonly kind: "notOurs"; readonly found: string }
  | { readonly kind: "middle"; readonly op: string }
  | { readonly kind: "moved" }
  | { readonly kind: "unreadable"; readonly why: string }
  | {
      readonly kind: "work";
      /** Commits over the baseline, or `rewritten` when the branch lost the baseline. */
      readonly count: number | "rewritten";
      readonly byTentacle: boolean;
      readonly dirty: boolean;
      readonly detachedAt?: string;
    }
  | {
      readonly kind: "own";
      readonly branch: string;
      readonly count: number | "rewritten";
      readonly dirty: boolean;
    }
  | { readonly kind: "reflog"; readonly lost: string; readonly dirty: boolean }
  /**
   * Entries new in git's stash list (12 hex, newest first). The list is shared
   * by every checkout of the repository and an entry does not prove who made
   * it, so the sentence says only that they are new (round 3).
   */
  | { readonly kind: "stash"; readonly entries: readonly string[] }
  | { readonly kind: "gone" }
  | { readonly kind: "loose"; readonly head: string; readonly dirty: boolean };

/** Where things are, for the sentence: the worktree, the branch, its tip (12 hex). */
export interface FinishPlace {
  readonly path: string;
  readonly branch: string;
  /** Short tip of `branch`; `undefined` when the branch is gone. */
  readonly tip: string | undefined;
  readonly tipIsBaseline: boolean;
  /** Set when `branch` has become a symbolic ref: what it points to. */
  readonly pointsTo?: string;
}

const commits = (count: number | "rewritten"): string =>
  count === "rewritten"
    ? "the branch no longer holds the baseline commit (the run rewrote it, for instance with amend or rebase)"
    : `${count} commit${count === 1 ? "" : "s"} over the baseline`;

/** The one sentence a person reads at the end of a run. Pure. */
export function finishSummary(end: FinishEnding, at: FinishPlace): string {
  const where = `worktree at ${at.path}`;
  const branchIs =
    at.pointsTo !== undefined
      ? `branch \`${at.branch}\` is no longer a plain branch: it points to \`${at.pointsTo}\`, which tentacle did not touch`
      : at.tip === undefined
        ? `branch \`${at.branch}\` no longer exists`
        : `branch \`${at.branch}\` is at ${at.tip}`;
  const kept = `the run's files are kept as they are in the ${where}, and ${branchIs} (never merged by tentacle).`;
  const notCommitted = (what: string, nothing = "nothing") =>
    `Not committed: ${what}, so tentacle wrote and removed ${nothing}; ${kept}`;
  const left = (dirty: boolean) => (dirty ? ", and changes left uncommitted in the worktree" : "");
  switch (end.kind) {
    case "notOurs":
      return notCommitted(end.found);
    case "middle":
      return notCommitted(`a ${end.op} was left in the middle in the worktree`);
    case "moved":
      return notCommitted(
        `branch \`${at.branch}\` moved while tentacle was saving the run's changes`,
        "nothing else",
      );
    case "unreadable":
      return notCommitted(
        `a git command failed while tentacle looked at or saved the run's work (${end.why})`,
      );
    case "work": {
      const made = end.byTentacle
        ? ", the last made by tentacle from the changes left in the worktree"
        : `, made by the run${left(end.dirty)}`;
      const head =
        end.detachedAt === undefined
          ? ""
          : `; the worktree's HEAD is detached at ${end.detachedAt} and nothing was removed`;
      return `The run's work is on branch \`${at.branch}\`: ${commits(end.count)}${made}${head} (${where}; never merged by tentacle).`;
    }
    case "own":
      return `The run worked on its own branch \`${end.branch}\`: ${commits(end.count)}${left(end.dirty)}; tentacle committed and removed nothing (${where}, branch \`${at.branch}\` ${at.tipIsBaseline ? "still at the baseline" : `at ${at.tip ?? "(gone)"}`}; never merged by tentacle).`;
    case "reflog":
      return `The run made commits and then went back to the baseline: its last commit, ${end.lost}, is kept only in the worktree's history (in git's reflog)${left(end.dirty)}, so nothing was removed (${where}, branch \`${at.branch}\`; never merged by tentacle).`;
    case "stash": {
      const n = end.entries.length;
      const shown = [...end.entries.slice(0, 3), ...(n > 3 ? ["…"] : [])].join(", ");
      return `git's stash list has ${n} new entr${n === 1 ? "y" : "ies"} since the run began (${shown}); ${n === 1 ? "it" : "they"} may be the run's or made elsewhere in this repository, and the run left nothing else, so tentacle committed and removed nothing (${where}, branch \`${at.branch}\` ${at.tipIsBaseline ? "at the baseline" : `at ${at.tip ?? "(gone)"}`}; never merged by tentacle).`;
    }
    case "gone":
      return `The worktree folder at ${at.path} is gone, so tentacle committed and removed nothing; ${branchIs} (never merged by tentacle).`;
    case "loose":
      return `The run left its work in the worktree with HEAD detached at ${end.head}${end.dirty ? ", with changes not committed" : ""}; tentacle committed and removed nothing (${where}, branch \`${at.branch}\` at ${at.tip ?? "(gone)"}; never merged by tentacle).`;
  }
}

/** What git would be in the middle of in this git directory, if anything. */
async function inTheMiddle(gitDir: string): Promise<string | undefined> {
  const there = async (name: string) =>
    (await lstat(join(gitDir, name)).catch(() => undefined)) !== undefined;
  if ((await there("rebase-merge")) || (await there("rebase-apply"))) return "rebase";
  if (await there("MERGE_HEAD")) return "merge";
  if (await there("CHERRY_PICK_HEAD")) return "cherry-pick";
  if (await there("REVERT_HEAD")) return "revert";
  return undefined;
}

const real = (p: string) => realpath(p).catch(() => resolve(p));

/**
 * The record is `<common>/worktrees/harness-<id>`, and neither of its last two
 * folders is a link: the end writes its index, and removes it, there.
 */
async function recordIsReal(wt: SnapshotWorktree): Promise<boolean> {
  if (resolve(wt.gitDir) !== join(resolve(wt.commonDir), "worktrees", `harness-${wt.id}`)) {
    return false;
  }
  for (const dir of [join(wt.commonDir, "worktrees"), wt.gitDir]) {
    const st = await lstat(dir).catch(() => undefined);
    if (st === undefined || !st.isDirectory()) return false;
  }
  return true;
}

/**
 * Is this still the worktree tentacle made? Its `.git` names the record, the
 * record names the repository, and HEAD is a ref or a commit. Read as files.
 */
async function sameRecord(
  wt: SnapshotWorktree,
): Promise<{ head: { ref: string } | { detached: string } } | { found: string }> {
  if (!(await recordIsReal(wt))) {
    return { found: "the worktree's record in git's folder is no longer the folder tentacle made" };
  }
  const dotGit = await readFile(join(wt.path, ".git"), "utf8").catch(() => "");
  const named = /^gitdir: (.+)$/m.exec(dotGit)?.[1]?.trim();
  if (named === undefined || (await real(resolve(wt.path, named))) !== (await real(wt.gitDir))) {
    return { found: "the worktree's .git no longer points to the record tentacle made" };
  }
  const common = (await readFile(join(wt.gitDir, "commondir"), "utf8").catch(() => "")).trim();
  if (common === "" || (await real(resolve(wt.gitDir, common))) !== (await real(wt.commonDir))) {
    return { found: "the worktree's record no longer belongs to this repository" };
  }
  const head = (await readFile(join(wt.gitDir, "HEAD"), "utf8").catch(() => "")).trim();
  const ref = /^ref:\s*(refs\/\S+)$/.exec(head)?.[1];
  if (ref !== undefined) return { head: { ref } };
  if (/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(head)) return { head: { detached: head } };
  return { found: "the worktree's HEAD is not one tentacle can read" };
}

/**
 * The files git writes when tentacle moves or deletes the run's branch: the
 * loose ref (a lock file, then a rename: never through a link), and the
 * branch's and HEAD's history files, which git APPENDS to through a link. Each
 * folder on the way must be a real folder or not there, each file a plain file
 * or not there. The first that is not, as `<what> (<path>) is a link`.
 */
async function linkOnTheWay(wt: SnapshotWorktree): Promise<string | undefined> {
  const branchParts = wt.branch.split("/");
  const walks: [string, string, string[]][] = [
    ["the branch's file", wt.commonDir, ["refs", "heads", ...branchParts]],
    ["the branch's history file", wt.commonDir, ["logs", "refs", "heads", ...branchParts]],
    ["the worktree's HEAD history file", wt.gitDir, ["logs", "HEAD"]],
    // Rewritten (lock, then rename over it) when a packed ref is deleted.
    ["the packed refs file", wt.commonDir, ["packed-refs"]],
  ];
  for (const [what, base, parts] of walks) {
    let at = base;
    for (const [i, part] of parts.entries()) {
      at = join(at, part);
      const st = await lstat(at).catch(() => undefined);
      if (st === undefined) break;
      const last = i === parts.length - 1;
      if (st.isSymbolicLink() || (last ? !st.isFile() : !st.isDirectory())) {
        const shown = relative(base, at).replaceAll("\\", "/");
        return `${what} in git's folder (${shown}) is ${st.isSymbolicLink() ? "a link" : "not what git makes there"}`;
      }
    }
  }
  return undefined;
}

/**
 * End of a run (docs/fix/external-agent-finish.md). Every git command names the
 * worktree's record, the repository, the work tree and an index of tentacle's
 * own, so nothing the run left in `.git` or HEAD can send a write elsewhere; the
 * one write that matters, the run's branch, is `update-ref --no-deref` with the
 * old value expected, so it never follows a symbolic ref (round 2). tentacle
 * commits only when HEAD is still on `harness/<id>`, a plain branch, and removes
 * only when the branch, HEAD, the files and the stash list all say nothing was
 * done and no commit of the run is left in a reflog. Otherwise everything is
 * kept, and `summary` says what is where.
 */
export async function finishWorktree(
  wt: SnapshotWorktree,
  deps: SnapshotDeps = {},
): Promise<WorktreeOutcome> {
  const git = deps.git ?? DEFAULT_GIT;
  const ref = `refs/heads/${wt.branch}`;
  // Reading the branch for the sentence: from the shared git folder, never
  // following a symbolic ref to report its target's tip as the branch's.
  const look = (args: string[]) => git(args, { cwd: wt.repoRoot, env: { GIT_DIR: wt.commonDir } });
  const place = async (): Promise<FinishPlace> => {
    const at = { path: wt.path, branch: wt.branch };
    const sym = await look(["symbolic-ref", "-q", ref]);
    if (sym.code === 0) {
      return { ...at, tip: undefined, tipIsBaseline: false, pointsTo: sym.stdout.trim() };
    }
    const r = await look(["rev-parse", "--verify", "-q", `${ref}^{commit}`]);
    const t = r.code === 0 ? r.stdout.trim() : undefined;
    return { ...at, tip: t?.slice(0, 12), tipIsBaseline: t === wt.baseline };
  };
  const tell = async (
    end: FinishEnding,
    over: { branch?: string; diffstat?: string; committed?: boolean } = {},
  ): Promise<WorktreeOutcome> => ({
    ...keptAs(wt, over.branch ?? wt.branch, over.diffstat ?? ""),
    committed: over.committed ?? false,
    summary: finishSummary(end, await place()),
  });
  // The run deleted its folder: nothing to look at there, nothing is said to be kept there.
  if ((await lstat(wt.path).catch(() => undefined)) === undefined) {
    return await tell({ kind: "gone" }).catch(() => ({
      ...keptAs(wt, wt.branch, ""),
      summary: finishSummary(
        { kind: "gone" },
        { path: wt.path, branch: wt.branch, tip: undefined, tipIsBaseline: false },
      ),
    }));
  }
  try {
    // The run may have set a filter up, or swapped a folder of the path for a
    // link, meanwhile: then nothing is stored and nothing removed.
    await refuseLinkedPath(wt.repoRoot, wt.id, "not committed");
    await refuseRepositorySettings(wt.path, "not committed");
  } catch (e) {
    const why = (e instanceof Error ? e.message : String(e)).replace(/^not committed: /, "");
    const kept = `Not committed (${why}); everything the run did is kept as it is in the worktree at ${wt.path}, on branch ${wt.branch}, never merged by tentacle.`;
    return { ...keptAs(wt, wt.branch, ""), summary: kept, kept };
  }
  const scratch = await mkdtemp(join(tmpdir(), "tentacle-finish-"));
  const env = {
    GIT_DIR: wt.gitDir,
    GIT_COMMON_DIR: wt.commonDir,
    GIT_WORK_TREE: wt.path,
    GIT_INDEX_FILE: join(scratch, "index"),
  };
  const run = (args: string[]) => git(args, { cwd: wt.path, env });
  const read = async (args: string[]) => {
    const r = await run(args);
    if (r.code !== 0)
      throw new WorktreeError(`the command git ${args[0]}: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout.trim();
  };
  const rev = async (name: string) => {
    const r = await run(["rev-parse", "--verify", "-q", `${name}^{commit}`]);
    return r.code === 0 ? r.stdout.trim() : undefined;
  };
  /** What a symbolic ref points to; `undefined` for a plain one or none. */
  const symbolic = async (name: string) => {
    const r = await run(["symbolic-ref", "-q", name]);
    if (r.code === 1) return undefined;
    if (r.code !== 0) {
      throw new WorktreeError(`the command git symbolic-ref: ${(r.stderr || r.stdout).trim()}`);
    }
    return r.stdout.trim();
  };
  const holds = async (ancestor: string, of: string) =>
    (await run(["merge-base", "--is-ancestor", ancestor, of])).code === 0;
  const count = async (of: string): Promise<number | "rewritten"> =>
    (await holds(wt.baseline, of))
      ? Number.parseInt(await read(["rev-list", "--count", `${wt.baseline}..${of}`]), 10)
      : "rewritten";
  const stat = async (to: string) =>
    (await run(["diff", "--stat", wt.baseline, to])).stdout.trimEnd();
  /**
   * The worktree's own index follows its new HEAD, written by construction: a
   * fresh file of tentacle's in the record (`wx`: never through a link), then
   * renamed over `index`, which replaces a link there and never follows it.
   * Best effort: when it cannot be written, the commit stands.
   */
  const indexAt = async (commit: string) => {
    const fresh = join(scratch, "next-index");
    const made = await git(["read-tree", commit], {
      cwd: wt.path,
      env: { ...env, GIT_INDEX_FILE: fresh },
    });
    if (made.code !== 0 || !(await recordIsReal(wt))) return;
    const tmp = join(wt.gitDir, `index.tentacle-${randomUUID()}`);
    try {
      await writeFile(tmp, new Uint8Array(await readFile(fresh)), { flag: "wx" });
      await rename(tmp, join(wt.gitDir, "index"));
    } catch {
      await rm(tmp, { force: true }).catch(() => {});
    }
  };
  try {
    const record = await sameRecord(wt);
    if ("found" in record) return await tell({ kind: "notOurs", found: record.found });
    const pointsTo = await symbolic(ref);
    if (pointsTo !== undefined) {
      return await tell({
        kind: "notOurs",
        found: `branch \`${wt.branch}\` is no longer a plain branch (it points to \`${pointsTo}\`)`,
      });
    }
    const tip = await rev(ref);
    if (tip === undefined) {
      return await tell({ kind: "notOurs", found: `branch \`${wt.branch}\` is gone` });
    }
    const onRef = "ref" in record.head ? record.head.ref : undefined;
    const own =
      onRef !== undefined && onRef !== ref ? onRef.replace(/^refs\/heads\//, "") : undefined;
    if (onRef !== undefined && !onRef.startsWith("refs/heads/")) {
      return await tell({
        kind: "notOurs",
        found: `the worktree's HEAD points to \`${onRef}\`, which is not a branch`,
      });
    }
    const ownPointsTo =
      onRef !== undefined && own !== undefined ? await symbolic(onRef) : undefined;
    if (ownPointsTo !== undefined) {
      return await tell({
        kind: "notOurs",
        found: `the worktree's HEAD is on \`${own}\`, which is not a plain branch (it points to \`${ownPointsTo}\`)`,
      });
    }
    const headAt = "detached" in record.head ? record.head.detached : await rev(onRef ?? ref);
    if (headAt === undefined || (own !== undefined && !(await holds(wt.baseline, headAt)))) {
      return await tell({
        kind: "notOurs",
        found: `the worktree's HEAD was pointed at branch \`${own ?? onRef}\`, which does not hold the run's baseline`,
      });
    }
    const op = await inTheMiddle(wt.gitDir);
    if (op !== undefined) return await tell({ kind: "middle", op });

    // The files as they are, as a tree, in tentacle's own index (objects only).
    await read(["read-tree", headAt]);
    await read(["add", "-A"]);
    const files = await read(["write-tree"]);
    const dirty = files !== (await read(["rev-parse", `${headAt}^{tree}`]));
    const reflogs = [
      ...(await run(["log", "-g", "--format=%H", "HEAD"])).stdout.split("\n"),
      ...(await run(["log", "-g", "--format=%H", ref])).stdout.split("\n"),
    ].filter((h) => /^[0-9a-f]{40,64}$/.test(h));
    const lost =
      reflogs.length === 0
        ? ""
        : (
            await run(["rev-list", "-n1", ...new Set(reflogs), "--not", wt.baseline, tip, headAt])
          ).stdout.trim();
    // Entries of the stash list made during the run: the list before and after, not its text.
    const had = new Set(wt.stash);
    const stashed = (await stashList(run)).filter((h) => !had.has(h));

    if (onRef === ref) {
      if (dirty) {
        const link = await linkOnTheWay(wt);
        if (link !== undefined) return await tell({ kind: "notOurs", found: link });
        const made = await read(["commit-tree", files, "-p", tip, "-m", `harness run ${wt.id}`]);
        const moved = await run([
          "update-ref",
          "--no-deref",
          "-m",
          `harness run ${wt.id}`,
          ref,
          made,
          tip,
        ]);
        if (moved.code !== 0) return await tell({ kind: "moved" });
        await indexAt(made);
        return await tell(
          { kind: "work", count: await count(made), byTentacle: true, dirty: false },
          { diffstat: await stat(made), committed: true },
        );
      }
      if (tip !== wt.baseline) {
        return await tell(
          { kind: "work", count: await count(tip), byTentacle: false, dirty: false },
          { diffstat: await stat(tip), committed: true },
        );
      }
    }
    if (own !== undefined) {
      return await tell(
        { kind: "own", branch: own, count: await count(headAt), dirty },
        { branch: own, diffstat: await stat(files), committed: !dirty },
      );
    }
    const nothing = headAt === wt.baseline && tip === wt.baseline && !dirty && lost === "";
    if (nothing && stashed.length > 0) {
      return await tell({ kind: "stash", entries: stashed.map((h) => h.slice(0, 12)) });
    }
    if (nothing) {
      const link = await linkOnTheWay(wt);
      if (link !== undefined) return await tell({ kind: "notOurs", found: link });
      const gone = await run(["update-ref", "--no-deref", "-d", ref, wt.baseline]);
      if (gone.code !== 0) {
        return await tell({
          kind: "notOurs",
          found: `branch \`${wt.branch}\` changed while tentacle was removing the run's empty worktree`,
        });
      }
      // By construction, no git: the record and the folder tentacle made, each
      // checked to be a real folder (Node's rm deletes a link, never follows it).
      if (await recordIsReal(wt)) await rm(wt.gitDir, { recursive: true, force: true });
      if (await ourFolder(wt)) await rm(wt.path, { recursive: true, force: true });
      return { changed: false };
    }
    if (tip !== wt.baseline) {
      return await tell(
        {
          kind: "work",
          count: await count(tip),
          byTentacle: false,
          dirty,
          detachedAt: headAt.slice(0, 12),
        },
        { diffstat: await stat(dirty ? files : tip), committed: !dirty },
      );
    }
    if (lost !== "" && headAt === wt.baseline) {
      return await tell(
        { kind: "reflog", lost: lost.slice(0, 12), dirty },
        { diffstat: await stat(lost) },
      );
    }
    return await tell(
      { kind: "loose", head: headAt.slice(0, 12), dirty },
      { diffstat: await stat(files) },
    );
  } catch (e) {
    // Cannot tell: keep everything rather than lose the run's work, and say so.
    return await tell({
      kind: "unreadable",
      why: (e instanceof Error ? e.message : String(e)).slice(0, 200),
    }).catch(() => ({
      ...keptAs(wt, wt.branch, ""),
      summary: finishSummary(
        { kind: "unreadable", why: String(e).slice(0, 200) },
        { path: wt.path, branch: wt.branch, tip: undefined, tipIsBaseline: false },
      ),
    }));
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

/** The kept outcome's common fields. */
function keptAs(wt: SnapshotWorktree, branch: string, diffstat: string) {
  return { changed: true as const, committed: false, branch, path: wt.path, diffstat };
}
