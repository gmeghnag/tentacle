/**
 * The remote half's EFFECTS (docs/feat/e2e-remote-host.md): the lock holder, the
 * code snapshot and push, the preflight, the app copy and the result fetch.
 * Every argv and script is `remote-plan.ts`'s.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { IosMajor } from "./preflight.ts";
import {
  CHECKOUT_SCRIPT,
  INIT_SCRIPT,
  LOCK_SCRIPT,
  MKDIR_SCRIPT,
  PREFLIGHT_SCRIPT,
  REMOVE_SCRIPT,
  RUN_SCRIPT,
  type RemoteConfig,
  childEndedNormally,
  gitSshCommand,
  lockOwner,
  parseAppPath,
  preflightArgs,
  prepareArgs,
  prepareCode,
  pushArgv,
  remoteAppDir,
  remotePrepareDir,
  removeLockCommand,
  rsyncArgv,
  sshArgv,
} from "./remote-plan.ts";
import { flushLines, frameLines, relayLine } from "./shard.ts";

interface Ran {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function run(
  argv: readonly string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): Promise<Ran> {
  return new Promise((done) => {
    const [command = "", ...args] = argv;
    const child = spawn(command, args, {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      done({ code: null, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

/** Run one step, or throw naming it, with what the command said. */
async function step(
  name: string,
  argv: readonly string[],
  options?: Parameters<typeof run>[1],
): Promise<string> {
  const ran = await run(argv, options);
  if (ran.code !== 0) {
    const said = `${ran.stdout}${ran.stderr}`.trim().split("\n").slice(-30).join("\n");
    throw new Error(`remote ${name} failed (exit ${ran.code}):\n${said}`);
  }
  return ran.stdout;
}

/**
 * The exact local tree, dirty or not, as a commit on top of HEAD — built in a
 * private index, so the local index, branch and refs never move.
 */
export async function snapshotCommit(repo: string, indexPath: string): Promise<string> {
  await mkdir(dirname(indexPath), { recursive: true });
  const env = {
    GIT_INDEX_FILE: resolve(indexPath),
    GIT_AUTHOR_NAME: "tentacle-e2e",
    GIT_AUTHOR_EMAIL: "e2e@localhost",
    GIT_COMMITTER_NAME: "tentacle-e2e",
    GIT_COMMITTER_EMAIL: "e2e@localhost",
  };
  const git = async (...args: string[]) =>
    (await step(`snapshot (git ${args[0]})`, ["git", ...args], { cwd: repo, env })).trim();
  try {
    await git("read-tree", "HEAD");
    await git("add", "-A");
    const tree = await git("write-tree");
    return await git("commit-tree", tree, "-p", "HEAD", "-m", "e2e snapshot");
  } finally {
    await rm(indexPath, { force: true });
  }
}

/**
 * Take the host's sim lock with a long-lived ssh session, and return its release.
 * `detached`: a terminal Ctrl+C must not release it before the run clients close.
 * A killed parent closes the holder's stdin, which releases it too.
 */
async function holdLock(config: RemoteConfig, runId: number): Promise<() => Promise<void>> {
  const owner = lockOwner({ hostname: hostname(), pid: process.pid, runId, at: new Date() });
  const [command = "", ...args] = sshArgv(config, LOCK_SCRIPT, [owner]);
  const holder: ChildProcess = spawn(command, args, {
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  holder.stdin?.on("error", () => {});
  let releasing = false;
  const closed = new Promise<number | null>((done) => {
    holder.on("error", () => done(null));
    holder.on("close", (code) => done(code));
  });
  let output = "";
  const locked = await new Promise<boolean>((done) => {
    const read = (chunk: Buffer): void => {
      output += String(chunk);
      if (/^locked$/m.test(output)) {
        done(true);
      }
    };
    holder.stdout?.on("data", read);
    holder.stderr?.on("data", read);
    closed.then(() => done(false));
  });
  if (!locked) {
    const busy = /^busy: (.*)$/m.exec(output)?.[1];
    throw new Error(
      busy === undefined
        ? `remote lock failed on ${config.host}:\n${output.trim()}`
        : `the sim lock on ${config.host} is held by ${busy}\n  if no gate is running there, remove it:\n  ${removeLockCommand(config)}`,
    );
  }
  closed.then((code) => {
    if (!releasing) {
      console.warn(
        `warning: the remote lock session ended mid-run (exit ${code}); the run continues`,
      );
    }
  });
  return async () => {
    releasing = true;
    holder.stdin?.end();
    const timer = setTimeout(() => holder.kill("SIGKILL"), 15_000);
    await closed;
    clearTimeout(timer);
  };
}

export interface RemoteSession {
  /** The checkout's absolute path on the remote. */
  readonly dir: string;
  release(): Promise<void>;
}

/** Lock, sync the code, preflight. Throws (the lock released) on any failure. */
export async function openRemote(
  config: RemoteConfig,
  options: {
    repo: string;
    runId: number;
    parentDir: string;
    only: IosMajor | undefined;
    /** False in remote-only: that host builds, so its preflight checks CocoaPods. */
    prebuilt: boolean;
  },
): Promise<RemoteSession> {
  const release = await holdLock(config, options.runId);
  try {
    console.log(`remote ${config.host}: locked; syncing the code`);
    const sha = await snapshotCommit(options.repo, join(options.parentDir, "snapshot.index"));
    const printed = await step("checkout setup", sshArgv(config, INIT_SCRIPT, [config.dir]));
    const dir = printed.trim().split("\n").pop() ?? "";
    // Absolute and plain: `rsync` hands remote paths to the remote shell.
    if (!/^\/[\w./-]+$/.test(dir)) {
      throw new Error(`remote checkout setup printed an unusable path: ${JSON.stringify(dir)}`);
    }
    await step("push", pushArgv(config, sha), {
      cwd: options.repo,
      env: { GIT_SSH_COMMAND: gitSshCommand(config) },
    });
    await step("checkout/install", sshArgv(config, CHECKOUT_SCRIPT, [dir, sha]));
    await step(
      "preflight",
      sshArgv(
        config,
        PREFLIGHT_SCRIPT,
        preflightArgs(dir, config.udids, options.only, options.prebuilt),
      ),
    );
    return { dir, release };
  } catch (error) {
    await release();
    throw error;
  }
}

/** Copy the one built app to the remote; false (with the reason printed) on failure. */
export async function copyApp(config: RemoteConfig, dir: string, app: string): Promise<boolean> {
  const target = remoteAppDir(dir);
  try {
    await step("mkdir", sshArgv(config, MKDIR_SCRIPT, [target]));
    await step(
      "app copy",
      rsyncArgv(config, `${resolve(app)}/`, `${config.host}:${target}/`, ["--delete"]),
    );
    return true;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return false;
  }
}

/**
 * Remote-only (docs/feat/m1-app-build.md): the second Mac runs the Swift suite
 * and builds (or reuses its cached) app, through the same kill-on-disconnect
 * wrapper as a shard — stdin stays OPEN, and closing it TERMs the remote run.
 * Its lines are relayed with a ` [prepare]` suffix and kept in `prepare.log`.
 * Returns `prepareCode`'s meaning; on any failure the remote build logs are
 * fetched into `<parentDir>/prepare/` (best effort).
 */
export async function prepareRemote(
  config: RemoteConfig,
  dir: string,
  udid: string,
  options: {
    runId: number;
    only: IosMajor | undefined;
    noAppCache: boolean;
    parentDir: string;
  },
): Promise<{ readonly code: number; readonly appPath: string | undefined }> {
  const args = prepareArgs({
    dir,
    udid,
    runId: options.runId,
    only: options.only,
    noAppCache: options.noAppCache,
  });
  const [command = "", ...argv] = sshArgv(config, RUN_SCRIPT, args);
  const child = spawn(command, argv, { stdio: ["pipe", "pipe", "pipe"] });
  child.stdin?.on("error", () => {});
  const lines: string[] = [];
  const stdoutLines: string[] = [];
  const streams: { carry: Uint8Array; source: typeof child.stdout; out?: string[] }[] = [
    { carry: new Uint8Array(0), source: child.stdout, out: stdoutLines },
    { carry: new Uint8Array(0), source: child.stderr },
  ];
  const emit = (line: string, out: string[] | undefined): void => {
    lines.push(line);
    out?.push(line);
    console.log(relayLine("prepare", line));
  };
  for (const stream of streams) {
    stream.source?.on("data", (chunk: Buffer) => {
      const framed = frameLines(stream.carry, chunk);
      stream.carry = framed.carry;
      for (const line of framed.lines) {
        emit(line, stream.out);
      }
    });
  }
  // Ctrl+C here closes the channel: the wrapper TERMs the remote run and its group.
  const forward = (): void => {
    child.kill("SIGTERM");
  };
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  let ended: number | null;
  try {
    ended = await new Promise<number | null>((done) => {
      child.on("error", () => done(null));
      child.on("close", (status) => done(status));
    });
  } finally {
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
  }
  for (const stream of streams) {
    for (const line of flushLines(stream.carry)) {
      emit(line, stream.out);
    }
  }
  await mkdir(options.parentDir, { recursive: true });
  await writeFile(join(options.parentDir, "prepare.log"), `${lines.join("\n")}\n`);
  const appPath = parseAppPath(stdoutLines.join("\n"));
  const code = prepareCode(ended, appPath);
  if (code === 0) {
    return { code, appPath };
  }
  console.error(`remote prepare failed (exit ${ended}): gate exit ${code}`);
  await fetchPrepareLogs(
    config,
    remotePrepareDir(dir, options.runId),
    join(options.parentDir, "prepare"),
  );
  return { code, appPath: undefined };
}

/** A failed prepare's build logs, copied home; best effort, the path printed. */
export async function fetchPrepareLogs(
  config: RemoteConfig,
  remoteDir: string,
  localDir: string,
): Promise<boolean> {
  await mkdir(localDir, { recursive: true });
  const ran = await run(rsyncArgv(config, `${config.host}:${remoteDir}/`, `${localDir}/`));
  if (ran.code !== 0) {
    console.error(
      `could not fetch the remote build logs (exit ${ran.code})\n  kept: ${config.host}:${remoteDir}`,
    );
    return false;
  }
  console.error(`remote build logs: ${localDir}`);
  return true;
}

/**
 * Fetch one shard's run dir. The remote copy goes only after a good fetch AND a
 * child that ended normally: otherwise a run there may still be using it.
 */
export async function fetchShard(
  config: RemoteConfig,
  remoteDir: string,
  localDir: string,
  childCode: number | null,
): Promise<boolean> {
  await mkdir(localDir, { recursive: true });
  const ran = await run(rsyncArgv(config, `${config.host}:${remoteDir}/`, `${localDir}/`));
  if (ran.code !== 0) {
    console.error(
      `could not fetch the remote shard (exit ${ran.code}): ${ran.stderr.trim()}\n  kept: ${config.host}:${remoteDir}`,
    );
    return false;
  }
  if (childEndedNormally(childCode)) {
    await run(sshArgv(config, REMOVE_SCRIPT, [remoteDir]));
  } else {
    console.warn(
      `the remote shard did not end normally (exit ${childCode})\n  kept: ${config.host}:${remoteDir}`,
    );
  }
  return true;
}
