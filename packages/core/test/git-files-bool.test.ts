/**
 * The booleans `repositoryConfigRaw` judges are read by git itself, not by hand
 * (docs/fix/compiled-autoload.md, fix round 7). For every value, the check must
 * agree with what REAL git does with the same files: a linked worktree whose
 * own `config.worktree` names another folder, applied by git only when
 * `extensions.worktreeConfig` is true in the shared config.
 */
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repositoryConfigRaw } from "../src/git-files.ts";

setDefaultTimeout(30_000);

const ROOT = join(tmpdir(), "tentacle-git-bool");
let base = "";

function git(args: string[], cwd: string) {
  const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdin: "ignore",
  });
  return { code: r.exitCode, out: r.stdout.toString().trim(), err: r.stderr.toString() };
}

beforeEach(async () => {
  await mkdir(ROOT, { recursive: true });
  base = await mkdtemp(join(ROOT, "b-"));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** The `[extensions]` lines for each case, as written in the shared config. */
const CASES: readonly [string, string][] = [
  ["a key with no value", "\tworktreeConfig\n"],
  ["yes", "\tworktreeConfig = yes\n"],
  ["on", "\tworktreeConfig = on\n"],
  ["2", "\tworktreeConfig = 2\n"],
  ["1k", "\tworktreeConfig = 1k\n"],
  ["-1", "\tworktreeConfig = -1\n"],
  ["0", "\tworktreeConfig = 0\n"],
  ["the empty value", "\tworktreeConfig =\n"],
  ["no", "\tworktreeConfig = no\n"],
  ["capitals", "\tWorkTreeConfig = TRUE\n"],
  ["repeated, the last one false", "\tworktreeConfig = true\n\tworktreeConfig = false\n"],
  ["repeated, the last one true", "\tworktreeConfig = false\n\tworktreeConfig = 2\n"],
  ["a bad value", "\tworktreeConfig = maybe\n"],
];

describe("extensions.worktreeConfig is read as git reads it", () => {
  for (const [label, lines] of CASES) {
    test(`${label}: the check agrees with real git`, async () => {
      const repo = join(base, "r");
      const linked = join(base, "linked");
      const other = join(base, "other");
      await mkdir(repo);
      await mkdir(other);
      expect(git(["init", "-q", "-b", "main"], repo).code).toBe(0);
      await writeFile(join(repo, "a.txt"), "a\n");
      git(["add", "-A"], repo);
      expect(git(["commit", "-qm", "c"], repo).code).toBe(0);
      expect(git(["worktree", "add", "-q", "-b", "side", linked], repo).code).toBe(0);
      const config = join(repo, ".git", "config");
      await writeFile(config, `${await readFile(config, "utf8")}[extensions]\n${lines}`);
      await writeFile(
        join(repo, ".git", "worktrees", "linked", "config.worktree"),
        `[core]\n\tworktree = ${other}\n`,
      );

      // What real git does in the linked worktree.
      const top = git(["rev-parse", "--show-toplevel"], linked);
      const gitDoes = top.code !== 0 ? "fails" : top.out.endsWith("other") ? "other" : "here";

      const raw = await repositoryConfigRaw(linked);
      const weDo =
        "refusal" in raw
          ? /another folder/.test(raw.refusal)
            ? "other"
            : "fails"
          : "none" in raw
            ? "none"
            : "here";
      // A folder git would work in elsewhere is refused; a value git rejects is
      // refused too, never taken as false.
      expect([label, weDo]).toEqual([label, gitDoes]);
    });
  }
});
