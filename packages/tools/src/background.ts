/**
 * Background-job tools: read the output of, and terminate, a job started by
 * `shell` with `run_in_background: true`. Both work against `ctx.jobs` (the
 * `JobController`); when it is not wired they report the capability as
 * unavailable rather than throwing.
 */
import type {
  AgentNotifyResult,
  JobController,
  JobOutput,
  JobStatus,
  SteerWake,
  Tool,
  ToolResult,
} from "@tentacle/core";
import { z } from "zod";
import { jobCursorConcurrency } from "./concurrency.ts";

/** Human-readable status suffix including the exit code once a job has ended. */
function statusText(status: JobStatus, exitCode: number | null): string {
  if (status === "running") {
    return "running";
  }
  return exitCode !== null ? `${status} (exit=${exitCode})` : status;
}

/** The ceiling on `shell_output{wait_s}`: a larger value is CLAMPED, never rejected (D3). */
const MAX_WAIT_S = 600;

/** A wait's clock, one decimal: 30 ms reads `0.0s`, the 600 s cap reads `600.0s`. */
function waitedText(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** The result line: `[<id> · <status> · <note> · …]`, then the output (or `(no new output)`). */
function readResult(id: string, out: JobOutput, notes: readonly string[]): ToolResult {
  // ONE stream, in ARRIVAL order (owner A): stdout and stderr interleaved the
  // way the process wrote them, so the model reads one timeline and never a
  // half. (Two concatenated buffers put every stdout line before every stderr
  // one, which reads as a different program's output.)
  const body = out.output.trim();
  const status = statusText(out.job.status, out.job.exitCode);
  return {
    content: `[${[id, status, ...notes].join(" · ")}]\n${body || "(no new output)"}`,
    isError: false,
  };
}

interface WaitOptions {
  /** `output`: new output, the exit or the timeout (the default). `exit`: only the exit/timeout. */
  readonly until: "output" | "exit";
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  /** The turn's steer queue: a queued user message wakes the wait (docs/feat/steer-wakes-wait.md). */
  readonly steer?: SteerWake;
  /** `wait_s` was above the cap and got clamped (said in the result line). */
  readonly capped: boolean;
}

/**
 * Wait on ONE background job, then read it once (docs/feat/shell-wait-and-usage.md
 * B1). The subscriptions are taken BEFORE the first read, so a chunk or an exit
 * that lands between the check and the wait still wakes it; and an interrupted
 * wait has consumed nothing — `read` is the only cursor-moving call, so the
 * output stays for the next `shell_output`.
 */
async function waitForJob(jobs: JobController, id: string, opts: WaitOptions): Promise<ToolResult> {
  const started = Date.now();
  // No output observer on this controller: do NOT block for the whole timeout
  // without knowing when to stop — read now and say why (never a silent wait).
  if (opts.until === "output" && !jobs.onOutput) {
    const out = jobs.read(id);
    if (!out) {
      return { content: `no such background job: ${id}`, isError: true };
    }
    return readResult(id, out, ["wait unsupported here"]);
  }

  let wake: () => void = () => {};
  const woke = new Promise<void>((resolve) => {
    wake = resolve;
  });
  let aborted = false;
  let steered = false;
  const onAbort = (): void => {
    aborted = true;
    wake();
  };
  const onSteer = (): void => {
    steered = true;
    wake();
  };

  const unsubs: (() => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    for (const off of unsubs) {
      off();
    }
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    opts.signal?.removeEventListener("abort", onAbort);
  };
  const interrupted = (): ToolResult => {
    stop();
    return { content: `[${id} · wait interrupted]`, isError: true };
  };
  // A steer, not a cancel: no read (the cursor stays put, so the output is
  // still there for the next read) and the job is untouched.
  const steeredResult = (): ToolResult => {
    stop();
    return { content: `[${id} · wait interrupted: the user sent a message]`, isError: false };
  };
  const settle = (timedOut: boolean): ToolResult => {
    stop();
    const out = jobs.read(id);
    if (!out) {
      return { content: `no such background job: ${id}`, isError: true };
    }
    return readResult(id, out, notes(timedOut));
  };
  const notes = (timedOut: boolean): readonly string[] => {
    const waited = `waited ${waitedText(Date.now() - started)}`;
    const head = opts.capped ? `${waited} (wait_s capped at ${MAX_WAIT_S})` : waited;
    // A job that ended while we waited still says both facts: the wait did end
    // at the timeout, the output is whatever had arrived by then.
    return timedOut ? [head, "wait ended at the timeout"] : [head];
  };

  // 1. Subscribe FIRST (exit always; output only when that is what we wait on).
  unsubs.push(
    jobs.onExit((job) => {
      if (job.id === id) {
        wake();
      }
    }),
  );
  // Called as a METHOD (never detached into a local): the controller's `this`.
  if (opts.until === "output" && jobs.onOutput) {
    unsubs.push(
      jobs.onOutput((jobId) => {
        if (jobId === id) {
          wake();
        }
      }),
    );
  }
  if (opts.signal) {
    opts.signal.addEventListener("abort", onAbort, { once: true });
  }
  if (opts.steer) {
    unsubs.push(opts.steer.onSteer(onSteer));
  }
  // A cancel that arrived before we got here wins: nothing was read yet.
  if (opts.signal?.aborted) {
    return interrupted();
  }

  // 2. Answer at once when there is nothing to wait FOR.
  if (opts.until === "output") {
    const first = jobs.read(id);
    if (!first) {
      stop();
      return { content: `no such background job: ${id}`, isError: true };
    }
    if (first.output.trim() !== "" || first.job.status !== "running") {
      stop();
      return readResult(id, first, notes(false));
    }
  } else {
    const job = jobs.list().find((j) => j.id === id);
    if (!job) {
      stop();
      return { content: `no such background job: ${id}`, isError: true };
    }
    // `list()` does not move the read cursor, so a finished job's output is read once, here.
    if (job.status !== "running") {
      return settle(false);
    }
  }

  // Only now, on the path that WOULD block: a steer queued during the model's
  // round (after the boundary drain, before this call started) must not wait
  // for the round after. Precedence: cancel > immediate answer > steer > block.
  if (opts.steer?.pending()) {
    return steeredResult();
  }

  // 3. Wait for the first of: an output/exit event, the timeout, an abort, a steer.
  const timed = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), opts.timeoutMs);
  });
  const winner = await Promise.race([woke.then(() => "wake" as const), timed]);
  if (aborted) {
    return interrupted();
  }
  if (steered) {
    return steeredResult();
  }
  // 4. One read, whatever woke us (nothing else consumed a chunk).
  return settle(winner === "timeout");
}

const shellOutputInput = z.object({
  job_id: z.string().min(1).describe("Id from shell `run_in_background: true`."),
  wait_s: z
    .number()
    .nonnegative()
    .optional()
    .describe(`Max seconds to block (capped at ${MAX_WAIT_S}); absent or 0 reads at once.`),
  until: z
    .enum(["output", "exit"])
    .optional()
    .describe(
      '"output" (default): new output, the exit or the timeout. "exit": only the exit — for a chatty job.',
    ),
});

export const shellOutputTool: Tool<z.infer<typeof shellOutputInput>> = {
  name: "shell_output",
  description:
    'Read what a background job produced since the last read (incremental), with its status and exit code once finished. `wait_s` blocks until new output, the exit (`until: "exit"`) or the timeout — instead of `sleep`.',
  inputSchema: shellOutputInput,
  permission: "none",
  concurrency: jobCursorConcurrency,
  async execute(input, ctx) {
    if (!ctx.jobs) {
      return { content: "background jobs are not available here", isError: true };
    }
    const waitS = input.wait_s ?? 0;
    if (waitS <= 0) {
      // No wait asked for: today's immediate read, byte-identical.
      const out = ctx.jobs.read(input.job_id);
      if (!out) {
        return { content: `no such background job: ${input.job_id}`, isError: true };
      }
      return readResult(input.job_id, out, []);
    }
    return waitForJob(ctx.jobs, input.job_id, {
      until: input.until ?? "output",
      timeoutMs: Math.min(waitS, MAX_WAIT_S) * 1000,
      capped: waitS > MAX_WAIT_S,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      ...(ctx.steer ? { steer: ctx.steer } : {}),
    });
  },
};

const shellKillInput = z.object({
  job_id: z.string().min(1).describe("Id of the background job to terminate."),
});

export const shellKillTool: Tool<z.infer<typeof shellKillInput>> = {
  name: "shell_kill",
  description: "Terminate a background shell job started with run_in_background: true.",
  inputSchema: shellKillInput,
  permission: "none",
  async execute(input, ctx) {
    if (!ctx.jobs) {
      return { content: "background jobs are not available here", isError: true };
    }
    const killed = ctx.jobs.kill(input.job_id);
    return {
      content: killed
        ? `killed background job ${input.job_id}`
        : `background job ${input.job_id} was not running`,
      isError: false,
    };
  },
};

/**
 * The name the model USED to be offered for stopping a child (6a-2,
 * docs/feat/subagent-background-ui.md). It is no longer a tool: the merge into
 * `agent_control` (`action: "kill"`, docs/feat/agent-status.md) replaced it. The
 * constant stays because two things still need the name: the child filter and
 * `readOnlyType` list it (an old `agents/*.md` may name it), and an old session's
 * log/transcript still contains its calls, which render as plain names.
 */
export const AGENT_KILL_TOOL_NAME = "agent_kill";

export const AGENT_NOTIFY_TOOL_NAME = "agent_notify";

const agentNotifyInput = z.object({
  text: z.string().min(1).describe("What to tell the agent that launched you."),
});

/**
 * A running BACKGROUND child's way back to its parent agent
 * (docs/feat/agent-message-two-way.md, owner Q3 a): registered only on a child
 * that has an `sa-N` (`agent_task{background: true}`), and only where the
 * session's `subagents.twoWay` wired a `notify`. A reply, if any, arrives as
 * `[message from the parent agent]` at a later step — the child keeps working,
 * it never waits for one.
 */
export function createAgentNotifyTool(
  agentId: string,
  notify: (agentId: string, text: string) => AgentNotifyResult,
): Tool<z.infer<typeof agentNotifyInput>> {
  return {
    name: AGENT_NOTIFY_TOOL_NAME,
    description:
      "Send a short message to the agent that launched you, while you keep working. Use it for an intermediate finding or a question it must decide. It may wake it. Your final report is still what it gets when you finish. At most 8 per user message, 8000 characters each. A reply, if any, arrives as [message from the parent agent] before a later step. Do not stop and wait for one.",
    inputSchema: agentNotifyInput,
    permission: "none",
    async execute(input) {
      // `AgentJobs.notify` decides and delivers synchronously: a text it
      // refuses never reached the parent, so the child can retry or report it.
      const sent = notify(agentId, input.text);
      if (!sent.ok) {
        return { content: sent.reason, isError: true };
      }
      return { content: notifyResultText(sent.wakes), isError: false };
    },
  };
}

/** What the child reads after an accepted notify: how the parent will see it. */
function notifyResultText(wakes: boolean): string {
  return wakes
    ? "sent to the parent agent (it reads it at its next step, now if it is idle). Keep working."
    : "sent to the parent agent; it is not woken now (too many wakes since the user last wrote), it reads it at its next step. Keep working.";
}

/**
 * The name the model USED to be offered for writing into a child
 * (docs/feat/agent-message.md). No longer a tool — the merge into
 * `agent_control` (`action: "message"`, docs/feat/agent-status.md) replaced it.
 * The constant stays for the child filter / `readOnlyType` and for old logs.
 */
export const AGENT_MESSAGE_TOOL_NAME = "agent_message";
