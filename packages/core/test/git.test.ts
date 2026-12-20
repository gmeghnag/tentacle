import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import {
  ownGitArgs,
  ownGitEnv,
  ownGitOverrides,
  parseConfigListing,
  repositorySettingsRefused,
  runOwnGit,
} from "../src/git.ts";

// Dozens of real git processes per test: slow on a loaded machine, not stuck.
setDefaultTimeout(30_000);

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
async function planted(dir: string, name: string, then = "cat"): Promise<string> {
  const p = join(dir, `.p-${name}`);
  await writeFile(p, `#!/bin/sh\necho ${name} >> "${slash(mark)}"\n${then}\n`);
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
    const global = { GIT_CONFIG_GLOBAL: join(home, ".gitconfig") };
    await runOwnGit(["add", "-A"], { cwd: repo, env: { ...global, GIT_CONFIG_NOSYSTEM: "1" } });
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

/** git with nothing of ours but `extra`: to see what each guard does alone. */
function plain(args: string[], cwd: string, extra: Record<string, string> = {}): void {
  Bun.spawnSync(["git", ...args], {
    cwd,
    env: { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: "1", ...extra },
    stdin: "ignore",
  });
}
const own = (args: string[], cwd: string) =>
  runOwnGit(args, { cwd, env: { HOME: root, GIT_CONFIG_NOSYSTEM: "1" } });

// A setting of ours that a MORE SPECIFIC one of the repository beats.
describe("what the repository can set more specifically than we do", () => {
  test("a transport of its own, for an object that is missing: each variable alone stops it", async () => {
    const repo = await mkdtemp(join(root, "lazy-"));
    git(["init", "-q", "-b", "main"], repo);
    await writeFile(join(repo, "a.txt"), "one\n");
    git(["add", "-A"], repo);
    git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "c"], repo);
    const blob = git(["rev-parse", "HEAD:a.txt"], repo).trim();
    await rm(join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
    for (const [k, v] of [
      ["core.repositoryformatversion", "1"],
      ["extensions.partialClone", "origin"],
      ["remote.origin.promisor", "true"],
      ["remote.origin.url", `ext::${await planted(repo, "transport", "exit 1")}`],
      ["protocol.ext.allow", "always"],
    ] as const) {
      git(["config", k, v], repo);
    }
    await writeFile(join(repo, "a.txt"), "two\n");
    const diff = ["diff", "HEAD"];
    plain(diff, repo);
    expect(await ran()).toEqual(["transport"]);
    // The setting of round 2: beaten by `protocol.ext.allow`.
    plain(["-c", "protocol.allow=never", ...diff], repo);
    expect(await ran()).toEqual(["transport"]);
    plain(diff, repo, { GIT_ALLOW_PROTOCOL: "" });
    expect(await ran()).toEqual([]);
    plain(diff, repo, { GIT_NO_LAZY_FETCH: "1" });
    expect(await ran()).toEqual([]);
    expect((await own(diff, repo)).code).not.toBe(0);
    expect(await ran()).toEqual([]);
  });

  test("looking into a submodule, whose own configuration then counts: each flag stops one way", async () => {
    const sub = await mkdtemp(join(root, "sub-"));
    const repo = await mkdtemp(join(root, "super-"));
    const id = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always"];
    for (const dir of [sub, repo]) {
      git(["init", "-q", "-b", "main"], dir);
      await writeFile(join(dir, "f.txt"), "1\n");
      await writeFile(join(dir, ".gitattributes"), "f.txt filter=s diff=d\n");
      git(["add", "-A"], dir);
      git([...id, "commit", "-qm", "1"], dir);
    }
    git([...id, "submodule", "--quiet", "add", slash(sub), "sm"], repo);
    git([...id, "commit", "-qm", "sm"], repo);
    const sm = join(repo, "sm");
    await writeFile(join(sm, "f.txt"), "22\n");
    git([...id, "commit", "-qam", "2"], sm);
    // Same length as what is committed: git must run the filter to compare.
    await writeFile(join(sm, "f.txt"), "33\n");
    git(["config", "filter.s.clean", await planted(repo, "sub-filter")], sm);
    git(["config", "diff.d.command", await planted(repo, "sub-diff")], sm);
    const base = ["diff", "--no-ext-diff", "--no-textconv"];
    const dirty = {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "diff.ignoreSubmodules",
      GIT_CONFIG_VALUE_0: "dirty",
    };

    git(["config", "submodule.sm.ignore", "none"], repo);
    plain([...base, "HEAD"], repo, dirty);
    expect(await ran()).toEqual(["sub-filter"]);
    plain([...base, "--ignore-submodules=dirty", "HEAD"], repo);
    expect(await ran()).toEqual([]);

    git(["config", "diff.submodule", "diff"], repo);
    plain([...base, "--ignore-submodules=dirty", "HEAD"], repo);
    expect(await ran()).toEqual(["sub-diff"]);

    // Both closed, and the submodule's new commit is still in the patch.
    const r = await own(["diff", "HEAD"], repo);
    expect(await ran()).toEqual([]);
    expect(r.stdout).toContain(`+Subproject commit ${git(["rev-parse", "HEAD"], sm).trim()}`);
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
    const o = ownGitOverrides(listing, { hooksNowhere: "/n" });
    expect(o).toContainEqual(["filter.F.clean", ""]);
    expect(o).toContainEqual(["diff.d.textconv", ""]);
    expect(o).toContainEqual(["core.sshcommand", ""]);
    expect(o).toContainEqual(["hook.h.enabled", "false"]);
    expect(o).toContainEqual(["hook.g.enabled", "false"]);
    expect(o.some(([k]) => k === "filter.lfs.smudge" || k === "user.name")).toBe(false);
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

  test("transports are closed by variables, whatever the person's say; open only with `network`", () => {
    const closed = ownGitEnv({ GIT_ALLOW_PROTOCOL: "ext", GIT_NO_LAZY_FETCH: "0" }, []);
    expect([closed.GIT_ALLOW_PROTOCOL, closed.GIT_NO_LAZY_FETCH]).toEqual(["", "1"]);
    const open = ownGitEnv({}, [], { network: true });
    expect([open.GIT_ALLOW_PROTOCOL, open.GIT_NO_LAZY_FETCH]).toEqual([undefined, undefined]);
  });

  test("`apart`: only our location variables count", () => {
    const apart = { gitDir: "/own", workTree: "/folder" };
    const env = ownGitEnv({ GIT_DIR: "/theirs", GIT_INDEX_FILE: "/i", A: "1" }, [], { apart });
    expect([env.GIT_DIR, env.GIT_WORK_TREE, env.GIT_INDEX_FILE, env.A]).toEqual([
      "/own",
      "/folder",
      undefined,
      "1",
    ]);
  });

  test("repositorySettingsRefused: the repository's files only, each named once", () => {
    const raw = [
      "local",
      "filter.F.clean\n./x",
      "local",
      "filter.F.smudge\n./x",
      "worktree",
      "includeif.onbranch:harness/**.path\n../inc",
      "local",
      "include.path\n../inc",
      "local",
      "hook.q.command\n./x",
      "local",
      "lfs.extension.e.clean\nx",
      "local",
      "lfs.customtransfer.t.path\nx",
      "local",
      "lfs.standalonetransferagent\nt",
      "local",
      "user.name\nt",
      "local",
      "lfs.url\nhttps://x",
      "global",
      "filter.lfs.process\ngit-lfs filter-process",
      "global",
      "include.path\n~/more",
      "",
    ].join("\0");
    expect(repositorySettingsRefused(raw)).toEqual([
      'filter "F"',
      'includeIf "onbranch:harness/**"',
      "include.path",
      'hook "q"',
      'lfs.extension "e"',
      'lfs.customtransfer "t"',
      "lfs.standalonetransferagent",
    ]);
  });

  test("diff, log, show get the flags that keep programs and submodules out; an option first is refused", () => {
    expect(ownGitArgs(["diff", "HEAD"])).toEqual([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--submodule=short",
      "--ignore-submodules=dirty",
      "HEAD",
    ]);
    expect(ownGitArgs(["status"])).toEqual(["status"]);
    expect(() => ownGitArgs(["-c", "a=b", "status"])).toThrow(/subcommand/);
  });
});

/**
 * The strings that name git and start nothing, ALL of them, once per occurrence:
 * one more in a listed file is red too. Before adding: is it handed to a spawn?
 */
const NOT_STARTED = [
  "packages/agent/src/harness/worktree.ts: git", // the start of an error message
  "packages/agent/src/shell-prefix.ts: git", // the tools with a sub-verb
  "packages/cli/src/packages-cmd.ts: git", // the kind of a package's source (4)
  "packages/cli/src/packages-cmd.ts: git",
  "packages/cli/src/packages-cmd.ts: git",
  "packages/cli/src/packages-cmd.ts: git",
  "packages/cli/src/packages-cmd.ts: git exited", // messages (2)
  "packages/cli/src/packages-cmd.ts: git exited",
  "packages/cli/src/update.ts: git pull && bun install && bun run compile", // shown to the person
  "packages/exec/src/shell.ts: Git", // a folder of Git for Windows, to find bash (3)
  "packages/exec/src/shell.ts: Git",
  "packages/exec/src/shell.ts: Git",
];

/**
 * Every string in our sources that could start git, whatever it is handed to: the
 * program's name alone (`git`, `git.exe`, `/usr/bin/git`), or a command line with
 * git where a command begins (`git …`, `cd x && git …`, `sh -c "git …"`), after
 * any `VAR=value` and `exec`/`env`/`command`/`nohup`/`nice`/`time`/`sudo`. Read on
 * TypeScript's tokens, so a comment is no string and the function that gets it may
 * have any name. Not seen: a name put together (`"gi" + "t"`, `${dir}/git`), read
 * from a file, or a program that starts git itself.
 */
function gitStrings(source: string): string[] {
  const K = ts.SyntaxKind;
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const literal =
      ts.isStringLiteralLike(node) ||
      node.kind === K.TemplateHead ||
      node.kind === K.TemplateMiddle ||
      node.kind === K.TemplateTail;
    if (literal) {
      const text = (node as ts.LiteralLikeNode).text;
      const name = /^(?:.*[\\/])?git(?:\.exe)?$/i.test(text.trim());
      // A command start, then any `VAR=value` and wrapper (`exec`, `env`, …).
      const lead = String.raw`(?:^|[;&|(\n])\s*(?:(?:exec|env|command|nohup|nice|time|sudo)\s+|[A-Za-z_]\w*=(?:'[^']*'|"[^"]*"|\S*)\s+)*`;
      const command = new RegExp(`${lead}(?:\\S*[\\\\/])?git(?:\\.exe)?\\s+-?[a-z]`).test(text);
      if (name || command) found.push(text.trim().replace(/\s+/g, " ").slice(0, 60));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("x.tsx", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX));
  return found;
}

describe("no git is started outside runOwnGit", () => {
  test("in packages/*/src and apps/*/src", async () => {
    const found: string[] = [];
    for (const glob of ["packages/*/src/**/*.{ts,tsx,js,mjs}", "apps/*/src/**/*.{ts,tsx}"]) {
      for await (const path of new Bun.Glob(glob).scan({ cwd: REPO_ROOT })) {
        const file = slash(path);
        if (file === "packages/core/src/git.ts") continue;
        const source = await Bun.file(join(REPO_ROOT, path)).text();
        if (!source.includes("git")) continue;
        for (const text of gitStrings(source)) found.push(`${file}: ${text}`);
      }
    }
    expect(found.sort()).toEqual(NOT_STARTED);
  });

  test("the forms the third and fourth reviews found green are all seen", () => {
    for (const form of [
      'Bun.spawn(["git", "status"])',
      'Bun.spawn({ cmd: ["git", "status"] })',
      "Bun.$`git status`",
      'Bun.spawn(["/usr/bin/git", "status"])',
      'import { execFile as run } from "node:child_process"; run("git", ["status"])',
      'import { execSync as sh } from "node:child_process"; sh("git status")',
      'const GIT = "git"; Bun.spawn([GIT, "status"])',
      'Bun.spawn(["sh", "-c", "git status"])',
      "Bun.$`cd x && git status`",
      "Bun.$`cd ${dir} && git status`",
      'Bun.spawn(["C:\\\\Program Files\\\\Git\\\\cmd\\\\git.exe"])',
      // The fourth review's two (a variable before it, `exec`):
      'Bun.spawn(["sh", "-c", "X=1 git status"])',
      'Bun.spawn(["sh", "-c", "exec git status"])',
      "Bun.$`env X=1 git status`",
      'Bun.spawn(["sh", "-c", "A=1 B=\'x y\' exec git status"])',
    ]) {
      expect([form, gitStrings(form).length]).toEqual([form, 1]);
    }
    expect(gitStrings('// git status\nsay("not a git repository");')).toEqual([]);
  });
});
