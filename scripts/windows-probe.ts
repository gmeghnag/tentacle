/**
 * Native-Windows behaviour probe (docs/feat/windows-ci.md, CI-1).
 *
 * The Windows questions the eval (`docs/eval/windows-support.md`) could not
 * answer without a Windows machine: does `realpathSync.native` agree with
 * `realpathSync`, does a named pipe work with `node:net` and with
 * `Bun.connect`, can we install signal listeners, does `process.kill(pid, 0)`
 * report a dead process as `ESRCH`, can we rename over a file another process
 * holds open, does a `detached` + `unref` grandchild survive its parent, and
 * does `bun:ffi` load `kernel32.dll`. Each probe is one line of output, so the
 * CI job's log IS the finding.
 *
 * It imports only `node:*` / `bun:*` builtins: `bun scripts/windows-probe.ts`
 * works on a fresh clone with no `bun install`.
 *
 * Run: `bun scripts/windows-probe.ts` (exit 1 on any FAIL; SKIP is not a
 * failure). Child roles (`--child <role>`) are internal: the probes spawn this
 * same script as an independent process.
 */
import { FFIType, dlopen } from "bun:ffi";
import { type ChildProcess, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export type ProbeStatus = "pass" | "fail" | "skip";

export interface ProbeContext {
  /** Cleanup, run after the probe passes, throws or times out (LIFO). */
  defer(fn: () => void): void;
}

export interface Probe {
  readonly id: string;
  /** Platforms the probe applies to; absent = every platform. */
  readonly platforms?: readonly string[];
  /** A one-line detail on PASS; throw to FAIL. */
  run(ctx: ProbeContext): Promise<string> | string;
}

export interface ProbeResult {
  readonly id: string;
  readonly status: ProbeStatus;
  readonly detail: string;
}

/**
 * Progress, delivered as it happens (docs/feat/windows-ci.md, review round 1):
 * a probe can kill the process outright (a native panic, `process.kill` of
 * itself) or hang it synchronously (an ffi call), so whatever is already
 * settled must be OUT before the next probe runs, and the last `start` names
 * the probe that hung.
 */
export interface ProbeReporter {
  /** Called right before a probe runs. */
  start?(probe: Probe): void;
  /** Called as each probe settles, in order (a SKIP included). */
  result?(result: ProbeResult): void;
}

/** Default per-probe timeout: a hung probe must not hang the job. */
export const DEFAULT_TIMEOUT_MS = 15_000;

/** How long a spawned helper lives if nobody kills it (never orphaned). */
const CHILD_DEADLINE_MS = 20_000;
/** An in-probe wait; stays under {@link DEFAULT_TIMEOUT_MS} so the runner's
 * timeout remains the backstop, not the normal path. */
const WAIT_MS = 8_000;

const SELF = import.meta.path;

/** One line per probe: never a newline inside a detail (a log line = a result). */
function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, " ").trim();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Poll the very condition the caller then reads, with a THROWING timeout — a
 * deadline, never a fixed sleep as a synchronisation point (AGENTS §9).
 */
async function waitFor(what: string, ready: () => boolean, timeoutMs = WAIT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`${what}: not ready after ${timeoutMs}ms`);
    await delay(20);
  }
}

function tempDir(ctx: ProbeContext, prefix: string): string {
  // The base is CANONICAL (`.native`) on purpose: a Windows CI runner's `TEMP`
  // is the 8.3 short spelling (`C:\Users\RUNNER~1\…`), which `realpathSync`
  // keeps while `.native` expands it — so a dir under the raw `tmpdir()` would
  // pit two spellings of one path against each other, not two answers
  // (docs/fix/ci-test-green.md D1). On POSIX this is a no-op beyond macOS's
  // `/var` → `/private/var`.
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), `tentacle-probe-${prefix}-`));
  ctx.defer(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

function spawnChild(args: readonly string[], detached = false): ChildProcess {
  return spawn(process.execPath, [SELF, "--child", ...args], { detached, stdio: "ignore" });
}

/** Resolves when the child is gone (already-gone included). */
function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once("exit", () => resolve()));
}

function pidOf(child: ChildProcess): number {
  if (child.pid === undefined) throw new Error("the child has no pid");
  return child.pid;
}

let listenSeq = 0;

/**
 * An echo server on the platform's native IPC endpoint: a named pipe on win32,
 * a unix socket in a short-named temp dir elsewhere (`sun_path` is 104 bytes on
 * macOS, so the name must stay short). The name carries the pid, so two probe
 * processes (CI job, owner's PC, the parallel gate) cannot collide.
 */
async function echoServer(ctx: ProbeContext): Promise<string> {
  listenSeq += 1;
  const path =
    process.platform === "win32"
      ? `\\\\.\\pipe\\tentacle-probe-${process.pid}-${listenSeq}`
      : join(tempDir(ctx, "pipe"), "s");
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => socket.write(new Uint8Array(chunk)));
  });
  ctx.defer(() => server.close());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.on("error", () => {});
      resolve();
    });
  });
  return path;
}

/** `node:net` client: write a payload, expect it echoed back. */
function echoViaNet(path: string): Promise<string> {
  const payload = `net-${process.pid}`;
  return new Promise<string>((resolve, reject) => {
    const socket = connect(path);
    let received = "";
    socket.on("error", reject);
    socket.setTimeout(WAIT_MS, () => {
      socket.destroy();
      reject(new Error(`no echo back after ${WAIT_MS}ms`));
    });
    socket.on("data", (chunk) => {
      received += chunk.toString();
      if (received.length >= payload.length) {
        socket.end();
        resolve(received);
      }
    });
    socket.on("connect", () => socket.write(payload));
  });
}

/** `Bun.connect` client over the same endpoint: write a payload, poll the echo. */
async function echoViaBun(path: string): Promise<string> {
  const payload = `bun-${process.pid}`;
  let received = "";
  const socket = await Bun.connect({
    unix: path,
    socket: {
      data(_socket, chunk) {
        received += chunk.toString();
      },
      error(_socket, error) {
        received += ` error ${messageOf(error)}`;
      },
    },
  });
  try {
    socket.write(payload);
    await waitFor("Bun.connect echo", () => received.length >= payload.length);
    return received;
  } finally {
    socket.end();
  }
}

async function probeRealpath(ctx: ProbeContext): Promise<string> {
  const dir = tempDir(ctx, "realpath");
  const viaNode = realpathSync(dir);
  const viaNative = realpathSync.native(dir);
  // Windows paths are case-insensitive and may mix separators.
  const normalize = (path: string) =>
    process.platform === "win32" ? path.replaceAll("\\", "/").toLowerCase() : path;
  if (normalize(viaNode) !== normalize(viaNative)) {
    throw new Error(`realpathSync ${viaNode} !== realpathSync.native ${viaNative}`);
  }
  return `realpathSync and .native agree: ${viaNode}${tmpdirSpelling(normalize)}`;
}

/**
 * D2 (docs/fix/ci-test-green.md): the two APIs disagree about a SHORT-NAME
 * (8.3) path, and a Windows CI runner's `TEMP` is exactly that — a real
 * Windows fact the product has not been designed for (a follow-up, not this
 * CI fix). Said out loud here, never failed on: the probe's question is
 * whether they agree on a canonical path.
 */
function tmpdirSpelling(normalize: (path: string) => string): string {
  if (process.platform !== "win32") return "";
  const base = tmpdir();
  const viaNode = realpathSync(base);
  const viaNative = realpathSync.native(base);
  return normalize(viaNode) === normalize(viaNative)
    ? ` · tmpdir ${base} is canonical`
    : ` · tmpdir ${viaNode} is a SHORT NAME (8.3); .native gives ${viaNative}`;
}

async function probeNetPipe(ctx: ProbeContext): Promise<string> {
  const path = await echoServer(ctx);
  const echoed = await echoViaNet(path);
  if (!echoed.endsWith(String(process.pid))) throw new Error(`unexpected echo ${echoed}`);
  return `node:net echoed ${echoed} over ${path}`;
}

async function probeBunConnectPipe(ctx: ProbeContext): Promise<string> {
  const path = await echoServer(ctx);
  const echoed = await echoViaBun(path);
  if (!echoed.endsWith(String(process.pid))) throw new Error(`unexpected echo ${echoed}`);
  return `Bun.connect echoed ${echoed} over ${path}`;
}

function signalProbe(signal: NodeJS.Signals): Probe {
  return {
    id: `signal-${signal}`,
    run: () => {
      const handler = () => {};
      // Installation only, never delivery: the job must not die of a real signal.
      process.on(signal, handler);
      process.off(signal, handler);
      return `${signal} listener installed and removed`;
    },
  };
}

async function probeKill0Live(ctx: ProbeContext): Promise<string> {
  const child = spawnChild(["sleeper", String(CHILD_DEADLINE_MS)]);
  ctx.defer(() => child.kill("SIGKILL"));
  const pid = pidOf(child);
  try {
    process.kill(pid, 0);
  } catch (error) {
    throw new Error(`process.kill(${pid}, 0) on a running child threw: ${messageOf(error)}`);
  }
  return `process.kill(${pid}, 0) on a running child did not throw`;
}

async function probeKill0Dead(ctx: ProbeContext): Promise<string> {
  const child = spawnChild(["sleeper", String(CHILD_DEADLINE_MS)]);
  ctx.defer(() => child.kill("SIGKILL"));
  const pid = pidOf(child);
  child.kill("SIGKILL");
  await exited(child);
  try {
    process.kill(pid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ESRCH") {
      throw new Error(`expected ESRCH from a dead pid, got ${String(code)}: ${messageOf(error)}`);
    }
    return `process.kill(${pid}, 0) on the exited child throws ${code}`;
  }
  throw new Error(`process.kill(${pid}, 0) on an exited child did not throw`);
}

/**
 * `rename` over a file another process holds open — the platform truth the
 * persistence layer's bounded retry rests on (docs/feat/windows-persistence-fs.md):
 * POSIX renames over the open file at once; win32 refuses (`EPERM`) while the
 * handle is open, leaves the target UNCHANGED and the staged temp in place, and
 * the SAME rename lands once the holder is gone.
 */
async function probeRenameOverOpen(ctx: ProbeContext): Promise<string> {
  const dir = tempDir(ctx, "rename");
  const target = join(dir, "target.txt");
  const ready = join(dir, "ready");
  writeFileSync(target, "old content");
  const holder = spawnChild(["holder", target, ready, String(CHILD_DEADLINE_MS)]);
  ctx.defer(() => holder.kill("SIGKILL"));
  // The holder opens the file, THEN says it is ready: no fixed sleep.
  await waitFor("holder open", () => existsSync(ready));
  const staged = join(dir, "staged.txt");
  writeFileSync(staged, "new content");
  let failure: unknown = null;
  try {
    renameSync(staged, target);
  } catch (error) {
    failure = error;
  }
  const win32 = process.platform === "win32";
  if (!win32) {
    if (failure !== null) {
      throw new Error(`POSIX must rename over an open file, but it threw: ${messageOf(failure)}`);
    }
    const body = readFileSync(target, "utf8");
    if (body !== "new content") throw new Error(`after the rename the target reads ${body}`);
    return `POSIX renames over an open file at once, target reads ${body}`;
  }
  if (failure === null) {
    throw new Error("win32 renamed over a file another process holds open");
  }
  const code = (failure as NodeJS.ErrnoException).code;
  if (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") {
    throw new Error(`expected EPERM from a rename over a held file, got ${String(code)}`);
  }
  const kept = readFileSync(target, "utf8");
  if (kept !== "old content") {
    throw new Error(`a failed rename CHANGED the target: it reads ${kept}`);
  }
  if (!existsSync(staged)) throw new Error("a failed rename consumed the staged temp");
  // The holder goes; the same rename then lands — a bounded retry is a clean
  // re-attempt with no partial state (the retry itself is `renameReplacing`).
  holder.kill("SIGKILL");
  await exited(holder);
  let landed = false;
  for (let attempt = 0; attempt < 100 && !landed; attempt++) {
    try {
      renameSync(staged, target);
      landed = true;
    } catch {
      await delay(10);
    }
  }
  if (!landed) throw new Error("the rename never landed after the holder closed");
  const body = readFileSync(target, "utf8");
  if (body !== "new content") throw new Error(`after the retry the target reads ${body}`);
  return `win32 refuses with ${String(code)} while held (target unchanged), and the same rename lands once the holder closes`;
}

async function probeSpawnDetached(ctx: ProbeContext): Promise<string> {
  const dir = tempDir(ctx, "spawn");
  const marker = join(dir, "marker.txt");
  const go = join(dir, "go");
  const intermediate = spawnChild(["intermediate", marker, go]);
  ctx.defer(() => intermediate.kill("SIGKILL"));
  await exited(intermediate);
  // The intermediate is gone; only now may the grandchild act.
  writeFileSync(go, "go");
  await waitFor("grandchild marker", () => existsSync(marker));
  return `grandchild wrote its marker after the intermediate exited: ${readFileSync(marker, "utf8")}`;
}

const ffiKernel32: Probe = {
  id: "ffi-kernel32",
  platforms: ["win32"],
  run: () => {
    const kernel32 = dlopen("kernel32.dll", {
      GetCurrentProcessId: { args: [], returns: FFIType.u32 },
    });
    try {
      const pid = kernel32.symbols.GetCurrentProcessId();
      if (pid !== process.pid) {
        throw new Error(`GetCurrentProcessId() = ${String(pid)}, expected ${process.pid}`);
      }
      return `GetCurrentProcessId() = ${String(pid)}`;
    } finally {
      kernel32.close();
    }
  },
};

/** The probes, in the order docs/feat/windows-ci.md lists them. */
export const PROBES: readonly Probe[] = [
  { id: "realpath", run: probeRealpath },
  { id: "net-pipe", run: probeNetPipe },
  { id: "bun-connect-pipe", run: probeBunConnectPipe },
  signalProbe("SIGINT"),
  signalProbe("SIGTERM"),
  signalProbe("SIGHUP"),
  signalProbe("SIGBREAK"),
  { id: "kill0-live", run: probeKill0Live },
  { id: "kill0-dead", run: probeKill0Dead },
  { id: "rename-over-open", run: probeRenameOverOpen },
  { id: "spawn-detached", run: probeSpawnDetached },
  ffiKernel32,
];

/** Run one probe: its cleanup runs after pass, throw AND timeout. */
async function runOne(probe: Probe, timeoutMs: number): Promise<ProbeResult> {
  const cleanups: Array<() => void> = [];
  const ctx: ProbeContext = { defer: (fn) => cleanups.push(fn) };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
    });
    const detail = await Promise.race([Promise.resolve().then(() => probe.run(ctx)), timeout]);
    return { id: probe.id, status: "pass", detail: oneLine(detail) };
  } catch (error) {
    return { id: probe.id, status: "fail", detail: oneLine(messageOf(error)) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    for (const cleanup of cleanups.reverse()) {
      try {
        cleanup();
      } catch {
        // A cleanup must never turn a PASS into a FAIL, not even its own error.
      }
    }
  }
}

/**
 * Run every applicable probe, one result each: a probe that throws or never
 * settles becomes ONE `fail` line, so a broken probe never crashes the script
 * and the next probe still runs. `report` sees each result the moment it
 * settles, so a later crash cannot take the earlier ones with it.
 */
export async function runProbes(
  probes: readonly Probe[],
  platform: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  report: ProbeReporter = {},
): Promise<ProbeResult[]> {
  const results: ProbeResult[] = [];
  for (const probe of probes) {
    let result: ProbeResult;
    if (probe.platforms !== undefined && !probe.platforms.includes(platform)) {
      result = { id: probe.id, status: "skip", detail: `${probe.platforms.join("/")} only` };
    } else {
      report.start?.(probe);
      result = await runOne(probe, timeoutMs);
    }
    results.push(result);
    report.result?.(result);
  }
  return results;
}

export function formatResult(result: ProbeResult): string {
  return `${result.status.toUpperCase()} ${result.id} — ${result.detail}`;
}

export function exitCodeFor(results: readonly ProbeResult[]): number {
  return results.some((result) => result.status === "fail") ? 1 : 0;
}

function headerLine(): string {
  return [
    `tentacle windows probe — ${process.platform} ${process.arch}`,
    `bun ${Bun.version}`,
    `home ${homedir()}`,
    `tmp ${tmpdir()}`,
  ].join(" · ");
}

/**
 * Child roles, each bounded so a parent that dies leaves nothing running:
 * `sleeper` (a live process to signal), `holder` (holds a file open, then says
 * `ready` in a file), `intermediate` (spawns a detached grandchild, exits) and
 * `grandchild` (waits for the `go` file, writes its marker).
 */
async function runChild(args: readonly string[]): Promise<number> {
  const [role, ...rest] = args;
  switch (role) {
    case "sleeper": {
      await delay(Number(rest[0] ?? CHILD_DEADLINE_MS) || CHILD_DEADLINE_MS);
      return 0;
    }
    case "holder": {
      const [target, ready, ms] = rest;
      if (target === undefined || ready === undefined) return 2;
      const fd = openSync(target, "r");
      writeFileSync(ready, "ready");
      await delay(Number(ms) || CHILD_DEADLINE_MS);
      closeSync(fd);
      return 0;
    }
    case "intermediate": {
      const [marker, go] = rest;
      if (marker === undefined || go === undefined) return 2;
      spawnChild(["grandchild", marker, go], true).unref();
      return 0;
    }
    case "grandchild": {
      const [marker, go] = rest;
      if (marker === undefined || go === undefined) return 2;
      try {
        await waitFor("go", () => existsSync(go), CHILD_DEADLINE_MS);
      } catch {
        return 3; // the parent never said go: leave no marker
      }
      writeFileSync(marker, `written by ${process.pid}`);
      return 0;
    }
    default:
      return 2;
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv[0] === "--child") {
    process.exit(await runChild(argv.slice(1)));
  }
  // The header and every settled line are printed as it happens, never at the
  // end: a probe that panics or hangs loses nothing already reported, and the
  // last `start` line on stderr names the probe that never came back.
  console.log(headerLine());
  const results = await runProbes(PROBES, process.platform, DEFAULT_TIMEOUT_MS, {
    start: (probe) => process.stderr.write(`start ${probe.id}\n`),
    result: (result) => console.log(formatResult(result)),
  });
  // An explicit exit: a probe that leaked a handle must not keep us alive.
  process.exit(exitCodeFor(results));
}
