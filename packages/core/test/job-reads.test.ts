import { describe, expect, test } from "bun:test";
import {
  type JobLedger,
  type JobReadInput,
  type JobReadRow,
  type JobRowView,
  exitStateText,
  jobLabel,
  jobReadViews,
  launchedId,
  ledgerWith,
  readState,
  readTarget,
  stripReadHead,
} from "../src/job-reads.ts";
import { INTENT_MAX } from "../src/shell-intent.ts";

let n = 0;
const row = (name: string, args: unknown, resultText?: string, status = "ok"): JobReadRow => ({
  id: `c${++n}`,
  name,
  args: JSON.stringify(args),
  status,
  ...(resultText !== undefined ? { resultText } : {}),
});
const launch = (id: string, description?: string, command = "./edgar.sh 8-K") =>
  row(
    "shell",
    { command, run_in_background: true, ...(description ? { description } : {}) },
    `started background job ${id} (pid 4): \`${command}\`\nRead output with …`,
  );
const read = (id: string, status = "running", out = "x") =>
  row("shell_output", { job_id: id }, `[${id} · ${status}]\n${out}`);
const agentStatus = (id: string | undefined, text: string, status = "ok") =>
  row("agent_control", { action: "status", ...(id ? { agent_id: id } : {}) }, text, status);

const EMPTY: JobLedger = new Map();
const readViews = (rows: readonly JobReadInput[], ledger = EMPTY) =>
  jobReadViews(rows, ledger).filter(
    (v): v is Extract<JobRowView, { kind: "read" }> =>
      v !== null && v !== "folded" && v.kind === "read",
  );
const labels = (rows: readonly JobReadInput[], ledger = EMPTY) =>
  readViews(rows, ledger).map((v) => v.label);

describe("label order (D3)", () => {
  const ledger = ledgerWith(EMPTY, "job", [
    { id: "bg-1", description: "From ledger", command: "ledger-cmd" },
  ]);

  test("the ledger wins over the launch row", () => {
    expect(labels([launch("bg-1", "From launch"), read("bg-1")], ledger)).toEqual(["From ledger"]);
  });
  test("then the launch row's intent", () => {
    expect(labels([launch("bg-1", "From launch"), read("bg-1")])).toEqual(["From launch"]);
  });
  test("a launch intent wins over a ledger command", () => {
    const only = ledgerWith(EMPTY, "job", [{ id: "bg-1", command: "ledger-cmd" }]);
    expect(labels([launch("bg-1", "From launch"), read("bg-1")], only)).toEqual(["From launch"]);
  });
  test("then the abbreviated command: ledger, else the launch's; first line, cut", () => {
    const only = ledgerWith(EMPTY, "job", [{ id: "bg-1", command: "ledger-cmd\nsecond" }]);
    expect(labels([read("bg-1")], only)).toEqual(["ledger-cmd"]);
    const long = "a".repeat(200);
    expect(labels([launch("bg-1", undefined, long), read("bg-1")])).toEqual([
      `${"a".repeat(INTENT_MAX)}…`,
    ]);
  });
  test("then nothing — never the id", () => {
    expect(labels([read("bg-9")])).toEqual([""]);
  });
  test("an agent_task launch (started or moved) names an agent read", () => {
    for (const how of ["started in background as", "moved to background as"]) {
      const task = row("agent_task", { description: "Map auth" }, `${how} sa-1: Map auth. Its …`);
      expect(launchedId(task)).toEqual({ kind: "agent", id: "sa-1" });
      expect(labels([task, agentStatus("sa-1", "x")])).toEqual(["Map auth"]);
    }
  });
  test("a hostile label is cleaned and capped", () => {
    const evil = `\u001b[31mred\u001b[0m\nline‮\u0007 ${"z".repeat(100_000)}`;
    const [label] = labels(
      [read("bg-1")],
      ledgerWith(EMPTY, "job", [{ id: "bg-1", description: evil }]),
    );
    expect(label?.startsWith("red line z")).toBe(true);
    expect(Array.from(label ?? "").length).toBe(INTENT_MAX + 1);
    expect(jobLabel({ description: evil })).toBe(label ?? "");
  });
});

describe("fold (D4/D5)", () => {
  test("adjacent reads of one target fold at the LAST position with the last state", () => {
    const out = jobReadViews(
      [read("bg-1", "running", "one"), "transparent", read("bg-1", "exited (exit=0)", "two")],
      EMPTY,
    );
    expect(out[0]).toBe("folded");
    expect(out[1]).toBeNull();
    expect(out[2]).toMatchObject({ kind: "read", count: 2, state: "exited (code 0)" });
    const view = out[2] as Extract<JobRowView, { kind: "read" }>;
    expect(view.bodies).toEqual([
      { source: 0, text: "[running]\none" },
      { source: 2, text: "[exited (code 0)]\ntwo" },
    ]);
  });
  test("text, another tool or a notice between two reads makes two rows", () => {
    for (const between of ["gap", row("fs_read", { path: "a" }, "x")] as JobReadInput[]) {
      expect(readViews([read("bg-1"), between, read("bg-1")]).map((v) => v.count)).toEqual([1, 1]);
    }
  });
  test("A, B, A are three rows", () => {
    expect(readViews([read("bg-1"), read("bg-2"), read("bg-1")]).map((v) => v.count)).toEqual([
      1, 1, 1,
    ]);
  });
  test("agent reads fold; 'all' is its own target, and so is each verb", () => {
    const rows = [
      agentStatus("sa-1", "x"),
      agentStatus("sa-1", "x"),
      agentStatus(undefined, "x"),
      agentStatus(undefined, "x"),
    ];
    expect(readViews(rows).map((v) => v.count)).toEqual([2, 2]);
  });
  test("a control row closes the group", () => {
    const kill = row("shell_kill", { job_id: "bg-1" }, "killed");
    expect(readViews([read("bg-1"), kill, read("bg-1")]).map((v) => v.count)).toEqual([1, 1]);
  });
  test("a running read keeps the group's previous state, else none", () => {
    const waiting = row("shell_output", { job_id: "bg-1", wait_s: 60 }, undefined, "running");
    expect(readViews([read("bg-1"), waiting])[0]).toMatchObject({ count: 2, state: "running" });
    expect(readViews([waiting])[0]).toMatchObject({ count: 1, state: "", bodies: [] });
  });
});

describe("state (D7)", () => {
  const shell = (bracket: string, status = "ok") =>
    readState(row("shell_output", { job_id: "bg-1" }, `${bracket}\nout`, status));
  test("shell_output", () => {
    expect(shell("[bg-1 · running]")).toBe("running");
    expect(shell("[bg-1 · exited (exit=3) · waited 2.0s]")).toBe("exited (code 3)");
    expect(shell("[bg-1 · killed]")).toBe("killed");
    expect(shell("[bg-1 · killed (exit=-1) · capped]")).toBe("killed (code -1)");
    expect(shell("garbage")).toBe("");
    expect(shell("[bg-7 · running]")).toBe("");
    expect(shell("no such job", "error")).toBe("error");
  });
  const agent = (text: string, status = "ok") => readState(agentStatus("sa-1", text, status));
  test("agent status", () => {
    expect(agent("sa-1 · explore · Map · the flow · running 12s · 3 tools · 1.2k tokens")).toBe(
      "running",
    );
    expect(
      agent(
        "1 background sub-agent (of 2 allowed)\nsa-1 · e · d · running 1m 2s · 1 tool · 0 tokens",
      ),
    ).toBe("running");
    expect(agent("sa-1 ended (end_turn) 3s ago after 2 tool uses. Its report …")).toBe(
      "ended (end_turn)",
    );
    expect(agent("sa-1 ended (error) after 2 tool uses. Its report …")).toBe("failed");
    expect(agent("no such background sub-agent: sa-1 — it finished", "error")).toBe("not found");
    expect(agent("boom", "error")).toBe("error");
    expect(agent("whatever")).toBe("");
    expect(readState(agentStatus(undefined, "sa-1 · e · d · running 1s · 1 tool · 2 tokens"))).toBe(
      "",
    );
  });
  test("an exit's state", () => {
    expect(exitStateText("exited", 0)).toBe("exited (code 0)");
    expect(exitStateText("killed", null)).toBe("killed");
  });
});

describe("heads, controls, duplicates, ledger", () => {
  test("stripReadHead removes the id from the structured head only", () => {
    expect(stripReadHead("[bg-1 · running · capped]\nbg-1 · kept", "Read output", "bg-1")).toBe(
      "[running · capped]\nbg-1 · kept",
    );
    expect(
      stripReadHead("1 background sub-agent\nsa-1 · explore · Map\n  last", "Status", "sa-1"),
    ).toBe("1 background sub-agent\nexplore · Map\n  last");
    expect(stripReadHead("sa-1 ended (x) after 1 tool use.", "Status", "sa-1")).toBe(
      "ended (x) after 1 tool use.",
    );
    const all = "sa-1 · e · a · running 1s\n  last\nsa-2 · e · b · running 2s";
    expect(stripReadHead(all, "Status", undefined)).toBe(
      "e · a · running 1s\n  last\ne · b · running 2s",
    );
  });
  test("targets and control subtitles carry the label, never the id", () => {
    expect(readTarget(row("agent_status", { agent_id: "sa-1" }))?.verb).toBe("Status");
    expect(readTarget(row("fs_read", { path: "a" }))).toBeNull();
    const ledger = ledgerWith(EMPTY, "agent", [{ id: "sa-1", description: "Map" }]);
    const out = jobReadViews(
      [
        row("agent_control", { action: "kill", agent_id: "sa-1" }),
        row("agent_control", { action: "message", agent_id: "sa-9", text: "go" }),
        row("agent_message", { agent_id: "sa-1" }),
        row("shell_kill", { job_id: "bg-9" }),
      ],
      ledger,
    );
    expect(out).toEqual([
      { kind: "control", subtitle: "kill Map" },
      { kind: "control", subtitle: "message" },
      { kind: "control", subtitle: "Map" },
      { kind: "control", subtitle: "" },
    ]);
  });
  test("duplicate intents of two targets get their start time; unknown start does not", () => {
    const at = new Date(2026, 10, 29, 9, 5).getTime();
    const later = new Date(2026, 10, 29, 14, 30).getTime();
    const ledger = ledgerWith(EMPTY, "job", [
      { id: "bg-1", description: "Same", startedAt: at },
      { id: "bg-2", description: "Same", startedAt: later },
    ]);
    expect(labels([read("bg-1"), read("bg-2")], ledger)).toEqual(["Same · 09:05", "Same · 14:30"]);
    expect(labels([read("bg-1"), "gap", read("bg-1")], ledger)).toEqual(["Same", "Same"]);
    expect(
      labels([launch("bg-1", "Same"), launch("bg-2", "Same"), read("bg-1"), read("bg-2")]),
    ).toEqual(["Same", "Same"]);
  });
  test("ledgerWith merges field-wise and returns prev on a no-op", () => {
    const a = ledgerWith(EMPTY, "job", [{ id: "bg-1", description: "D", startedAt: 1 }]);
    const b = ledgerWith(a, "job", [{ id: "bg-1", command: "ls" }]);
    expect(b.get("bg-1")).toEqual({ kind: "job", description: "D", command: "ls", startedAt: 1 });
    expect(ledgerWith(b, "job", [{ id: "bg-1", description: "D" }])).toBe(b);
    expect(ledgerWith(b, "job", [{ id: "bg-1" }])).toBe(b);
    expect(ledgerWith(b, "job", [])).toBe(b);
  });
});
