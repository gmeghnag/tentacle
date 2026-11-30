import { describe, expect, test } from "bun:test";
import { type WinJob, type WinJobOps, WinJobRegistry } from "../src/win-job.ts";

/**
 * The win32 kill-unit registry, driven through injected `kernel32` ops so its
 * logic is proven on macOS/Linux too (docs/feat/windows-shell.md D3/D5, Review
 * round 1 finding 2): a pid is recyclable on win32, so a kill unit must be
 * addressed by the reference `track` handed out, never by the pid.
 */
function fakeKernel(options: { arm: boolean } = { arm: true }) {
  const created: {
    readonly id: number;
    readonly pid: number;
    terminated: boolean;
    closed: boolean;
    active: number;
  }[] = [];
  const taskkilled: number[] = [];
  const ops: WinJobOps = {
    armJob: (pid) => {
      if (!options.arm) {
        return undefined;
      }
      const job = { id: created.length + 1, pid, terminated: false, closed: false, active: 1 };
      created.push(job);
      return { handle: job.id } satisfies WinJob;
    },
    activeProcesses: (job) => byId(job)?.active ?? -1,
    terminate: (job) => {
      const unit = byId(job);
      if (unit === undefined) {
        return false;
      }
      unit.terminated = true;
      unit.active = 0;
      return true;
    },
    close: (job) => {
      const unit = byId(job);
      if (unit !== undefined) {
        unit.closed = true;
      }
    },
    taskkill: (pid) => {
      taskkilled.push(pid);
      return true;
    },
  };
  const byId = (job: WinJob) => created.find((unit) => unit.id === job.handle);
  return { ops, created, taskkilled };
}

describe("WinJobRegistry — one kill unit per tracked command", () => {
  test("a recycled pid gets its OWN unit: killing the first never reaches the second", () => {
    const kernel = fakeKernel();
    const registry = new WinJobRegistry(kernel.ops);
    const first = registry.track(4242); // command A, pid P
    const second = registry.track(4242); // a later command that reused pid P

    expect(first).not.toBe(second);
    expect(kernel.created.map((unit) => unit.pid)).toEqual([4242, 4242]);
    expect(registry.active(first)).toBe(true);
    expect(registry.active(second)).toBe(true);

    expect(registry.kill(first)).toBe(true);
    // A's kill terminated A's job — and only A's: B is still running.
    expect(kernel.created.map((unit) => unit.terminated)).toEqual([true, false]);
    expect(registry.active(second)).toBe(true);
  });

  test("untracking closes that unit's handle only; a released ref is then dead", () => {
    const kernel = fakeKernel();
    const registry = new WinJobRegistry(kernel.ops);
    const first = registry.track(77);
    const second = registry.track(77);

    registry.untrack(first);
    expect(kernel.created.map((unit) => unit.closed)).toEqual([true, false]);
    expect(registry.has(first)).toBe(false);
    // A ref we already released must never address a live unit again (nor a
    // recycled pid's): the kill is refused, not misdirected.
    expect(registry.kill(first)).toBe(false);
    expect(registry.active(first)).toBe(false);
    expect(registry.kill(second)).toBe(true);
  });

  test("no job (D5 fallback): kill is taskkill of that unit's pid, alive is false", () => {
    const kernel = fakeKernel({ arm: false });
    const registry = new WinJobRegistry(kernel.ops);
    const ref = registry.track(9);
    expect(registry.active(ref)).toBe(false);
    expect(registry.kill(ref)).toBe(true);
    expect(kernel.taskkilled).toEqual([9]);
  });

  test("a job the query confirms EMPTY signals nothing: kill is false, no terminate", () => {
    const kernel = fakeKernel();
    const registry = new WinJobRegistry(kernel.ops);
    const ref = registry.track(51);
    const unit = kernel.created[0];
    if (unit === undefined) {
      throw new Error("expected an armed job unit");
    }
    // Measured natively (Review round 2): win32's job accounting can still list
    // a just-exited leader, so `releaseGroup` may keep a genuinely empty unit
    // "lingering" — a kill must then report that it signalled NOTHING, as POSIX
    // `ESRCH` does, not a successful no-op (`TerminateJobObject` on an empty job
    // succeeds, which made `BackgroundJobs.kill` answer true).
    unit.active = 0;
    expect(registry.kill(ref)).toBe(false);
    expect(unit.terminated).toBe(false);
    // "Cannot tell" (-1) still attempts the kill: the conservative direction.
    unit.active = -1;
    expect(registry.kill(ref)).toBe(true);
  });

  test("an unanswerable job query counts as ALIVE, so a release never closes a live tree", () => {
    const kernel = fakeKernel();
    const registry = new WinJobRegistry(kernel.ops);
    const ref = registry.track(31);
    const unit = kernel.created[0];
    if (unit === undefined) {
      throw new Error("expected an armed job unit");
    }
    unit.active = -1; // QueryInformationJobObject failed
    // As POSIX `EPERM`: "cannot tell" must not be read as "empty" — closing the
    // handle of a job that still holds a tree kills it (kill-on-close).
    expect(registry.active(ref)).toBe(true);
  });
});
