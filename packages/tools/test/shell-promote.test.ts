/**
 * docs/fix/shell-timeout-to-job.md: a foreground `shell` past the DEFAULT limit
 * is promoted to a background job (never killed); an explicit `timeout`, an
 * abort, a sub-agent (no jobs) and an env without `spawnBackground` keep the old
 * kill. Real `HostExecution` + `BackgroundJobs`; the 1 s default is the seam.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutionEnvironment, JobController, ToolContext } from "@tentacle/core";
import { BackgroundJobs, HostExecution } from "../../exec/src/index.ts";
import { makeShellTool, shellOutputTool, shellTool } from "../src/index.ts";

const tool = makeShellTool({ defaultTimeoutS: 1 });

function ctx(env: ExecutionEnvironment, jobs?: JobController, signal?: AbortSignal): ToolContext {
  return {
    sessionId: "s1",
    signal: signal ?? new AbortController().signal,
    env,
    ...(jobs ? { jobs } : {}),
    toolCallId: "call_1",
  };
}

/** The body after `shell_output`'s `[...]` header line. */
function bodyOf(content: string): string {
  return content.slice(content.indexOf("\n") + 1);
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "shell-promote-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("shell: the default limit promotes, never kills", () => {
  test("1. promoted: keeps running, no gap and no duplicate", async () => {
    const env = new HostExecution();
    const jobs = new BackgroundJobs(env);
    try {
      const r = await tool.execute(
        { command: "printf 'a\\n'; sleep 2; printf 'b\\n'" },
        ctx(env, jobs),
      );
      expect(r.isError).toBe(false);
      expect(r.content.startsWith("started background job bg-1")).toBe(true);
      expect(r.content).toContain("a");
      expect(r.content).toContain('shell_output({ job_id: "bg-1", wait_s })');

      const listed = jobs.list();
      expect(listed.length).toBe(1);
      expect(listed[0]?.status).toBe("running");
      expect(listed[0]?.callId).toBe("call_1");

      const out = await shellOutputTool.execute(
        { job_id: "bg-1", wait_s: 5, until: "exit" },
        ctx(env, jobs),
      );
      // Everything up to the promotion was handed out with the tool result, so
      // this read sees ONLY what came after it: `b`, never `a` again.
      expect(bodyOf(out.content)).toBe("b");
      expect(out.content).toContain("exited (exit=0)");
    } finally {
      jobs.dispose();
    }
  }, 15000);

  test("2. an explicit `timeout` still kills (the model asked for a hard limit)", async () => {
    const env = new HostExecution();
    const jobs = new BackgroundJobs(env);
    const marker = join(dir, "after-sleep");
    try {
      const r = await tool.execute(
        { command: `printf 'a\\n'; sleep 2; echo done > "${marker}"`, timeout: 1 },
        ctx(env, jobs),
      );
      expect(r.isError).toBe(true);
      expect(r.content).toContain("exit=124");
      expect(r.content).toContain("[killed");
      expect(jobs.list().length).toBe(0);
      // A negative: the killed process never reached the marker (waited past
      // the point it would have written it).
      await Bun.sleep(2500);
      expect(existsSync(marker)).toBe(false);
    } finally {
      jobs.dispose();
    }
  }, 15000);

  test("3. an abort still kills, and registers no job", async () => {
    const env = new HostExecution();
    const jobs = new BackgroundJobs(env);
    const ctl = new AbortController();
    const marker = join(dir, "after-sleep");
    const timer = setTimeout(() => ctl.abort(), 200);
    try {
      const r = await tool.execute(
        { command: `printf 'a\\n'; sleep 1.5; echo done > "${marker}"` },
        ctx(env, jobs, ctl.signal),
      );
      expect(r.content).toContain("exit=124");
      expect(r.content).toContain("[killed");
      expect(jobs.list().length).toBe(0);
      await Bun.sleep(2000);
      expect(existsSync(marker)).toBe(false);
    } finally {
      clearTimeout(timer);
      jobs.dispose();
    }
  }, 15000);

  test("4. a command that finishes in time is byte-identical to exec's result", async () => {
    const env = new HostExecution();
    const jobs = new BackgroundJobs(env);
    try {
      const r = await tool.execute({ command: "echo out; echo err >&2; exit 3" }, ctx(env, jobs));
      // Byte-identical to the explicit-timeout (exec) path, which joins the two
      // streams with a newline: `stdout` ends with one, so a blank line follows.
      expect(r.content).toBe("exit=3\nout\n\nerr");
      expect(r.isError).toBe(true);
      expect(jobs.list().length).toBe(0);
    } finally {
      jobs.dispose();
    }
  }, 10000);

  test("5. no jobs, or a controller without startForeground: the old kill stays", async () => {
    const env = new HostExecution();
    const command = "printf 'a\\n'; sleep 2";
    const noJobs = await tool.execute({ command }, ctx(env));
    expect(noJobs.content).toContain("exit=124");
    expect(noJobs.content).toContain("[killed");

    // A fake implementing only the older contract: no `startForeground`.
    const fake: JobController = {
      start() {
        throw new Error("unused");
      },
      read: () => undefined,
      kill: () => false,
      list: () => [],
      onStart: () => () => {},
      onExit: () => () => {},
      dispose: () => {},
    };
    const noSeam = await tool.execute({ command }, ctx(env, fake));
    expect(noSeam.content).toContain("exit=124");
    expect(noSeam.content).toContain("[killed");
  }, 15000);

  test("6. the texts name the background move, and an explicit limit says KILLED", () => {
    expect(shellTool.description).toContain("moves to the background");
    const params = shellTool.inputSchema as unknown as {
      shape: Record<string, { description?: string }>;
    };
    expect(params.shape.timeout?.description).toContain("KILLED");
    expect(params.shape.timeout?.description).toContain("moves to the background");
    expect(params.shape.name?.description).toContain("moved to the background");
  });
});
