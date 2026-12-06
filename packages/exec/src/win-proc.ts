/**
 * Process identity on win32: is `pid` alive, and WHEN did it start (the stranger
 * proof against pid reuse — the Windows counterpart of `/proc/<pid>/stat` field
 * 22 and `ps -o lstart=`). Same lazy `kernel32.dll` rule as `win-job.ts`: nothing
 * is opened off win32 or before the first call.
 *
 * The decisions are pure (`winProcStat`, `fileTimeToEpochMs`) over an injectable
 * `WinProcApi`, so every branch is tested on any host.
 *
 * Conservative direction (docs/fix/windows-native-fails.md S2): a process that
 * exists but cannot be opened (another user's, elevated) is ALIVE with an
 * unknown start — never «gone», because «gone» lets a caller sweep a lock,
 * steal a run or delete a workload.
 */
import { FFIType, dlopen, ptr } from "bun:ffi";

/** `GetExitCodeProcess` answers this while the process still runs. */
export const STILL_ACTIVE = 259;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
/** 100 ns ticks between 1601-01-01 (FILETIME epoch) and 1970-01-01, in ms. */
const FILETIME_EPOCH_OFFSET_MS = 11_644_473_600_000n;

export interface WinProcStat {
  /** `R` = running (win32 has no zombie state a caller must tell apart). */
  readonly state: string | undefined;
  /** The creation instant in epoch ms, one token; absent when it cannot be read. */
  readonly start: string | undefined;
}

/** The four kernel32 operations the decision needs. Handles are opaque. */
export interface WinProcApi {
  /** `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)`; `undefined` on failure. */
  open(pid: number): unknown | undefined;
  /** `GetExitCodeProcess`; `undefined` when the call failed. */
  exitCode(handle: unknown): number | undefined;
  /** `GetProcessTimes` creation FILETIME (100 ns ticks since 1601); `undefined` on failure. */
  creationFileTime(handle: unknown): bigint | undefined;
  close(handle: unknown): void;
}

/** A FILETIME (100 ns ticks since 1601-01-01 UTC) as epoch milliseconds. */
export function fileTimeToEpochMs(fileTime: bigint): number {
  return Number(fileTime / 10_000n - FILETIME_EPOCH_OFFSET_MS);
}

/**
 * `pid`'s state and start on win32; `undefined` when it is gone. `exists` is the
 * fallback when `open` fails: it answers "does the pid exist at all" (the real
 * one is `process.kill(pid, 0)`, EPERM = exists but denied).
 */
export function winProcStat(
  pid: number,
  api: WinProcApi,
  exists: (pid: number) => boolean,
): WinProcStat | undefined {
  const handle = api.open(pid);
  if (handle === undefined) {
    // Denied (another user's / elevated) still EXISTS: alive, start unknown.
    return exists(pid) ? { state: "R", start: undefined } : undefined;
  }
  try {
    const code = api.exitCode(handle);
    if (code !== undefined && code !== STILL_ACTIVE) {
      // Exited, but a handle is held somewhere: gone.
      return undefined;
    }
    const created = api.creationFileTime(handle);
    return {
      state: "R",
      start: created === undefined ? undefined : String(fileTimeToEpochMs(created)),
    };
  } finally {
    api.close(handle);
  }
}

/** `process.kill(pid, 0)`: it throws ESRCH for no such pid, EPERM for one we may not signal. */
export function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
}

interface Kernel32Proc {
  OpenProcess(access: number, inherit: number, pid: number): unknown;
  GetExitCodeProcess(handle: unknown, out: unknown): number;
  GetProcessTimes(
    handle: unknown,
    creation: unknown,
    exit: unknown,
    kernel: unknown,
    user: unknown,
  ): number;
  CloseHandle(handle: unknown): number;
}

const DEFS = {
  OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
  GetExitCodeProcess: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  GetProcessTimes: {
    args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
    returns: FFIType.i32,
  },
  CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
} as const;

let api: WinProcApi | null | undefined;

/** The real binding, opened once; `undefined` off win32 or when `kernel32.dll` will not load. */
export function realWinProcApi(): WinProcApi | undefined {
  if (api === undefined) {
    api = null;
    if (process.platform === "win32") {
      try {
        const k = dlopen("kernel32.dll", DEFS).symbols as unknown as Kernel32Proc;
        api = {
          open: (pid) => {
            const handle = k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            return handle ? handle : undefined;
          },
          exitCode: (handle) => {
            const out = new Uint8Array(4);
            return k.GetExitCodeProcess(handle, ptr(out)) === 0
              ? undefined
              : new DataView(out.buffer).getUint32(0, true);
          },
          creationFileTime: (handle) => {
            // Four FILETIMEs (creation, exit, kernel, user), 8 bytes each.
            const out = new Uint8Array(32);
            const ok = k.GetProcessTimes(
              handle,
              ptr(out, 0),
              ptr(out, 8),
              ptr(out, 16),
              ptr(out, 24),
            );
            return ok === 0 ? undefined : new DataView(out.buffer).getBigUint64(0, true);
          },
          close: (handle) => {
            k.CloseHandle(handle);
          },
        };
      } catch {
        api = null;
      }
    }
  }
  return api ?? undefined;
}

/**
 * The production entry for `laptopProc` on win32. If `kernel32.dll` cannot be
 * bound, falls back to `process.kill(pid, 0)` liveness with an unknown start
 * (conservative; never throws into a caller).
 */
export function winProc(pid: number): WinProcStat | undefined {
  const real = realWinProcApi();
  if (real === undefined) {
    return pidExists(pid) ? { state: "R", start: undefined } : undefined;
  }
  try {
    return winProcStat(pid, real, pidExists);
  } catch {
    return pidExists(pid) ? { state: "R", start: undefined } : undefined;
  }
}
