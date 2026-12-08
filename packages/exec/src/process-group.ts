import { FFIType, dlopen, ptr } from "bun:ffi";
/**
 * Process groups for spawned shells, and the process-exit net.
 *
 * Every command runs as `<shell> -c …` in its OWN process group (spawned
 * `detached`), so `killGroup` reaches everything the shell started — pipelines,
 * `a && b`, `npm run dev`'s node child — instead of orphaning it to PID 1.
 *
 * Being detached, those groups no longer get the terminal's SIGINT/SIGHUP, so
 * the explicit net below is the ONLY thing that stops a job outliving
 * tentacle: a registry of live pgids that a `process.on("exit")` handler
 * SIGKILLs. That handler must live on the process's MAIN thread — a Worker's
 * exit handler does not run while it holds a live child, nor on
 * `worker.terminate()` (docs/fix/background-process-groups.md, Revision). So:
 *  - on the main thread `trackGroup` registers the pgid and lazily installs the
 *    net once (plus SIGHUP/SIGTERM listeners that route to `process.exit`,
 *    since a listener-less signal ends the process WITHOUT running `exit`);
 *  - in a Worker it only forwards add/remove through `setGroupForwarder`, and
 *    the main thread applies them with `applyGroupMessage`. Same OS process,
 *    so the main can signal the worker's groups.
 * A signal inherited as IGNORED (`nohup tentacle serve`) gets no listener: it
 * must keep being ignored, not become an exit.
 *
 * A group can outlive its leader: `cmd > log 2>&1 &` exits `sh` at once while
 * `cmd` lives on in the group. So the leader's exit only RELEASES the group
 * (`releaseGroup`): an empty group is untracked, a non-empty one stays tracked
 * as "lingering" and is re-probed until it empties. A group with members keeps
 * its pgid, so a lingering pgid is never a recycled one.
 *
 * win32 has no process groups (docs/feat/windows-shell.md D3–D8): the same
 * exports are backed by ONE Job Object per tracked COMMAND (`win-job.ts`),
 * assigned right after the spawn and addressed by a never-reused ref that
 * `trackGroup` returns — never by the pid, which win32 recycles. "Group alive"
 * is the job's `ActiveProcesses`, kill is
 * `TerminateJobObject`, release of an empty job closes the handle — so the
 * lingering semantics above hold unchanged. When no job can be made, the
 * fallback is `taskkill /T /F` while the leader still runs (D5; a leader that
 * already exited leaves its orphans, a stated gap). Handles are process-wide and
 * kill-on-close IS the net, so a Worker arms the job itself instead of
 * forwarding (D8); the SIGHUP/SIGTERM listeners stay POSIX-only (W4 owns win32
 * signals). POSIX behaviour is untouched.
 */
import { isMainThread } from "node:worker_threads";
import { WinJobRegistry, winJobOps } from "./win-job.ts";

/**
 * The identity of one tracked kill unit. POSIX: the pgid itself. win32: an opaque
 * ref from `WinJobRegistry` — a pid is recyclable there, so it must never be the
 * key of a kill unit (docs/feat/windows-shell.md, Review round 1 finding 2).
 */
export type GroupRef = number;

export type GroupOp = "add" | "remove";
/** Carries a worker's group add/remove to the main thread. */
export type GroupForwarder = (op: GroupOp, pgid: number) => void;

/** The object message a worker posts to forward a group (see `cli/worker.ts`). */
export interface JobGroupMessage {
  readonly type: "job-group";
  readonly op: GroupOp;
  readonly pgid: number;
}

/**
 * Whether each signal was inherited as ignored (`nohup`, `trap '' HUP; exec …`).
 * Node/Bun expose no API for a signal's disposition, so ask libc:
 * `sigaction(signum, NULL, &old)`. `sa_handler` is the first field of `struct
 * sigaction` on macOS and glibc (the pod binary is glibc-linked) and `SIG_IGN`
 * is 1. Must run before any JS listener for the signal exists (Bun's own
 * handler then replaces the disposition), hence at module load. Any failure →
 * "not ignored", i.e. install the listener as if there were no probe.
 */
function probeIgnored(signums: readonly number[]): boolean[] {
  try {
    const libc = process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";
    const { symbols, close } = dlopen(libc, {
      sigaction: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    });
    try {
      return signums.map((signum) => {
        const old = new BigUint64Array(32); // ≥ sizeof(struct sigaction) on every libc
        return symbols.sigaction(signum, null, ptr(old)) === 0 && old[0] === 1n;
      });
    } finally {
      close();
    }
  } catch {
    return signums.map(() => false);
  }
}

const isWindows = process.platform === "win32";

// SIGHUP = 1, SIGTERM = 15 on both macOS and Linux.
const [hupIgnored, termIgnored] =
  isMainThread && !isWindows ? probeIgnored([1, 15]) : [false, false];

/** How often lingering groups are re-probed for emptiness. */
export const LINGER_PROBE_MS = 5000;

const live = new Set<number>();
let forwarder: GroupForwarder | null = null;
let netInstalled = false;
/** This thread's released-but-not-empty groups (whoever spawned them probes). */
const lingering = new Set<number>();
/**
 * win32: the kill unit arming each tracked command, keyed by a ref that is never
 * reused (`win-job.ts`; `null` job = the `taskkill` fallback). Process-wide
 * handles, so a Worker's own registry is enough (D8). Built on first use, so a
 * POSIX host never makes one.
 */
let winRegistry: WinJobRegistry | undefined;
function winUnits(): WinJobRegistry {
  winRegistry ??= new WinJobRegistry(winJobOps);
  return winRegistry;
}

let probeTimer: ReturnType<typeof setInterval> | null = null;

/**
 * A pgid we may signal as `-pgid`. Never 0 (our own group) or 1 (`kill(-1)` =
 * every process we can signal), never our own pid, never a non-integer.
 */
function isSignalablePgid(pgid: unknown): pgid is number {
  return Number.isInteger(pgid) && (pgid as number) > 1 && pgid !== process.pid;
}

/**
 * Whether `ref` is a kill unit we may act on: on POSIX a signalable pgid, on
 * win32 a ref this process handed out (so a stale ref, or a bare pid a caller
 * still holds, is refused instead of addressing somebody else's tree).
 */
function isGroupRef(ref: unknown): ref is GroupRef {
  return isWindows ? Number.isInteger(ref) && winUnits().has(ref as number) : isSignalablePgid(ref);
}

/**
 * Kill the whole unit `ref` names. Never throws: a unit already gone (`ESRCH`) or
 * an unknown/invalid ref returns false.
 */
export function killGroup(ref: GroupRef, signal: NodeJS.Signals): boolean {
  if (!isGroupRef(ref)) {
    return false;
  }
  if (isWindows) {
    // Hard and immediate, whatever the signal (D6); a no-job unit (D5) taskkills
    // its pid — the pid is only trustworthy while its leader runs.
    return winUnits().kill(ref);
  }
  try {
    process.kill(-ref, signal);
    return true;
  } catch {
    return false;
  }
}

function killAll(): void {
  for (const ref of live) {
    killGroup(ref, "SIGKILL");
  }
}

/** Callers that own the stop signals right now (`holdSignalExit`). */
let signalHolds = 0;

/**
 * Whoever holds this owns SIGHUP/SIGTERM: while held, and while the holder (or
 * anyone) listens too, the net below does not exit on them — the owner must
 * finish its own work (a `serve` stop, a TUI taking its apps offline) and then
 * exit, which still runs the `exit` net. With no other listener the net exits
 * as ever. Returns the release (idempotent).
 */
export function holdSignalExit(): () => void {
  signalHolds += 1;
  let held = true;
  return () => {
    if (held) {
      held = false;
      signalHolds -= 1;
    }
  };
}

function netExit(signal: NodeJS.Signals, code: number): () => void {
  return () => {
    if (signalHolds > 0 && process.listenerCount(signal) > 1) {
      return;
    }
    process.exit(code);
  };
}

function installNet(): void {
  if (netInstalled) {
    return;
  }
  netInstalled = true;
  // SIGKILL, not TERM: an exit handler is synchronous and cannot wait out a
  // grace period. Orderly shutdown is `BackgroundJobs.dispose()`'s job.
  process.on("exit", killAll);
  if (isWindows) {
    // No SIGHUP/SIGTERM delivery on win32 (W4 owns win32 signals): the job's
    // kill-on-close and the exit handler above are the whole net.
    return;
  }
  // SIGINT is left alone: every mode already routes it to `process.exit`.
  if (!hupIgnored) {
    process.on("SIGHUP", netExit("SIGHUP", 129));
  }
  if (!termIgnored) {
    process.on("SIGTERM", netExit("SIGTERM", 143));
  }
}

/** Register a live kill unit so tentacle's exit kills it; returns its ref. */
export function trackGroup(pid: number): GroupRef | undefined {
  if (!isSignalablePgid(pid)) {
    return undefined;
  }
  if (isWindows) {
    // Arm the job NOW: Windows adds only a job member's FUTURE children, so a
    // delay lets the shell fork its tree out of reach (D3). The ref — not the
    // pid — is what addresses this unit from now on.
    const ref = winUnits().track(pid);
    live.add(ref);
    installNet();
    return ref;
  }
  if (!isMainThread) {
    forwarder?.("add", pid);
    return pid;
  }
  live.add(pid);
  installNet();
  return pid;
}

/** Forget a unit whose leader exited (so the net never hits a recycled one). */
export function untrackGroup(ref: GroupRef): void {
  if (!isGroupRef(ref)) {
    return;
  }
  if (isWindows) {
    live.delete(ref);
    // Released AND empty: closing the handle kills nothing.
    winUnits().untrack(ref);
    return;
  }
  if (!isMainThread) {
    forwarder?.("remove", ref);
    return;
  }
  live.delete(ref);
}

/** Whether the unit still has members. `EPERM` counts as alive (conservative). */
function groupAlive(ref: GroupRef): boolean {
  if (isWindows) {
    // A job answers for its whole tree, orphans included. Without one (D5) the
    // only handle is the leader's pid, and this is asked only once the leader
    // EXITED — its pid may already be recycled, so the unit counts as empty
    // (never kept, never taskkilled later: the stated orphan gap).
    return winUnits().active(ref);
  }
  try {
    process.kill(-ref, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code !== "ESRCH";
  }
}

/**
 * The leader of `ref` exited: forget the unit if it is empty, else keep it
 * tracked as lingering (children it backgrounded still hold it) until a probe
 * finds it empty.
 */
export function releaseGroup(ref: GroupRef): void {
  if (!isGroupRef(ref)) {
    return;
  }
  if (!groupAlive(ref)) {
    untrackGroup(ref);
    return;
  }
  lingering.add(ref);
  if (probeTimer === null) {
    probeTimer = setInterval(probeLingering, LINGER_PROBE_MS);
    (probeTimer as unknown as { unref?(): void }).unref?.();
  }
}

/** Untrack every lingering unit that has emptied (run by the probe timer). */
export function probeLingering(): void {
  for (const ref of lingering) {
    if (!groupAlive(ref)) {
      lingering.delete(ref);
      untrackGroup(ref);
    }
  }
  if (lingering.size === 0 && probeTimer !== null) {
    clearInterval(probeTimer);
    probeTimer = null;
  }
}

/** Whether `ref` was released by its leader but still has members. */
export function isLingering(ref: GroupRef): boolean {
  return lingering.has(ref);
}

/** In a Worker: where to send group add/remove (the main thread owns the net). */
export function setGroupForwarder(fn: GroupForwarder | null): void {
  forwarder = fn;
}

/**
 * Main thread: apply a worker's forwarded `job-group` message. Returns true if
 * `data` was one (well-formed or not), so the caller stops routing it; a
 * malformed one is dropped, never turned into a `kill(-0|-1|NaN)`.
 */
export function applyGroupMessage(data: unknown): boolean {
  if (
    typeof data !== "object" ||
    data === null ||
    (data as { type?: unknown }).type !== "job-group"
  ) {
    return false;
  }
  const { op, pgid } = data as { op?: unknown; pgid?: unknown };
  if (!isSignalablePgid(pgid)) {
    return true;
  }
  if (op === "add") {
    trackGroup(pgid);
  } else if (op === "remove") {
    untrackGroup(pgid);
  }
  return true;
}

/** The units the net would kill now (tests). */
export function trackedGroups(): readonly GroupRef[] {
  return [...live];
}
