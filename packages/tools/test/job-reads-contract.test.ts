/**
 * docs/feat/job-rows-s2.md (D3/D7): core's job-read parsers read the REAL texts
 * of these tools. A format change must fail here, not silently on a row.
 */
import { describe, expect, test } from "bun:test";
import {
  AgentJobs,
  type BackgroundJob,
  type JobReadRow,
  type ToolContext,
  type ToolResult,
  launchedId,
  readState,
  stripReadHead,
} from "@tentacle/core";
import { createAgentControlTool } from "../src/agent-control.ts";
import { shellOutputTool } from "../src/background.ts";
import { shellTool } from "../src/builtins.ts";
import { type TaskRunResult, createTaskTool } from "../src/task.ts";

const JOB: BackgroundJob = {
  id: "bg-2",
  command: "sleep 99",
  pid: 41,
  startedAt: 0,
  status: "running",
  exitCode: null,
};

function ctx(jobs?: object): ToolContext {
  return {
    sessionId: "s",
    toolCallId: "c1",
    signal: new AbortController().signal,
    ...(jobs ? { jobs } : {}),
  } as unknown as ToolContext;
}

function row(name: string, args: unknown, result: ToolResult): JobReadRow {
  return {
    id: "c",
    name,
    args: JSON.stringify(args),
    status: result.isError ? "error" : "ok",
    resultText: result.content,
  };
}

describe("job-read parsers on the real tool texts", () => {
  test("a background shell launch, with and without a pid", async () => {
    for (const job of [JOB, { ...JOB, pid: undefined }]) {
      const args = { command: "sleep 99", run_in_background: true };
      const result = await shellTool.execute(args, ctx({ start: () => job }));
      expect(launchedId(row("shell", args, result))).toEqual({ kind: "job", id: "bg-2" });
    }
  });

  test("job-rows-s3: a named launch, and a name the result names but the grammar refuses", async () => {
    const args = { command: "sleep 99", run_in_background: true, name: "nap" };
    const named = await shellTool.execute(args, ctx({ start: () => ({ ...JOB, name: "nap" }) }));
    expect(named.content).toStartWith("started background job bg-2 (name: nap) (pid 41): ");
    expect(launchedId(row("shell", args, named))).toEqual({
      kind: "job",
      id: "bg-2",
      name: "nap",
    });
    // A launch text is model- or pod-supplied: a name the grammar refuses is no
    // name, so the row reads `job #2` (D9).
    const forged = "started background job bg-2 (name: BG-2): `sleep 99`";
    expect(launchedId(row("shell", args, { content: forged, isError: false }))).toEqual({
      kind: "job",
      id: "bg-2",
    });
  });

  test("job-rows-s3: the REAL `moved to background as` text through `launchedId`", async () => {
    // Pinned against the tool's own output by `tools/test/task-detach.test.ts`
    // (`result.content` equals exactly this shape), so this literal is the real
    // text, not a guess (closes s2 review nit 1).
    const text =
      "moved to background as sa-9 (name: fix-tests): map repo. Its report will arrive later as a [background] note; you can keep working or end your turn.";
    const args = { description: "map repo", prompt: "p", background: true, name: "fix-tests" };
    expect(launchedId(row("agent_task", args, { content: text, isError: false }))).toEqual({
      kind: "agent",
      id: "sa-9",
      name: "fix-tests",
    });
  });

  test("shell_output: running and ended", async () => {
    const cases = [
      [JOB, "running"],
      [{ ...JOB, status: "exited", exitCode: 3 }, "exited (code 3)"],
      [{ ...JOB, status: "killed", exitCode: null }, "killed"],
    ] as const;
    for (const [job, state] of cases) {
      const args = { job_id: "bg-2" };
      const result = await shellOutputTool.execute(
        args,
        ctx({ read: () => ({ job, output: "hello" }) }),
      );
      const read = row("shell_output", args, result);
      expect(readState(read)).toBe(state);
      expect(stripReadHead(result.content, "Read output", "bg-2")).toBe(`[${state}]\nhello`);
    }
  });

  test("agent_task's background start, then agent_control status: running, ended, failed, gone", async () => {
    let n = 0;
    const jobs = new AgentJobs(2);
    jobs.bind({ launched: () => ({ agentId: `sa-${++n}` }), ended: () => {} });
    const gates = [Promise.withResolvers<TaskRunResult>(), Promise.withResolvers<TaskRunResult>()];
    let started = 0;
    const task = createTaskTool(
      () => (gates[started++] ?? Promise.withResolvers<TaskRunResult>()).promise,
      [{ name: "general", description: "all tools" }],
      { background: jobs },
    );
    const taskArgs = { description: "map · the auth flow", prompt: "p", background: true };
    const launched = await task.execute(taskArgs, ctx());
    expect(launchedId(row("agent_task", taskArgs, launched))).toEqual({
      kind: "agent",
      id: "sa-1",
    });
    await task.execute(taskArgs, ctx());

    const control = createAgentControlTool(jobs);
    const status = async (agent_id: string | undefined) => {
      const args = { action: "status" as const, ...(agent_id ? { agent_id } : {}) };
      return row("agent_control", args, await control.execute(args, ctx()));
    };
    const running = await status("sa-1");
    expect(readState(running)).toBe("running");
    expect(stripReadHead(running.resultText ?? "", "Status", "sa-1")).toContain("\ngeneral · map");
    expect(
      stripReadHead((await status(undefined)).resultText ?? "", "Status", undefined),
    ).not.toMatch(/^sa-\d/m);

    gates[0]?.resolve({ report: "r", toolUses: 1, stopReason: "end_turn" });
    gates[1]?.resolve({ report: "r", toolUses: 1, stopReason: "error" });
    await new Promise((r) => setTimeout(r, 1));
    const ended = await status("sa-1");
    expect(readState(ended)).toBe("ended (end_turn)");
    expect(stripReadHead(ended.resultText ?? "", "Status", "sa-1")).toStartWith("ended (end_turn)");
    expect(readState(await status("sa-2"))).toBe("failed");
    expect(readState(await status("sa-77"))).toBe("not found");
  });
});
