/**
 * The external agent's worktree through its WHOLE life, for each kind of
 * repository a person opens (docs/fix/compiled-autoload.md, fix round 6): start,
 * finish with changes (the commit, its content, its branch), finish without
 * changes (worktree and branch gone), and a failure in the middle (nothing left).
 * The round-5 neighbour tests only created the worktree, so a refusal at the END
 * (every submodule run kept, never committed) went unseen. This file imports
 * only what `main` exports too, so the same table runs there for comparison.
 */
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_GIT,
  type GitRunner,
  createSnapshotWorktree,
  finishWorktree,
} from "../src/harness/worktree.ts";

// Many real git processes per test: slow on a loaded machine, not stuck.
setDefaultTimeout(60_000);

const ROOT = join(tmpdir(), "tentacle-harness-life");
let base = "";

/** Plain git for the fixtures, as the person would run it. */
function git(args: string[], cwd: string): string {
  const r = Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "protocol.file.allow=always",
      "-c",
      "core.autocrlf=false",
      ...args,
    ],
    { cwd, stdin: "ignore" },
  );
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

/** A repository with one commit: `a.txt`, and `.tentacle/` ignored. */
async function repository(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  git(["init", "-q", "-b", "main"], dir);
  await writeFile(join(dir, ".gitignore"), ".tentacle/\n");
  await writeFile(join(dir, "a.txt"), "one\n");
  git(["add", "-A"], dir);
  git(["commit", "-qm", "init"], dir);
  return dir;
}

const rot13 = (s: string) =>
  s.replace(/[a-z]/gi, (c) => {
    const a = c <= "Z" ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - a + 13) % 26) + a);
  });

interface Kind {
  /** Where the person opens tentacle. */
  readonly cwd: string;
  /** What a stored `a.txt` holds for `text` (a filter changes it). */
  readonly stored?: (text: string) => string;
  readonly undo?: () => void;
}

const KINDS: readonly [string, () => Promise<Kind>][] = [
  ["ordinary", async () => ({ cwd: await repository(join(base, "r")) })],
  [
    "root reached through a link",
    async () => {
      const real = await repository(join(base, "r"));
      await symlink(real, join(base, "via"));
      return { cwd: join(base, "via") };
    },
  ],
  [
    "linked worktree",
    async () => {
      const main = await repository(join(base, "r"));
      git(["worktree", "add", "-q", "-b", "side", join(base, "linked")], main);
      return { cwd: join(base, "linked") };
    },
  ],
  [
    "submodule",
    async () => {
      const sub = await repository(join(base, "sub"));
      const top = await repository(join(base, "top"));
      git(["submodule", "--quiet", "add", sub, "sm"], top);
      git(["commit", "-qm", "sm"], top);
      return { cwd: join(top, "sm") };
    },
  ],
  [
    "linked worktree of a submodule",
    async () => {
      const sub = await repository(join(base, "sub"));
      const top = await repository(join(base, "top"));
      git(["submodule", "--quiet", "add", sub, "sm"], top);
      git(["commit", "-qm", "sm"], top);
      git(["worktree", "add", "-q", "-b", "side", join(base, "smlinked")], join(top, "sm"));
      return { cwd: join(base, "smlinked") };
    },
  ],
  [
    "the person's global includes and filter",
    async () => {
      const dir = await repository(join(base, "r"));
      const tr = "tr A-Za-z N-ZA-Mn-za-m";
      await writeFile(
        join(base, "inc-clean"),
        `[filter "g"]\n\tclean = ${tr}\n\trequired = true\n`,
      );
      await writeFile(join(base, "inc-smudge"), `[filter "g"]\n\tsmudge = ${tr}\n`);
      // The file git already reads as the person's global one: the test env's
      // scratch (never the real home). git started by the code under test gets
      // the environment of the process start, so the variable is not changed.
      const global = process.env.GIT_CONFIG_GLOBAL ?? "";
      if (!/[\\/]tentacle-test-home-[^\\/]+[\\/]|[\\/]\.tentacle[\\/]tmp[\\/]/.test(global)) {
        throw new Error(`refusing to write a global git file outside a scratch: ${global}`);
      }
      const before = existsSync(global) ? await readFile(global, "utf8") : undefined;
      await writeFile(
        global,
        `[include]\n\tpath = ${join(base, "inc-clean")}\n[includeIf "gitdir:**"]\n\tpath = ${join(base, "inc-smudge")}\n`,
      );
      await writeFile(join(dir, ".gitattributes"), "a.txt filter=g\n");
      git(["add", "--renormalize", "."], dir);
      git(["add", "-A"], dir);
      git(["commit", "-qm", "attr"], dir);
      return {
        cwd: dir,
        stored: rot13,
        undo: () => {
          if (before === undefined) rmSync(global, { force: true });
          else writeFileSync(global, before);
        },
      };
    },
  ],
];

let kind: Kind | undefined;
beforeEach(async () => {
  await mkdir(ROOT, { recursive: true });
  base = await mkdtemp(join(ROOT, "life-"));
});
afterEach(async () => {
  kind?.undo?.();
  kind = undefined;
  await rm(base, { recursive: true, force: true });
});

const worktreeRecords = (cwd: string) => git(["worktree", "list", "--porcelain"], cwd);

describe("the whole life of the external agent's worktree (fix round 6)", () => {
  for (const [label, make] of KINDS) {
    test(`${label}: a run with changes is committed on its branch, with the run's content`, async () => {
      kind = await make();
      const wt = await createSnapshotWorktree({ cwd: kind.cwd, id: "c1" });
      await writeFile(join(wt.path, "a.txt"), "one\nchanged\n");
      await writeFile(join(wt.path, "new.txt"), "made by the run\n");
      const out = await finishWorktree(wt);
      expect(out).toMatchObject({ changed: true, committed: true, branch: "harness/c1" });
      const stored = kind.stored ?? ((s: string) => s);
      expect(git(["cat-file", "-p", "harness/c1:a.txt"], kind.cwd)).toBe(stored("one\nchanged\n"));
      expect(git(["show", "harness/c1:new.txt"], kind.cwd)).toBe("made by the run\n");
      expect(git(["rev-parse", "harness/c1^"], kind.cwd).trim()).toBe(wt.baseline);
      expect(await readFile(join(kind.cwd, "a.txt"), "utf8")).toBe("one\n");
    });

    test(`${label}: a run without changes leaves no worktree and no branch`, async () => {
      kind = await make();
      const records = worktreeRecords(kind.cwd);
      const wt = await createSnapshotWorktree({ cwd: kind.cwd, id: "n1" });
      expect(await finishWorktree(wt)).toEqual({ changed: false });
      expect(existsSync(wt.path)).toBe(false);
      expect(git(["branch", "--list", "harness/*"], kind.cwd).trim()).toBe("");
      expect(worktreeRecords(kind.cwd)).toBe(records);
    });

    test(`${label}: a failure in the middle leaves nothing behind`, async () => {
      kind = await make();
      const records = worktreeRecords(kind.cwd);
      const failing: GitRunner = async (args, opts) =>
        args.includes("commit")
          ? { code: 1, stdout: "", stderr: "made to fail" }
          : DEFAULT_GIT(args, opts);
      await expect(
        createSnapshotWorktree({ cwd: kind.cwd, id: "f1" }, { git: failing }),
      ).rejects.toThrow(/made to fail/);
      expect(git(["branch", "--list", "harness/*"], kind.cwd).trim()).toBe("");
      expect(worktreeRecords(kind.cwd)).toBe(records);
    });
  }

  test("a repository with no commit yet: not supported, refused at the start", async () => {
    const dir = join(base, "empty");
    await mkdir(dir);
    git(["init", "-q", "-b", "main"], dir);
    await expect(createSnapshotWorktree({ cwd: dir, id: "e1" })).rejects.toThrow(/no commits yet/);
    expect(existsSync(join(dir, ".tentacle"))).toBe(false);
  });
});
