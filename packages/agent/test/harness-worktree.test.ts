import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_GIT,
  type GitRunner,
  createSnapshotWorktree,
  finishWorktree,
} from "../src/harness/worktree.ts";

// Dozens of real git processes per test: slow on a loaded machine, not stuck.
setDefaultTimeout(30_000);

// Under the OS temp dir: an absolute, machine-specific path here made the whole
// file fail with `EACCES mkdir '/Users'` on the linux CI runner (no `/Users`
// there, and no right to create it) — 9 red tests, docs/fix/ci-test-green.md.
const ROOT = join(tmpdir(), "tentacle-subagent-harness-runners");
let repo = "";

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
      args.includes("commit")
        ? Promise.resolve({ code: 1, stdout: "", stderr: "error: cannot commit" })
        : DEFAULT_GIT(args, opts);
    const wt = await createSnapshotWorktree({ cwd: repo, id: "r8" });
    await writeFile(join(wt.path, "made.txt"), "x\n");
    const out = await finishWorktree(wt, { git: failing });
    expect(out).toMatchObject({ changed: true, committed: false, path: wt.path });
    expect(existsSync(join(wt.path, "made.txt"))).toBe(true);
    expect((await g(["rev-parse", "harness/r8"])).trim()).toBe(wt.baseline);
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
    await g(["config", "hook.c.command", await prog("config-hook")]);
    await g(["config", "--add", "hook.c.event", "post-checkout"]);
    await g(["config", "--add", "hook.c.event", "post-commit"]);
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

  // Without the filter the secret would be committed in clear; with it, a program of
  // the repository would run. Until the owner decides: refused, before anything.
  for (const required of [true, false]) {
    test(`a filter the repository defines (required: ${required}): refused, nothing stored`, async () => {
      await g(["config", "filter.crypt.clean", "tr a-z b-za"]);
      await g(["config", "filter.crypt.smudge", "tr b-za a-z"]);
      if (required) await g(["config", "filter.crypt.required", "true"]);
      await writeFile(join(repo, "a.txt"), "topsecret\n");
      const calls: string[] = [];
      const spy: GitRunner = (args, opts) => {
        calls.push(args[0] ?? "");
        return DEFAULT_GIT(args, opts);
      };
      const run = createSnapshotWorktree({ cwd: repo, id: "f1" }, { git: spy });
      await expect(run).rejects.toThrow(/not started: .*filter \("crypt"\).*in clear.*To go on:/);
      expect(calls).toEqual(["rev-parse", "rev-parse", "config"]);
      expect(existsSync(join(repo, ".tentacle", "worktrees"))).toBe(false);
      expect((await g(["branch", "--list", "harness/*"])).trim()).toBe("");
    });
  }

  test("a filter set up DURING the run: its files are kept, never committed in clear", async () => {
    const wt = await createSnapshotWorktree({ cwd: repo, id: "f2" });
    await g(["config", "filter.crypt.clean", "tr a-z b-za"]);
    await writeFile(join(wt.path, "made.txt"), "topsecret\n");
    const out = await finishWorktree(wt);
    expect(out).toMatchObject({ changed: true, committed: false, path: wt.path });
    expect(out.changed && out.diffstat).toContain("not committed: this repository defines");
    expect((await g(["rev-parse", "harness/f2"])).trim()).toBe(wt.baseline);
    expect(existsSync(join(wt.path, "made.txt"))).toBe(true);
  });

  test("a filter the PERSON defines (global, like git-lfs): started, and it runs", async () => {
    const before = process.env.GIT_CONFIG_GLOBAL;
    const config = join(repo, ".git", "person-config");
    await writeFile(config, '[filter "crypt"]\n\tclean = tr a-y b-z\n\tsmudge = tr b-z a-y\n');
    await writeFile(join(repo, ".gitattributes"), "a.txt filter=crypt\n");
    await g(["add", ".gitattributes"]);
    await g(["commit", "-q", "-m", "attributes"]);
    await writeFile(join(repo, "a.txt"), "secret\n");
    process.env.GIT_CONFIG_GLOBAL = config;
    try {
      const wt = await createSnapshotWorktree({ cwd: repo, id: "f3" });
      expect(await readFile(join(wt.path, "a.txt"), "utf8")).toBe("secret\n");
      expect(await g(["cat-file", "-p", `${wt.baseline}:a.txt`])).toBe("tfdsfu\n");
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "GIT_CONFIG_GLOBAL");
      else process.env.GIT_CONFIG_GLOBAL = before;
    }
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
