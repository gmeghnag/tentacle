import { describe, expect, test } from "bun:test";
/**
 * docs/feat/workflows-ui.md slice 2 (D3) — the PURE half: how a run reads as a
 * rail, how the `/workflow` panel projects, its keys, and the command's words.
 *
 * The property every assertion serves: state is glyph + WORD (never colour),
 * an unknown state is painted as its own word, free text is flattened, and a
 * long graph windows around the active step rather than being cut.
 */
import { info } from "@tentacle/core";
import type {
  WorkflowCatalogueResult,
  WorkflowDefRow,
  WorkflowRow,
  WorkflowStepRow,
} from "@tentacle/protocol";
import { type OpenPanel, workflowPanel } from "../src/panel.ts";
import { withWorkflowDetail, withWorkflowsData } from "../src/panels/workflow.ts";
import {
  CATALOGUE_IDLE,
  CATALOGUE_SECTION_MAX,
  type CatalogueView,
  WORKFLOW_APPROVE_HINT,
  WORKFLOW_DETAIL_GONE,
  WORKFLOW_DETAIL_UNSUPPORTED,
  WORKFLOW_RAIL_MAX_STEPS,
  WORKFLOW_USAGE,
  catalogueOrder,
  catalogueRefresh,
  catalogueRowFor,
  catalogueSection,
  catalogueState,
  currentRun,
  doneCount,
  parseWorkflowCommand,
  railLines,
  railWindow,
  selectedStep,
  startCommandFor,
  stateLook,
  workflowKey,
  workflowMove,
  workflowPanelView,
  workflowRailLines,
  workflowReplyNotice,
  workflowTarget,
} from "../src/workflow-view.ts";
import { words } from "./support/notice-plain.ts";

const step = (over: Partial<WorkflowStepRow> = {}): WorkflowStepRow => ({
  id: "plan",
  kind: "agent",
  where: "local",
  state: "ok",
  attempt: 0,
  round: 0,
  next: null,
  onFail: null,
  retry: 0,
  ...over,
});

const run = (over: Partial<WorkflowRow> = {}): WorkflowRow => ({
  runId: "wf-1",
  name: "task",
  version: 3,
  hash: "a".repeat(64),
  state: "running",
  tokens: 1_200_000,
  budget: 3_000_000,
  startedAt: 1_000,
  history: [],
  historyDropped: 0,
  steps: [],
  ...over,
});

describe("stateLook: glyph + WORD, never colour alone", () => {
  test("every known state carries its own glyph and word", () => {
    expect(stateLook("ok")).toMatchObject({ glyph: "✓", word: "ok" });
    expect(stateLook("error")).toMatchObject({ glyph: "✗", word: "error" });
    expect(stateLook("running")).toMatchObject({ glyph: "▸", word: "running" });
    expect(stateLook("waiting")).toMatchObject({ glyph: "⧗", word: "waiting" });
    expect(stateLook("needs-approval")).toMatchObject({ glyph: "?", word: "needs approval" });
    expect(stateLook("stopped")).toMatchObject({ glyph: "‖", word: "stopped" });
    expect(stateLook("pending")).toMatchObject({ glyph: "○", word: "pending" });
  });

  test("an UNKNOWN state (a newer daemon's) is its own word, never coerced", () => {
    // Mutation: defaulting to `pending` → the word would read "pending".
    expect(stateLook("escalated")).toMatchObject({ glyph: "·", word: "escalated" });
    // A multi-line / escape-laden state is flattened before it paints.
    expect(stateLook("weird\nstate").word).toBe("weird state");
    expect(stateLook("").word).toBe("unknown");
  });
});

describe("railLines: the mockup's TUI 1", () => {
  const ROWS: WorkflowStepRow[] = [
    step({ id: "plan", state: "ok", model: "opus", durationMs: 124_000 }),
    step({
      id: "exec",
      state: "ok",
      model: "deepseek",
      durationMs: 850_000,
      round: 1,
      maxRound: 1,
    }),
    step({ id: "review", kind: "agent", state: "error", model: "opus", reason: "REQUEST-CHANGES" }),
    step({ id: "fix", state: "running", model: "deepseek", live: "edit packages/x.ts" }),
    step({ id: "gate", kind: "run", state: "waiting", where: "docker:phi" }),
    step({ id: "merge", kind: "approve", state: "needs-approval" }),
  ];

  test("the header, then one row per step: glyph, id, WORD", () => {
    const lines = railLines(run({ steps: ROWS }), 120, 0);
    expect(lines[0]?.text).toBe("workflow task · 2/6 · 1.2M/3M tok");
    expect(lines.some((l) => /✓\s+plan\s+ok/.test(l.text))).toBe(true);
    expect(lines.some((l) => /✗\s+review\s+error/.test(l.text))).toBe(true);
    expect(lines.some((l) => /▸\s+fix\s+running/.test(l.text))).toBe(true);
    expect(lines.some((l) => /⧗\s+gate\s+waiting/.test(l.text))).toBe(true);
    expect(lines.some((l) => /\?\s+merge\s+needs approval/.test(l.text))).toBe(true);
  });

  test("a goto round reads `↻ 1/1`; the running step's live tail is ONE row under it", () => {
    const lines = railLines(run({ steps: ROWS }), 120, 0);
    expect(lines.some((l) => l.text.includes("↻ 1/1"))).toBe(true);
    const at = lines.findIndex((l) => /▸\s+fix/.test(l.text));
    expect(lines[at + 1]?.text).toBe("    ↳ edit packages/x.ts");
    // Exactly one live row, whatever else the run carries.
    expect(lines.filter((l) => l.text.includes("↳")).length).toBe(1);
  });

  test("width tiers: `[where]` leaves first, then the model — the WORD never leaves", () => {
    const wide = railLines(run({ steps: ROWS }), 120, 0);
    const mid = railLines(run({ steps: ROWS }), 80, 0);
    const narrow = railLines(run({ steps: ROWS }), 60, 0);
    const at = (lines: ReturnType<typeof railLines>): string =>
      lines.find((l) => /⧗\s+gate/.test(l.text))?.text ?? "";
    expect(at(wide)).toContain("[docker]");
    // Columns are the window's: `gate` has no model, yet its `[where]` lines up
    // under `plan`'s `[local]` (a per-row column would slide it left).
    const planRow = wide.find((l) => /✓\s+plan/.test(l.text))?.text ?? "";
    expect(at(wide).indexOf("[docker]")).toBe(planRow.indexOf("[local]"));
    expect(at(mid)).not.toContain("[docker]");
    expect(at(mid)).toContain("waiting");
    expect(at(narrow)).not.toContain("[docker]");
    // The word survives every tier; that is the colour-blind rule.
    for (const lines of [wide, mid, narrow]) {
      expect(at(lines)).toContain("waiting");
    }
    // …and the model leaves at the narrow tier only.
    const modelAt = (lines: ReturnType<typeof railLines>): string =>
      lines.find((l) => /✓\s+plan/.test(l.text))?.text ?? "";
    expect(modelAt(mid)).toContain("opus");
    expect(modelAt(narrow)).not.toContain("opus");
  });

  test("a 64-step graph windows to 7 rows around the active step, with `… +k`", () => {
    const many: WorkflowStepRow[] = Array.from({ length: 64 }, (_, i) =>
      step({ id: `s${i}`, state: i < 40 ? "ok" : i === 40 ? "running" : "pending" }),
    );
    const lines = railLines(run({ steps: many }), 120, 0);
    const stepRows = lines.filter((l) => /[✓▸○]/.test(l.text));
    // At most the window, and the running step is inside it.
    expect(stepRows.length).toBeLessThanOrEqual(WORKFLOW_RAIL_MAX_STEPS);
    expect(stepRows.some((l) => /▸\s+s40\s+running/.test(l.text))).toBe(true);
    // Both elisions are exact counts of the rows actually cut, not guesses:
    // the window is [37, 44) for active 40, so 37 before and 20 after.
    expect(lines.some((l) => l.text === "  … +37 earlier")).toBe(true);
    expect(lines.some((l) => l.text === "  … +20 more")).toBe(true);
    // The window is CENTRED on the active step (railWindow's own rule).
    const win = railWindow(64, 40);
    expect(win.end - win.start).toBe(WORKFLOW_RAIL_MAX_STEPS);
    expect(win.start).toBe(37);
    expect(win.end).toBe(44);
  });

  test("railWindow shifts (never shrinks) at both ends", () => {
    expect(railWindow(64, 0)).toEqual({ start: 0, end: WORKFLOW_RAIL_MAX_STEPS });
    expect(railWindow(64, 63)).toEqual({ start: 57, end: 64 });
    expect(railWindow(3, 1)).toEqual({ start: 0, end: 3 });
  });

  test("a long reason is flattened to ONE line, cut in cells (never wrapped)", () => {
    const lines = railLines(
      run({
        steps: [step({ id: "gate", kind: "run", state: "error", reason: "line one\nline two\tX" })],
      }),
      120,
      0,
    );
    const row = lines.find((l) => /✗\s+gate/.test(l.text));
    expect(row?.text).toContain("line one line two X");
    expect(lines.length).toBe(2);
  });

  test("workflowRailLines: nothing for an ENDED run, a taken slot, or no room", () => {
    const grant = { slotTaken: false, termRows: 40, runningRows: 0, inputBoxRows: 3 };
    const live = run({ steps: ROWS });
    expect(workflowRailLines(live, 120, 0, grant)?.length).toBe(railLines(live, 120, 0).length);
    // Its end is already a transcript note. Mutation: drop the `endedAt` check → red.
    expect(workflowRailLines(run({ steps: ROWS, endedAt: 9 }), 120, 0, grant)).toBeNull();
    expect(workflowRailLines(live, 120, 0, { ...grant, slotTaken: true })).toBeNull();
    // A terminal too short to keep the transcript's floor beside it: the rail yields.
    expect(workflowRailLines(live, 120, 0, { ...grant, termRows: 10 })).toBeNull();
    expect(workflowRailLines(undefined, 120, 0, grant)).toBeNull();
  });

  test("no budget: the header says the tokens alone; no steps: the header alone", () => {
    const lines = railLines(run({ steps: [], budget: undefined, tokens: 500 }), 120, 0);
    expect(lines.map((l) => l.text)).toEqual(["workflow task · 0/0 · 500 tok"]);
  });
});

describe("slice S8a: TUI parity with the shared projection (docs/fix/workflows-ux.md D2/D7)", () => {
  // The demo-note shape: review passes on its first try, so `fix` — reachable
  // ONLY through review's `on_fail` goto — never runs. The run then ends.
  const ENDED: WorkflowStepRow[] = [
    step({ id: "draft", state: "ok", next: "review" }),
    step({
      id: "review",
      state: "ok",
      reason: "LGTM",
      next: "confirm",
      onFail: { goto: "fix", max: 2, taken: 0 },
    }),
    step({ id: "fix", state: "pending", next: "review", onFail: null }),
    step({ id: "confirm", kind: "approve", state: "pending" }),
  ];
  const ended = (): WorkflowRow =>
    run({ runId: "wf-1", state: "ok", startedAt: 1_000, endedAt: 60_000, steps: ENDED });

  test("an ENDED run's never-run step reads `– not run`, never `○ pending`", () => {
    // Red on `○ pending`: the wire word was painted as if the run still had it
    // coming (the phone's d1b5faaa bug, on the terminal side).
    const view = workflowPanelView([ended()], "wf-1", { cursor: 2 }, null, 120, 20);
    const all = view.rows.map((r) => r.text).join("\n");
    expect(all).toContain("– not run");
    expect(all).not.toContain("pending");
    // The same word in the detail column's head: one projection, one word.
    expect(all).toContain("– not run · [local]");
    // A LIVE run keeps `not yet` for the step it still has to reach.
    const live = run({ runId: "wf-1", steps: ENDED });
    const liveView = workflowPanelView([live], "wf-1", { cursor: 2 }, null, 120, 20);
    expect(liveView.rows.map((r) => r.text).join("\n")).toContain("○ not yet");
  });

  test("the rail words a step from the projection too, at every width tier", () => {
    const lines = railLines(ended(), 120, 0);
    const fix = lines.find((l) => /\sfix\s/.test(l.text));
    expect(fix?.text).toContain("not run");
    // Colour-blind rule: the WORD is what carries it (never the glyph alone).
    for (const width of [120, 80, 60]) {
      const at = railLines(ended(), width, 0).find((l) => /\sfix\s/.test(l.text));
      expect(at?.text).toContain("not run");
    }
  });

  test("the panel's detail lists the run's frozen edges: next, on fail, retry", () => {
    const all = workflowPanelView([ended()], "wf-1", { cursor: 1 }, null, 120, 20)
      .rows.map((r) => r.text)
      .join("\n");
    expect(all).toContain("next → confirm");
    expect(all).toContain("on fail → fix (0/2)");
    // A step with no route says nothing about one.
    const fix = workflowPanelView([ended()], "wf-1", { cursor: 2 }, null, 120, 20)
      .rows.map((r) => r.text)
      .join("\n");
    expect(fix).not.toContain("on fail →");
  });
});

describe("the /workflow panel", () => {
  const STEPS: WorkflowStepRow[] = [
    step({ id: "plan", state: "ok", model: "opus" }),
    step({ id: "review", state: "error", model: "opus", reason: "REQUEST-CHANGES" }),
    step({ id: "merge", kind: "approve", state: "needs-approval" }),
  ];

  test("two columns: the steps, and the selected step's detail", () => {
    const view = workflowPanelView([run({ steps: STEPS })], "wf-1", { cursor: 1 }, null, 120, 20);
    expect(view.title).toBe("Workflow task · 1/3");
    const all = view.rows.map((r) => r.text).join("\n");
    expect(all).toContain("›✗ error");
    expect(all).toContain("REQUEST-CHANGES");
    // `o` was never pressed: the panel ASKS for it rather than inventing a report.
    expect(all).toContain("[o] prompt and report");
    // No answer path of its own (D3): an approve step points at the prompt.
    expect(all).not.toContain(WORKFLOW_APPROVE_HINT);
    const merge = workflowPanelView([run({ steps: STEPS })], "wf-1", { cursor: 2 }, null, 120, 20);
    expect(merge.rows.map((r) => r.text).join("\n")).toContain(WORKFLOW_APPROVE_HINT);
  });

  test("the fetched detail paints prompt and report; `absent` says not available", () => {
    const withDetail = workflowPanelView(
      [run({ steps: STEPS })],
      "wf-1",
      { cursor: 1 },
      {
        runId: "wf-1",
        stepId: "review",
        phase: "done",
        detail: { attempt: 0, round: 0, live: false, prompt: "review the diff", report: "LGTM" },
      },
      120,
      20,
    );
    const all = withDetail.rows.map((r) => r.text).join("\n");
    expect(all).toContain("review the diff");
    expect(all).toContain("LGTM");

    const gone = workflowPanelView(
      [run({ steps: STEPS })],
      "wf-1",
      { cursor: 1 },
      { runId: "wf-1", stepId: "review", phase: "done" },
      120,
      20,
    );
    expect(gone.rows.map((r) => r.text).join("\n")).toContain(WORKFLOW_DETAIL_GONE);

    const old = workflowPanelView(
      [run({ steps: STEPS })],
      "wf-1",
      { cursor: 1 },
      { runId: "wf-1", stepId: "review", phase: "unsupported" },
      120,
      20,
    );
    expect(old.rows.map((r) => r.text).join("\n")).toContain(WORKFLOW_DETAIL_UNSUPPORTED);
  });

  test("`undefined` (no report: a pod, an older daemon) and an empty list are DIFFERENT", () => {
    const none = workflowPanelView(undefined, undefined, { cursor: 0 }, null, 80, 10);
    expect(none.rows[0]?.text).toContain("not supported");
    const empty = workflowPanelView([], undefined, { cursor: 0 }, null, 80, 10);
    expect(empty.rows[0]?.text).toContain("No workflow run in this session");
  });

  test("before the first message: no run YET, never `not supported` (S1)", () => {
    // The session is simply not open: reporting a pod / older daemon was false
    // (docs/fix/workflows-ux.md defect 5). `opened:false` is the only fact that
    // tells the two apart, so the same absent rows get TWO different words.
    const preOpen = workflowPanelView(
      undefined,
      undefined,
      { cursor: 0 },
      null,
      80,
      10,
      undefined,
      false,
    );
    expect(preOpen.rows[0]?.text).toContain("No workflow run in this session yet");
    expect(preOpen.rows[0]?.text).not.toContain("not supported");
    // An OPEN session with no feed keeps its own (true) refusal.
    const open = workflowPanelView(
      undefined,
      undefined,
      { cursor: 0 },
      null,
      80,
      10,
      undefined,
      true,
    );
    expect(open.rows[0]?.text).toContain("not supported");
    // No `opened` on the host (a host-less mount) is taken as open: never a
    // wrong apology on a runtime that simply has no run.
    const unknown = workflowPanelView(undefined, undefined, { cursor: 0 }, null, 80, 10);
    expect(unknown.rows[0]?.text).toContain("not supported");
  });

  test("no runId given: the run in flight (or the newest) is the one shown", () => {
    const older = run({ runId: "wf-1", name: "old", endedAt: 5_000, state: "ok", steps: STEPS });
    const live = run({ runId: "wf-2", name: "now", steps: STEPS });
    expect(currentRun([older, live])?.runId).toBe("wf-2");
    const view = workflowPanelView([older, live], undefined, { cursor: 0 }, null, 100, 10);
    expect(view.title).toContain("now");
  });

  test("the cursor walks the run's steps and wraps", () => {
    expect(workflowMove({ cursor: 0 }, "up", 3)).toEqual({ cursor: 2 });
    expect(workflowMove({ cursor: 2 }, "down", 3)).toEqual({ cursor: 0 });
    expect(workflowMove({ cursor: 9 }, "down", 3)).toEqual({ cursor: 0 });
    expect(workflowMove({ cursor: 0 }, "down", 0)).toEqual({ cursor: 0 });
    expect(selectedStep(run({ steps: STEPS }), { cursor: 2 })?.id).toBe("merge");
    expect(selectedStep(undefined, { cursor: 0 })).toBeUndefined();
  });
});

describe("keys and the typed command", () => {
  test("↑↓ move, r reruns, o fetches, esc closes; every other key is none", () => {
    expect(workflowKey("", { upArrow: true })).toBe("up");
    expect(workflowKey("", { downArrow: true })).toBe("down");
    expect(workflowKey("r", {})).toBe("rerun");
    expect(workflowKey("o", {})).toBe("detail");
    expect(workflowKey("", { escape: true })).toBe("close");
    expect(workflowKey("q", {})).toBe("close");
    expect(workflowKey("x", {})).toBe("none");
  });

  test("parseWorkflowCommand: open / run with inputs / stop / resume / refused", () => {
    expect(parseWorkflowCommand("")).toEqual({ kind: "open" });
    expect(parseWorkflowCommand("   ")).toEqual({ kind: "open" });
    expect(parseWorkflowCommand("stop")).toEqual({ kind: "stop" });
    expect(parseWorkflowCommand("resume")).toEqual({ kind: "resume" });
    expect(parseWorkflowCommand("run task")).toEqual({ kind: "run", name: "task", inputs: [] });
    expect(parseWorkflowCommand("run task branch=main n=2")).toEqual({
      kind: "run",
      name: "task",
      inputs: [
        { name: "branch", value: "main" },
        { name: "n", value: "2" },
      ],
    });
    // A silent no-op would read as "my run started": every wrong shape is refused.
    expect(parseWorkflowCommand("nonsense")).toEqual({ kind: "refused", text: WORKFLOW_USAGE });
    expect(parseWorkflowCommand("run")).toEqual({ kind: "refused", text: WORKFLOW_USAGE });
    expect(parseWorkflowCommand("stop now")).toEqual({ kind: "refused", text: WORKFLOW_USAGE });
    expect(parseWorkflowCommand("run task bare").kind).toBe("refused");
    expect(parseWorkflowCommand("run task =x").kind).toBe("refused");
  });

  test("workflowTarget names what to act on, or says honestly that there is none", () => {
    const live = run({ runId: "wf-2" });
    const stopped = run({ runId: "wf-1", state: "stopped", endedAt: 9 });
    expect(workflowTarget([stopped, live], "stop")).toEqual({ runId: "wf-2" });
    expect(workflowTarget([stopped, live], "resume")).toEqual({ runId: "wf-1" });
    expect(workflowTarget([], "stop")).toEqual({
      refused: "No workflow run is going in this session.",
    });
    expect(workflowTarget(undefined, "resume")).toEqual({
      refused: "No stopped workflow run to resume.",
    });
    expect(workflowTarget([live], "resume")).toEqual({
      refused: "No stopped workflow run to resume.",
    });
  });

  test("a reply is a notice: the daemon's reason on refusal, else what was done", () => {
    expect(workflowReplyNotice("Started wf-1.", { ok: true })).toEqual(info("Started wf-1."));
    expect(workflowReplyNotice("x", { ok: false, reason: "one run is already going" })).toEqual(
      info("one run is already going"),
    );
    expect(words(workflowReplyNotice("x", { ok: false }))).toBe("the daemon refused it");
  });

  test("doneCount counts the steps that finished", () => {
    expect(
      doneCount(
        run({
          steps: [step(), step({ id: "b", state: "error" }), step({ id: "c", state: "ok" })],
        }),
      ),
    ).toBe(2);
  });
});

describe("the /workflow panel's own state rules (panels/workflow.ts)", () => {
  const STEPS: WorkflowStepRow[] = [
    step({ id: "plan" }),
    step({ id: "review", state: "error" }),
    step({ id: "merge", kind: "approve", state: "needs-approval" }),
  ];
  const open = (cursor: number): OpenPanel => ({
    ...workflowPanel(0, [run({ steps: STEPS })]),
    state: { cursor },
  });
  const DONE = { runId: "wf-1", stepId: "review", phase: "done" as const };

  test("a detail lands only on the step it was asked for", () => {
    const on = withWorkflowDetail(open(1), DONE);
    expect(on?.kind === "workflow" ? on.detail : null).toEqual(DONE);
    // The cursor moved to `merge` before the read landed: DROPPED, never painted
    // on the wrong step. Mutation: drop the stepId check → red.
    const moved = withWorkflowDetail(open(2), DONE);
    expect(moved?.kind === "workflow" ? moved.detail : "x").toBeNull();
    // No run in flight: the panel SHOWS the newest ended run, so its keys and
    // rules act on that same run (one source: `workflowPanelRun`).
    const ended: OpenPanel = {
      ...workflowPanel(0, [run({ steps: STEPS, endedAt: 9, state: "ok" })]),
      state: { cursor: 1 },
    };
    const onEnded = withWorkflowDetail(ended, DONE);
    expect(onEnded?.kind === "workflow" ? onEnded.detail : null).toEqual(DONE);
    // Another run's answer: dropped too.
    const other = withWorkflowDetail(open(1), { ...DONE, runId: "wf-9" });
    expect(other?.kind === "workflow" ? other.detail : "x").toBeNull();
  });

  test("a report keeps the detail while its step is still selected, else drops it", () => {
    const withDetail = withWorkflowDetail(open(1), DONE);
    const same = withWorkflowsData(withDetail, [run({ steps: STEPS })], 5);
    expect(same?.kind === "workflow" ? same.detail : null).toEqual(DONE);
    // The run shrank: the cursor is clamped onto `plan`, the review's detail goes.
    const shrunk = withWorkflowsData(withDetail, [run({ steps: [step({ id: "plan" })] })], 5);
    expect(shrunk?.kind === "workflow" ? shrunk.state.cursor : -1).toBe(0);
    expect(shrunk?.kind === "workflow" ? shrunk.detail : "x").toBeNull();
    // Another kind is never touched.
    expect(withWorkflowsData(null, [], 5)).toBeNull();
  });
});

describe("slice 2b: the project's workflows at rest (D8)", () => {
  const def = (over: Partial<WorkflowDefRow> = {}): WorkflowDefRow => ({
    name: "task",
    path: ".tentacle/workflows/task.yaml",
    ok: true,
    version: 3,
    approved: true,
    hash: "a".repeat(64),
    ...over,
  });
  /**
   * An INVALID row as the wire carries it (D6: `ok:false` has its `errors` and
   * nothing else beyond `name`/`path` — no version, no hash, no approval).
   */
  const invalid = (name: string, errors: readonly string[]): WorkflowDefRow => ({
    name,
    path: `.tentacle/workflows/${name}.yaml`,
    ok: false,
    errors: [...errors],
  });
  const cat = (over: Partial<WorkflowCatalogueResult> = {}): WorkflowCatalogueResult => ({
    workflows: [],
    dir: "/work/.tentacle/workflows",
    ...over,
  });
  test("a row's state is a WORD from the wire's own facts, never a guess", () => {
    expect(catalogueState(def())).toBe("approved");
    expect(catalogueState(def({ approved: false }))).toBe("needs approval");
    // The store could not answer: a FOURTH word, not "approved" by default.
    expect(catalogueState(def({ approved: undefined }))).toBe("unknown");
    // An invalid file is invalid whatever else it carries.
    expect(catalogueState(def({ ok: false, approved: true }))).toBe("invalid");
  });

  test("ordering puts what needs a person first, by name inside each rank", () => {
    const rows = [
      def({ name: "zeta", approved: true }),
      def({ name: "nightly", approved: false }),
      invalid("broken", ["steps[0].run: missing"]),
      def({ name: "alpha", approved: true }),
      def({ name: "later", approved: false }),
    ];
    expect(catalogueOrder(rows).map((r) => r.name)).toEqual([
      "later",
      "nightly",
      "broken",
      "alpha",
      "zeta",
    ]);
    expect(catalogueOrder(undefined)).toEqual([]);
  });

  test("startCommandFor: start with the hash, prefill a required input, refuse an invalid file", () => {
    expect(startCommandFor(def({ name: "task", hash: "b".repeat(64) }))).toEqual({
      kind: "start",
      name: "task",
      hash: "b".repeat(64),
    });
    // No hash on the wire: start without pinning one (today's `/workflow run`).
    expect(startCommandFor(def({ name: "task", hash: undefined }))).toEqual({
      kind: "start",
      name: "task",
    });
    // A required input with a DEFAULT is not required of the person.
    expect(
      startCommandFor(
        def({
          name: "task",
          inputs: [{ name: "branch", required: true, default: "main" }],
        }),
      ),
    ).toEqual({ kind: "start", name: "task", hash: "a".repeat(64) });
    expect(
      startCommandFor(
        def({
          name: "task",
          inputs: [
            { name: "branch", required: true },
            { name: "note", required: false },
            { name: "tag", required: true },
          ],
        }),
      ),
    ).toEqual({ kind: "prefill", text: "/workflow run task branch= tag=" });
    const bad = startCommandFor(invalid("broken", ["steps[1].run: missing"]));
    expect(bad.kind).toBe("refused");
    expect(bad.kind === "refused" ? bad.text : "").toContain("steps[1].run: missing");
  });

  test("catalogueRowFor finds a row by name, and answers undefined otherwise", () => {
    const c = cat({ workflows: [def({ name: "task" }), def({ name: "nightly" })] });
    expect(catalogueRowFor(c, "nightly")?.name).toBe("nightly");
    expect(catalogueRowFor(c, "nope")).toBeUndefined();
    expect(catalogueRowFor(undefined, "task")).toBeUndefined();
    expect(catalogueRowFor({ unsupported: true }, "task")).toBeUndefined();
  });

  test("the panel section lists rows with their words, an invalid file's errors, the folder", () => {
    const c = cat({
      workflows: [
        def({
          name: "task",
          version: 3,
          approved: true,
          steps: [{ id: "plan", kind: "agent", where: "local" }],
        }),
        def({ name: "nightly", version: 1, approved: false }),
        invalid("broken", ["steps[0].run: missing"]),
      ],
      gitIgnored: true,
    });
    const rows = catalogueSection(c, 120);
    const all = rows.map((r) => r.text).join("\n");
    // The needs-approval row first, every state its WORD, the steps counted.
    expect(all.indexOf("nightly")).toBeLessThan(all.indexOf("task v3"));
    expect(all).toContain("needs approval");
    expect(all).toContain("approved");
    expect(all).toContain("1 step");
    // The invalid file says its YAML path and its errors, verbatim.
    expect(all).toContain("steps[0].run: missing");
    expect(all).toContain(".tentacle/workflows/broken.yaml");
    // Not versioned, and where the folder is, said in full here.
    expect(all).toContain("not versioned");
    expect(all).toContain("in /work/.tentacle/workflows");
    // None of it is a selectable row: the section has no cursor of its own.
    expect(rows.every((r) => !r.selected)).toBe(true);
  });

  test("the panel section says the three empty answers DIFFERENTLY", () => {
    expect(catalogueSection(undefined, 80)).toEqual([]);
    expect(
      catalogueSection({ unsupported: true }, 80)
        .map((r) => r.text)
        .join("\n"),
    ).toContain("update tentacle");
    expect(
      catalogueSection(cat({ unavailable: "workflows only on a laptop" }), 80)
        .map((r) => r.text)
        .join("\n"),
    ).toContain("workflows only on a laptop");
    expect(
      catalogueSection(cat(), 80)
        .map((r) => r.text)
        .join("\n"),
    ).toContain("no workflow files in");
  });

  test("an empty catalogue names THIS project's folder only (no neighbouring-folder hint, S8c)", () => {
    // Mutation: put a "here — <other folder> has N" sentence back → red.
    const text = catalogueSection(cat({ dir: "/w/empty/.tentacle/workflows" }), 80)
      .map((r) => r.text)
      .join("\n");
    expect(text).toContain("no workflow files in /w/empty/.tentacle/workflows");
    expect(text).not.toContain("here");
    expect(text).not.toMatch(/has \d+$/);
  });

  test("more than the section paints: the rest is counted, and `truncated` is said", () => {
    const many = Array.from({ length: 7 }, (_, i) => def({ name: `wf-${i}`, approved: true }));
    const all = catalogueSection(cat({ workflows: many, truncated: true }), 120)
      .map((r) => r.text)
      .join("\n");
    expect(all).toContain(`… +${7 - CATALOGUE_SECTION_MAX} more`);
    expect(all).toContain("more than the 64 files listed");
  });

  test("the read is coalesced: a burst of triggers is ONE extra read, then idle", () => {
    const first = catalogueRefresh(CATALOGUE_IDLE, "trigger");
    expect(first).toEqual({ inFlight: true, pending: false });
    // Four more triggers while it is in flight: still exactly one more to come.
    let state = first;
    for (let i = 0; i < 4; i += 1) {
      state = catalogueRefresh(state, "trigger");
    }
    expect(state).toEqual({ inFlight: true, pending: true });
    // It lands: the scheduled one starts, and nothing else is queued.
    const second = catalogueRefresh(state, "settled");
    expect(second).toEqual({ inFlight: true, pending: false });
    // That one lands with nothing pending: idle.
    expect(catalogueRefresh(second, "settled")).toEqual(CATALOGUE_IDLE);
  });
});
