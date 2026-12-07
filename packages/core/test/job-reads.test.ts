import { describe, expect, test } from "bun:test";
import { agentRef } from "../src/agent-job-ledger.ts";
import {
  type JobLedger,
  type JobReadInput,
  type JobReadRow,
  type JobRowView,
  exitStateText,
  jobNaming,
  jobReadViews,
  launchedId,
  ledgerWith,
  readState,
  readTarget,
  stripReadHead,
  unnamedLabel,
} from "../src/job-reads.ts";
import { INTENT_MAX } from "../src/shell-intent.ts";
import { toolLabel } from "../src/tool-labels.ts";

let n = 0;
const row = (name: string, args: unknown, resultText?: string, status = "ok"): JobReadRow => ({
  id: `c${++n}`,
  name,
  args: JSON.stringify(args),
  status,
  ...(resultText !== undefined ? { resultText } : {}),
});
const launch = (id: string, description?: string, command = "./edgar.sh 8-K", name?: string) =>
  row(
    "shell",
    { command, run_in_background: true, ...(description ? { description } : {}) },
    `started background job ${agentRef(id, name)} (pid 4): \`${command}\`\nRead output with …`,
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
const notes = (rows: readonly JobReadInput[], ledger = EMPTY) =>
  readViews(rows, ledger).map((v) => v.note);

/** Every view, in row order: the launch rows included (`null`/`"folded"` kept). */
const views = (rows: readonly JobReadInput[], ledger = EMPTY) => jobReadViews(rows, ledger);

describe("the label is the job's NAME (s3 D6)", () => {
  test("an unnamed job is `job #N`, never the wire's id", () => {
    expect(labels([read("bg-1")])).toEqual(["job #1"]);
    expect(labels([agentStatus("sa-2", "x")])).toEqual(["agent #2"]);
    expect(labels([read("weird")])).toEqual(["weird"]);
  });
  test("the whole unnamedLabel table", () => {
    expect(unnamedLabel("bg-1")).toBe("job #1");
    expect(unnamedLabel("bg-42")).toBe("job #42");
    expect(unnamedLabel("sa-7")).toBe("agent #7");
    expect(unnamedLabel("sc-2")).toBe("sc-2");
    expect(unnamedLabel("nap")).toBe("nap");
  });
  test("the ledger's name wins over the launch row's", () => {
    const ledger = ledgerWith(EMPTY, "job", [{ id: "bg-1", name: "ledger-name" }]);
    expect(
      labels([launch("bg-1", "From launch", "cmd", "launch-name"), read("bg-1")], ledger),
    ).toEqual(["ledger-name"]);
  });
  test("then the launch row's `(name: x)`", () => {
    expect(labels([launch("bg-1", "From launch", "cmd", "nap"), read("bg-1")])).toEqual(["nap"]);
  });
  test("an invalid name is no name", () => {
    for (const bad of ["bg-2", "Evil", "", "nap nap", "a".repeat(21)]) {
      const ledger = ledgerWith(EMPTY, "job", [{ id: "bg-1", name: bad }]);
      expect(labels([launch("bg-1", undefined, "cmd", undefined), read("bg-1")], ledger)).toEqual([
        "job #1",
      ]);
    }
  });
  // A resumed session restarts `bg-N` at 1 (D12), so ONE id can be launched
  // twice. Each row keeps the launch it FOLLOWED: a later launch never renames
  // an earlier row ("never two rows reading alike").
  test("a REUSED id keeps every row's own launch", () => {
    const rows = [
      launch("bg-1", "Wait a bit", "sleep 9", "nap"),
      read("bg-1"),
      launch("bg-1", "Run the build", "make", "build"),
      read("bg-1"),
    ];
    const shown = views(rows).map((v) =>
      v === null || v === "folded" || v.kind === "control" ? v : `${v.label} · ${v.note}`,
    );
    expect(shown).toEqual([
      "nap · Wait a bit",
      "nap · Wait a bit",
      "build · Run the build",
      "build · Run the build",
    ]);
  });

  test("two ids with the SAME name both fall back to their `#N`", () => {
    const ledger = ledgerWith(EMPTY, "job", [
      { id: "bg-1", name: "nap" },
      { id: "bg-2", name: "nap" },
    ]);
    expect(labels([read("bg-1"), "gap", read("bg-2")], ledger)).toEqual(["job #1", "job #2"]);
    // …and the same name on two DIFFERENT kinds is not a clash (D1: separate
    // namespaces — every row says its verb).
    const both = ledgerWith(ledger, "agent", [{ id: "sa-1", name: "nap" }]);
    expect(labels([read("bg-1"), agentStatus("sa-1", "x")], both)).toEqual(["nap", "nap"]);
  });
});

describe("the launch rows (s3 D7/D8)", () => {
  test("REPRO A: a NAMED sub-agent launch is parsed and labels the status row", () => {
    const named = row(
      "agent_task",
      { description: "Map the auth flow", background: true, name: "map-auth" },
      `started in background as ${agentRef("sa-1", "map-auth")}: Map the auth flow. Its report …`,
    );
    expect(launchedId(named)).toEqual({ kind: "agent", id: "sa-1", name: "map-auth" });
    expect(labels([named, agentStatus("sa-1", "x")])).toEqual(["map-auth"]);
    const plain = row(
      "agent_task",
      { description: "Fix tests", background: true },
      `moved to background as ${agentRef("sa-2", undefined)}: Fix.`,
    );
    expect(launchedId(plain)).toEqual({ kind: "agent", id: "sa-2" });
  });
  test("a named shell launch parses, and shows as a launch view", () => {
    const named = launch("bg-2", "Wait a bit", "sleep 30", "nap");
    expect(launchedId(named)).toEqual({ kind: "job", id: "bg-2", name: "nap" });
    expect(views([named])[0]).toEqual({ kind: "launch", label: "nap", note: "Wait a bit" });
    // Unnamed: `job #N`, and the command is the note when there is no intent.
    expect(views([launch("bg-3", undefined, "serve --x")])[0]).toEqual({
      kind: "launch",
      label: "job #3",
      note: "serve --x",
    });
  });
  const task = (args: object, verb = "started in", id = "sa-1", name?: string) =>
    row("agent_task", args, `${verb} background as ${agentRef(id, name)}: d. Its report …`);

  test("a named background agent_task launch is an `agent_launch` view", () => {
    const named = task({ description: "Run it", background: true }, "started in", "sa-1", "tests");
    expect(views([named])[0]).toEqual({ kind: "agent_launch", label: "tests", note: "Run it" });
  });
  test("an unnamed one is `agent #1`; no description is an empty note", () => {
    expect(views([task({ description: "d", background: true })])[0]).toEqual({
      kind: "agent_launch",
      label: "agent #1",
      note: "d",
    });
    expect(views([task({ background: true })])[0]).toEqual({
      kind: "agent_launch",
      label: "agent #1",
      note: "",
    });
  });
  test("a moved call has no `background` flag and is still projected", () => {
    expect(views([task({ description: "d" }, "moved to")])[0]).toEqual({
      kind: "agent_launch",
      label: "agent #1",
      note: "d",
    });
  });
  test("a foreground report imitating `started in background` is not projected (D4)", () => {
    expect(views([task({ description: "d" })])[0]).toBeNull();
    expect(views([task({ description: "d", background: "true" })])[0]).toBeNull();
    // `launchedId` is unchanged: a later read still takes the name.
    const forged = task({ description: "d" }, "started in", "sa-1", "tests");
    expect(labels([forged, agentStatus("sa-1", "x")])).toEqual(["tests"]);
  });
  test("a refused or unsettled launch keeps its own row", () => {
    const args = { description: "d", background: true };
    expect(views([row("agent_task", args, "too many sub-agents", "error")])[0]).toBeNull();
    expect(views([row("agent_task", args, undefined, "running")])[0]).toBeNull();
  });
  test("two agents with one name both fall back to `agent #N`", () => {
    const args = { description: "d", background: true };
    const shown = views([
      task(args, "started in", "sa-1", "tests"),
      task(args, "started in", "sa-2", "tests"),
    ]).map((v) => (v !== null && v !== "folded" && v.kind === "agent_launch" ? v.label : v));
    expect(shown).toEqual(["agent #1", "agent #2"]);
  });
  test("an invalid name in a launch result is dropped", () => {
    const forged = row(
      "shell",
      { command: "x", run_in_background: true },
      "started background job bg-1 (name: BG-2) (pid 1): `x`",
    );
    expect(launchedId(forged)).toEqual({ kind: "job", id: "bg-1" });
  });
});

describe("the note chain (s2's old label table, re-pinned)", () => {
  const ledger = ledgerWith(EMPTY, "job", [
    { id: "bg-1", description: "From ledger", command: "ledger-cmd" },
  ]);

  test("the ledger's intent wins", () => {
    expect(notes([launch("bg-1", "From launch"), read("bg-1")], ledger)).toEqual(["From ledger"]);
  });
  test("then the launch row's intent", () => {
    expect(notes([launch("bg-1", "From launch"), read("bg-1")])).toEqual(["From launch"]);
  });
  test("a launch intent wins over a ledger command", () => {
    const only = ledgerWith(EMPTY, "job", [{ id: "bg-1", command: "ledger-cmd" }]);
    expect(notes([launch("bg-1", "From launch"), read("bg-1")], only)).toEqual(["From launch"]);
  });
  test("then the abbreviated command: ledger, else the launch's; first line, cut", () => {
    const only = ledgerWith(EMPTY, "job", [{ id: "bg-1", command: "ledger-cmd\nsecond" }]);
    expect(notes([read("bg-1")], only)).toEqual(["ledger-cmd"]);
    const long = "a".repeat(200);
    expect(notes([launch("bg-1", undefined, long), read("bg-1")])).toEqual([
      `${"a".repeat(INTENT_MAX)}…`,
    ]);
  });
  test("then nothing — never the id", () => {
    expect(notes([read("bg-9")])).toEqual([""]);
  });
  test("a hostile note is cleaned and capped", () => {
    const evil = `\u001b[31mred\u001b[0m\nline‮\u0007 ${"z".repeat(100_000)}`;
    const [note] = notes(
      [read("bg-1")],
      ledgerWith(EMPTY, "job", [{ id: "bg-1", description: evil }]),
    );
    expect(note?.startsWith("red line z")).toBe(true);
    expect(Array.from(note ?? "").length).toBe(INTENT_MAX + 1);
    expect(jobNaming({ description: evil }, "bg-1").note).toBe(note ?? "");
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
    const ledger = ledgerWith(EMPTY, "agent", [{ id: "sa-1", name: "map-auth" }]);
    const out = jobReadViews(
      [
        row("agent_control", { action: "kill", agent_id: "sa-1" }),
        row("agent_control", { action: "message", agent_id: "sa-9", text: "go" }),
        row("agent_message", { agent_id: "sa-1" }),
        row("shell_kill", { job_id: "bg-9" }),
        row("agent_control", { action: "status" }),
      ],
      ledger,
    );
    expect(out).toEqual([
      { kind: "control", subtitle: "kill map-auth" },
      { kind: "control", subtitle: "message agent #9" },
      { kind: "control", subtitle: "map-auth" },
      { kind: "control", subtitle: "job #9" },
      // `status` with no id is a READ of every child, and labels nothing (D6).
      {
        kind: "read",
        verb: "Status",
        label: "",
        note: "",
        state: "",
        count: 1,
        bodies: [],
      },
    ]);
  });
  test("jobNaming: the name, else `job #N`, and the intent/command as its note", () => {
    expect(jobNaming({ name: "nap", description: "Wait" }, "bg-2")).toEqual({
      label: "nap",
      note: "Wait",
    });
    expect(jobNaming({ name: "bg-2", command: "sleep 30" }, "bg-2")).toEqual({
      label: "job #2",
      note: "sleep 30",
    });
    expect(jobNaming({}, "sa-1")).toEqual({ label: "agent #1", note: "" });
  });
  test("toolLabel says `Read output`, and no surface says `BashOutput`", () => {
    expect(toolLabel("shell_output")).toBe("Read output");
    expect(toolLabel("shell")).toBe("Bash");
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
