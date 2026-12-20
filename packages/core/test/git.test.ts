import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ownGitArgs,
  ownGitEnv,
  ownGitOverrides,
  parseConfigListing,
  runOwnGit,
} from "../src/git.ts";

// docs/fix/compiled-autoload.md, fix round 2: tentacle's own git runs nothing
// that the repository's configuration names.

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
const ROOT = join(tmpdir(), "tentacle-own-git");
let root = "";
let mark = "";
const slash = (p: string) => p.replaceAll("\\", "/");

/** git with a clean environment of its own: HOME = `root`, no system config. */
function git(args: string[], cwd: string): string {
  const r = Bun.spawnSync(["git", ...args], {
    cwd,
    env: { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
  });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

/** A program that records its name in `mark` (and passes stdin through, for filters). */
async function planted(dir: string, name: string): Promise<string> {
  const p = join(dir, `.p-${name}`);
  await writeFile(p, `#!/bin/sh\necho ${name} >> "${slash(mark)}"\ncat\n`);
  await chmod(p, 0o755);
  return slash(p);
}

async function ran(): Promise<string[]> {
  const text = await readFile(mark, "utf8").catch(() => "");
  await rm(mark, { force: true });
  return [...new Set(text.split(/\r?\n/).filter((l) => l !== ""))].sort();
}

/** A repository whose own configuration names a program for every key below. */
async function hostileRepo(): Promise<string> {
  const repo = await mkdtemp(join(root, "repo-"));
  git(["init", "-q", "-b", "main"], repo);
  git(["config", "user.name", "t"], repo);
  git(["config", "user.email", "t@t"], repo);
  git(["config", "core.autocrlf", "false"], repo);
  await writeFile(join(repo, "a.txt"), "one\n");
  git(["add", "-A"], repo);
  git(["commit", "-qm", "init"], repo);
  const settings: [string, string][] = [
    ["core.fsmonitor", await planted(repo, "fsmonitor")],
    ["filter.f.clean", await planted(repo, "filter")],
    ["filter.f.smudge", await planted(repo, "filter")],
    ["filter.a=b.clean", await planted(repo, "filter-named-with-equals")],
    ["diff.d.textconv", await planted(repo, "textconv")],
    ["diff.d.command", await planted(repo, "diff-command")],
    ["diff.external", await planted(repo, "diff-external")],
    ["core.pager", await planted(repo, "pager")],
    ["gpg.program", await planted(repo, "gpg")],
    ["commit.gpgSign", "true"],
    ["gc.auto", "1"],
    ["gc.autoDetach", "false"],
    ["hook.c.command", await planted(repo, "config-hook")],
    ["hook.c.event", "post-checkout"],
    ["hook.c.event", "post-commit"],
    ["hook.c.event", "reference-transaction"],
    ["include.path", slash(join(repo, ".inc"))],
  ];
  for (const [k, v] of settings) git(["config", "--add", k, v], repo);
  await writeFile(
    join(repo, ".inc"),
    `[filter "i"]\n\tclean = ${await planted(repo, "included-filter")}\n`,
  );
  await writeFile(
    join(repo, ".gitattributes"),
    "*.txt filter=f diff=d\n*.e filter=a=b\n*.i filter=i\n",
  );
  await mkdir(join(repo, ".git", "hooks"), { recursive: true });
  for (const h of [
    "post-checkout",
    "post-commit",
    "pre-commit",
    "prepare-commit-msg",
    "reference-transaction",
    "post-index-change",
    "pre-auto-gc",
  ]) {
    const p = join(repo, ".git", "hooks", h);
    await writeFile(p, `#!/bin/sh\necho hook-${h} >> "${slash(mark)}"\n`);
    await chmod(p, 0o755);
  }
  await writeFile(join(repo, "a.txt"), "one\nchanged\n");
  await writeFile(join(repo, "x.e"), "e\n");
  await writeFile(join(repo, "x.i"), "i\n");
  await ran();
  return repo;
}

const SEQUENCE: string[][] = [
  ["check-ignore", "-q", "--", ".tentacle/workflows"],
  ["status", "--porcelain"],
  ["diff", "HEAD"],
  ["log", "-p", "-1"],
  ["add", "-A"],
  ["commit", "-q", "-m", "x"],
  ["checkout", "-q", "-b", "other"],
];

beforeAll(async () => {
  await mkdir(ROOT, { recursive: true });
  root = await mkdtemp(join(ROOT, "t-"));
  mark = join(root, "MARK");
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("runOwnGit in a repository that names programs", () => {
  test("control: the same commands with plain git run them", async () => {
    const repo = await hostileRepo();
    for (const args of SEQUENCE) {
      Bun.spawnSync(["git", ...args], {
        cwd: repo,
        env: { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
      });
    }
    const seen = await ran();
    for (const p of [
      "fsmonitor",
      "filter",
      "filter-named-with-equals",
      "included-filter",
      "config-hook",
      "gpg",
      "hook-pre-commit",
    ]) {
      expect(seen).toContain(p);
    }
  });

  test("tentacle's own git runs none of them, and still does the work", async () => {
    const repo = await hostileRepo();
    const codes: number[] = [];
    for (const args of SEQUENCE) {
      codes.push(
        (await runOwnGit(args, { cwd: repo, env: { HOME: root, GIT_CONFIG_NOSYSTEM: "1" } })).code,
      );
    }
    expect(await ran()).toEqual([]);
    expect(codes).toEqual([1, 0, 0, 0, 0, 0, 0]);
    expect(git(["show", "HEAD:a.txt"], repo)).toBe("one\nchanged\n");
  });

  test("a driver the PERSON configured (global, like git-lfs) still runs", async () => {
    const repo = await hostileRepo();
    const home = await mkdtemp(join(root, "home-"));
    await writeFile(
      join(home, ".gitconfig"),
      `[filter "f"]\n\tclean = ${await planted(home, "person-filter")}\n`,
    );
    git(["config", "--unset-all", "filter.f.clean"], repo);
    await runOwnGit(["add", "-A"], { cwd: repo, env: { HOME: home, GIT_CONFIG_NOSYSTEM: "1" } });
    expect(await ran()).toEqual(["person-filter"]);
  });

  test("an unreadable configuration: the command does not run", async () => {
    const repo = await hostileRepo();
    await writeFile(join(repo, ".git", "config"), "[core\n\tfsmonitor = x\n");
    const r = await runOwnGit(["status"], { cwd: repo, env: { HOME: root } });
    expect(r.code).toBe(128);
    expect(r.stderr).toContain("command not run");
  });
});

describe("the overrides (pure)", () => {
  const listing = [
    "local",
    "filter.F.clean\n./x",
    "worktree",
    "diff.d.textconv\n./x",
    "global",
    "filter.lfs.smudge\ngit-lfs smudge",
    "local",
    "hook.h.command\n./x",
    "global",
    "hook.g.command\n~/x",
    "local",
    "core.sshcommand\n./x",
    "local",
    "user.name\nt",
    "",
  ].join("\0");

  test("parse keeps scope and key, value dropped", () => {
    expect(parseConfigListing(listing)[0]).toEqual({ scope: "local", key: "filter.F.clean" });
  });

  test("the repository's drivers emptied (case of the name kept), the person's kept, every hook disabled", () => {
    const o = ownGitOverrides(listing, { hooksNowhere: "/n", network: false });
    expect(o).toContainEqual(["filter.F.clean", ""]);
    expect(o).toContainEqual(["diff.d.textconv", ""]);
    expect(o).toContainEqual(["core.sshcommand", ""]);
    expect(o).toContainEqual(["hook.h.enabled", "false"]);
    expect(o).toContainEqual(["hook.g.enabled", "false"]);
    expect(o).toContainEqual(["protocol.allow", "never"]);
    expect(o.some(([k]) => k === "filter.lfs.smudge" || k === "user.name")).toBe(false);
    expect(
      ownGitOverrides("", { hooksNowhere: "/n", network: true }).some(
        ([k]) => k === "protocol.allow",
      ),
    ).toBe(false);
  });

  test("the person's own GIT_CONFIG_* stay, ours follow", () => {
    const env = ownGitEnv(
      { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "a.b", GIT_CONFIG_VALUE_0: "c" },
      [["core.fsmonitor", "false"]],
    );
    expect(env.GIT_CONFIG_KEY_0).toBe("a.b");
    expect(env.GIT_CONFIG_KEY_1).toBe("core.fsmonitor");
    expect(env.GIT_CONFIG_COUNT).toBe("2");
  });

  test("diff, log, show get --no-ext-diff --no-textconv; an option first is refused", () => {
    expect(ownGitArgs(["diff", "HEAD"])).toEqual([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "HEAD",
    ]);
    expect(ownGitArgs(["status"])).toEqual(["status"]);
    expect(() => ownGitArgs(["-c", "a=b", "status"])).toThrow(/subcommand/);
  });
});

test("no git is started outside runOwnGit (packages/*/src, apps/*/src)", async () => {
  const STARTS_GIT =
    /(?<!Set\()\[\s*["'`]git(?:\.exe)?["'`]\s*[,\]]|(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\(\s*["'`]git\b|\$`\s*git\b|which\(\s*["']git["']/g;
  /(?:\[\s*|(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\(\s*)["'`]git(?:\.exe)?["'`\s]|\$`\s*git\b|which\(\s*["']git["']/g;
  const found: string[] = [];
  for (const glob of ["packages/*/src/**/*.{ts,tsx,js,mjs}", "apps/*/src/**/*.{ts,tsx}"]) {
    for await (const file of new Bun.Glob(glob).scan({ cwd: REPO_ROOT })) {
      if (slash(file) === "packages/core/src/git.ts") continue;
      const code = (await Bun.file(join(REPO_ROOT, file)).text()).replace(/^\s*(\/\/|\*).*$/gm, "");
      for (const m of code.matchAll(STARTS_GIT)) found.push(`${slash(file)}: ${m[0]}`);
    }
  }
  expect(found).toEqual([]);
});
