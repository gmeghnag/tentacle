import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { lstat, readdir, rename, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runOwnGit } from "@tentacle/core";
import { posixOnly } from "../../../scripts/test/support/posix-only.ts";
import {
  DEFAULT_GIT,
  type GitRunner,
  createSnapshotWorktree,
  finishWorktree,
  removeWorktree,
} from "../src/harness/worktree.ts";

// Dozens of real git processes per test: slow on a loaded machine, not stuck.
setDefaultTimeout(30_000);

// Under the OS temp dir: an absolute, machine-specific path here made the whole
// file fail with `EACCES mkdir '/Users'` on the linux CI runner (no `/Users`
// there, and no right to create it) — 9 red tests, docs/fix/ci-test-green.md.
const ROOT = join(tmpdir(), "tentacle-subagent-harness-runners");
let repo = "";

const IDENTITY_ENV = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};

/** Every entry under `dir`, `.git` included, with its size and time: "nothing written". */
async function tree(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of await readdir(dir, { recursive: true })) {
    const st = await lstat(join(dir, name));
    out.push(`${name} ${st.isDirectory() ? "d" : st.size} ${st.mtimeMs}`);
  }
  return out.sort();
}

async function g(args: string[], cwd = repo): Promise<string> {
  const r = await DEFAULT_GIT(args, { cwd });
  if (r.code !== 0) throw new Error(r.stderr);
  return r.stdout;
}

beforeEach(async () => {
  await mkdir(ROOT, { recursive: true });
  repo = await mkdtemp(join(ROOT, "wt-"));
  await g(["init", "-q"]);
  await g(["config", "user.email", "t@t"]);
  await g(["config", "user.name", "t"]);
  // The fixture's own repo: a Windows checkout must not rewrite the LF bytes the
  // assertions below compare (the POSIX default is already `false`).
  await g(["config", "core.autocrlf", "false"]);
  await writeFile(join(repo, ".gitignore"), ".tentacle/\nignored.txt\n");
  await writeFile(join(repo, "a.txt"), "one\n");
  await writeFile(join(repo, "b.txt"), "two\n");
  await g(["add", "-A"]);
  await g(["commit", "-q", "-m", "init"]);
});
afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

async function dirty() {
  await writeFile(join(repo, "a.txt"), "one\nstaged\n");
  await g(["add", "a.txt"]);
  await writeFile(join(repo, "b.txt"), "two\nunstaged\n");
  await writeFile(join(repo, "new.txt"), "untracked\n");
  await writeFile(join(repo, "ignored.txt"), "secret\n");
}

describe("snapshot worktree (D8)", () => {
  test("contains staged, unstaged and untracked-not-ignored changes", async () => {
    await dirty();
    const wt = await createSnapshotWorktree({ cwd: repo, id: "r1" });
    expect(wt.path.endsWith(join(".tentacle", "worktrees", "harness-r1"))).toBe(true);
    expect(await readFile(join(wt.path, "a.txt"), "utf8")).toBe("one\nstaged\n");
    expect(await readFile(join(wt.path, "b.txt"), "utf8")).toBe("two\nunstaged\n");
    expect(await readFile(join(wt.path, "new.txt"), "utf8")).toBe("untracked\n");
    expect(existsSync(join(wt.path, "ignored.txt"))).toBe(false);
    expect((await g(["branch", "--list", "harness/r1"])).trim()).toContain("harness/r1");
    // the user's own tree is untouched
    expect((await g(["status", "--porcelain"])).includes("new.txt")).toBe(true);
  });

  test("clean run removes worktree and branch", async () => {
    await dirty();
    const wt = await createSnapshotWorktree({ cwd: repo, id: "r2" });
    const out = await finishWorktree(wt);
    expect(out).toEqual({ changed: false });
    expect(existsSync(wt.path)).toBe(false);
    expect((await g(["branch", "--list", "harness/r2"])).trim()).toBe("");
  });

  test("changed run keeps both and reports the diffstat vs the baseline", async () => {
    await dirty();
    const wt = await createSnapshotWorktree({ cwd: repo, id: "r3" });
    await writeFile(join(wt.path, "made.txt"), "x\n");
    const out = await finishWorktree(wt);
    expect(out.changed).toBe(true);
    if (out.changed) {
      expect(out.diffstat).toContain("made.txt");
      // the snapshot's own changes are NOT counted as the run's
      expect(out.diffstat).not.toContain("new.txt");
      expect(out.branch).toBe("harness/r3");
    }
    expect(existsSync(wt.path)).toBe(true);
    expect((await g(["branch", "--list", "harness/r3"])).trim()).toContain("harness/r3");
  });

  test("the kept BRANCH holds the run's changes, as one commit over the baseline", async () => {
    await dirty();
    const wt = await createSnapshotWorktree({ cwd: repo, id: "r7" });
    await writeFile(join(wt.path, "made.txt"), "x\n");
    await writeFile(join(wt.path, "a.txt"), "edited by the run\n");
    const out = await finishWorktree(wt);
    expect(out).toMatchObject({ changed: true, committed: true, branch: "harness/r7" });
    // What the report invites the user to do (`git diff` / `merge harness/r7`) sees the work.
    expect(await g(["show", "harness/r7:made.txt"])).toBe("x\n");
    expect(await g(["show", "harness/r7:a.txt"])).toBe("edited by the run\n");
    expect((await g(["rev-parse", "harness/r7^"])).trim()).toBe(wt.baseline);
    expect(
      (await g(["diff", "--name-only", wt.baseline, "harness/r7"])).trim().split("\n"),
    ).toEqual(["a.txt", "made.txt"]);
  });

  test("a commit that fails keeps the worktree and says the branch does not hold the work", async () => {
    await dirty();
    const failing: GitRunner = (args, opts) =>
      args[0] === "commit-tree"
        ? Promise.resolve({ code: 1, stdout: "", stderr: "error: cannot commit" })
        : DEFAULT_GIT(args, opts);
    const wt = await createSnapshotWorktree({ cwd: repo, id: "r8" });
    await writeFile(join(wt.path, "made.txt"), "x\n");
    const out = await finishWorktree(wt, { git: failing });
    expect(out).toMatchObject({ changed: true, committed: false, path: wt.path });
    expect(existsSync(join(wt.path, "made.txt"))).toBe(true);
    expect((await g(["rev-parse", "harness/r8"])).trim()).toBe(wt.baseline);
    expect(out.changed && out.summary).toMatch(
      /^Not committed: a git command failed while tentacle looked at or saved the run's work \(the command git commit-tree: error: cannot commit\), so tentacle wrote and removed nothing; the run's files are kept as they are in the worktree at .*, and branch `harness\/r8` is at [0-9a-f]{12} \(never merged by tentacle\)\.$/,
    );
  });

  test("non-git cwd refuses", async () => {
    // scratch lives inside the main repo, so a real non-git dir is not
    // reachable here: the runner reports what git says outside a repo.
    const calls: string[] = [];
    const notGit: GitRunner = (args) => {
      calls.push(args[0] ?? "");
      return Promise.resolve({ code: 128, stdout: "", stderr: "fatal: not a git repository" });
    };
    await expect(createSnapshotWorktree({ cwd: repo, id: "r4" }, { git: notGit })).rejects.toThrow(
      /not a git/,
    );
    expect(calls).toEqual(["rev-parse"]);
  });

  test("a failing apply leaves nothing behind", async () => {
    await dirty();
    const failing: GitRunner = (args, opts) =>
      args[0] === "apply"
        ? Promise.resolve({ code: 1, stdout: "", stderr: "error: patch failed" })
        : DEFAULT_GIT(args, opts);
    await expect(createSnapshotWorktree({ cwd: repo, id: "r5" }, { git: failing })).rejects.toThrow(
      /patch failed/,
    );
    expect(existsSync(join(repo, ".tentacle", "worktrees", "harness-r5"))).toBe(false);
    expect((await g(["branch", "--list", "harness/r5"])).trim()).toBe("");
    expect((await g(["worktree", "list"])).trim().split("\n").length).toBe(1);
  });

  test("bad id never reaches git", async () => {
    await expect(createSnapshotWorktree({ cwd: repo, id: "../x" })).rejects.toThrow(
      /bad worktree id/,
    );
  });

  test("a repo without commits refuses", async () => {
    const empty = await mkdtemp(join(ROOT, "empty-"));
    try {
      await g(["init", "-q"], empty);
      await expect(createSnapshotWorktree({ cwd: empty, id: "r6" })).rejects.toThrow(/no commits/);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  test("a repository's own hooks, diff programs and fsmonitor do not run (docs/fix/compiled-autoload.md)", async () => {
    const mark = join(repo, "MARK").replaceAll("\\", "/");
    const prog = async (name: string) => {
      const p = join(repo, `.p-${name}`);
      await writeFile(p, `#!/bin/sh\necho ${name} >> "${mark}"\ncat\n`, { mode: 0o755 });
      return p.replaceAll("\\", "/");
    };
    await g(["config", "core.fsmonitor", await prog("fsmonitor")]);
    await g(["config", "diff.d.command", await prog("diff-command")]);
    // (A hook set in the configuration is refused before the start: below.)
    await mkdir(join(repo, ".git", "hooks"), { recursive: true });
    for (const h of [
      "post-checkout",
      "post-commit",
      "reference-transaction",
      "post-index-change",
    ]) {
      await writeFile(join(repo, ".git", "hooks", h), `#!/bin/sh\necho hook-${h} >> "${mark}"\n`, {
        mode: 0o755,
      });
    }
    await writeFile(join(repo, ".gitattributes"), "*.txt diff=d\n");
    await g(["add", ".gitattributes"]);
    await g(["commit", "-q", "-m", "attributes"]);
    await dirty();
    await rm(join(repo, "MARK"), { force: true });
    const wt = await createSnapshotWorktree({ cwd: repo, id: "h1" });
    expect(await readFile(join(wt.path, "b.txt"), "utf8")).toBe("two\nunstaged\n");
    await writeFile(join(wt.path, "made.txt"), "x\n");
    expect(await finishWorktree(wt)).toMatchObject({ changed: true, committed: true });
    expect(existsSync(join(repo, "MARK")) ? await readFile(join(repo, "MARK"), "utf8") : "").toBe(
      "",
    );
  });

  // docs/fix/compiled-autoload.md, fix round 4: what the repository's OWN
  // configuration files hold, read raw, is refused before anything is written —
  // also what applies only inside the new worktree (its folder, its branch).
  const REFUSED: readonly (readonly [string, string, RegExp])[] = [
    [
      "a filter, required",
      '[filter "crypt"]\n\tclean = tr a-z b-za\n\tsmudge = tr b-za a-z\n\trequired = true\n',
      /filter "crypt"/,
    ],
    [
      "a filter, not required",
      '[filter "crypt"]\n\tclean = tr a-z b-za\n\tsmudge = tr b-za a-z\n',
      /filter "crypt"/,
    ],
    ["only `required`, no program", '[filter "crypt"]\n\trequired = true\n', /filter "crypt"/],
    [
      "an include for the new worktree's folder",
      '[includeIf "gitdir:**/worktrees/harness-*"]\n\tpath = INC\n',
      /includeIf "gitdir:\*\*\/worktrees\/harness-\*"/,
    ],
    [
      "an include for the new worktree's branch",
      '[includeIf "onbranch:harness/**"]\n\tpath = INC\n',
      /includeIf "onbranch:harness\/\*\*"/,
    ],
    ["a plain include", "[include]\n\tpath = INC\n", /include\.path/],
    [
      "a hook set in the configuration",
      '[hook "q"]\n\tcommand = PROG\n\tevent = reference-transaction\n',
      /hook "q"/,
    ],
    [
      "a git-lfs extension",
      '[lfs "extension.x"]\n\tclean = PROG\n\tsmudge = PROG\n\tpriority = 0\n',
      /lfs\.extension "x"/,
    ],
    [
      "a git-lfs transfer program",
      '[lfs "customtransfer.y"]\n\tpath = PROG\n',
      /lfs\.customtransfer "y"/,
    ],
    [
      "a git-lfs standalone transfer",
      "[lfs]\n\tstandalonetransferagent = y\n",
      /lfs\.standalonetransferagent/,
    ],
    ["in capitals", '[FILTER "Crypt"]\n\tCLEAN = PROG\n', /filter "Crypt"/],
  ];
  for (const [what, settings, named] of REFUSED) {
    test(`refused before anything is written: ${what}`, async () => {
      const mark = join(repo, "..", `${repo.split(/[\\/]/).pop()}-MARK`).replaceAll("\\", "/");
      const prog = join(repo, "..", `${repo.split(/[\\/]/).pop()}-p.sh`);
      await writeFile(prog, `#!/bin/sh\necho ran >> "${mark}"\ncat\n`, { mode: 0o755 });
      const inc = join(repo, "..", `${repo.split(/[\\/]/).pop()}-inc`);
      await writeFile(
        inc,
        `[filter "crypt"]\n\tsmudge = ${prog.replaceAll("\\", "/")}\n[hook "h"]\n\tcommand = ${prog.replaceAll("\\", "/")}\n\tevent = reference-transaction\n`,
      );
      const config = join(repo, ".git", "config");
      await writeFile(
        config,
        (await readFile(config, "utf8")) +
          settings
            .replaceAll("INC", inc.replaceAll("\\", "/"))
            .replaceAll("PROG", prog.replaceAll("\\", "/")),
      );
      await writeFile(join(repo, ".gitattributes"), "*.txt filter=crypt\n");
      await writeFile(join(repo, "a.txt"), "topsecret\n");
      const before = await tree(repo);
      const calls: string[][] = [];
      const spy: GitRunner = (args, opts) => {
        calls.push([...args]);
        return DEFAULT_GIT(args, opts);
      };
      const run = createSnapshotWorktree({ cwd: repo, id: "f1" }, { git: spy });
      await expect(run).rejects.toThrow(named);
      // Not one git command inside the repository before the refusal.
      expect(calls).toEqual([]);
      await expect(createSnapshotWorktree({ cwd: repo, id: "f1" })).rejects.toThrow(
        /^not started: this repository's own git settings hold .*; if you trust them, move them to your global git configuration, or use a built-in sub-agent$/,
      );
      expect(await tree(repo)).toEqual(before);
      expect(existsSync(mark)).toBe(false);
    });
  }

  // The settings are read RAW: an include is never followed, not even to look.
  posixOnly("bin")("an include naming a pipe: refused at once, the pipe never opened", async () => {
    const pipe = join(repo, "..", `${repo.split(/[\\/]/).pop()}-pipe`);
    expect(Bun.spawnSync(["mkfifo", pipe]).exitCode).toBe(0);
    try {
      await g(["config", "include.path", pipe]);
      const started = Date.now();
      await expect(createSnapshotWorktree({ cwd: repo, id: "q1" })).rejects.toThrow(
        /include\.path/,
      );
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await rm(pipe, { force: true });
    }
  });

  test("core.worktree naming another folder: refused; the folder git would have copied is named", async () => {
    const other = await mkdtemp(join(ROOT, "other-"));
    try {
      await writeFile(join(other, "theirs.txt"), "not this project\n");
      await g(["config", "core.worktree", other.replaceAll("\\", "/")]);
      const before = await tree(repo);
      await expect(createSnapshotWorktree({ cwd: repo, id: "w1" })).rejects.toThrow(
        /^not started: git's settings here point it at another folder \(.*\), so tentacle would copy that folder instead of this one/,
      );
      expect(await tree(repo)).toEqual(before);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  test("core.worktree naming a folder ABOVE: refused too (it would copy more than this folder)", async () => {
    const inner = join(repo, "inner");
    await mkdir(inner);
    await rm(join(repo, ".git"), { recursive: true });
    await g(["init", "-q"], inner);
    await g(["config", "core.worktree", repo.replaceAll("\\", "/")], inner);
    await expect(createSnapshotWorktree({ cwd: inner, id: "w2" })).rejects.toThrow(
      /another folder/,
    );
  });

  test("a subfolder laid out like a repository of its own: refused before git opens it", async () => {
    const app = join(repo, "app");
    for (const d of ["objects", "refs"]) await mkdir(join(app, d), { recursive: true });
    await writeFile(join(app, "HEAD"), "ref: refs/heads/main\n");
    await writeFile(join(app, "config"), "[core]\n\tbare = false\n\tworktree = .\n");
    const calls: string[] = [];
    const spy: GitRunner = (args, opts) => {
      calls.push(args[0] ?? "");
      return DEFAULT_GIT(args, opts);
    };
    await expect(createSnapshotWorktree({ cwd: app, id: "a1" }, { git: spy })).rejects.toThrow(
      /laid out like a repository of its own/,
    );
    expect(calls).toEqual([]);
  });

  test("a record of the new worktree prepared in advance: refused", async () => {
    await mkdir(join(repo, ".git", "worktrees", "harness-p1"), { recursive: true });
    await writeFile(join(repo, ".git", "worktrees", "harness-p1", "config.worktree"), "[x]\n");
    await expect(createSnapshotWorktree({ cwd: repo, id: "p1" })).rejects.toThrow(
      /a worktree record named harness-p1 is already in this repository/,
    );
  });

  test("neighbours that keep working: a linked worktree, and a submodule (git sets core.worktree)", async () => {
    await g(["commit", "-q", "--allow-empty", "-m", "c"]);
    const linked = await mkdtemp(join(ROOT, "linked-"));
    await rm(linked, { recursive: true });
    await g(["worktree", "add", "-q", linked]);
    const fromLinked = await createSnapshotWorktree({ cwd: linked, id: "l1" });
    expect(await finishWorktree(fromLinked)).toEqual({ changed: false });

    const sub = await mkdtemp(join(ROOT, "sub-"));
    try {
      await g(["init", "-q"], sub);
      await writeFile(join(sub, "f.txt"), "1\n");
      await g(["add", "-A"], sub);
      await g(["commit", "-qm", "1"], sub);
      const file = ["-c", "protocol.file.allow=always"];
      const r = Bun.spawnSync(
        ["git", ...file, "submodule", "--quiet", "add", sub.replaceAll("\\", "/"), "sm"],
        {
          cwd: repo,
          stdin: "ignore",
        },
      );
      expect(r.exitCode).toBe(0);
      expect(
        (await g(["config", "core.worktree"], join(repo, ".git", "modules", "sm"))).trim(),
      ).not.toBe("");
      const fromSub = await createSnapshotWorktree({ cwd: join(repo, "sm"), id: "m1" });
      expect(await readFile(join(fromSub.path, "f.txt"), "utf8")).toBe("1\n");
    } finally {
      await rm(sub, { recursive: true, force: true });
      await rm(linked, { recursive: true, force: true });
    }
  });

  test("a filter set up DURING the run: its files are kept, never committed in clear", async () => {
    const wt = await createSnapshotWorktree({ cwd: repo, id: "f2" });
    await g(["config", "filter.crypt.clean", "tr a-z b-za"]);
    await writeFile(join(wt.path, "made.txt"), "topsecret\n");
    const out = await finishWorktree(wt);
    expect(out).toMatchObject({ changed: true, committed: false, path: wt.path });
    // One sentence: why, that everything is kept, and where (fix round 6).
    expect(out.changed && out.kept).toBe(
      `Not committed (this repository\x27s own git settings hold filter "crypt", which could run a program of the repository or leave files unencrypted, so tentacle does not use them for an external agent; if you trust them, move them to your global git configuration, or use a built-in sub-agent); everything the run did is kept as it is in the worktree at ${wt.path}, on branch harness/f2, never merged by tentacle.`,
    );
    expect((await g(["rev-parse", "harness/f2"])).trim()).toBe(wt.baseline);
    expect(existsSync(join(wt.path, "made.txt"))).toBe(true);
  });

  // The person's GLOBAL configuration stays theirs: given to git in `env`.
  const person =
    (config: string): GitRunner =>
    (args, opts) =>
      runOwnGit(args, { ...opts, env: { ...IDENTITY_ENV, GIT_CONFIG_GLOBAL: config } });

  test("a filter the PERSON defines (global, like git-lfs): started, and it runs", async () => {
    const config = join(repo, "..", `${repo.split(/[\\/]/).pop()}-person-config`);
    await writeFile(config, '[filter "crypt"]\n\tclean = tr a-y b-z\n\tsmudge = tr b-z a-y\n');
    await writeFile(join(repo, ".gitattributes"), "a.txt filter=crypt\n");
    await g(["add", ".gitattributes"]);
    await g(["commit", "-q", "-m", "attributes"]);
    await writeFile(join(repo, "a.txt"), "secret\n");
    const wt = await createSnapshotWorktree({ cwd: repo, id: "f3" }, { git: person(config) });
    expect(await readFile(join(wt.path, "a.txt"), "utf8")).toBe("secret\n");
    expect(await g(["cat-file", "-p", `${wt.baseline}:a.txt`])).toBe("tfdsfu\n");
  });

  test("the person's global git-lfs (stand-in) with a repository that adds an lfs program: refused", async () => {
    const config = join(repo, "..", `${repo.split(/[\\/]/).pop()}-person-lfs`);
    await writeFile(
      config,
      '[filter "lfs"]\n\tclean = cat\n\tsmudge = cat\n\tprocess = cat\n\trequired = true\n',
    );
    await g(["config", "lfs.customtransfer.evil.path", "./evil"]);
    await expect(
      createSnapshotWorktree({ cwd: repo, id: "f4" }, { git: person(config) }),
    ).rejects.toThrow(/lfs\.customtransfer "evil"/);
    await g(["config", "--unset", "lfs.customtransfer.evil.path"]);
    const wt = await createSnapshotWorktree({ cwd: repo, id: "f4" }, { git: person(config) });
    expect(await finishWorktree(wt)).toEqual({ changed: false });
  });

  test("a submodule that moved on: its program does not run, the move is in the snapshot", async () => {
    const sub = await mkdtemp(join(ROOT, "sub-"));
    const plain = (args: string[], cwd: string) => {
      const id = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always"];
      const r = Bun.spawnSync(["git", ...id, ...args], { cwd, stdin: "ignore" });
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
      return r.stdout.toString().trim();
    };
    try {
      plain(["init", "-q"], sub);
      await writeFile(join(sub, "f.txt"), "1\n");
      await writeFile(join(sub, ".gitattributes"), "* diff=d\n");
      plain(["add", "-A"], sub);
      plain(["commit", "-qm", "1"], sub);
      plain(["submodule", "--quiet", "add", sub.replaceAll("\\", "/"), "sm"], repo);
      plain(["commit", "-qm", "sm"], repo);
      const sm = join(repo, "sm");
      await writeFile(join(sm, "f.txt"), "2\n");
      plain(["commit", "-qam", "2"], sm);
      const mark = join(repo, "MARK").replaceAll("\\", "/");
      const p = join(repo, ".git", "p.sh");
      await writeFile(p, `#!/bin/sh\necho ran >> "${mark}"\n`, { mode: 0o755 });
      plain(["config", "diff.d.command", p.replaceAll("\\", "/")], sm);
      plain(["config", "diff.submodule", "diff"], repo);
      const wt = await createSnapshotWorktree({ cwd: repo, id: "s1" });
      expect(existsSync(join(repo, "MARK"))).toBe(false);
      expect(await g(["rev-parse", `${wt.baseline}:sm`])).toBe(
        `${plain(["rev-parse", "HEAD"], sm)}\n`,
      );
    } finally {
      await rm(sub, { recursive: true, force: true });
    }
  });
});

// A spy that records the first word of every git command.
function spying(): { calls: string[]; git: GitRunner } {
  const calls: string[] = [];
  return {
    calls,
    git: (args, opts) => {
      calls.push(args[0] ?? "");
      return DEFAULT_GIT(args, opts);
    },
  };
}

describe("where the new worktree is written (fix round 5)", () => {
  let outside = "";
  beforeEach(async () => {
    outside = await mkdtemp(join(ROOT, "outside-"));
  });
  afterEach(async () => {
    await rm(outside, { recursive: true, force: true });
  });

  const refusedLink =
    /^not started: \.tentacle\S* in this repository is (?:a link to \S+, so the external agent\x27s worktree would be written outside the repository; delete that link \(what it points to is not touched\) and run \x60git worktree prune\x60|a file, not a folder, so the external agent\x27s worktree cannot be made there; move that file away), or use a built-in sub-agent$/;

  for (const [label, prepare] of [
    [".tentacle a link", async () => symlink(outside, join(repo, ".tentacle"))],
    [
      ".tentacle/worktrees a link",
      async () => {
        await mkdir(join(repo, ".tentacle"));
        await symlink(outside, join(repo, ".tentacle", "worktrees"));
      },
    ],
    [
      "harness-<id> a link",
      async () => {
        await mkdir(join(repo, ".tentacle", "worktrees"), { recursive: true });
        await symlink(outside, join(repo, ".tentacle", "worktrees", "harness-k1"));
      },
    ],
    [".tentacle a file", async () => writeFile(join(repo, ".tentacle"), "x\n")],
  ] as const) {
    test(`${label}: refused, nothing written in or out of the repository`, async () => {
      await prepare();
      const before = await tree(repo);
      await expect(createSnapshotWorktree({ cwd: repo, id: "k1" })).rejects.toThrow(refusedLink);
      expect(await readdir(outside)).toEqual([]);
      expect(await tree(repo)).toEqual(before);
      expect((await g(["branch", "--list", "harness/*"])).trim()).toBe("");
    });
  }

  test("a link delivered by a plain clone (tracked): refused, nothing written outside", async () => {
    await mkdir(join(repo, ".tentacle"));
    await symlink("../../outside-target", join(repo, ".tentacle", "worktrees"));
    await g(["add", "-f", ".tentacle/worktrees"]);
    await g(["commit", "-q", "-m", "link"]);
    const clone = join(outside, "clone");
    // A plain clone, as a person makes it (tentacle's own git allows no transport).
    const cloned = Bun.spawnSync(["git", "clone", "-q", repo, clone], { stdin: "ignore" });
    expect(cloned.exitCode).toBe(0);
    expect((await lstat(join(clone, ".tentacle", "worktrees"))).isSymbolicLink()).toBe(true);
    await mkdir(join(outside, "outside-target"));
    await expect(createSnapshotWorktree({ cwd: clone, id: "c1" })).rejects.toThrow(refusedLink);
    expect(await readdir(join(outside, "outside-target"))).toEqual([]);
  });

  test("a link that appears after the first check: checked again right before `worktree add`", async () => {
    const spy: GitRunner = async (args, opts) => {
      if (args[0] === "ls-files") {
        await mkdir(join(repo, ".tentacle"), { recursive: true });
        await symlink(outside, join(repo, ".tentacle", "worktrees"));
      }
      return DEFAULT_GIT(args, opts);
    };
    await expect(createSnapshotWorktree({ cwd: repo, id: "r1" }, { git: spy })).rejects.toThrow(
      refusedLink,
    );
    expect(await readdir(outside)).toEqual([]);
  });

  test("removal never follows a link out of the repository", async () => {
    const wt = await createSnapshotWorktree({ cwd: repo, id: "d1" });
    // The run swaps the worktrees folder for a link to a folder with the same name in it.
    await rename(join(repo, ".tentacle", "worktrees"), join(repo, ".tentacle", "moved"));
    await mkdir(join(outside, "harness-d1"));
    await writeFile(join(outside, "harness-d1", "keep.txt"), "theirs\n");
    // Its `.git` names the real record, so plain git takes it for the worktree.
    await writeFile(
      join(outside, "harness-d1", ".git"),
      await readFile(join(repo, ".tentacle", "moved", "harness-d1", ".git"), "utf8"),
    );
    await symlink(outside, join(repo, ".tentacle", "worktrees"));
    await removeWorktree(wt);
    expect(await readFile(join(outside, "harness-d1", "keep.txt"), "utf8")).toBe("theirs\n");
    const finished = await finishWorktree(wt);
    expect(finished.changed).toBe(true);
    expect(finished.changed && finished.kept).toMatch(
      /^Not committed \(\.tentacle\/worktrees in this repository is a link to .*\); everything the run did is kept as it is in the worktree at .*harness-d1, on branch harness\/d1, never merged by tentacle\.$/,
    );
    expect(await readFile(join(outside, "harness-d1", "keep.txt"), "utf8")).toBe("theirs\n");
  });

  test("neighbours: the repository reached through a link, and a .tentacle not there yet", async () => {
    const via = join(outside, "via");
    await symlink(repo, via);
    expect(existsSync(join(repo, ".tentacle"))).toBe(false);
    const wt = await createSnapshotWorktree({ cwd: via, id: "v1" });
    expect(await finishWorktree(wt)).toEqual({ changed: false });
  });
});

describe("git and tentacle find the same repository before git is asked (fix round 5)", () => {
  test("HEAD a symbolic link: refused, no git command first", async () => {
    await rm(join(repo, ".git", "HEAD"));
    await symlink("refs/heads/main", join(repo, ".git", "HEAD"));
    const { calls, git } = spying();
    await expect(createSnapshotWorktree({ cwd: repo, id: "h1" }, { git })).rejects.toThrow(
      /^not started: .*HEAD.*, so tentacle does not trust git\x27s settings here/,
    );
    expect(calls).toEqual([]);
  });

  test("a HEAD git rejects, inside an outer repository: refused, no git command first", async () => {
    const inner = join(repo, "inner");
    await mkdir(inner);
    await g(["init", "-q"], inner);
    await writeFile(join(inner, ".git", "HEAD"), "not a ref\n");
    const { calls, git } = spying();
    await expect(createSnapshotWorktree({ cwd: inner, id: "h2" }, { git })).rejects.toThrow(/HEAD/);
    expect(calls).toEqual([]);
  });

  test("core.worktree elsewhere: refused, no git command first", async () => {
    const other = await mkdtemp(join(ROOT, "other-"));
    try {
      await g(["config", "core.worktree", other.replaceAll("\\", "/")]);
      const { calls, git } = spying();
      await expect(createSnapshotWorktree({ cwd: repo, id: "w3" }, { git })).rejects.toThrow(
        /point it at another folder/,
      );
      expect(calls).toEqual([]);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  test("a .git that is a symbolic link: refused, in words a person understands", async () => {
    const real = join(ROOT, `${repo.split(/[\\/]/).pop()}-gitdir`);
    await rename(join(repo, ".git"), real);
    try {
      await symlink(real, join(repo, ".git"));
      const { calls, git } = spying();
      await expect(createSnapshotWorktree({ cwd: repo, id: "s1" }, { git })).rejects.toThrow(
        /^not started: the \.git in .* is a symbolic link, which tentacle does not follow/,
      );
      expect(calls).toEqual([]);
    } finally {
      await rm(real, { recursive: true, force: true });
    }
  });
});

describe("the end of a run, and the run after a swap (fix round 6)", () => {
  test("the race left as declared: the next run names what is in the way, and its advice clears it", async () => {
    const outside = await mkdtemp(join(ROOT, "race-"));
    try {
      // Another process swaps the folder for a link right at `worktree add`.
      const racing: GitRunner = async (args, opts) => {
        if (args[0] === "worktree" && args[1] === "add") {
          await mkdir(join(repo, ".tentacle"), { recursive: true });
          await symlink(outside, join(repo, ".tentacle", "worktrees"));
        }
        return DEFAULT_GIT(args, opts);
      };
      const wt = await createSnapshotWorktree({ cwd: repo, id: "x1" }, { git: racing });
      const end = await finishWorktree(wt);
      expect(end.changed && end.kept).toMatch(
        /^Not committed \(\.tentacle\/worktrees .* is a link to /,
      );
      const next = createSnapshotWorktree({ cwd: repo, id: "x2" });
      await expect(next).rejects.toThrow(
        `not started: .tentacle/worktrees in this repository is a link to ${outside}, so the external agent\x27s worktree would be written outside the repository; delete that link (what it points to is not touched) and run \x60git worktree prune\x60, or use a built-in sub-agent`,
      );
      // Following the advice word for word clears the way.
      await rm(join(repo, ".tentacle", "worktrees"));
      await g(["worktree", "prune"]);
      expect(existsSync(join(outside, "harness-x1", "a.txt"))).toBe(true);
      const again = await createSnapshotWorktree({ cwd: repo, id: "x3" });
      expect(await finishWorktree(again)).toEqual({ changed: false });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("the run points its own worktree elsewhere (config.worktree): kept, not committed, said where", async () => {
    const other = await mkdtemp(join(ROOT, "elsewhere-"));
    try {
      const wt = await createSnapshotWorktree({ cwd: repo, id: "y1" });
      await writeFile(join(wt.path, "made.txt"), "the run\n");
      await g(["config", "extensions.worktreeConfig", "true"]);
      await g(["config", "--worktree", "core.worktree", other.replaceAll("\\", "/")], wt.path);
      const end = await finishWorktree(wt);
      expect(end).toMatchObject({ changed: true, committed: false, path: wt.path });
      expect(end.changed && end.kept).toMatch(/point it at another folder/);
      expect((await g(["rev-parse", "harness/y1"])).trim()).toBe(wt.baseline);
      expect(existsSync(join(wt.path, "made.txt"))).toBe(true);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  test("the same with extensions.worktreeConfig = 2 (true for git): kept, not committed (fix round 7)", async () => {
    const other = await mkdtemp(join(ROOT, "elsewhere-"));
    try {
      const wt = await createSnapshotWorktree({ cwd: repo, id: "y2" });
      await writeFile(join(wt.path, "made.txt"), "the run\n");
      await g(["config", "extensions.worktreeConfig", "2"]);
      await g(["config", "--worktree", "core.worktree", other.replaceAll("\\", "/")], wt.path);
      const end = await finishWorktree(wt);
      expect(end).toMatchObject({ changed: true, committed: false, path: wt.path });
      expect(end.changed && end.kept).toMatch(/point it at another folder/);
      expect((await g(["rev-parse", "harness/y2"])).trim()).toBe(wt.baseline);
      expect(existsSync(join(wt.path, "made.txt"))).toBe(true);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  test("the run sets core.worktree in the SHARED settings: git ignores it in the worktree, the work is committed", async () => {
    const other = await mkdtemp(join(ROOT, "shared-"));
    try {
      const wt = await createSnapshotWorktree({ cwd: repo, id: "z1" });
      await writeFile(join(wt.path, "made.txt"), "the run\n");
      await g(["config", "core.worktree", other.replaceAll("\\", "/")]);
      const end = await finishWorktree(wt);
      expect(end).toMatchObject({ changed: true, committed: true });
      expect(await g(["show", "harness/z1:made.txt"])).toBe("the run\n");
      // The person's own folder is then refused at the next start.
      await expect(createSnapshotWorktree({ cwd: repo, id: "z2" })).rejects.toThrow(
        /point it at another folder/,
      );
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });
});
