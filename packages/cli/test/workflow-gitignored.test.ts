/**
 * `workflowsGitIgnored` (docs/feat/workflows-ui.md D7 v5): the catalogue's "not
 * versioned" notice, from `git check-ignore` over the project's workflow folder.
 * Exit 0 → ignored, exit 1 → not, anything else → `undefined`: unknown is never
 * claimed as either (no git installed, not a repo, a hang).
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workflowsGitIgnored } from "../src/workflow-files.ts";

// Dozens of real git processes per test: slow on a loaded machine, not stuck.
setDefaultTimeout(30_000);

let dir: string;

/** A real git repo at a fresh temp dir, with `gitignore` as its .gitignore. */
function repo(gitignore: string): string {
  const root = mkdtempSync(join(dir, "repo-"));
  const init = Bun.spawnSync(["git", "init", "-q", "."], {
    cwd: root,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    stdout: "ignore",
    stderr: "ignore",
  });
  if (init.exitCode !== 0) {
    throw new Error("git init failed — this test needs git");
  }
  writeFileSync(join(root, ".gitignore"), gitignore);
  mkdirSync(join(root, ".tentacle", "workflows"), { recursive: true });
  return root;
}

const slash = (p: string) => p.replaceAll("\\", "/");

/** Plain git, as a person (or whoever made the folder) runs it. */
function plainGit(args: string[], cwd: string): string {
  const id = ["-c", "user.name=t", "-c", "user.email=t@t"];
  const r = Bun.spawnSync(["git", ...id, ...args], { cwd, stdin: "ignore" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "wf-gitignored-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("workflowsGitIgnored", () => {
  test("an ignored workflow folder is `true` (the old `.tentacle/` line)", async () => {
    expect(await workflowsGitIgnored(repo(".tentacle/\n"))).toBe(true);
  });

  test("the `.tentacle/*` + `!.tentacle/workflows/` exception is `false` (versioned)", async () => {
    expect(await workflowsGitIgnored(repo(".tentacle/*\n!.tentacle/workflows/\n"))).toBe(false);
  });

  test("no .gitignore at all is `false` (nothing is ignored)", async () => {
    expect(await workflowsGitIgnored(repo(""))).toBe(false);
  });

  test("not a git repository is `undefined` — unknown is never claimed", async () => {
    const outside = mkdtempSync(join(dir, "plain-"));
    mkdirSync(join(outside, ".tentacle", "workflows"), { recursive: true });
    expect(await workflowsGitIgnored(outside)).toBeUndefined();
  });

  test("the ignore rules that count: above, beside, in info/exclude, in the person's own file", async () => {
    // `.gitignore` of the root, asked from a subfolder that is the project.
    const root = repo("app/.tentacle/\n");
    mkdirSync(join(root, "app", ".tentacle", "workflows"), { recursive: true });
    expect(await workflowsGitIgnored(join(root, "app"))).toBe(true);
    expect(await workflowsGitIgnored(root)).toBe(false);

    const excluded = repo("");
    writeFileSync(join(excluded, ".git", "info", "exclude"), ".tentacle/\n");
    expect(await workflowsGitIgnored(excluded)).toBe(true);

    const person = repo("");
    const before = process.env.GIT_CONFIG_GLOBAL;
    writeFileSync(join(dir, "person-ignore"), ".tentacle/\n");
    writeFileSync(
      join(dir, "person-config"),
      `[core]\n\texcludesFile = ${slash(join(dir, "person-ignore"))}\n`,
    );
    process.env.GIT_CONFIG_GLOBAL = join(dir, "person-config");
    try {
      expect(await workflowsGitIgnored(person)).toBe(true);
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, "GIT_CONFIG_GLOBAL");
      else process.env.GIT_CONFIG_GLOBAL = before;
    }
    expect(await workflowsGitIgnored(person)).toBe(false);
  });

  test("a linked worktree (`.git` is a file) uses the repository's info/exclude", async () => {
    const root = repo("");
    plainGit(["commit", "-q", "--allow-empty", "-m", "c"], root);
    const linked = join(dir, "linked");
    plainGit(["worktree", "add", "-q", linked], root);
    expect(await workflowsGitIgnored(linked)).toBe(false);
    writeFileSync(join(root, ".git", "info", "exclude"), ".tentacle/\n");
    expect(await workflowsGitIgnored(linked)).toBe(true);
  });

  test("what is given up: a tracked file in an ignored folder, the repository's own excludesFile", async () => {
    const tracked = repo("");
    writeFileSync(join(tracked, ".tentacle", "workflows", "w.yaml"), "name: w\n");
    plainGit(["add", "-A"], tracked);
    writeFileSync(join(tracked, ".gitignore"), ".tentacle/\n");
    expect(await workflowsGitIgnored(tracked)).toBe(true);

    const own = repo("");
    writeFileSync(join(own, "ex"), ".tentacle/\n");
    plainGit(["config", "core.excludesFile", slash(join(own, "ex"))], own);
    expect(await workflowsGitIgnored(own)).toBe(false);
  });

  // docs/fix/compiled-autoload.md: opening the TUI in a cloned folder ran a command
  // of its configuration, twice by a different setting. Now none is read.
  test("the repository is never opened: not its configuration, its index or its remotes", async () => {
    const root = repo("");
    mkdirSync(join(root, "b"));
    writeFileSync(join(root, "b", "y"), "y\n");
    plainGit(["add", "-A"], root);
    plainGit(["commit", "-q", "-m", "c"], root);
    const tree = plainGit(["rev-parse", "HEAD:b"], root).trim();
    plainGit(["sparse-checkout", "set", "--cone", "--sparse-index", ".tentacle/workflows"], root);
    rmSync(join(root, ".git", "objects", tree.slice(0, 2), tree.slice(2)), { force: true });
    const mark = join(root, "MARK");
    const prog = join(root, "f.sh");
    writeFileSync(prog, `#!/bin/sh\necho "ran $1" >> "${slash(mark)}"\nexit 1\n`, { mode: 0o755 });
    for (const [k, v] of [
      ["core.repositoryformatversion", "1"],
      ["extensions.partialClone", "origin"],
      ["remote.origin.promisor", "true"],
      ["remote.origin.url", `ext::${slash(prog)} transport`],
      ["protocol.ext.allow", "always"],
    ] as const) {
      plainGit(["config", k, v], root);
    }
    const check = ["git", "check-ignore", "-q", "--", ".tentacle/workflows"];
    Bun.spawnSync(check, { cwd: root, stdin: "ignore" });
    expect(readFileSync(mark, "utf8")).toContain("ran transport");
    plainGit(["config", "core.fsmonitor", slash(prog)], root);
    rmSync(mark);

    expect(await workflowsGitIgnored(root)).toBe(false);
    expect(existsSync(mark)).toBe(false);

    // Stronger than "nothing ran": a configuration git cannot even parse, and an
    // index that is not one, change nothing.
    writeFileSync(join(root, ".git", "config"), "[core\n");
    writeFileSync(join(root, ".git", "index"), "not an index");
    expect(Bun.spawnSync(check, { cwd: root, stdin: "ignore", stderr: "ignore" }).exitCode).toBe(
      128,
    );
    expect(await workflowsGitIgnored(root)).toBe(false);
  });

  test("a subfolder that is itself laid out like a repository belongs to the one above", async () => {
    const root = repo("app/.tentacle/\n");
    const app = join(root, "app");
    mkdirSync(join(app, ".tentacle", "workflows"), { recursive: true });
    for (const d of ["objects", "refs"]) mkdirSync(join(app, d));
    writeFileSync(join(app, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(app, "config"), "[core\n");
    expect(await workflowsGitIgnored(app)).toBe(true);
  });
});
