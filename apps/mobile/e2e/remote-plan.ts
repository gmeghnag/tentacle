/**
 * The remote half of the e2e gate (docs/feat/e2e-remote-host.md), pure: the
 * configuration, every argv, the scripts the second Mac runs, and what its
 * paths and exit codes mean here. `remote.ts` and `parallel.ts` only act.
 */

import { join } from "node:path";
import type { FlowResult } from "./gate.ts";
import type { IosMajor } from "./preflight.ts";
import { parseUdids, shardLabel } from "./shard.ts";

export interface RemoteConfig {
  /** `user@host`, or an ssh config alias. */
  readonly host: string;
  readonly udids: readonly string[];
  readonly sshKey?: string;
  /** The remote checkout, relative to the remote home. */
  readonly dir: string;
  /** How much slower a remote simulator is than a local one. */
  readonly slowdown: number;
  /**
   * `--remote-only` (E2E_REMOTE_ONLY=1): no local simulator, and the second Mac
   * also runs the Swift suite and builds the app (docs/feat/m1-app-build.md).
   */
  readonly remoteOnly: boolean;
}

type Env = Record<string, string | undefined>;

// No leading `-` (an option to ssh/git), no spaces, no shell metacharacters.
const HOST = /^(?:\w[\w.-]*@)?\w[\w.-]*$/;
const UDID = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const DIR = /^[\w.][\w.-]*(?:\/[\w.][\w.-]*)*$/;

function flagValue(argv: readonly string[], flag: string): string | undefined {
  const at = argv.indexOf(flag);
  if (at === -1) {
    return undefined;
  }
  const value = argv[at + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${flag} needs a value`);
  }
  return value;
}

/**
 * The remote simulators, or `undefined` (no host: the other `E2E_REMOTE_*` vars
 * are ignored). A flag wins over its env var. Throws a named message.
 */
export function parseRemote(
  argv: readonly string[],
  env: Env,
  home: string,
): RemoteConfig | undefined {
  // A shard or prepare child inherits the env: it must never recurse into a remote.
  if (argv.includes("--shard-of") || argv.includes("--prepare")) {
    return undefined;
  }
  const host = flagValue(argv, "--remote-host") ?? (env.E2E_REMOTE_HOST || undefined);
  const udidFlag = flagValue(argv, "--remote-udid");
  const remoteOnly = argv.includes("--remote-only") || env.E2E_REMOTE_ONLY === "1";
  if (host === undefined) {
    if (udidFlag !== undefined) {
      throw new Error("--remote-udid needs a remote host (--remote-host or E2E_REMOTE_HOST)");
    }
    if (remoteOnly) {
      throw new Error("--remote-only (E2E_REMOTE_ONLY) needs a remote host (E2E_REMOTE_HOST)");
    }
    return undefined;
  }
  if (!HOST.test(host)) {
    throw new Error(`remote host must be user@host (got ${JSON.stringify(host)})`);
  }
  const list = udidFlag ?? env.E2E_REMOTE_SIM_UDID;
  if (list === undefined || list === "") {
    throw new Error("a remote host needs a remote simulator (--remote-udid, E2E_REMOTE_SIM_UDID)");
  }
  const udids = parseUdids(list);
  for (const udid of udids) {
    if (!UDID.test(udid)) {
      throw new Error(`not a simulator udid: ${JSON.stringify(udid)}`);
    }
  }
  if (argv.includes("--hold") || env.E2E_HOLD === "1") {
    throw new Error("--hold (E2E_HOLD) is a single-simulator form: it takes no remote host");
  }
  const localList = flagValue(argv, "--udid") ?? env.E2E_SIM_UDID ?? "";
  // Remote-only builds there: a local udid next to it is a mistake, never ignored.
  if (remoteOnly && localList !== "") {
    throw new Error("--remote-only takes no local simulator (drop --udid / E2E_SIM_UDID)");
  }
  if (!remoteOnly && localList === "") {
    throw new Error("a remote host still needs a local simulator (this Mac builds the app)");
  }
  const labels = new Set<string>();
  for (const udid of [...(localList === "" ? [] : parseUdids(localList)), ...udids]) {
    const label = shardLabel(udid);
    if (labels.has(label)) {
      throw new Error(`two simulators share the same label ${label} (${udid})`);
    }
    labels.add(label);
  }
  const dir = env.E2E_REMOTE_DIR || "tentacle-e2e";
  if (!DIR.test(dir) || dir.split("/").some((part) => part === "." || part === "..")) {
    throw new Error(
      `E2E_REMOTE_DIR must be a plain home-relative path (got ${JSON.stringify(dir)})`,
    );
  }
  const slowdown = Number(env.E2E_REMOTE_SLOWDOWN || "1");
  if (!Number.isFinite(slowdown) || slowdown <= 0) {
    throw new Error("E2E_REMOTE_SLOWDOWN must be a number above 0");
  }
  const rawKey = env.E2E_REMOTE_SSH_KEY || undefined;
  const sshKey = rawKey?.startsWith("~/") ? join(home, rawKey.slice(2)) : rawKey;
  // No whitespace: `rsync -e` splits its command on it.
  if (sshKey !== undefined && /\s/.test(sshKey)) {
    throw new Error("E2E_REMOTE_SSH_KEY must not contain whitespace");
  }
  return {
    host,
    udids,
    ...(sshKey === undefined ? {} : { sshKey }),
    dir,
    slowdown,
    remoteOnly,
  };
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** The one way a script reaches the remote shell: `sh -c '<script>' sh <args>`. */
export function remoteCommand(script: string, args: readonly string[]): string {
  return ["sh", "-c", shellQuote(script), "sh", ...args.map(shellQuote)].join(" ");
}

export function sshOptions(config: RemoteConfig): string[] {
  const options = [
    "BatchMode=yes",
    "ConnectTimeout=10",
    "ServerAliveInterval=15",
    "ServerAliveCountMax=4",
  ].flatMap((option) => ["-o", option]);
  if (config.sshKey !== undefined) {
    options.push("-i", config.sshKey, "-o", "IdentitiesOnly=yes");
  }
  return options;
}

export function sshArgv(config: RemoteConfig, script: string, args: readonly string[]): string[] {
  return ["ssh", ...sshOptions(config), config.host, remoteCommand(script, args)];
}

/** `GIT_SSH_COMMAND` is read by a shell, so every part is quoted. */
export function gitSshCommand(config: RemoteConfig): string {
  return ["ssh", ...sshOptions(config).map(shellQuote)].join(" ");
}

export const SNAPSHOT_REF = "refs/e2e/snapshot";

export function pushArgv(config: RemoteConfig, sha: string): string[] {
  return ["git", "push", "-f", `${config.host}:${config.dir}`, `${sha}:${SNAPSHOT_REF}`];
}

export function rsyncArgv(
  config: RemoteConfig,
  from: string,
  to: string,
  extra: readonly string[] = [],
): string[] {
  return ["rsync", "-a", ...extra, "-e", ["ssh", ...sshOptions(config)].join(" "), from, to];
}

/** Outside any checkout: one lock per host, whatever tree is gating it. */
const LOCK_DIR = "$HOME/.tentacle-e2e/sim.lock";

export function removeLockCommand(config: RemoteConfig): string {
  return ["ssh", ...sshOptions(config), config.host, shellQuote(`rm -rf "${LOCK_DIR}"`)].join(" ");
}

export function lockOwner(owner: {
  hostname: string;
  pid: number;
  runId: number;
  at: Date;
}): string {
  return `host=${owner.hostname} pid=${owner.pid} run=${owner.runId} at=${owner.at.toISOString()}`;
}

/**
 * The lock's holder: it lives as long as its stdin. `cat` runs in the
 * background so a signal's trap fires at once, not after the next EOF.
 */
export const LOCK_SCRIPT = `lock="${LOCK_DIR}"
mkdir -p "$HOME/.tentacle-e2e" || exit 1
if ! mkdir "$lock" 2>/dev/null; then
  [ -d "$lock" ] || { echo "cannot create $lock" >&2; exit 1; }
  echo "busy: $(cat "$lock/owner" 2>/dev/null || echo unknown)"
  exit 3
fi
reader=
trap 'kill $reader 2>/dev/null; rm -rf "$lock"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
printf '%s\\n' "$1" > "$lock/owner" || exit 1
if command -v caffeinate >/dev/null 2>&1; then caffeinate -i -w $$ >/dev/null 2>&1 & fi
exec 3<&0
cat <&3 >/dev/null 2>&1 &
reader=$!
echo locked
wait "$reader"`;

/** The host's own PATH / JAVA_HOME: they live on the host, never in the repo. */
const HOST_ENV = 'if [ -f "$HOME/.tentacle-e2e/env.sh" ]; then . "$HOME/.tentacle-e2e/env.sh"; fi';

/** $1 = the home-relative dir. Prints its absolute path. */
export const INIT_SCRIPT = `${HOST_ENV}
cd "$HOME" || exit 1
if [ ! -e "$1" ]; then
  git init -q "$1" && : > "$1/.git/tentacle-e2e" || exit 1
elif [ ! -f "$1/.git/tentacle-e2e" ]; then
  echo "$HOME/$1 exists and is not a tentacle-e2e checkout (no .git/tentacle-e2e): refusing" >&2
  exit 1
fi
cd "$1" && pwd -P`;

/** $1 = the absolute dir, $2 = the pushed commit. No `-x`: node_modules stays. */
export const CHECKOUT_SCRIPT = `${HOST_ENV}
cd "$1" || exit 1
[ -f .git/tentacle-e2e ] || exit 1
git checkout -qf --detach "$2" && git clean -qfd && bun install --frozen-lockfile`;

/** $1 = the absolute dir, the rest = `run.ts` args. */
export const PREFLIGHT_SCRIPT = `${HOST_ENV}
cd "$1" || exit 2
shift
exec bun apps/mobile/e2e/run.ts "$@"`;

/**
 * Like `PREFLIGHT_SCRIPT`, but the run is TERMed when stdin closes (the ssh
 * channel went away). A background job's stdin is /dev/null, hence fd 3.
 *
 * `set -m`: each job LEADS a process group (the Mac's `sh` is bash, which does
 * so without a tty). `run.ts` reaps only during a flow attempt, so at any other
 * moment a TERM would orphan `serve`: however the run ended, what is left in
 * its group is TERMed — KILLed after 5 s — before this script ends. A flow
 * attempt leads its own group; `run.ts`'s reap handler takes that one.
 */
export const RUN_SCRIPT = `${HOST_ENV}
cd "$1" || exit 2
shift
set -m
exec 3<&0
bun apps/mobile/e2e/run.ts "$@" </dev/null 3<&- &
run=$!
( cat <&3 >/dev/null; kill -TERM "$run" ) >/dev/null 2>&1 &
watch=$!
wait "$run" 2>/dev/null; code=$?
kill "$watch" 2>/dev/null
if kill -TERM -- "-$run" 2>/dev/null; then
  n=0
  while kill -0 -- "-$run" 2>/dev/null; do
    if [ "$n" -ge 50 ]; then kill -KILL -- "-$run" 2>/dev/null; break; fi
    n=$((n + 1))
    sleep 0.1
  done
fi
exit "$code"`;

export const MKDIR_SCRIPT = 'mkdir -p "$1"';
export const REMOVE_SCRIPT = 'rm -rf "$1"';

export function remoteAppDir(dir: string): string {
  return `${dir}/.tentacle/tmp/e2e-remote/tentacle.app`;
}

/** ABSOLUTE: the child's `serve` runs with its run dir as cwd. */
export function remoteShardOf(dir: string, runId: number): string {
  return `${dir}/.tentacle/tmp/e2e-mobile/${runId}`;
}

export function shardRunArgs(options: {
  dir: string;
  udid: string;
  app: string;
  flows: readonly string[];
  runId: number;
  flowTimeoutS: number | undefined;
}): string[] {
  return [
    options.dir,
    "--udid",
    options.udid,
    "--app",
    options.app,
    "--only",
    options.flows.join(","),
    "--shard-of",
    remoteShardOf(options.dir, options.runId),
    "--prebuilt",
    ...(options.flowTimeoutS === undefined ? [] : ["--flow-timeout", String(options.flowTimeoutS)]),
  ];
}

export function preflightArgs(
  dir: string,
  udids: readonly string[],
  only: IosMajor | undefined,
  /** False when that host builds the app (remote-only): it needs CocoaPods. */
  prebuilt: boolean,
): string[] {
  return [
    dir,
    "--preflight-only",
    ...(prebuilt ? ["--prebuilt"] : []),
    "--udid",
    udids.join(","),
    ...(only === undefined ? [] : ["--ios", String(only)]),
  ];
}

/** The remote prepare child's run dir (build logs), ABSOLUTE like a shard's. */
export function remotePrepareDir(dir: string, runId: number): string {
  return `${remoteShardOf(dir, runId)}/prepare`;
}

/** The remote prepare child: Swift suite, boot, build or cache hit, one `app-path:`. */
export function prepareArgs(options: {
  dir: string;
  udid: string;
  runId: number;
  only: IosMajor | undefined;
  noAppCache: boolean;
}): string[] {
  return [
    options.dir,
    "--prepare",
    remotePrepareDir(options.dir, options.runId),
    "--udid",
    options.udid,
    ...(options.only === undefined ? [] : ["--ios", String(options.only)]),
    ...(options.noAppCache ? ["--no-app-cache"] : []),
  ];
}

/** The line a prepare child prints last when its app is installed. */
export const APP_PATH_PREFIX = "app-path: ";

/** The app the prepare child reported: its LAST `app-path:` line, whole lines only. */
export function parseAppPath(output: string): string | undefined {
  const lines = output.split("\n").filter((line) => line.startsWith(APP_PATH_PREFIX));
  return lines.at(-1)?.slice(APP_PATH_PREFIX.length);
}

/** Absolute and plain: a shard hands it to the remote shell as `--app`. */
const SAFE_APP = /^\/[\w./-]+\.app$/;

/**
 * What a prepare child's end means here. A lost connection or a kill (255,
 * `null`) is 3: the build did not finish, and with no local simulator there is
 * nothing to fall back to. A finished one without a usable app is 1 (as the
 * local path's "no .app path"); any other code keeps its meaning.
 */
export function prepareCode(code: number | null, appPath: string | undefined): number {
  if (code === null || code === 255) {
    return 3;
  }
  if (code === 0 && (appPath === undefined || !SAFE_APP.test(appPath))) {
    return 1;
  }
  return code;
}

/** Where each step of a parallel gate runs — the ONE place its mode is decided. */
export interface GateSteps {
  /** The local device check and `missingPrerequisites`. */
  readonly localChecks: boolean;
  readonly swift: "local" | "remote";
  /** "local+copy": built here, rsynced to the remote (the mixed form). */
  readonly app: "local" | "local+copy" | "remote";
  /** No `hosts` for the split: the perf flow may land on any shard. */
  readonly perfAnywhere: boolean;
  /** The remote preflight skips CocoaPods (it does not build). */
  readonly preflightPrebuilt: boolean;
}

export function gateSteps(options: { local: number; remote?: RemoteConfig }): GateSteps {
  const { local, remote } = options;
  if (remote?.remoteOnly === true) {
    if (local > 0) {
      throw new Error("--remote-only takes no local simulator");
    }
    return {
      localChecks: false,
      swift: "remote",
      app: "remote",
      perfAnywhere: true,
      preflightPrebuilt: false,
    };
  }
  return {
    localChecks: true,
    swift: "local",
    app: remote === undefined ? "local" : "local+copy",
    perfAnywhere: remote === undefined,
    preflightPrebuilt: true,
  };
}

/** Resolved on THIS host: the env does not cross ssh. */
export function flowTimeoutOf(flag: number | undefined, env: Env): number | undefined {
  if (flag !== undefined) {
    return flag;
  }
  const value = Number(env.E2E_FLOW_TIMEOUT_S);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** A fetched summary points at remote dirs; make its reds point at the copies. */
export function rebaseResults(
  results: readonly FlowResult[],
  from: string,
  to: string,
): readonly FlowResult[] {
  return results.map((result) =>
    result.outDir === from || result.outDir?.startsWith(`${from}/`)
      ? { ...result, outDir: `${to}${result.outDir.slice(from.length)}` }
      : result,
  );
}

/**
 * Whether a shard's child finished by itself (a verdict or a refused
 * prerequisite). Anything else — ssh lost (255), killed, interrupted, a failed
 * install — may leave a run still alive on the remote: its dir must stay.
 */
export function childEndedNormally(code: number | null): boolean {
  return code === 0 || code === 1 || code === 2;
}

/**
 * ssh's own 255 (connection lost) is a red, not a build failure; a shard whose
 * results could not be fetched is never green. Other codes keep their meaning.
 */
export function remoteChildCode(code: number | null, fetched: boolean): number | null {
  if (code === 255 || (code === 0 && !fetched)) {
    return 1;
  }
  return code;
}
