/** docs/feat/shell-wait-and-usage.md B2: the foreground-sleep guard. */
import { describe, expect, test } from "bun:test";
import type {
  BackgroundJob,
  ExecutionEnvironment,
  JobController,
  ToolContext,
} from "@tentacle/core";
import { shellTool } from "../src/index.ts";
import { SLEEP_GUARD_S, foregroundSleepSeconds } from "../src/sleep-guard.ts";

describe("foregroundSleepSeconds (B2)", () => {
  const refused = [
    "sleep 60",
    "sleep 115; echo ok",
    "cd x && sleep 30",
    "sleep 20; sleep 20",
    "sleep 1m",
    "true || sleep 45",
    "make\nsleep 40\necho done",
  ];
  const allowed = [
    "sleep 29",
    "sleep 60 &",
    "sleep 60 & echo started",
    "docker run alpine sleep 60",
    "for i in 1 2; do sleep 20; done",
    "sleep $N",
    "sleep 0.5",
    "echo sleep 60",
  ];
  for (const c of refused) {
    test(`refused: ${JSON.stringify(c)}`, () => {
      expect(foregroundSleepSeconds(c)).toBeGreaterThanOrEqual(SLEEP_GUARD_S);
    });
  }
  for (const c of allowed) {
    test(`allowed: ${JSON.stringify(c)}`, () => {
      expect(foregroundSleepSeconds(c)).toBeLessThan(SLEEP_GUARD_S);
    });
  }
  test("units and sums", () => {
    expect(foregroundSleepSeconds("sleep 1m")).toBe(60);
    expect(foregroundSleepSeconds("sleep 2s; sleep 1h")).toBe(3602);
    expect(foregroundSleepSeconds("sleep 20; sleep 20")).toBe(40);
    expect(foregroundSleepSeconds("cd x && sleep 30")).toBe(30);
  });
});

describe("shell refuses a long foreground sleep (B2)", () => {
  function env(calls: string[]): ExecutionEnvironment {
    return {
      id: "fake",
      exec: async (command) => {
        calls.push(command);
        return { stdout: "ok", stderr: "", exitCode: 0 };
      },
      readFile: () => Promise.resolve(""),
      writeFile: () => Promise.resolve(),
    };
  }

  test("a refused command never reaches env.exec", async () => {
    const calls: string[] = [];
    const ctx: ToolContext = {
      sessionId: "s",
      signal: new AbortController().signal,
      env: env(calls),
    };
    const r = await shellTool.execute({ command: "sleep 115; echo ok" }, ctx);
    expect(r.isError).toBe(true);
    expect(r.content).toStartWith("refused: a foreground sleep of 115s blocks the turn.");
    expect(r.content).toContain("shell_output({ job_id, wait_s })");
    expect(calls).toEqual([]);
    const ok = await shellTool.execute({ command: "sleep 2; echo ok" }, ctx);
    expect(ok.isError).toBe(false);
    expect(calls).toEqual(["sleep 2; echo ok"]);
    // The boundary: exactly 30 s is refused, 29 s runs.
    const at = await shellTool.execute({ command: "cd x && sleep 30" }, ctx);
    expect(at.isError).toBe(true);
    expect(at.content).toStartWith("refused: a foreground sleep of 30s");
    await shellTool.execute({ command: "sleep 29" }, ctx);
    expect(calls).toEqual(["sleep 2; echo ok", "sleep 29"]);
  });

  test("run_in_background + sleep 60 starts a job (the escape hatch)", async () => {
    const starts: string[] = [];
    const jobs: JobController = {
      start(command) {
        starts.push(command);
        const job: BackgroundJob = {
          id: "bg-1",
          command,
          startedAt: 0,
          status: "running",
          exitCode: null,
        };
        return job;
      },
      read: () => undefined,
      kill: () => false,
      list: () => [],
      onStart: () => () => {},
      onExit: () => () => {},
      dispose() {},
    };
    const calls: string[] = [];
    const ctx: ToolContext = {
      sessionId: "s",
      signal: new AbortController().signal,
      env: env(calls),
      jobs,
    };
    const r = await shellTool.execute({ command: "sleep 60", run_in_background: true }, ctx);
    expect(r.isError).toBeFalsy();
    expect(starts).toEqual(["sleep 60"]);
    expect(calls).toEqual([]);
  });
});
