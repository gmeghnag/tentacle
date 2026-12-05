/**
 * docs/feat/job-rows-s2.md: background-job calls in the REAL App's timeline —
 * named by intent, consecutive reads folded, no `bg-N` / `sa-N`.
 */
import { describe, expect, test } from "bun:test";
import type { BackgroundJob, ChatMessage, JobLedger } from "@tentacle/core";
import { PermissionBroker } from "@tentacle/core";
import { render } from "ink-testing-library";
import { App } from "../src/App.tsx";
import type { SessionController } from "../src/app-types.ts";
import { emptyLedger, foldExit, foldReports, projectJobItems } from "../src/job-items.ts";
import { itemLines } from "../src/render-lines.ts";
import { messagesToItems } from "../src/resume.ts";
import type { DisplayItem } from "../src/state.ts";
import { inertSession } from "./session-stub.ts";

const call = (id: string, name: string, args: unknown) => ({
  id,
  name,
  arguments: JSON.stringify(args),
});
type Step = [id: string, name: string, args: unknown, result: string];
const history = (...steps: (Step | string)[]): DisplayItem[] =>
  messagesToItems(
    steps.flatMap<ChatMessage>((step) =>
      typeof step === "string"
        ? [{ role: "assistant" as const, content: step }]
        : [
            {
              role: "assistant" as const,
              content: "",
              toolCalls: [call(step[0], step[1], step[2])],
            },
            { role: "tool" as const, toolCallId: step[0], content: step[3] },
          ],
    ),
  ) as DisplayItem[];

const INTENT = "Status 8-K TTWO e MRVL";
const LAUNCH: Step = [
  "c1",
  "shell",
  { command: "./edgar.sh 8-K TTWO", description: INTENT, run_in_background: true },
  "started background job bg-2: `./edgar.sh 8-K TTWO`\nRead output with …",
];
const read = (id: string, job: string, status: string, out: string): Step => [
  id,
  "shell_output",
  { job_id: job },
  `[${job} · ${status}]\n${out}`,
];
const REPRO: (Step | string)[] = [
  LAUNCH,
  read("c2", "bg-2", "running", "TTWO: exit 0"),
  read("c3", "bg-2", "exited (exit=0)", "MRVL: exit 0"),
  [
    "c4",
    "agent_control",
    { action: "status", agent_id: "sa-1" },
    "1 background sub-agent (of 4 allowed)\nsa-1 · explore · Map the auth flow · running 12s · 3 tools · 1.2k tokens · 0 unread\n  last 1: Read",
  ],
];

async function until(check: () => boolean, what: () => string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out:\n${what()}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

function mount(items: DisplayItem[], rows: readonly object[] = [], agents: readonly object[] = []) {
  const exits = new Set<(job: BackgroundJob) => void>();
  const session = {
    ...inertSession(),
    // An exit arms a wake turn: it ends at once.
    async *send() {
      yield { type: "turn_end", reason: "end_turn" };
    },
    onSubagents(listener: (next: readonly object[]) => void) {
      listener(agents);
      return () => {};
    },
    onJobs(listener: (r: { rows: readonly object[]; count: number }) => void) {
      listener({ rows, count: rows.length });
      return () => {};
    },
  } as unknown as SessionController;
  const jobs = {
    onStart: () => () => {},
    onExit(listener: (job: BackgroundJob) => void) {
      exits.add(listener);
      return () => exits.delete(listener);
    },
    read: () => undefined,
    kill: () => false,
    list: () => [],
    dispose: () => {},
  };
  const app = render(
    <App
      createSession={() => session}
      model="qwen3"
      cwd="/tmp/work"
      jobs={jobs as never}
      permissions={new PermissionBroker()}
      initialItems={items}
    />,
  );
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping SGR is the point
  const frame = () => (app.lastFrame() ?? "").replace(/\u001b\[[0-9;]*m/g, "");
  const shows = (text: string) => until(() => frame().includes(text), frame);
  /**
   * Consecutive calls are one closed group row (docs/feat/tool-group.md): click
   * every closed `❯ Ran …` row open, one at a time (a click shifts the rows below).
   */
  const openGroups = async () => {
    const stdin = app.stdin as unknown as { listenerCount(event: string): number };
    await until(() => stdin.listenerCount("readable") > 0, frame);
    for (let guard = 0; guard < 10; guard++) {
      const y = frame()
        .split("\n")
        .findIndex((l) => l.startsWith("❯ Ran "));
      if (y < 0) return;
      app.stdin.write(`\u001B[<0;3;${y + 1}M`);
      app.stdin.write(`\u001B[<0;3;${y + 1}m`);
      await until(() => !frame().split("\n")[y]?.startsWith("❯ Ran "), frame);
      // let the click's re-layout settle before the next row's y is read
      await new Promise((r) => setTimeout(r, 60));
    }
  };
  return {
    openGroups,
    app,
    frame,
    shows,
    exit: async (job: BackgroundJob) => {
      await until(() => exits.size > 0, frame);
      for (const l of exits) l(job);
    },
    /** The timeline's header rows (the dock below it still has ids: D11). */
    heads: () =>
      frame()
        .split("\n")
        .filter((l) => /^[●○]/.test(l))
        .map((l) => l.trimEnd()),
  };
}

describe("the App's job rows", () => {
  test("the repro transcript: intent rows, folded, collapsed, no ids", async () => {
    // The status read's child has no launch row: the live report names it.
    const t = mount(history(...REPRO), [], [{ id: "sa-1", description: "Map the auth flow" }]);
    await t.openGroups();
    await t.shows(`● Read output · job #2  ${INTENT} ×2 · exited (code 0)`);
    await t.shows("● Status · agent #1  Map the auth flow · running");
    await t.exit({
      id: "bg-2",
      command: "./edgar.sh 8-K TTWO",
      description: INTENT,
      startedAt: 1,
      status: "exited",
      exitCode: 0,
    });
    await t.shows(`○ job #2 finished · ${INTENT}`);
    // The TIMELINE only: the dock under the composer keeps its id column (D11).
    const frame = t.frame().split("───")[0] ?? "";
    for (const gone of ["bg-", "sa-", "BashOutput", "TTWO: exit 0", "MRVL: exit 0", "last 1"]) {
      expect(frame).not.toContain(gone);
    }
    t.app.unmount();
  });

  test("Ctrl+O shows both reads' outputs in order, their heads without the id", async () => {
    const t = mount(history(...REPRO.slice(0, 3)));
    await t.openGroups();
    await t.shows("×2");
    const stdin = t.app.stdin as unknown as { listenerCount(event: string): number };
    await until(() => stdin.listenerCount("readable") > 0, t.frame);
    t.app.stdin.write("\u000f");
    await t.shows("MRVL: exit 0");
    const frame = t.frame();
    const at = ["[running]", "TTWO: exit 0", "[exited (code 0)]", "MRVL: exit 0"].map((s) =>
      frame.indexOf(s),
    );
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(frame).not.toContain("[bg-2");
    t.app.unmount();
  });

  test("assistant text between two reads keeps two rows", async () => {
    const t = mount(
      history(
        LAUNCH,
        read("c2", "bg-2", "running", "a"),
        "still going",
        read("c3", "bg-2", "running", "b"),
      ),
    );
    await t.openGroups();
    await t.shows("still going");
    expect(
      t.heads().filter((l) => l === `● Read output · job #2  ${INTENT} · running`),
    ).toHaveLength(2);
    t.app.unmount();
  });

  test("live: the report names a read with no launch row (the label is the id's, D6)", async () => {
    const row = (id: string) => ({
      id,
      command: "watch x",
      description: "Watch the build",
      startedAt: 1,
      status: "running",
    });
    const t = mount(
      history(read("c2", "bg-5", "running", "a"), read("c3", "bg-6", "running", "b")),
      [row("bg-5"), row("bg-6")],
    );
    await t.openGroups();
    await t.shows("● Read output · job #5  Watch the build · running");
    await t.shows("● Read output · job #6  Watch the build · running");
    t.app.unmount();
  });

  test("live: an exit with no description takes the report's intent", async () => {
    const t = mount(history("hi"), [
      { id: "bg-7", command: "sleep 9", description: "Wait a bit", startedAt: 1 },
    ]);
    await t.shows("hi");
    // What `cli/local-runtime.ts` builds from the wire's notice: no description.
    await t.exit({
      id: "bg-7",
      command: "sleep 9",
      startedAt: 2,
      status: "killed",
      exitCode: null,
    });
    await t.shows("○ job #7 stopped · Wait a bit");
    t.app.unmount();
  });

  test("a kill row names its target and keeps its result collapsed", async () => {
    const t = mount(
      history(LAUNCH, ["c9", "shell_kill", { job_id: "bg-2" }, "killed background job bg-2"]),
    );
    await t.openGroups();
    await t.shows("● BashKill job #2");
    expect(t.frame()).not.toContain("bg-2");
    t.app.unmount();
  });

  // A named launch, as `tools/src/builtins.ts` writes it (job-rows-s3 D3/D10).
  const launch = (id: string, name: string | undefined, command: string, intent: string): Step => [
    "c1",
    "shell",
    { command, description: intent, run_in_background: true, ...(name ? { name } : {}) },
    `started background job ${id}${name === undefined ? "" : ` (name: ${name})`} (pid 4242): \`${command}\`\nRead output with shell_output({ job_id: "${id}" }); stop it with shell_kill({ job_id: "${id}" }).`,
  ];

  test("a named launch: the name titles the row, the intent explains it, no id anywhere", async () => {
    const t = mount(
      history(
        launch("bg-1", "nap", "sleep 20", "Wait a bit"),
        read("c2", "bg-1", "running", "a"),
        read("c3", "bg-1", "exited (exit=0)", "b"),
      ),
    );
    await t.openGroups();
    await t.shows("● nap  Wait a bit");
    await t.shows("● Read output · nap  Wait a bit ×2 · exited (code 0)");
    await t.exit({
      id: "bg-1",
      command: "sleep 20",
      description: "Wait a bit",
      name: "nap",
      startedAt: 1,
      status: "exited",
      exitCode: 0,
    });
    await t.shows("○ nap finished · Wait a bit");
    const frame = t.frame().split("───")[0] ?? "";
    for (const gone of ["bg-1", "BashOutput", "shell_output({", "started background job"]) {
      expect(frame).not.toContain(gone);
    }
    t.app.unmount();
  });

  test("an unnamed launch reads `job #N`: never the wire's id", async () => {
    const t = mount(history(launch("bg-1", undefined, "sleep 20", "Wait a bit")));
    await t.openGroups();
    await t.shows("● job #1  Wait a bit");
    // The command stays, on its `$` row (the shape every shell row keeps).
    await t.shows("⎿ $ sleep 20");
    expect(t.frame()).not.toContain("bg-1");
    t.app.unmount();
  });

  const AGENT_ARGS = { description: "Run the test suite", prompt: "p", name: "tests" };
  const agentLaunch = (verb: "started in" | "moved to"): Step => [
    "c1",
    "agent_task",
    verb === "started in" ? { ...AGENT_ARGS, background: true } : AGENT_ARGS,
    `${verb} background as sa-1 (name: tests): Run the test suite. Its report will arrive later as a [background] note; you can keep working or end your turn.`,
  ];

  for (const verb of ["started in", "moved to"] as const) {
    test(`a background agent (${verb}): name + task, never the result or the id`, async () => {
      const t = mount(history(agentLaunch(verb)));
      await t.shows("● Agent · tests  Run the test suite");
      for (const gone of ["sa-1", "background as", "[background]", "⎿"]) {
        expect(t.frame()).not.toContain(gone);
      }
      // A click on the header opens the whole intent, and still no result.
      const stdin = t.app.stdin as unknown as { listenerCount(event: string): number };
      await until(() => stdin.listenerCount("readable") > 0, t.frame);
      const y = t
        .frame()
        .split("\n")
        .findIndex((l) => l.startsWith("● Agent · tests"));
      t.app.stdin.write(`\u001B[<0;3;${y + 1}M`);
      t.app.stdin.write(`\u001B[<0;3;${y + 1}m`);
      await t.shows("⎿ Run the test suite");
      expect(t.heads()).toContain("● Agent · tests");
      expect(t.frame()).not.toContain("sa-1");
      expect(t.frame()).not.toContain("background as");
      t.app.unmount();
    });
  }

  test("a live moved row with a sub-agent still draws its tree", async () => {
    const [item] = history(agentLaunch("moved to"));
    const sub = {
      agentType: "explore",
      description: "Run the test suite",
      activities: ["Read a.ts"],
      toolUses: 1,
      tokens: 10,
      done: true,
      stopReason: "background",
      movedTo: "sa-1",
    };
    const t = mount([{ ...item, sub } as unknown as DisplayItem]);
    await t.shows("└─ → background · its report will arrive later");
    expect(t.frame()).toContain("● Agent Run the test suite");
    expect(t.frame()).not.toContain("● Agent · tests");
    expect(t.frame()).not.toContain("sa-1");
    t.app.unmount();
  });

  test("a narrow terminal keeps one row: the label first, the note cut", () => {
    const [item] = projectJobItems(history(agentLaunch("started in")), new Map());
    const lines = item === undefined ? [] : itemLines(item, { width: 28, expandAll: false });
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping SGR is the point
    const plain = lines.map((l) => l.replace(/\u001b\[[0-9;]*m/g, ""));
    expect(plain).toHaveLength(1);
    expect(plain[0]).toStartWith("● Agent · tests  Run");
    expect(plain[0]).toContain("…");
    expect(plain[0]?.length).toBeLessThanOrEqual(28);
  });

  test("Ctrl+O on a launch opens the command, never the model-facing result", async () => {
    const t = mount(history(launch("bg-1", "nap", "sleep 20", "Wait a bit")));
    await t.openGroups();
    await t.shows("● nap  Wait a bit");
    const stdin = t.app.stdin as unknown as { listenerCount(event: string): number };
    await until(() => stdin.listenerCount("readable") > 0, t.frame);
    t.app.stdin.write("\u000f");
    await t.shows("sleep 20");
    const frame = t.frame();
    expect(frame).not.toContain("shell_output({");
    expect(frame).not.toContain("bg-1");
    t.app.unmount();
  });
});

describe("the adapter", () => {
  const ledger: JobLedger = new Map();

  test("an unchanged row stays the same object; a group that grows is a new one", () => {
    const items = history(...REPRO.slice(0, 2));
    const one = projectJobItems(items, ledger);
    expect(projectJobItems(items, ledger)).toBe(one);
    const text: DisplayItem = { kind: "assistant", text: "streaming" };
    const two = projectJobItems([...items, text], ledger);
    expect(two).not.toBe(one);
    expect(two.at(-2)).toBe(one.at(-1) as DisplayItem);
    const grown = [...items, ...history(read("c3", "bg-2", "running", "b"))];
    const three = projectJobItems(grown, ledger);
    expect(three).toHaveLength(2);
    expect(three.at(-1)).toMatchObject({ id: "c3", job: { count: 2 } });
    expect(projectJobItems([...grown], ledger).at(-1)).toBe(three.at(-1) as DisplayItem);
  });

  test("a transcript with no job call is returned as is", () => {
    const items = history("hello", ["c8", "fs_read", { path: "a" }, "x"]);
    expect(projectJobItems(items, ledger)).toBe(items);
  });

  test("the ledger resets with the session, and an exit never overwrites the start time", () => {
    const a = {};
    const live = foldReports(emptyLedger(a), a, [{ id: "bg-1", startedAt: 5 }]);
    expect(foldReports(live, a, [{ id: "bg-1", startedAt: 5 }])).toBe(live);
    const exited = foldExit(live, a, {
      id: "bg-1",
      command: "ls",
      startedAt: 999,
      status: "exited",
      exitCode: 0,
    });
    expect(exited.naming).toEqual({ label: "job #1", note: "ls" });
    expect(exited.state.ledger.get("bg-1")?.startedAt).toBe(5);
    expect(foldReports(exited.state, {}).ledger.size).toBe(0);
  });
});
