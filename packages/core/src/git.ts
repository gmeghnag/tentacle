/**
 * The ONE place that starts `git` for tentacle's own needs (docs/fix/compiled-autoload.md,
 * fix round 2): the start-up check of the workflow folder, the harness's snapshot
 * worktree, `tentacle package`. A command the person or the model types in the
 * shell is NOT this: it runs as in the person's terminal.
 *
 * git reads the configuration of the repository it runs in, and a project
 * chooses that configuration (`.git/config`, a file it includes, its hooks, its
 * `.gitattributes`). Several of its settings name a program git starts. Here
 * none of them run:
 *
 * - every git command: `core.fsmonitor` off, hooks off (`core.hooksPath` points
 *   under a regular file, where nothing can exist, and every `hook.<name>` is
 *   disabled), no pager, no editor, no automatic gc or maintenance, no
 *   submodule recursion, no signing, `core.alternateRefsCommand` empty;
 * - without `network`: no transport at all, so no ssh, proxy, credential or
 *   askpass program can be reached. By the variables `GIT_ALLOW_PROTOCOL` and
 *   `GIT_NO_LAZY_FETCH`: a setting (`protocol.allow`) loses to the repository's
 *   more specific one (`protocol.<name>.allow`);
 * - `diff`, `log`, `show`: `--no-ext-diff --no-textconv`, and submodules as a
 *   pair of commits, never opened (`--submodule=short
 *   --ignore-submodules=dirty`): on the command line, because
 *   `submodule.<name>.ignore` wins over `diff.ignoreSubmodules`;
 * - the drivers the REPOSITORY's own configuration defines (scope `local` or
 *   `worktree`, includes too) for filters, diffs and merges are emptied. The
 *   person's drivers (global, system: git-lfs) stay: they chose them.
 *
 * The overrides travel in `GIT_CONFIG_COUNT` variables, never `-c`: a `-c`
 * splits at the first `=`, and a driver name may hold one. They are appended
 * after the person's own ones, and reach any git that git itself starts.
 * If the configuration cannot be read, the command does not run.
 *
 * All this is a LIST, and a list can miss one. Where the repository is not
 * needed, `apart` is the way: git gets a repository of ours and none of the
 * folder's settings exist for it (`cli/src/git-ignored.ts`).
 */

import { withHiddenWindow } from "./spawn.ts";

export interface GitResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface OwnGitOptions {
  /** The folder git runs in (never `-C`: the configuration read is the one of `cwd`). */
  readonly cwd: string;
  /** Written to stdin; stdin is closed otherwise. */
  readonly input?: string;
  /** Kills git after this long (code from the kill, never a throw). */
  readonly timeoutMs?: number;
  /** Allow transports (clone, pull): only for a repository tentacle made itself. */
  readonly network?: boolean;
  /** Added to the environment (e.g. the commit identity). */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Do without the folder's repository: `gitDir` is an empty one tentacle made,
   * the folder is only its work tree.
   */
  readonly apart?: { readonly gitDir: string; readonly workTree: string };
}

/** Settings set for every own git command, whatever the repository says. */
function fixedOverrides(hooksNowhere: string): [string, string][] {
  return [
    ["core.fsmonitor", "false"],
    ["core.hooksPath", hooksNowhere],
    ["core.pager", "cat"],
    ["core.editor", ":"],
    ["sequence.editor", ":"],
    ["core.alternateRefsCommand", ""],
    ["diff.external", ""],
    ["submodule.recurse", "false"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
    ["commit.gpgSign", "false"],
    ["tag.gpgSign", "false"],
  ];
}

/** Keys of the REPOSITORY's configuration that name a program, emptied. */
const REPO_PROGRAM_KEY =
  /^(filter\..+\.(clean|smudge|process)|diff\..+\.(command|textconv)|merge\..+\.driver|core\.(sshcommand|gitproxy|askpass)|credential\.(.+\.)?helper|remote\..+\.(uploadpack|receivepack|vcs)|gpg\.(.+\.)?program|gc\.recentobjectshook)$/i;
const HOOK_COMMAND = /^hook\.(.+)\.command$/i;

/**
 * `git config --list --show-scope -z` → the scope and key of each entry
 * (`scope NUL key LF value NUL`). Pure.
 */
export function parseConfigListing(listing: string): { scope: string; key: string }[] {
  const parts = listing.split("\0");
  const out: { scope: string; key: string }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const scope = parts[i] ?? "";
    const key = (parts[i + 1] ?? "").split("\n")[0] ?? "";
    if (key !== "") out.push({ scope, key });
  }
  return out;
}

/** The overrides for one repository, from its configuration listing. Pure. */
export function ownGitOverrides(
  listing: string,
  opts: { hooksNowhere: string },
): [string, string][] {
  const out = fixedOverrides(opts.hooksNowhere);
  const seen = new Set<string>();
  for (const { scope, key } of parseConfigListing(listing)) {
    const hook = HOOK_COMMAND.exec(key);
    const add = (k: string, v: string) => {
      if (!seen.has(k)) {
        seen.add(k);
        out.push([k, v]);
      }
    };
    if (hook) add(`hook.${hook[1]}.enabled`, "false");
    if (fromRepository(scope) && REPO_PROGRAM_KEY.test(key)) add(key, "");
  }
  return out;
}

const fromRepository = (scope: string) => scope === "local" || scope === "worktree";

/**
 * What the REPOSITORY's own configuration files hold, read RAW (`git config
 * --no-includes`), that a job working in a new worktree of it must not meet
 * (docs/fix/compiled-autoload.md, fix round 4): another file to read (`include`,
 * `includeIf`: the only way a setting can depend on the new worktree's folder or
 * branch, so with none, those files ARE what the new worktree sees), a filter
 * (it runs, or without it its files are stored in clear), a hook set in the
 * configuration, and the programs git-lfs takes from git's configuration. Each
 * as a person reads it (`filter "crypt"`), once. Pure.
 */
export function repositorySettingsRefused(rawListing: string): string[] {
  const found: string[] = [];
  for (const { scope, key } of parseConfigListing(rawListing)) {
    if (!fromRepository(scope)) continue;
    const named = (section: string) =>
      new RegExp(`^${section}\\.(.+)\\.[^.]+$`, "i").exec(key)?.[1];
    let label: string | undefined;
    if (/^include\.path$/i.test(key)) label = "include.path";
    else if (/^includeif\./i.test(key)) label = `includeIf "${named("includeif") ?? ""}"`;
    else if (/^filter\./i.test(key)) label = `filter "${named("filter") ?? ""}"`;
    else if (/^hook\./i.test(key)) label = `hook "${named("hook") ?? ""}"`;
    else if (/^lfs\.(extension|customtransfer)\./i.test(key)) {
      const kind = /^lfs\.(extension|customtransfer)\./i.exec(key)?.[1]?.toLowerCase();
      label = `lfs.${kind} "${named(`lfs\\.${kind}`) ?? ""}"`;
    } else if (/^lfs\.standalonetransferagent$/i.test(key)) label = "lfs.standalonetransferagent";
    if (label !== undefined && !found.includes(label)) found.push(label);
  }
  return found;
}

/** Variables that say WHERE the repository is: with `apart` only ours may count. */
const LOCATION_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
];

/** The environment carrying `overrides` after the person's own `GIT_CONFIG_*`. Pure. */
export function ownGitEnv(
  base: Readonly<Record<string, string | undefined>>,
  overrides: readonly [string, string][],
  opts: Pick<OwnGitOptions, "network" | "apart"> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v !== undefined && !(opts.apart && LOCATION_VARIABLES.includes(k))) env[k] = v;
  }
  if (opts.apart) {
    env.GIT_DIR = opts.apart.gitDir;
    env.GIT_WORK_TREE = opts.apart.workTree;
  }
  if (opts.network !== true) {
    env.GIT_ALLOW_PROTOCOL = "";
    env.GIT_NO_LAZY_FETCH = "1";
  }
  const theirs = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10);
  let n = Number.isFinite(theirs) && theirs > 0 ? theirs : 0;
  for (const [k, v] of overrides) {
    env[`GIT_CONFIG_KEY_${n}`] = k;
    env[`GIT_CONFIG_VALUE_${n}`] = v;
    n++;
  }
  env.GIT_CONFIG_COUNT = String(n);
  env.GIT_EDITOR = ":";
  env.GIT_SEQUENCE_EDITOR = ":";
  env.GIT_PAGER = "cat";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

/** What every `diff`, `log` and `show` gets: see the head of this file. */
const DIFF_FLAGS = [
  "--no-ext-diff",
  "--no-textconv",
  "--submodule=short",
  "--ignore-submodules=dirty",
];

/** `args` with `DIFF_FLAGS` after a `diff`/`log`/`show`. Pure. */
export function ownGitArgs(args: readonly string[]): string[] {
  const sub = args[0];
  if (sub === undefined || sub.startsWith("-")) {
    throw new Error(`own git call must start with its subcommand (use cwd, not -C/-c): ${sub}`);
  }
  return sub === "diff" || sub === "log" || sub === "show"
    ? [sub, ...DIFF_FLAGS, ...args.slice(1)]
    : [...args];
}

/**
 * A path where no hook can be: below a regular file (this program), on every
 * system. `core.hooksPath=/dev/null` is not portable to Windows.
 */
export function hooksNowhere(): string {
  return `${process.execPath}/no-hooks`;
}

async function spawnGit(
  argv: string[],
  cwd: string,
  env: Record<string, string>,
  input: string | undefined,
  timeoutMs: number | undefined,
): Promise<GitResult> {
  const start = () =>
    Bun.spawn(
      ["git", ...argv],
      withHiddenWindow({ cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" }),
    );
  let proc: ReturnType<typeof start>;
  try {
    proc = start();
  } catch {
    return { code: 127, stdout: "", stderr: "git not found on PATH" };
  }
  const timer = timeoutMs === undefined ? undefined : setTimeout(() => proc.kill(), timeoutMs);
  try {
    if (input !== undefined) proc.stdin.write(input);
    await proc.stdin.end();
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Run `git <args>` in `opts.cwd` for tentacle itself. Never throws on a non-zero exit. */
export async function runOwnGit(args: readonly string[], opts: OwnGitOptions): Promise<GitResult> {
  const argv = ownGitArgs(args);
  const nowhere = { hooksNowhere: hooksNowhere() };
  // `process.env`, not the start environment: `findCommandsInPathOnly` (env.ts).
  const base = { ...process.env, ...opts.env };
  const fixed = ownGitEnv(base, ownGitOverrides("", nowhere), opts);
  if (opts.apart) return spawnGit(argv, opts.cwd, fixed, opts.input, opts.timeoutMs);
  const listing = await spawnGit(
    ["config", "--list", "--show-scope", "-z"],
    opts.cwd,
    fixed,
    undefined,
    opts.timeoutMs,
  );
  // Exit 1 with no output is an empty configuration; anything else is unread.
  if (listing.code !== 0 && !(listing.code === 1 && listing.stdout === "")) {
    return {
      code: 128,
      stdout: "",
      stderr: `git configuration could not be read, command not run: ${listing.stderr.trim()}`,
    };
  }
  const env = ownGitEnv(base, ownGitOverrides(listing.stdout, nowhere), opts);
  return spawnGit(argv, opts.cwd, env, opts.input, opts.timeoutMs);
}
