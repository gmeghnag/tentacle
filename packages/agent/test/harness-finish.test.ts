/**
 * The end of an external agent's run (docs/fix/external-agent-finish.md): nothing
 * of the person's (branches, HEAD, index, files) changes because of tentacle, no
 * work of the agent is lost, and the report says what is really there. Each case
 * plays the agent with plain git (and plain file writes) inside the worktree.
 */
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_GIT,
  type GitRunner,
  type SnapshotWorktree,
  type WorktreeOutcome,
  createSnapshotWorktree,
  finishWorktree,
} from "../src/harness/worktree.ts";

setDefaultTimeout(60_000);

const ROOT = join(tmpdir(), "tentacle-harness-finish");
let repo = "";

/** Plain git, as the person or the agent runs it. */
function git(args: string[], cwd = repo): string {
  const r = Bun.spawnSync(
    ["git", "-c", "user.name=agent", "-c", "user.email=a@a", "-c", "core.autocrlf=false", ...args],
    { cwd, stdin: "ignore" },
  );
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}
const tryGit = (args: string[], cwd: string) =>
  Bun.spawnSync(["git", "-c", "user.name=agent", "-c", "user.email=a@a", ...args], {
    cwd,
    stdin: "ignore",
  }).exitCode;

const sha = async (path: string) =>
  createHash("sha256")
    .update(new Uint8Array(await readFile(path)))
    .digest("hex");

/** Everything of the person's that tentacle must leave as it was. */
async function persons() {
  return {
    branches: git(["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"])
      .split("\n")
      .filter((l) => !l.startsWith("refs/heads/harness/"))
      .join("\n"),
    head: await readFile(join(repo, ".git", "HEAD"), "utf8"),
    index: await sha(join(repo, ".git", "index")),
    status: git(["status", "--porcelain=v1", "--untracked-files=all"]),
    a: await readFile(join(repo, "a.txt"), "utf8"),
  };
}

beforeEach(async () => {
  await mkdir(ROOT, { recursive: true });
  repo = await mkdtemp(join(ROOT, "r-"));
  git(["init", "-q", "-b", "main"]);
  await writeFile(join(repo, ".gitignore"), ".tentacle/\n");
  await writeFile(join(repo, "a.txt"), "one\n");
  git(["add", "-A"]);
  git(["commit", "-qm", "init"]);
  // The person's own staged, uncommitted work: it is in the baseline, and in the index.
  await writeFile(join(repo, "p.txt"), "the person's\n");
  git(["add", "p.txt"]);
});
afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

const short = (rev: string, cwd = repo) => git(["rev-parse", rev], cwd).slice(0, 12);
const tip = (wt: SnapshotWorktree) => git(["rev-parse", wt.branch]);
const summary = (out: WorktreeOutcome) => (out.changed ? out.summary : "");
const kept = (wt: SnapshotWorktree) =>
  `the run's files are kept as they are in the worktree at ${wt.path}, and branch \`${wt.branch}\` is at ${short(wt.branch)} (never merged by tentacle).`;

async function start(id: string) {
  const before = await persons();
  const wt = await createSnapshotWorktree({ cwd: repo, id });
  return { before, wt };
}

describe("the end never writes where the agent pointed the worktree (finding 1)", () => {
  test("the agent rewrites the worktree's .git to the person's git directory", async () => {
    const { before, wt } = await start("g1");
    await writeFile(join(wt.path, "a.txt"), "the agent's\n");
    await writeFile(join(wt.path, ".git"), `gitdir: ${join(repo, ".git")}\n`);
    const out = await finishWorktree(wt);
    expect(await persons()).toEqual(before);
    expect(tip(wt)).toBe(wt.baseline);
    expect(await readFile(join(wt.path, "a.txt"), "utf8")).toBe("the agent's\n");
    expect(out).toMatchObject({ changed: true, committed: false });
    expect(summary(out)).toBe(
      `Not committed: the worktree's .git no longer points to the record tentacle made, so tentacle wrote and removed nothing; ${kept(wt)}`,
    );
  });

  test("the agent writes the worktree's HEAD to the person's main", async () => {
    const { before, wt } = await start("g2");
    await writeFile(join(wt.path, "a.txt"), "the agent's\n");
    await writeFile(join(wt.gitDir, "HEAD"), "ref: refs/heads/main\n");
    const out = await finishWorktree(wt);
    expect(await persons()).toEqual(before);
    expect(tip(wt)).toBe(wt.baseline);
    expect(summary(out)).toBe(
      `Not committed: the worktree's HEAD was pointed at branch \`main\`, which does not hold the run's baseline, so tentacle wrote and removed nothing; ${kept(wt)}`,
    );
  });

  test("the branch moves between tentacle's look and its write: nothing written, said", async () => {
    const { before, wt } = await start("g3");
    await writeFile(join(wt.path, "a.txt"), "the agent's\n");
    let moved = "";
    const racing: GitRunner = async (args, opts) => {
      if (args[0] === "update-ref" && moved === "") {
        git(["commit", "-q", "--allow-empty", "-m", "late"], wt.path);
        moved = git(["rev-parse", "HEAD"], wt.path);
      }
      return DEFAULT_GIT(args, opts);
    };
    const out = await finishWorktree(wt, { git: racing });
    expect(await persons()).toEqual(before);
    expect(tip(wt)).toBe(moved);
    expect(summary(out)).toBe(
      `Not committed: branch \`${wt.branch}\` moved while tentacle was saving the run's changes, so tentacle wrote and removed nothing else; ${kept(wt)}`,
    );
  });
});

describe("the construction alone: what changes after tentacle's look cannot send a write elsewhere", () => {
  test(".git and HEAD rewritten right before tentacle's add: the person's state untouched, the work on the branch", async () => {
    const { before, wt } = await start("l1");
    await writeFile(join(wt.path, "a.txt"), "the agent's\n");
    let swapped = false;
    const late: GitRunner = async (args, opts) => {
      if (args[0] === "add" && !swapped) {
        swapped = true;
        await writeFile(join(wt.path, ".git"), `gitdir: ${join(repo, ".git")}\n`);
        await writeFile(join(wt.gitDir, "HEAD"), "ref: refs/heads/main\n");
      }
      return DEFAULT_GIT(args, opts);
    };
    const out = await finishWorktree(wt, { git: late });
    expect(swapped).toBe(true);
    expect(await persons()).toEqual(before);
    expect(git(["show", `${wt.branch}:a.txt`])).toBe("the agent's");
    expect(out).toMatchObject({ changed: true, committed: true, branch: wt.branch });
  });
});

describe("no work is lost and the report says where it is (finding 2)", () => {
  test("the agent commits only: on the branch, as the run's own commit", async () => {
    const { before, wt } = await start("c1");
    await writeFile(join(wt.path, "a.txt"), "the agent's\n");
    git(["commit", "-qam", "agent"], wt.path);
    const agentCommit = git(["rev-parse", "HEAD"], wt.path);
    const out = await finishWorktree(wt);
    expect(await persons()).toEqual(before);
    expect(tip(wt)).toBe(agentCommit);
    expect(out).toMatchObject({ changed: true, committed: true, branch: wt.branch });
    expect(summary(out)).toBe(
      `The run's work is on branch \`${wt.branch}\`: 1 commit over the baseline, made by the run (worktree at ${wt.path}; never merged by tentacle).`,
    );
    expect(out.changed && out.diffstat).toContain("a.txt");
  });

  test("the agent commits and leaves more changes: tentacle adds one commit on top", async () => {
    const { before, wt } = await start("c2");
    await writeFile(join(wt.path, "a.txt"), "the agent's\n");
    git(["commit", "-qam", "agent"], wt.path);
    const agentCommit = git(["rev-parse", "HEAD"], wt.path);
    await writeFile(join(wt.path, "later.txt"), "left\n");
    const out = await finishWorktree(wt);
    expect(await persons()).toEqual(before);
    expect(git(["rev-parse", `${wt.branch}^`])).toBe(agentCommit);
    expect(git(["show", `${wt.branch}:later.txt`])).toBe("left");
    expect(summary(out)).toBe(
      `The run's work is on branch \`${wt.branch}\`: 2 commits over the baseline, the last made by tentacle from the changes left in the worktree (worktree at ${wt.path}; never merged by tentacle).`,
    );
    // The worktree is consistent afterwards: nothing to commit there.
    expect(git(["status", "--porcelain"], wt.path)).toBe("");
  });

  test("the agent commits, then detaches at the baseline: the branch keeps the work", async () => {
    const { wt } = await start("c3");
    await writeFile(join(wt.path, "a.txt"), "the agent's\n");
    git(["commit", "-qam", "agent"], wt.path);
    git(["checkout", "-q", "--detach", wt.baseline], wt.path);
    const out = await finishWorktree(wt);
    expect(existsSync(wt.path)).toBe(true);
    expect(git(["show", `${wt.branch}:a.txt`])).toBe("the agent's");
    expect(summary(out)).toBe(
      `The run's work is on branch \`${wt.branch}\`: 1 commit over the baseline, made by the run; the worktree's HEAD is detached at ${short(wt.baseline)} and nothing was removed (worktree at ${wt.path}; never merged by tentacle).`,
    );
  });

  test("the agent commits, then reset --hard to the baseline: kept, the commit named", async () => {
    const { before, wt } = await start("c4");
    await writeFile(join(wt.path, "a.txt"), "the agent's\n");
    git(["commit", "-qam", "agent"], wt.path);
    const lost = git(["rev-parse", "HEAD"], wt.path);
    git(["reset", "-q", "--hard", wt.baseline], wt.path);
    const out = await finishWorktree(wt);
    expect(await persons()).toEqual(before);
    expect(existsSync(wt.path)).toBe(true);
    expect(tip(wt)).toBe(wt.baseline);
    expect(git(["cat-file", "-t", lost])).toBe("commit");
    expect(summary(out)).toBe(
      `The run made commits and then went back to the baseline: its last commit, ${lost.slice(0, 12)}, is kept only in the worktree's history (in git's reflog), so nothing was removed (worktree at ${wt.path}, branch \`${wt.branch}\`; never merged by tentacle).`,
    );
  });

  test("the agent works on its own branch: kept, that branch named, nothing written", async () => {
    const { before, wt } = await start("c5");
    git(["checkout", "-q", "-b", "agent-work"], wt.path);
    await writeFile(join(wt.path, "a.txt"), "the agent's\n");
    git(["commit", "-qam", "agent"], wt.path);
    const own = git(["rev-parse", "agent-work"]);
    await writeFile(join(wt.path, "later.txt"), "left\n");
    const out = await finishWorktree(wt);
    expect({ ...(await persons()), branches: "" }).toEqual({ ...before, branches: "" });
    expect(git(["rev-parse", "agent-work"])).toBe(own);
    expect(tip(wt)).toBe(wt.baseline);
    expect(out).toMatchObject({ changed: true, branch: "agent-work" });
    expect(summary(out)).toBe(
      `The run worked on its own branch \`agent-work\`: 1 commit over the baseline, and changes left uncommitted in the worktree; tentacle committed and removed nothing (worktree at ${wt.path}, branch \`${wt.branch}\` still at the baseline; never merged by tentacle).`,
    );
  });

  test("a merge left in the middle: nothing written, said", async () => {
    const { before, wt } = await start("m1");
    git(["checkout", "-q", "-b", "side"], wt.path);
    await writeFile(join(wt.path, "a.txt"), "side\n");
    git(["commit", "-qam", "side"], wt.path);
    git(["checkout", "-q", wt.branch], wt.path);
    await writeFile(join(wt.path, "a.txt"), "ours\n");
    git(["commit", "-qam", "ours"], wt.path);
    expect(tryGit(["merge", "-q", "side"], wt.path)).not.toBe(0);
    const tipBefore = tip(wt);
    const out = await finishWorktree(wt);
    expect({ ...(await persons()), branches: "" }).toEqual({ ...before, branches: "" });
    expect(tip(wt)).toBe(tipBefore);
    expect(summary(out)).toBe(
      `Not committed: a merge was left in the middle in the worktree, so tentacle wrote and removed nothing; ${kept(wt)}`,
    );
  });

  test("a rebase left in the middle: nothing written, said", async () => {
    const { wt } = await start("m2");
    git(["checkout", "-q", "-b", "side"], wt.path);
    await writeFile(join(wt.path, "a.txt"), "side\n");
    git(["commit", "-qam", "side"], wt.path);
    git(["checkout", "-q", wt.branch], wt.path);
    await writeFile(join(wt.path, "a.txt"), "ours\n");
    git(["commit", "-qam", "ours"], wt.path);
    const tipBefore = tip(wt);
    expect(tryGit(["rebase", "-q", "side"], wt.path)).not.toBe(0);
    const out = await finishWorktree(wt);
    expect(tip(wt)).toBe(tipBefore);
    expect(summary(out)).toBe(
      `Not committed: a rebase was left in the middle in the worktree, so tentacle wrote and removed nothing; ${kept(wt)}`,
    );
  });

  test("the agent amends the baseline commit: the branch kept, said truly", async () => {
    const { before, wt } = await start("a1");
    await writeFile(join(wt.path, "a.txt"), "the agent's\n");
    git(["commit", "-q", "-a", "--amend", "-m", "amended"], wt.path);
    const amended = git(["rev-parse", "HEAD"], wt.path);
    const out = await finishWorktree(wt);
    expect(await persons()).toEqual(before);
    expect(tip(wt)).toBe(amended);
    expect(summary(out)).toBe(
      `The run's work is on branch \`${wt.branch}\`: the branch no longer holds the baseline commit (the run rewrote it, for instance with amend or rebase), made by the run (worktree at ${wt.path}; never merged by tentacle).`,
    );
  });

  test("nothing done: worktree, record and branch gone", async () => {
    const { before, wt } = await start("n1");
    const out = await finishWorktree(wt);
    expect(out).toEqual({ changed: false });
    expect(existsSync(wt.path)).toBe(false);
    expect(git(["branch", "--list", "harness/*"])).toBe("");
    expect(await persons()).toEqual(before);
  });
});
