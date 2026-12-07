/**
 * docs/fix/job-end-parity.md: one job's end reads the same live and after a
 * resume, with no wire handle and no text written for the model.
 */
import { describe, expect, test } from "bun:test";
import {
  type AgentJob,
  type ChatMessage,
  SubagentFailure,
  subagentFailureResult,
  subagentLostNote,
  subagentReportNote,
} from "@tentacle/core";
import { Box, Text } from "ink";
import { render } from "ink-testing-library";
import { createElement as h } from "react";
import { transcriptRows } from "../src/render-lines.ts";
import { messagesToItems } from "../src/resume.ts";
import {
  type NoticeItem,
  appendBackgroundExit,
  backgroundExitNotice,
  initialState,
} from "../src/state.ts";
import { nextStep } from "../src/turn-feed.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: SGR stripping
const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "").trimEnd();

const shown = (item: unknown) => {
  const { text, level, detail } = item as NoticeItem;
  return { text, level, detail };
};

const shellNote = (end: boolean): ChatMessage => ({
  role: "user",
  content:
    '[background] job bg-1 (`bun test`) exited with exit code 1. Read its output with shell_output({ job_id: "bg-1" }) if relevant.',
  note: {
    kind: "background_exit",
    id: "bg-1",
    ...(end ? { end: { status: "exited", exitCode: 1, command: "bun test" } } : {}),
  },
});

const child: AgentJob = {
  agentId: "sa-1",
  callId: "c1",
  agentType: "explore",
  description: "map repo",
  state: "ended",
  stopReason: "error",
  report: subagentFailureResult(
    new SubagentFailure("HTTP 500", { toolUses: 2, partialReport: "half" }),
    0,
  ).report,
};

describe("job ends: live and resumed", () => {
  test("a shell job, with or without the stored facts", () => {
    const live = backgroundExitNotice("bg-1", { label: "job #1", note: "bun test" }, "exited", 1);
    for (const end of [true, false]) {
      const [item] = messagesToItems([shellNote(end)]);
      expect(shown(item)).toEqual(shown(live));
      expect(item && "jobId" in item).toBe(false);
      expect(item && "body" in item).toBe(false);
    }
  });

  test("a failed sub-agent: the same line; its report is the body", () => {
    const live = backgroundExitNotice(
      "sa-1",
      { label: "agent #1", note: "map repo" },
      "exited",
      null,
      { stopReason: "error", error: "HTTP 500" },
    );
    const [item] = messagesToItems([subagentReportNote(child)]);
    expect(shown(item)).toEqual(shown(live));
    expect((item as NoticeItem).body).toContain("Partial output before the failure:\nhalf");
  });

  test("no wire handle and no model text on screen", () => {
    const items = messagesToItems([
      shellNote(false),
      subagentReportNote({ ...child, stopReason: "end_turn", report: "ok" }),
      subagentLostNote({ ...child, state: "running" }),
    ]);
    const screen = transcriptRows(items, { width: 100, expandAll: false }).map(strip).join("\n");
    expect(screen).toContain("job #1 failed");
    for (const gone of ["bg-", "sa-", "shell_output", "[background]"]) {
      expect(screen).not.toContain(gone);
    }
  });

  test("a resumed `bg-1` row does not suppress a live `bg-1` exit", () => {
    const resumed = { ...initialState, items: messagesToItems([shellNote(true)]) };
    const live = backgroundExitNotice("bg-1", { label: "job #1", note: "ls" }, "exited", 0);
    expect(appendBackgroundExit(resumed, live).items).toHaveLength(2);
  });

  test("the TUI ignores the `job_end` activity, busy or idle", () => {
    for (const inFlight of [true, false]) {
      expect(nextStep({ inFlight, activity: { kind: "job_end", exit: {} } })).toBe("ignore");
    }
  });

  test("the frame: the word, then the reason under ⎿", () => {
    const items = messagesToItems([subagentReportNote(child)]);
    const rows = transcriptRows(items, { width: 80, expandAll: false });
    const app = render(
      h(
        Box,
        { flexDirection: "column" },
        rows.map((row, i) => h(Text, { key: i }, row === "" ? " " : row)),
      ),
    );
    const frame = strip(app.lastFrame() ?? "").split("\n");
    expect(frame[0]?.trimEnd().startsWith("○ Warning · agent #1 failed")).toBe(true);
    // The report is a body: the row says how to open it.
    expect(frame[1]?.trimEnd()).toBe("  ⎿ HTTP 500 · map repo ctrl+o to expand");
    app.unmount();
  });
});
