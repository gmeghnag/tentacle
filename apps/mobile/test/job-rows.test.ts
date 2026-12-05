/**
 * docs/feat/job-rows-s3.md D11: the phone's half of the job projection — a job's
 * reads folded into one row apiece, named by its slug (never its `bg-N` id), and
 * the ledger the memo rides on.
 */
import { describe, expect, test } from "bun:test";
import { type JobLedger, ledgerWith } from "@tentacle/core";
import type { JobRow } from "@tentacle/protocol";
import { activityView } from "../src/activity.ts";
import { projectJobRows } from "../src/job-rows.ts";
import type { SessionScreenState } from "../src/session-screen-controller.ts";
import { createJobLedgerMemo, deriveSlices } from "../src/session-store.ts";
import { liveRow, stepLayout, stepRowView } from "../src/tool-steps.ts";
import type { Row, ToolRow, ToolStatus } from "../src/transcript-rows.ts";

const tool = (key: string, extra: Partial<ToolRow> = {}): ToolRow => ({
  kind: "tool",
  key,
  id: key,
  name: "shell",
  label: "Bash",
  args: "{}",
  status: "ok" as ToolStatus,
  ...extra,
});
const text = (key: string, body: string): Row => ({
  kind: "assistant",
  key,
  text: body,
  version: body.length,
});
const think = (key: string): Row => ({ kind: "reasoning", key, text: "hmm", version: 4 });

/** The launch as `tools/src/builtins.ts` writes it, with the name honoured. */
const launch = (id: string, name?: string): ToolRow =>
  tool("c1", {
    name: "shell",
    args: JSON.stringify({
      command: "sleep 20",
      description: "Wait a bit",
      run_in_background: true,
      ...(name === undefined ? {} : { name }),
    }),
    output: `started background job ${id}${name === undefined ? "" : ` (name: ${name})`}: \`sleep 20\`\nRead output with shell_output({ job_id: "${id}" }); stop it with shell_kill({ job_id: "${id}" }).`,
  });
const read = (key: string, id: string, status: string, body: string): ToolRow =>
  tool(key, {
    name: "shell_output",
    label: "BashOutput",
    args: JSON.stringify({ job_id: id }),
    output: `[${id} · ${status}]\n${body}`,
  });

/** What the daemon reported (the activity `jobs` update carries `name`). */
const ledgerOf = (id: string, name: string | undefined): JobLedger =>
  ledgerWith(new Map(), "job", [{ id, description: "Wait a bit", ...(name ? { name } : {}) }]);

const strings = (value: unknown): string => JSON.stringify(value);

const NAMED = ledgerOf("bg-1", "nap");

describe("projectJobRows", () => {
  test("a named launch, a thought and two reads: one launch row, one folded read row", () => {
    const rows: Row[] = [
      launch("bg-1", "nap"),
      read("c2", "bg-1", "running", "a"),
      think("r1"),
      read("c3", "bg-1", "exited (exit=0)", "b"),
    ];
    const projected = projectJobRows(rows, NAMED);
    // The first read folded into the second; the thought is not a row of its own.
    expect(projected.map((row) => row.key)).toEqual(["c1", "r1", "c3"]);

    const launchRow = projected[0] as ToolRow;
    expect(launchRow.job).toMatchObject({ kind: "launch", label: "nap", note: "Wait a bit" });
    const launchView = stepRowView(launchRow, null, false);
    expect(launchView.name).toEqual({ tool: "nap" });
    expect(launchView.note).toBe("Wait a bit");
    // The model-facing result is never drawn: it names the id.
    expect(launchView.output).toBeNull();
    expect(strings(launchView)).not.toContain("bg-1");

    const fold = stepRowView(projected[2] as ToolRow, null, false);
    expect(fold.name).toEqual({ server: "Read output", tool: "nap" });
    expect(fold.note).toBe("Wait a bit");
    expect(fold.trailing).toBe("×2 · exited (code 0)");
    // A read is not a unit of work: no duration, no live clock, no command.
    expect(fold.live).toBe(false);
    expect(fold.subtitle).toBe("");
    expect(fold.command).toEqual([]);
    expect(fold.a11yLabel).toBe("Read output, nap, Wait a bit, read 2 times, exited (code 0)");
    expect(strings(fold)).not.toContain("bg-");
    expect(strings(fold)).not.toContain("sa-");
  });

  test("a background agent launch: name + task, no output, no id", () => {
    const row = tool("c1", {
      name: "agent_task",
      label: "Agent",
      args: JSON.stringify({ description: "Run the test suite", background: true, name: "tests" }),
      output:
        "started in background as sa-1 (name: tests): Run the test suite. Its report will arrive later as a [background] note; you can keep working or end your turn.",
      durationMs: 1200,
    });
    const projected = projectJobRows([row], new Map())[0] as ToolRow;
    const view = stepRowView(projected, null, false);
    expect(view.name).toEqual({ server: "Agent", tool: "tests" });
    expect(view.note).toBe("Run the test suite");
    expect(view.subtitle).toBe("");
    expect(view.subline).toBeNull();
    expect(view.command).toEqual([]);
    expect(view.output).toBeNull();
    expect(view.tappable).toBe(false);
    expect(view.trailing).not.toBe("");
    expect(view.a11yLabel).toBe("Agent, tests, Run the test suite");
    expect(strings(view)).not.toContain("sa-1");
  });

  test("an unnamed job reads `job #N`", () => {
    const projected = projectJobRows(
      [launch("bg-1"), read("c2", "bg-1", "running", "a")],
      new Map(),
    );
    expect(stepRowView(projected[0] as ToolRow, null, false).name).toEqual({ tool: "job #1" });
  });

  test("text between two reads keeps two rows", () => {
    const rows: Row[] = [
      launch("bg-1", "nap"),
      read("c2", "bg-1", "running", "a"),
      text("a1", "still going"),
      read("c3", "bg-1", "running", "b"),
    ];
    const projected = projectJobRows(rows, NAMED);
    expect(projected.map((row) => row.key)).toEqual(["c1", "c2", "a1", "c3"]);
    expect(stepRowView(projected[1] as ToolRow, null, false).trailing).toBe("running");
    expect(stepRowView(projected[3] as ToolRow, null, false).trailing).toBe("running");
  });

  test("`agent_control status` reads `Status · agent #1`", () => {
    const row = tool("c9", {
      name: "agent_control",
      label: "AgentControl",
      args: JSON.stringify({ action: "status", agent_id: "sa-1" }),
      output: "sa-1 · explore · Map the auth flow · running",
    });
    const view = stepRowView(projectJobRows([row], new Map())[0] as ToolRow, null, false);
    expect(view.name).toEqual({ server: "Status", tool: "agent #1" });
    expect(strings(view)).not.toContain("sa-");
  });

  test("identity: an unchanged row is the same object, no job call is the array itself", () => {
    const rows: Row[] = [launch("bg-1", "nap"), read("c2", "bg-1", "running", "a")];
    const one = projectJobRows(rows, NAMED);
    // Per-ROW identity is stable (a publish that changed nothing re-projects the
    // same objects); the array is a projection, so it is not `rows` itself.
    const again = projectJobRows(rows, NAMED);
    expect(again[0]).toBe(one[0] as Row);
    expect(again[1]).toBe(one[1] as Row);
    expect(again).not.toBe(rows);
    // A folded group that grew is a new object, the launch row is not.
    const two = projectJobRows([...rows, read("c3", "bg-1", "running", "b")], NAMED);
    expect(two[0]).toBe(one[0] as Row);
    expect(two.at(-1)).not.toBe(one.at(-1) as Row);
    const plain: Row[] = [text("a1", "hi"), tool("c5", { name: "fs_read", label: "Read" })];
    expect(projectJobRows(plain, NAMED)).toBe(plain);
  });

  test("the last row is never projected away (no folded read is the last one)", () => {
    const rows: Row[] = [
      launch("bg-1", "nap"),
      read("c2", "bg-1", "running", "a"),
      read("c3", "bg-1", "running", "b"),
    ];
    const projected = projectJobRows(rows, NAMED);
    expect(projected.map((row) => row.key)).toEqual(["c1", "c3"]);
    // A job row is never the live-text slot: the fold keeps the list's tail whole.
    expect(liveRow(projected, true)).toBeNull();
  });
});

/** A screen state with only what a slice derivation reads. */
function state(
  rows: readonly Row[],
  jobs: readonly JobRow[] = [],
  running = false,
): SessionScreenState {
  return {
    transcript: { rows: [], link: "up", turn: null, closed: false },
    activity: {
      subagents: null,
      jobs: jobs.length === 0 ? null : { rows: jobs, count: jobs.length },
      finished: [],
      reports: new Map(),
      opened: [],
      schedules: [],
    },
    view: { rows, composer: { running } },
    sheet: { kind: null },
  } as unknown as SessionScreenState;
}

describe("deriveSlices", () => {
  test("the settled rows are the PROJECTED ones, and the cells keep their keys", () => {
    const rows: Row[] = [
      launch("bg-1", "nap"),
      read("c2", "bg-1", "running", "a"),
      read("c3", "bg-1", "exited (exit=0)", "b"),
    ];
    const slices = deriveSlices(
      state(rows, [{ id: "bg-1", command: "sleep 20", startedAt: 1, status: "running" }]),
    );
    expect(slices.rows.settled.map((row) => row.key)).toEqual(["c1", "c3"]);
    expect(slices.rows.cells.map(([key]) => key)).toEqual(["c1", "c3"]);
  });

  test("the live slot is the last row, and never a folded one", () => {
    const rows: Row[] = [
      launch("bg-1", "nap"),
      read("c2", "bg-1", "running", "a"),
      read("c3", "bg-1", "running", "b"),
      text("a1", "still going"),
    ];
    const slices = deriveSlices(state(rows, [], true));
    expect(slices.tail.live?.key).toBe("a1");
    expect(slices.rows.settled.map((row) => row.key)).toEqual(["c1", "c3"]);
    expect(slices.rows.cells.map(([key]) => key)).toEqual(["c1", "c3"]);
  });
});

describe("the job ledger memo", () => {
  const job = (over: Partial<JobRow> = {}): JobRow => ({
    id: "bg-1",
    command: "sleep 20",
    startedAt: 1,
    status: "running",
    ...over,
  });

  test("an unchanged report keeps the ledger's identity (the list memo's key)", () => {
    const memo = createJobLedgerMemo();
    const first = state([], [job({ name: "nap" })]);
    const ledger = memo(first);
    expect(ledger.get("bg-1")).toMatchObject({ kind: "job", name: "nap" });
    // A publish that carried no new report: the same arrays, the same ledger.
    const published = { ...first, view: { ...first.view } };
    expect(memo(published)).toBe(ledger);
    // A NEW report is a new ledger.
    const next = {
      ...first,
      activity: {
        ...first.activity,
        jobs: { rows: [job({ name: "nap", status: "running" })], count: 1 },
      },
    };
    expect(memo(next)).not.toBe(ledger);
  });

  test("an empty session costs no allocation", () => {
    const memo = createJobLedgerMemo();
    expect(memo(state([]))).toBe(memo(state([])));
  });
});

describe("the activity panel's job rows", () => {
  const NONE = {
    subagents: null,
    jobs: null,
    finished: [],
    reports: new Map(),
    opened: [],
    schedules: [],
  };

  test("a named job paints its slug, an unnamed one `job #N` — never the id", () => {
    const v = activityView(
      {
        ...NONE,
        jobs: {
          rows: [
            { id: "bg-1", command: "sleep 20", startedAt: 0, status: "running", name: "nap" },
            { id: "bg-2", command: "npm run watch", startedAt: 0, status: "running" },
          ],
          count: 2,
        },
      },
      0,
    );
    const rows = v.groups.flatMap((group) => group.rows);
    expect(rows.map((row) => row.label)).toEqual(["nap", "job #2"]);
    // The id stays the KEY, never a painted string.
    expect(rows.map((row) => row.meta)).toEqual(["nap · running · 0s", "job #2 · running · 0s"]);
    expect(rows.map((row) => row.title)).toEqual(["sleep 20", "npm run watch"]);
  });
});
