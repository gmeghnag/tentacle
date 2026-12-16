import { cpSync, existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

/** The one folder the bench may write in (owner's safety rule). */
export const sandboxRoot = (home: string = homedir()): string => join(home, "tentacle-bench");

/** The marker that says «this Mac is the bench host» (created once, by hand). */
export const hostMarker = (root: string): string => join(root, ".bench-host");

/** `realpath` of the deepest existing ancestor + the not-yet-existing rest. */
function realish(path: string): string {
  const abs = resolve(path);
  let probe = abs;
  const rest: string[] = [];
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) return abs;
    rest.unshift(probe.slice(parent.length + 1));
    probe = parent;
  }
  return join(realpathSync(probe), ...rest);
}

/** Throws unless `path` (symlinks resolved, `..` collapsed) is inside `root`. */
export function assertInside(root: string, path: string): string {
  const base = realish(root);
  const target = realish(path);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new Error(`path escapes the bench sandbox: ${path}`);
  }
  return target;
}

export const taskDir = (root: string, taskId: string): string => {
  if (!/^[a-z0-9-]+$/.test(taskId)) throw new Error(`bad task id: ${taskId}`);
  return assertInside(root, join(root, "tasks", taskId));
};

/** Wipe the task's folder and copy its fixtures back. Only ever deletes inside the sandbox. */
export function resetSandbox(opts: {
  readonly root: string;
  readonly taskId: string;
  readonly fixtureDir: string;
  readonly fixtures: readonly string[];
}): string {
  const dir = taskDir(opts.root, opts.taskId);
  rmSync(assertInside(opts.root, dir), { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const name of opts.fixtures) {
    const dest = assertInside(opts.root, join(dir, name));
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(opts.fixtureDir, name), dest);
  }
  return dir;
}

export type Exec = (
  argv: readonly string[],
) => Promise<{ readonly code: number; readonly out: string }>;

/**
 * Ask each declared app to quit (graceful, never a kill). Returns the bundle ids
 * still running after the deadline («resetDirty»: an unsaved-changes dialog).
 */
export async function quitApps(opts: {
  readonly bundleIds: readonly string[];
  readonly exec: Exec;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly deadlineMs: number;
}): Promise<string[]> {
  const running = async (id: string): Promise<boolean> =>
    (await opts.exec(["osascript", "-e", `application id "${id}" is running`])).out.trim() ===
    "true";
  let pending = [...opts.bundleIds];
  for (const id of pending) {
    if (await running(id)) {
      await opts.exec(["osascript", "-e", `tell application id "${id}" to quit`]);
    }
  }
  const end = opts.now() + opts.deadlineMs;
  for (;;) {
    const still: string[] = [];
    for (const id of pending) {
      if (await running(id)) still.push(id);
    }
    pending = still;
    if (pending.length === 0 || opts.now() >= end) return pending;
    await opts.sleep(200);
  }
}
