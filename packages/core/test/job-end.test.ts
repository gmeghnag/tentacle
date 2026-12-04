import { describe, expect, test } from "bun:test";
import {
  type AgentJob,
  SubagentFailure,
  failureWhy,
  jobEndNotice,
  jobEndOfNote,
  subagentFailureResult,
  subagentLostNote,
  subagentReportNote,
} from "../src/index.ts";
import type { ChatMessage } from "../src/model.ts";

const shell = { id: "bg-3", command: "bun test" } as const;
const agent = { id: "sa-1", description: "map the repo" } as const;

describe("jobEndNotice — the table", () => {
  test("shell jobs", () => {
    const done = { level: "info", text: "job #3 finished · bun test" } as const;
    expect(jobEndNotice({ ...shell, status: "exited", exitCode: 0 })).toEqual(done);
    expect(jobEndNotice({ ...shell, status: "exited" })).toEqual(done);
    expect(
      jobEndNotice({ ...shell, status: "exited", exitCode: 1, description: "run tests" }),
    ).toEqual({ level: "warning", text: "job #3 failed", detail: "exit code 1 · run tests" });
    expect(jobEndNotice({ ...shell, status: "killed", exitCode: 137 })).toEqual({
      level: "info",
      text: "job #3 stopped · bun test",
    });
    expect(jobEndNotice({ ...shell, name: "suite", status: "exited", exitCode: 0 }).text).toBe(
      "suite finished · bun test",
    );
  });

  test("sub-agents", () => {
    expect(jobEndNotice({ ...agent, stopReason: "end_turn" })).toEqual({
      level: "info",
      text: "agent #1 finished · map the repo",
    });
    expect(jobEndNotice({ ...agent, stopReason: "cancelled" })).toEqual({
      level: "info",
      text: "agent #1 stopped · map the repo",
    });
    const failed = (detail: string) => ({
      level: "warning" as const,
      text: "agent #1 failed",
      detail,
    });
    expect(jobEndNotice({ ...agent, stopReason: "error", why: "boom" })).toEqual(
      failed("boom · map the repo"),
    );
    expect(jobEndNotice({ ...agent, stopReason: "error" })).toEqual(
      failed("no error message · map the repo"),
    );
    expect(jobEndNotice({ ...agent, stopReason: "max_iterations" })).toEqual(
      failed("reached its step limit · map the repo"),
    );
    expect(jobEndNotice({ ...agent, stopReason: "max_token_budget" })).toEqual(
      failed("reached its token budget · map the repo"),
    );
    expect(jobEndNotice({ ...agent, stopReason: "refused" })).toEqual(
      failed("stopped early (refused) · map the repo"),
    );
    expect(jobEndNotice({ ...agent, lost: true })).toEqual(
      failed("lost: the session restarted before it finished · map the repo"),
    );
  });

  test("an empty `what` drops its part; strings are cleaned and bounded", () => {
    expect(jobEndNotice({ id: "sa-2", stopReason: "end_turn", description: "" }).text).toBe(
      "agent #2 finished",
    );
    expect(jobEndNotice({ id: "sa-2", stopReason: "error", why: "x" }).detail).toBe("x");
    const dirty = jobEndNotice({
      id: "bg-1",
      name: "Not A Slug",
      description: "a\u001b[31mred\u001b[0m\nline‮",
      status: "exited",
      exitCode: 2,
    });
    expect(dirty).toEqual({
      level: "warning",
      text: "job #1 failed",
      detail: "exit code 2 · a red line",
    });
    const long = jobEndNotice({ ...agent, stopReason: "error", why: "w".repeat(5000) });
    expect(long.detail).toBe(`${"w".repeat(2000)}… · map the repo`);
  });
});

describe("failureWhy — on the real renderer's output", () => {
  test("with and without partial output", () => {
    expect(failureWhy(subagentFailureResult(new Error("HTTP 500"), 0).report)).toBe("HTTP 500");
    const thrown = new SubagentFailure("tunnel dropped", { toolUses: 1, partialReport: "half" });
    expect(failureWhy(subagentFailureResult(thrown, 0).report)).toBe("tunnel dropped");
    const plain = new SubagentFailure("gone", { toolUses: 4 });
    expect(failureWhy(subagentFailureResult(plain, 0).report)).toBe("gone");
    expect(failureWhy("some other report")).toBeUndefined();
  });
});

/** An older build's note: the same content, no `end`. */
function legacy(m: ChatMessage): ChatMessage {
  return { ...m, note: { kind: m.note?.kind ?? "", id: m.note?.id ?? "" } };
}

function shellNote(command: string, status: string, exitCode: number | null): ChatMessage {
  const code = exitCode !== null ? ` with exit code ${exitCode}` : "";
  return {
    role: "user",
    content: `[background] job bg-3 (\`${command}\`) ${status}${code}. Read its output with shell_output({ job_id: "bg-3" }) if relevant.`,
    note: { kind: "background_exit", id: "bg-3" },
  };
}

const job = (over: Partial<AgentJob>): AgentJob => ({
  agentId: "sa-1",
  callId: "c1",
  agentType: "explore",
  description: "look (here)",
  state: "ended",
  ...over,
});

const liveHeadline = (j: AgentJob) =>
  j.stopReason === "error"
    ? `[background] sub-agent ${j.agentId} (${j.description}) failed:`
    : `[background] sub-agent ${j.agentId} (${j.description}) finished (${j.stopReason}):`;

describe("jobEndOfNote — legacy content", () => {
  test("a shell note, with a command of newlines, backticks and parentheses", () => {
    const command = "echo `date` (x)\nbun test";
    expect(jobEndOfNote(shellNote(command, "exited", 1))).toEqual({
      notice: jobEndNotice({ id: "bg-3", command, status: "exited", exitCode: 1 }),
    });
    expect(jobEndOfNote(shellNote("sleep 9", "killed", null))?.notice.text).toBe(
      "job #3 stopped · sleep 9",
    );
  });

  test("a sub-agent's report: live and load headlines, named or not", () => {
    const failure = subagentFailureResult(
      new SubagentFailure("tunnel dropped", { toolUses: 2, partialReport: "half" }),
      0,
    ).report;
    for (const name of [undefined, "mapper"]) {
      for (const [stopReason, report] of [
        ["end_turn", "all good\nsecond line"],
        ["error", failure],
        ["cancelled", "stopped here"],
      ] as const) {
        const j = job({ stopReason, report, ...(name ? { name } : {}) });
        const facts = {
          id: "sa-1",
          description: j.description,
          stopReason,
          ...(stopReason === "error" ? { why: "tunnel dropped" } : {}),
        };
        const expected = jobEndNotice({ ...facts, ...(name ? { name } : {}) });
        const load = subagentReportNote(j);
        expect(jobEndOfNote(legacy(load))).toEqual({ notice: expected, body: report });
        // The live headline carries no name: only `end` has it.
        const live = subagentReportNote(j, liveHeadline(j));
        expect(jobEndOfNote(legacy(live))).toEqual({ notice: jobEndNotice(facts), body: report });
        expect(jobEndOfNote(load)).toEqual({ notice: expected, body: report });
        expect(jobEndOfNote(live)).toEqual({ notice: expected, body: report });
      }
    }
  });

  test("ended without a report, and lost", () => {
    for (const name of [undefined, "mapper"]) {
      const named = name ? { name } : {};
      const facts = { id: "sa-1", description: "look (here)", ...named };
      const ended = subagentReportNote(job({ stopReason: "max_iterations", ...named }));
      const endedRead = { notice: jobEndNotice({ ...facts, stopReason: "max_iterations" }) };
      expect(jobEndOfNote(legacy(ended))).toEqual(endedRead);
      expect(jobEndOfNote(ended)).toEqual(endedRead);
      const lost = subagentLostNote(job({ state: "running", ...named }));
      const lostRead = { notice: jobEndNotice({ ...facts, lost: true }) };
      expect(jobEndOfNote(legacy(lost))).toEqual(lostRead);
      expect(jobEndOfNote(lost)).toEqual(lostRead);
    }
  });

  test("unknown shape, other kinds, no note: null", () => {
    expect(
      jobEndOfNote({ content: "something else", note: { kind: "background_exit", id: "bg-1" } }),
    ).toBeNull();
    expect(
      jobEndOfNote({ content: "x", note: { kind: "subagent_report", id: "sa-1" } }),
    ).toBeNull();
    const other = { ...shellNote("a", "exited", 0), note: { kind: "workflow_end", id: "wf-1" } };
    expect(jobEndOfNote(other)).toBeNull();
    expect(jobEndOfNote({ content: "hi" })).toBeNull();
  });

  test("an `end` that says nothing for its kind falls back to the content", () => {
    const note = shellNote("a", "exited", 1);
    const read = jobEndOfNote({ ...note, note: { kind: "background_exit", id: "bg-3", end: {} } });
    expect(read?.notice.level).toBe("warning");
  });
});
