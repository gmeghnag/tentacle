/**
 * docs/feat/shell-wait-and-usage.md B1: `shell_output{ wait_s, until }`.
 * Own small fake controller (emitOutput / exit drive it); waits synchronise on
 * events, never on sleeps; the timeout paths use `wait_s: 0.05`.
 */
import { describe, expect, test } from "bun:test";
import type { BackgroundJob, JobController, SteerWake, ToolContext } from "@tentacle/core";
import { BackgroundJobs, HostExecution } from "../../exec/src/index.ts";
import { shellOutputTool } from "../src/index.ts";

interface FakeJob {
  job: BackgroundJob;
  buffer: string;
}

type Fake = JobController & {
  add(id: string, status?: BackgroundJob["status"]): void;
  emitOutput(id: string, text: string): void;
  exit(id: string, code: number): void;
  counts(): { exit: number; output: number };
  readonly reads: string[];
};

function fakeJobs(withOutput = true): Fake {
  const jobs = new Map<string, FakeJob>();
  const exitL = new Set<(job: BackgroundJob) => void>();
  const outL = new Set<(id: string) => void>();
  const reads: string[] = [];
  const base: Fake = {
    reads,
    add(id, status = "running") {
      jobs.set(id, {
        job: { id, command: "x", startedAt: 0, status, exitCode: status === "running" ? null : 0 },
        buffer: "",
      });
    },
    emitOutput(id, text) {
      const j = jobs.get(id);
      if (j) {
        j.buffer += text;
        for (const l of outL) {
          l(id);
        }
      }
    },
    exit(id, code) {
      const j = jobs.get(id);
      if (j) {
        j.job = { ...j.job, status: "exited", exitCode: code };
        for (const l of exitL) {
          l(j.job);
        }
      }
    },
    counts: () => ({ exit: exitL.size, output: outL.size }),
    start() {
      throw new Error("unused");
    },
    read(id) {
      reads.push(id);
      const j = jobs.get(id);
      if (!j) {
        return undefined;
      }
      const output = j.buffer;
      j.buffer = "";
      return { job: j.job, output };
    },
    kill: () => false,
    list: () => [...jobs.values()].map((j) => j.job),
    onStart: () => () => {},
    onExit(l) {
      exitL.add(l);
      return () => {
        exitL.delete(l);
      };
    },
    dispose() {},
  };
  if (withOutput) {
    base.onOutput = (l) => {
      outL.add(l);
      return () => {
        outL.delete(l);
      };
    };
  }
  return base;
}

function ctx(
  jobs: JobController,
  signal = new AbortController().signal,
  steer?: SteerWake,
): ToolContext {
  return { sessionId: "s", signal, env: {} as never, jobs, ...(steer ? { steer } : {}) };
}

/** A fake steer queue: `fire()` queues one and wakes the listeners; `count()` is the live subscriptions. */
type FakeSteer = SteerWake & {
  queue(): void;
  fire(): void;
  count(): number;
};

function fakeSteer(): FakeSteer {
  const listeners = new Set<() => void>();
  let queued = false;
  return {
    pending: () => queued,
    onSteer(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    queue() {
      queued = true;
    },
    fire() {
      queued = true;
      for (const listener of [...listeners]) {
        listener();
      }
    },
    count: () => listeners.size,
  };
}

const STEERED = { content: "[bg-1 · wait interrupted: the user sent a message]", isError: false };

/** Resolve once `cond` holds (polls microtasks/macrotasks; throws on timeout). */
async function until(cond: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) {
      throw new Error("until: timed out");
    }
    await new Promise((r) => setTimeout(r, 1));
  }
}

function idle(jobs: Fake): void {
  expect(jobs.counts()).toEqual({ exit: 0, output: 0 });
}

describe("shell_output wait_s (B1)", () => {
  test("1. new output after the call starts returns it early, status running", async () => {
    const jobs = fakeJobs();
    jobs.add("bg-1");
    const p = shellOutputTool.execute({ job_id: "bg-1", wait_s: 30 }, ctx(jobs));
    await until(() => jobs.counts().output === 1 && jobs.reads.length === 1);
    jobs.emitOutput("bg-1", "hello\n");
    const r = await p;
    expect(r.isError).toBe(false);
    expect(r.content).toMatch(/^\[bg-1 · running · waited \d+\.\ds\]\nhello$/);
    idle(jobs);
  }, 2000);

  test("2. exit wakes the wait: status + exit code", async () => {
    const jobs = fakeJobs();
    jobs.add("bg-1");
    const p = shellOutputTool.execute({ job_id: "bg-1", wait_s: 30 }, ctx(jobs));
    await until(() => jobs.reads.length === 1);
    jobs.exit("bg-1", 3);
    const r = await p;
    expect(r.content).toMatch(/^\[bg-1 · exited \(exit=3\) · waited [\d.]+s\]\n\(no new output\)$/);
    idle(jobs);
  }, 2000);

  test("3. until:exit ignores output events and returns on exit with ALL the output", async () => {
    const jobs = fakeJobs();
    jobs.add("bg-1");
    const p = shellOutputTool.execute({ job_id: "bg-1", wait_s: 30, until: "exit" }, ctx(jobs));
    await until(() => jobs.counts().exit === 1);
    expect(jobs.counts().output).toBe(0);
    jobs.emitOutput("bg-1", "one\n");
    jobs.emitOutput("bg-1", "two\n");
    await new Promise((r) => setTimeout(r, 5));
    expect(jobs.reads).toEqual([]);
    jobs.exit("bg-1", 0);
    const r = await p;
    expect(r.content).toMatch(/^\[bg-1 · exited \(exit=0\) · waited [\d.]+s\]\none\ntwo$/);
    idle(jobs);
  }, 2000);

  test("4. output emitted right after the first empty read is not missed", async () => {
    const jobs = fakeJobs();
    jobs.add("bg-1");
    const read = jobs.read.bind(jobs);
    let fired = false;
    jobs.read = (id) => {
      const out = read(id);
      if (!fired) {
        fired = true;
        queueMicrotask(() => jobs.emitOutput("bg-1", "late\n"));
      }
      return out;
    };
    const r = await shellOutputTool.execute({ job_id: "bg-1", wait_s: 30 }, ctx(jobs));
    expect(r.content).toMatch(/\nlate$/);
    idle(jobs);
  }, 2000);

  test("5. abort mid-wait: wait interrupted, and the next plain read still has the output", async () => {
    const jobs = fakeJobs();
    jobs.add("bg-1");
    const ac = new AbortController();
    const p = shellOutputTool.execute(
      { job_id: "bg-1", wait_s: 30, until: "exit" },
      ctx(jobs, ac.signal),
    );
    await until(() => jobs.counts().exit === 1);
    jobs.emitOutput("bg-1", "kept\n");
    ac.abort();
    const r = await p;
    expect(r).toEqual({ content: "[bg-1 · wait interrupted]", isError: true });
    idle(jobs);
    const next = await shellOutputTool.execute({ job_id: "bg-1" }, ctx(jobs));
    expect(next.content).toBe("[bg-1 · running]\nkept");
  }, 2000);

  test("6. already exited / output already buffered → immediate", async () => {
    const jobs = fakeJobs();
    jobs.add("done", "exited");
    jobs.add("busy");
    jobs.emitOutput("busy", "ready\n");
    const a = await shellOutputTool.execute({ job_id: "done", wait_s: 30 }, ctx(jobs));
    expect(a.content).toMatch(/^\[done · exited \(exit=0\) · waited 0\.\ds\]/);
    const b = await shellOutputTool.execute({ job_id: "busy", wait_s: 30 }, ctx(jobs));
    expect(b.content).toMatch(/\nready$/);
    const c = await shellOutputTool.execute(
      { job_id: "done", wait_s: 30, until: "exit" },
      ctx(jobs),
    );
    expect(c.content).toMatch(/^\[done · exited \(exit=0\) · waited/);
    idle(jobs);
  }, 2000);

  test("7. unknown job → error, both modes", async () => {
    const jobs = fakeJobs();
    for (const until of ["output", "exit"] as const) {
      const r = await shellOutputTool.execute({ job_id: "ghost", wait_s: 5, until }, ctx(jobs));
      expect(r).toEqual({ content: "no such background job: ghost", isError: true });
    }
    idle(jobs);
  });

  test("8. wait_s above the cap is clamped and said; absent is byte-identical to today", async () => {
    const jobs = fakeJobs();
    jobs.add("bg-1");
    const p = shellOutputTool.execute({ job_id: "bg-1", wait_s: 10000 }, ctx(jobs));
    await until(() => jobs.reads.length === 1);
    jobs.exit("bg-1", 0);
    const r = await p;
    expect(r.content).toMatch(/· waited [\d.]+s \(wait_s capped at 600\)\]/);
    jobs.add("bg-2");
    const plain = await shellOutputTool.execute({ job_id: "bg-2" }, ctx(jobs));
    expect(plain).toEqual({ content: "[bg-2 · running]\n(no new output)", isError: false });
    const zero = await shellOutputTool.execute({ job_id: "bg-2", wait_s: 0 }, ctx(jobs));
    expect(zero).toEqual({ content: "[bg-2 · running]\n(no new output)", isError: false });
    idle(jobs);
  });

  test("8b. timeout: ends with the note; negative / non-number wait_s is a schema error", async () => {
    const jobs = fakeJobs();
    jobs.add("bg-1");
    const r = await shellOutputTool.execute({ job_id: "bg-1", wait_s: 0.05 }, ctx(jobs));
    expect(r.content).toMatch(
      /^\[bg-1 · running · waited [\d.]+s · wait ended at the timeout\]\n\(no new output\)$/,
    );
    idle(jobs);
    expect(shellOutputTool.inputSchema.safeParse({ job_id: "x", wait_s: -1 }).success).toBe(false);
    expect(shellOutputTool.inputSchema.safeParse({ job_id: "x", wait_s: "5" }).success).toBe(false);
    expect(shellOutputTool.inputSchema.safeParse({ job_id: "x", until: "never" }).success).toBe(
      false,
    );
  });

  test("10. a controller without onOutput: no wait, the header says so", async () => {
    const jobs = fakeJobs(false);
    jobs.add("bg-1");
    const r = await shellOutputTool.execute({ job_id: "bg-1", wait_s: 30 }, ctx(jobs));
    expect(r.content).toBe("[bg-1 · running · wait unsupported here]\n(no new output)");
    idle(jobs);
  }, 2000);

  test("9. real process: until:exit on a flood returns everything up to END", async () => {
    const env = new HostExecution();
    const jobs = new BackgroundJobs(env);
    try {
      const job = jobs.start("seq 1 50000; echo END");
      const r = await shellOutputTool.execute(
        { job_id: job.id, wait_s: 10, until: "exit" },
        { sessionId: "s", signal: new AbortController().signal, env, jobs },
      );
      expect(r.content).toMatch(/exited \(exit=0\)/);
      expect(r.content.endsWith("50000\nEND")).toBe(true);
    } finally {
      jobs.dispose();
    }
  }, 15000);

  test("9b. real process, default until: the first output wakes the wait before the exit", async () => {
    const env = new HostExecution();
    const jobs = new BackgroundJobs(env);
    try {
      const job = jobs.start("sleep 0.2; echo hi; sleep 30");
      const r = await shellOutputTool.execute(
        { job_id: job.id, wait_s: 20 },
        { sessionId: "s", signal: new AbortController().signal, env, jobs },
      );
      expect(r.content).toMatch(/^\[bg-\d+ · running · waited [\d.]+s\]\nhi$/);
    } finally {
      jobs.dispose();
    }
  }, 10000);
});

describe("shell_output wait_s woken by a steer (docs/feat/steer-wakes-wait.md)", () => {
  test("T1 a steer mid-wait returns at once: interrupted line, not an error, job untouched", async () => {
    const jobs = fakeJobs();
    jobs.add("bg-1");
    let killed = 0;
    jobs.kill = () => {
      killed++;
      return false;
    };
    const steer = fakeSteer();
    const t0 = Date.now();
    const p = shellOutputTool.execute({ job_id: "bg-1", wait_s: 60 }, ctx(jobs, undefined, steer));
    await until(() => steer.count() === 1 && jobs.reads.length === 1);
    steer.fire();
    const r = await p;
    expect(r).toEqual(STEERED);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(killed).toBe(0);
    expect(jobs.list()).toEqual([
      { id: "bg-1", command: "x", startedAt: 0, status: "running", exitCode: null },
    ]);
    idle(jobs);
    expect(steer.count()).toBe(0);
  }, 2000);

  test("T2 a steered result reads nothing: output after the wake is kept for the next read", async () => {
    const jobs = fakeJobs();
    jobs.add("bg-1");
    const steer = fakeSteer();
    const p = shellOutputTool.execute(
      { job_id: "bg-1", wait_s: 60, until: "exit" },
      ctx(jobs, undefined, steer),
    );
    await until(() => steer.count() === 1 && jobs.counts().exit === 1);
    jobs.emitOutput("bg-1", "kept\n");
    steer.fire();
    expect(await p).toEqual(STEERED);
    expect(jobs.reads).toEqual([]);
    idle(jobs);
    const next = await shellOutputTool.execute({ job_id: "bg-1" }, ctx(jobs));
    expect(next.content).toBe("[bg-1 · running]\nkept");
  }, 2000);

  test("T3 a pending steer must not block; buffered output still wins (D3)", async () => {
    const jobs = fakeJobs();
    jobs.add("busy");
    const already = fakeSteer();
    already.queue();
    const r = await shellOutputTool.execute(
      { job_id: "busy", wait_s: 60 },
      ctx(jobs, undefined, already),
    );
    expect(r).toEqual({
      content: "[busy · wait interrupted: the user sent a message]",
      isError: false,
    });
    idle(jobs);

    const withOutput = fakeSteer();
    withOutput.queue();
    jobs.add("ready");
    jobs.emitOutput("ready", "here\n");
    const out = await shellOutputTool.execute(
      { job_id: "ready", wait_s: 60 },
      ctx(jobs, undefined, withOutput),
    );
    expect(out.content).toBe("[ready · running · waited 0.0s]\nhere");
    idle(jobs);
  }, 2000);

  test("T4 cancel still cancels when a steer lands at the same instant", async () => {
    const jobs = fakeJobs();
    jobs.add("bg-1");
    const ac = new AbortController();
    const steer = fakeSteer();
    const p = shellOutputTool.execute(
      { job_id: "bg-1", wait_s: 60, until: "exit" },
      ctx(jobs, ac.signal, steer),
    );
    await until(() => steer.count() === 1 && jobs.counts().exit === 1);
    steer.fire();
    ac.abort();
    expect(await p).toEqual({ content: "[bg-1 · wait interrupted]", isError: true });
    idle(jobs);
    expect(steer.count()).toBe(0);
  }, 2000);

  test("T5 no steer: the wait still ends at the timeout, and no listener is left behind", async () => {
    const jobs = fakeJobs();
    jobs.add("bg-1");
    const steer = fakeSteer();
    const r = await shellOutputTool.execute(
      { job_id: "bg-1", wait_s: 0.05 },
      ctx(jobs, undefined, steer),
    );
    expect(r.content).toMatch(
      /^\[bg-1 · running · waited [\d.]+s · wait ended at the timeout\]\n\(no new output\)$/,
    );
    expect(steer.count()).toBe(0);
    idle(jobs);

    // The output path unsubscribes too.
    const readsBefore = jobs.reads.length;
    const wake = shellOutputTool.execute(
      { job_id: "bg-1", wait_s: 60 },
      ctx(jobs, undefined, steer),
    );
    await until(() => steer.count() === 1 && jobs.reads.length === readsBefore + 1);
    jobs.emitOutput("bg-1", "now\n");
    expect((await wake).content).toMatch(/\nnow$/);
    expect(steer.count()).toBe(0);
    idle(jobs);
  }, 2000);
});
