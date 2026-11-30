/**
 * The win32 kill-tree primitive: ONE Job Object per spawned command
 * (docs/feat/windows-shell.md D3), and the `taskkill` fallback when one cannot
 * be made (D5). This is the only module in `@tentacle/exec` that talks to
 * `kernel32.dll`, and it loads it LAZILY on the first `armJob` of a win32
 * process — importing this module on macOS/Linux (or on a Windows host that
 * never runs a command) opens nothing.
 *
 * Why a job object and not `taskkill /T`: an orphan's parent is gone, so a
 * parent-pid walk cannot reach a command that backgrounded `cmd &` and exited
 * — the very "lingering group" semantics `process-group.ts` keeps on POSIX.
 * A job holds its members by ASSIGNMENT, so `TerminateJobObject` reaches them
 * all, and `KILL_ON_JOB_CLOSE` makes the OS kill the whole tree when tentacle
 * dies (even a hard kill, where no handler runs).
 *
 * Assignment is not retroactive: Windows adds a process's FUTURE children to
 * its job, so `armJob` must run immediately after the spawn: a child the shell
 * forked BEFORE the assignment stays outside the job (docs/feat/windows-shell.md,
 * failure mode "assign races a fast grandchild").
 *
 * Every call returns a boolean/number; failure never throws (the caller falls
 * back, it does not crash).
 */
import { FFIType, dlopen, ptr } from "bun:ffi";

/** An armed job object (an opaque HANDLE) — see `armJob`. */
export interface WinJob {
  readonly handle: unknown;
}

const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION = 1;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9;
/** `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`: closing the last handle kills every member. */
const LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
const PROCESS_SET_QUOTA = 0x0100;
const PROCESS_TERMINATE = 0x0001;
/** `sizeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)` — the same on x64 and arm64. */
const EXTENDED_LIMIT_BYTES = 144;
/** `LimitFlags` is the third DWORD field (`LARGE_INTEGER`, `LARGE_INTEGER`, `DWORD`). */
const LIMIT_FLAGS_OFFSET = 16;
/** `sizeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION)`: 4×`LARGE_INTEGER` + 4×`DWORD`. */
const ACCOUNTING_BYTES = 48;
/** `ActiveProcesses`, the third of those DWORDs. */
const ACTIVE_PROCESSES_OFFSET = 40;

/** The `kernel32` symbols we bind — one call shape each, all plain integers/handles. */
interface Kernel32 {
  CreateJobObjectW(attributes: null, name: null): unknown;
  SetInformationJobObject(job: unknown, infoClass: number, info: unknown, length: number): number;
  OpenProcess(access: number, inherit: number, pid: number): unknown;
  AssignProcessToJobObject(job: unknown, process: unknown): number;
  TerminateJobObject(job: unknown, exitCode: number): number;
  QueryInformationJobObject(
    job: unknown,
    infoClass: number,
    info: unknown,
    length: number,
    returned: null,
  ): number;
  CloseHandle(handle: unknown): number;
}

const DEFS = {
  CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
  SetInformationJobObject: {
    args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32],
    returns: FFIType.i32,
  },
  OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
  AssignProcessToJobObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  TerminateJobObject: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  QueryInformationJobObject: {
    args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr],
    returns: FFIType.i32,
  },
  CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
} as const;

let kernel: Kernel32 | null | undefined;

/** `kernel32.dll`, opened once on first use; `undefined` anywhere but win32. */
function kernel32(): Kernel32 | undefined {
  if (kernel === undefined) {
    kernel = null;
    if (process.platform === "win32") {
      try {
        kernel = dlopen("kernel32.dll", DEFS).symbols as unknown as Kernel32;
      } catch {
        kernel = null;
      }
    }
  }
  return kernel ?? undefined;
}

/**
 * Create a `KILL_ON_JOB_CLOSE` job and put `pid` in it. The handle is NOT
 * inheritable (`CreateJobObjectW`'s default `SECURITY_ATTRIBUTES`), so no child
 * can keep the job — and so its kill — alive past us.
 *
 * `undefined` means "no job": the caller takes the `taskkill` fallback. Call it
 * immediately after the spawn (see the module comment).
 */
export function armJob(pid: number): WinJob | undefined {
  const k = kernel32();
  if (k === undefined) {
    return undefined;
  }
  const handle = k.CreateJobObjectW(null, null);
  if (!handle) {
    return undefined;
  }
  const info = new Uint8Array(EXTENDED_LIMIT_BYTES);
  new DataView(info.buffer).setUint32(LIMIT_FLAGS_OFFSET, LIMIT_KILL_ON_JOB_CLOSE, true);
  const set =
    k.SetInformationJobObject(
      handle,
      JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
      ptr(info),
      EXTENDED_LIMIT_BYTES,
    ) !== 0;
  const processHandle = set ? k.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) : null;
  let assigned = false;
  if (processHandle) {
    try {
      assigned = k.AssignProcessToJobObject(handle, processHandle) !== 0;
    } finally {
      k.CloseHandle(processHandle);
    }
  }
  if (!assigned) {
    k.CloseHandle(handle);
    return undefined;
  }
  return { handle };
}

/** Kill every process in the job (immediate and hard: win32 has no SIGTERM, D6). */
export function terminateJob(job: WinJob): boolean {
  const k = kernel32();
  return k !== undefined && k.TerminateJobObject(job.handle, 1) !== 0;
}

/** How many processes the job still holds (`-1` if the query failed). */
export function jobActiveProcesses(job: WinJob): number {
  const k = kernel32();
  if (k === undefined) {
    return -1;
  }
  const buf = new Uint8Array(ACCOUNTING_BYTES);
  const ok = k.QueryInformationJobObject(
    job.handle,
    JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION,
    ptr(buf),
    ACCOUNTING_BYTES,
    null,
  );
  if (ok === 0) {
    return -1;
  }
  return new DataView(buf.buffer).getUint32(ACTIVE_PROCESSES_OFFSET, true);
}

/** Close the job's handle: an empty job dies here; a non-empty one dies WITH it. */
export function closeJob(job: WinJob): void {
  kernel32()?.CloseHandle(job.handle);
}

/**
 * The win32 primitives the registry below drives, in one shape so a test can
 * replace them (`win-job.test.ts`): the FFI calls plus the D5 `taskkill`
 * fallback. `winJobOps` is the real one.
 */
export interface WinJobOps {
  /** Create a job and put `pid` in it; `undefined` when no job can be made. */
  armJob(pid: number): WinJob | undefined;
  activeProcesses(job: WinJob): number;
  terminate(job: WinJob): boolean;
  close(job: WinJob): void;
  taskkill(pid: number): boolean;
}

/** One tracked kill unit: its job (or `null`: the D5 fallback) and whose it is. */
interface WinJobUnit {
  readonly job: WinJob | null;
  readonly pid: number;
}

/**
 * The win32 kill units, one per tracked command (D3), and the reference that
 * addresses one.
 *
 * Keyed by an opaque REF, not by pid: a win32 pid is recyclable as soon as its
 * process object's last handle closes — while a command it led can still hold
 * orphans in job A. A pid key would then let a later command's `track`
 * overwrite A's entry, leaking A's job and making a stop of A terminate the
 * NEW command's tree instead (Review round 1, finding 2). A ref is never
 * reused, so it can only ever address the unit it was handed out for; a
 * released one is refused, never misdirected.
 */
export class WinJobRegistry {
  private readonly units = new Map<number, WinJobUnit>();
  private nextRef = 1;

  constructor(private readonly ops: WinJobOps) {}

  /** Arm a kill unit for `pid` now (assignment is not retroactive) and return its ref. */
  track(pid: number): number {
    const ref = this.nextRef++;
    this.units.set(ref, { job: this.ops.armJob(pid) ?? null, pid });
    return ref;
  }

  /** Whether `ref` is a unit we still hold (a stale or foreign ref is not). */
  has(ref: number): boolean {
    return this.units.has(ref);
  }

  /** Kill the unit's whole tree: the job, or the D5 `taskkill` of its pid. */
  kill(ref: number): boolean {
    const unit = this.units.get(ref);
    if (unit === undefined) {
      return false;
    }
    if (unit.job === null) {
      return this.ops.taskkill(unit.pid);
    }
    // A job the query CONFIRMS empty has nothing left to kill, and
    // `TerminateJobObject` would still succeed on it — reporting a kill that
    // never happened. Answer as POSIX `ESRCH` does ("signalled nothing"), which
    // is what makes a stop of an already-finished command honest: win32's
    // accounting can list a just-exited leader for a moment, so the unit may be
    // kept "lingering" with nothing behind it (measured natively, Review round 2).
    // "Cannot tell" (`-1`) is not empty: it attempts the kill, the conservative way.
    return this.ops.activeProcesses(unit.job) === 0 ? false : this.ops.terminate(unit.job);
  }

  /**
   * Whether the unit still holds processes. No job: unanswerable → not alive
   * (D5's stated gap). A failed query counts as ALIVE, as POSIX `EPERM` does: the
   * caller then keeps the unit instead of CLOSING a job whose close would kill a
   * tree we could not see.
   */
  active(ref: number): boolean {
    const unit = this.units.get(ref);
    if (unit === undefined || unit.job === null) {
      return false;
    }
    return this.ops.activeProcesses(unit.job) !== 0;
  }

  /** Forget the unit; an empty job's handle is closed (a non-empty one dies with it). */
  untrack(ref: number): void {
    const unit = this.units.get(ref);
    if (unit === undefined) {
      return;
    }
    this.units.delete(ref);
    if (unit.job !== null) {
      this.ops.close(unit.job);
    }
  }
}

/** The real primitives (see `WinJobOps`). */
export const winJobOps: WinJobOps = {
  armJob,
  activeProcesses: jobActiveProcesses,
  terminate: terminateJob,
  close: closeJob,
  taskkill: taskkillTree,
};

/**
 * The D5 fallback: kill `pid`'s tree with `%SystemRoot%\System32\taskkill.exe`,
 * by absolute path, argv carrying nothing but the pid, and an env holding only
 * `SystemRoot` — a third-party binary gets the flags and the pid, never a
 * secret out of tentacle's environment.
 *
 * Synchronous on purpose: it is also the process-exit net (`process.on("exit")`
 * cannot await).
 */
export function taskkillTree(pid: number): boolean {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const exe = `${systemRoot}\\System32\\taskkill.exe`;
  try {
    const r = Bun.spawnSync([exe, "/T", "/F", "/PID", String(pid)], {
      env: { SystemRoot: systemRoot },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    return r.exitCode === 0;
  } catch {
    return false;
  }
}
