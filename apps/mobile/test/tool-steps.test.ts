/**
 * `stepLayout` (docs/feat/mobile-tool-rows.md, Design 2): how transcript rows
 * become a thread of steps — thoughts folded into the next tool, orphan
 * thoughts, the live "Thinking…" tail, and each node's thread segments. One
 * list cell per row stays the contract: the layout only says how a row draws.
 */
import { describe, expect, test } from "bun:test";
import { sameData } from "../src/session-store.ts";
import {
  CONTEXT_BODY_LINES,
  contextRowView,
  groupCellView,
  groupThoughtCellView,
  stepLayout as groupedLayout,
  isOpen,
  listData,
  liveRow,
  stepA11yLabel,
  stepRowView,
  toggleOpen,
} from "../src/tool-steps.ts";
import type { ContextRow, Row, ToolRow, ToolStatus } from "../src/transcript-rows.ts";

const user = (key: string): Row => ({ kind: "user", key, text: "do it", images: [] });
const text = (key: string): Row => ({ kind: "assistant", key, text: "reply", version: 5 });
const think = (key: string, t = `thinking ${key}`): Row => ({
  kind: "reasoning",
  key,
  text: t,
  version: t.length,
});
const notice = (key: string): Row => ({ kind: "notice", key, text: "output truncated" });
const tool = (key: string, status: ToolStatus = "ok", extra: Partial<ToolRow> = {}): ToolRow => ({
  kind: "tool",
  key,
  id: key,
  name: "shell",
  label: "Bash",
  args: '{"command":"ls -la polpo-page.png"}',
  status,
  ...extra,
});

const UP_DOWN = (up: boolean, down: boolean) => ({ up, down });

describe("a failed step says so in words (browser-ask-switch D5)", () => {
  const failed = (extra: Partial<ToolRow> = {}): ToolRow =>
    tool("t1", "error", { durationMs: 900, output: "boom", ...extra });

  test("a non-shell failed step: the red duration, then «· failed»", () => {
    // Mutation: drop `failedWords` → the trailing is «900 ms» alone.
    const view = stepRowView(failed({ name: "browser_click", label: "browser_click" }), null, true);
    expect(view.trailing).toBe("900 ms · failed");
    expect(view.trailingRed).toBe(true);
    expect(view.dot).toBe("error");
  });

  test("no duration: «failed» alone", () => {
    const view = stepRowView(
      tool("t1", "error", { name: "browser_click", label: "browser_click" }),
      null,
      true,
    );
    expect(view.trailing).toBe("failed");
  });

  test("a shell failure is unchanged: its code is on the `$` line", () => {
    const view = stepRowView(
      failed({ args: '{"description":"Build it","command":"make"}', output: "exit=2\nboom" }),
      null,
      true,
    );
    expect(view.trailing).toBe("900 ms");
    expect(view.exitSuffix).toBe("exit 2");
  });

  test("a denial is already the word «denied»: never «denied · failed»", () => {
    const view = stepRowView(tool("t1", "denied", { durationMs: 900 }), null, true);
    expect(view.trailing).toBe("denied");
  });
});

/**
 * The thread/fold tests below are about each call's OWN step; a run of ≥ 2 calls
 * is a group now (docs/feat/tool-group.md), whose cells wrap that step. This
 * unwraps them so those tests keep pinning the step; the grouping has its own
 * describe at the end.
 */
const stepLayout: typeof groupedLayout = (rows, running, isBlock) => {
  const out = groupedLayout(rows, running, isBlock);
  const cells = new Map(
    [...out.cells].map(([k, c]) => [k, c.kind === "group" || c.kind === "member" ? c.step : c]),
  );
  return { ...out, cells };
};

/** A context reset / compaction step (docs/feat/mobile-reset-in-timeline.md 1A). */
const context = (key: string, extra: Partial<ContextRow> = {}): ContextRow => ({
  kind: "context",
  key,
  event: "reset",
  body: "carry on\n",
  ...extra,
});

describe("fold: a thought joins the NEXT tool across thought-only gaps", () => {
  test("reasoning → tool: the tool carries the thought, the batch is a group thought", () => {
    const { cells } = stepLayout([user("u"), think("r1"), tool("t1")], false);
    // Since mobile-tool-group-live every call groups, and the batch folded into
    // it is an item of the group's expanded list (D4) — drawn only when open.
    // A LEADING thought is the anchor's (`lead`), drawn under the header.
    expect(cells.get("r1")).toEqual({ kind: "hidden" });
    expect(
      groupedLayout([user("u"), think("r1"), tool("t1")], false).cells.get("t1"),
    ).toMatchObject({ kind: "group", lead: { ms: undefined, thread: UP_DOWN(false, true) } });
    expect(cells.get("t1")).toMatchObject({ kind: "step", thought: "thinking r1" });
    // Rows that are not steps are hidden: drawn as today.
    expect(cells.has("u")).toBe(false);
  });

  test("several reasoning rows in a row fold together, joined by a blank line", () => {
    const { cells } = stepLayout([think("r1", "a"), think("r2", "b"), tool("t1")], false);
    expect(cells.get("r1")).toEqual({ kind: "hidden" });
    expect(cells.get("r2")).toEqual({ kind: "hidden" });
    expect(cells.get("t1")).toMatchObject({ thought: "a\n\nb" });
  });

  test("NO fold across assistant text (Owner Q3): the reasoning is an orphan thought", () => {
    const { cells } = stepLayout([think("r1"), text("a1"), tool("t1")], false);
    expect(cells.get("r1")).toMatchObject({ kind: "thought", ms: undefined });
    expect(cells.get("t1")).toMatchObject({ kind: "step", thought: null });
  });

  test("no fold across a notice or a user row either", () => {
    for (const between of [notice("n"), user("u2")]) {
      const { cells } = stepLayout([think("r1"), between, tool("t1")], false);
      expect(cells.get("r1")).toMatchObject({ kind: "thought" });
      expect(cells.get("t1")).toMatchObject({ thought: null });
    }
  });

  test("in a parallel batch, only the FIRST tool gets the thought", () => {
    const { cells } = stepLayout([think("r1"), tool("t1"), tool("t2"), tool("t3")], false);
    expect(cells.get("t1")).toMatchObject({ thought: "thinking r1" });
    expect(cells.get("t2")).toMatchObject({ thought: null });
    expect(cells.get("t3")).toMatchObject({ thought: null });
  });

  test("an empty reasoning row folds to no thought (and is still hidden)", () => {
    const { cells } = stepLayout([think("r1", "  "), tool("t1")], false);
    expect(cells.get("r1")).toEqual({ kind: "hidden" });
    expect(cells.get("t1")).toMatchObject({ thought: null });
  });
});

describe("orphan: a thought with no tool to fold into (Owner Q1)", () => {
  test("a thought after a lone call is the group's own item: shown only when open", () => {
    const { cells, tail } = stepLayout([tool("t1"), think("r1"), text("a1")], false);
    const cell = cells.get("r1");
    expect(cell).toEqual({
      kind: "groupThought",
      groupKey: "group:t1",
      ms: undefined,
      thread: UP_DOWN(true, false),
    });
    if (cell?.kind !== "groupThought") {
      throw new Error("expected a group thought");
    }
    // Rule 4: the thoughts of a run show in its EXPANDED list, nowhere else.
    expect(groupThoughtCellView(cell, false)).toBeNull();
    expect(groupThoughtCellView(cell, true)?.subtitle).toBe("");
    expect(tail).toBeNull();
  });

  test("a turn that ends mid-thought (not running) leaves an orphan, not a tail", () => {
    const { cells, tail } = stepLayout([user("u"), think("r1")], false);
    expect(cells.get("r1")).toMatchObject({ kind: "thought" });
    expect(tail).toBeNull();
  });

  test("an empty orphan is hidden", () => {
    const { cells } = stepLayout([think("r1", ""), text("a1")], false);
    expect(cells.get("r1")).toEqual({ kind: "hidden" });
  });
});

describe("the live tail: the 'Thinking…' footer (Owner Q2)", () => {
  test("on: the last row is reasoning — the footer carries it, the cell is hidden", () => {
    const { cells, tail } = stepLayout([user("u"), think("r1")], true);
    expect(tail).toEqual({ thought: "thinking r1", up: false });
    expect(cells.get("r1")).toEqual({ kind: "hidden" });
  });

  test("on: the last row is a finished tool — the footer IS the slot, unthreaded", () => {
    const { tail, cells } = stepLayout([user("u"), tool("t1", "ok")], true);
    // Two live rows is the bug this task fixes (mobile-tool-group-live D2): the
    // open group draws nothing while it thinks, so the footer joins no thread.
    expect(tail).toEqual({ thought: "", up: false });
    expect(cells.get("t1")).toMatchObject({ thread: UP_DOWN(false, false) });
  });

  test("on: the last row failed or was denied — it is IN the group, the footer under the header", () => {
    for (const status of ["error", "denied"] as const) {
      // mobile-tool-group-header D1/decision 1: failures join the group, so the
      // header is already there and the footer «Thinking» is the only node under it.
      const lone = groupedLayout([user("u"), tool("t1", status)], true);
      expect(lone.cells.get("t1")).toMatchObject({
        kind: "group",
        phase: "thinking",
        summary: "Ran 1 command · 1 error",
      });
      expect(lone.tail).toEqual({ thought: "", up: false });
      const after = groupedLayout([user("u"), tool("t1"), tool("t2", status)], true);
      expect(after.cells.get("t1")).toMatchObject({ kind: "group", phase: "thinking" });
      expect(after.cells.get("t2")).toMatchObject({ kind: "member" });
      expect(after.tail).toEqual({ thought: "", up: false });
    }
  });

  test("on: the user's own prompt, nothing streamed yet", () => {
    expect(stepLayout([user("u")], true).tail).toEqual({ thought: "", up: false });
  });

  test("off: streaming text", () => {
    expect(stepLayout([user("u"), think("r1"), text("a1")], true).tail).toBeNull();
  });

  test("off: a running or queued tool, even behind a finished one in its batch", () => {
    expect(stepLayout([user("u"), tool("t1", "running")], true).tail).toBeNull();
    expect(stepLayout([user("u"), tool("t1", "queued")], true).tail).toBeNull();
    expect(stepLayout([tool("t1", "running"), tool("t2", "ok")], true).tail).toBeNull();
  });

  test("off: not running", () => {
    expect(stepLayout([user("u"), tool("t1")], false).tail).toBeNull();
    expect(stepLayout([user("u")], false).tail).toBeNull();
  });

  test("tool_start replaces the footer with the tool node, its thought folded", () => {
    const before = stepLayout([user("u"), think("r1")], true);
    const after = stepLayout([user("u"), think("r1"), tool("t1", "running")], true);
    expect(before.tail).not.toBeNull();
    expect(after.tail).toBeNull();
    expect(after.cells.get("t1")).toMatchObject({ thought: "thinking r1" });
  });
});

describe("the thread: up/down per node", () => {
  test("1 node: no line at all", () => {
    const { cells } = stepLayout([user("u"), tool("t1"), text("a")], false);
    expect(cells.get("t1")).toMatchObject({ thread: UP_DOWN(false, false) });
  });

  test("2 and 3 nodes; hidden cells are transparent", () => {
    const two = stepLayout([tool("t1"), think("r"), tool("t2")], false).cells;
    expect(two.get("t1")).toMatchObject({ thread: UP_DOWN(false, true) });
    expect(two.get("t2")).toMatchObject({ thread: UP_DOWN(true, false) });
    const three = stepLayout([tool("t1"), tool("t2"), tool("t3")], false).cells;
    expect(three.get("t1")).toMatchObject({ thread: UP_DOWN(false, true) });
    expect(three.get("t2")).toMatchObject({ thread: UP_DOWN(true, true) });
    expect(three.get("t3")).toMatchObject({ thread: UP_DOWN(true, false) });
  });

  test("a notice (or text) splits a run into two threads", () => {
    const { cells } = stepLayout(
      [tool("t1"), tool("t2"), notice("n"), tool("t3"), tool("t4")],
      false,
    );
    expect(cells.get("t2")).toMatchObject({ thread: UP_DOWN(true, false) });
    expect(cells.get("t3")).toMatchObject({ thread: UP_DOWN(false, true) });
  });

  test("a trailing thought is a node of its group, threaded with the call", () => {
    const { cells } = stepLayout([tool("t1"), think("r"), notice("n")], false);
    expect(cells.get("t1")).toMatchObject({ thread: UP_DOWN(false, true) });
    expect(cells.get("r")).toMatchObject({ kind: "groupThought", thread: UP_DOWN(true, false) });
  });

  test("the footer IS the slot: no thread while it thinks, the call closes the list", () => {
    const { cells, tail } = stepLayout([user("u"), tool("t1"), tool("t2"), think("r")], true);
    expect(cells.get("t2")).toMatchObject({ thread: UP_DOWN(true, false) });
    expect(tail).toEqual({ thought: "thinking r", up: false });
  });

  test("the tail extends ONLY the last run: an earlier run's last node stays `down: false`", () => {
    const { cells, tail } = stepLayout([tool("a1"), tool("a2"), text("x"), tool("b")], true);
    expect(cells.get("a2")).toMatchObject({ thread: UP_DOWN(true, false) });
    // A lone live call is a group of one: its own slot, and the footer joins nothing.
    expect(cells.get("b")).toMatchObject({ thread: UP_DOWN(false, false) });
    expect(tail).toEqual({ thought: "", up: false });
  });
});

describe("a context step on the rail (docs/feat/mobile-reset-in-timeline.md 1A)", () => {
  test("a context row is a node of the run, threaded with its neighbours", () => {
    const { cells } = stepLayout([tool("t1"), context("c1"), tool("t2")], false);
    expect(cells.get("c1")).toEqual({ kind: "context", thread: UP_DOWN(true, true) });
    // Each call is a group of its own now: its list is its own thread.
    expect(cells.get("t1")).toMatchObject({ thread: UP_DOWN(false, false) });
    expect(cells.get("t2")).toMatchObject({ thread: UP_DOWN(false, false) });
  });

  test("alone between text rows: a lone node, no thread", () => {
    const { cells } = stepLayout([text("a1"), context("c1"), text("a2")], false);
    expect(cells.get("c1")).toEqual({ kind: "context", thread: UP_DOWN(false, false) });
  });

  test("pending reasoning before it belongs to the call's group, not to the reset", () => {
    const { cells } = stepLayout([tool("t1"), think("r1"), context("c1")], false);
    expect(cells.get("r1")).toMatchObject({ kind: "groupThought", thread: UP_DOWN(true, false) });
    expect(cells.get("c1")).toEqual({ kind: "context", thread: UP_DOWN(true, false) });
  });

  test("the tail shows with a context row last: the model starts a new round", () => {
    expect(stepLayout([user("u"), context("c1")], true).tail).toEqual({ thought: "", up: true });
    const { cells } = stepLayout([user("u"), context("c1")], true);
    expect(cells.get("c1")).toMatchObject({ thread: UP_DOWN(false, true) });
  });
});

describe("Q3-A: a successful context_reset call merges into the reset step", () => {
  const call = (status: ToolStatus): ToolRow =>
    tool("call", status, { name: "context_reset", label: "Context reset", args: "{}" });

  test("ok + the reset row right after it: the tool cell is hidden, the reset is the node", () => {
    const { cells } = stepLayout([tool("t1"), call("ok"), context("c1"), tool("t2")], false);
    expect(cells.get("call")).toEqual({ kind: "hidden" });
    expect(cells.get("c1")).toEqual({ kind: "context", thread: UP_DOWN(true, true) });
    expect(cells.get("t1")).toMatchObject({ thread: UP_DOWN(false, false) });
    expect(cells.get("t2")).toMatchObject({ thread: UP_DOWN(false, false) });
  });

  test("hidden reasoning between the call and the reset is transparent", () => {
    const { cells } = stepLayout(
      [user("u"), call("ok"), think("r1"), context("c1"), tool("t2")],
      false,
    );
    expect(cells.get("call")).toEqual({ kind: "hidden" });
    expect(cells.get("r1")).toMatchObject({ kind: "thought" });
    // The merged call is transparent to the thread: the run is ONE thread
    // through it (the thought before the reset is an orphan node of that run).
    expect(cells.get("c1")).toMatchObject({ thread: UP_DOWN(true, true) });
    expect(cells.get("r1")).toMatchObject({ thread: UP_DOWN(false, true) });
    expect(cells.get("t2")).toMatchObject({ thread: UP_DOWN(false, false) });
  });

  test("an error / denied / running call stays an ordinary step (no reset happened)", () => {
    for (const status of ["error", "denied", "running", "queued"] as const) {
      const { cells } = stepLayout([call(status), context("c1")], false);
      expect({ status, cell: cells.get("call") }).toMatchObject({
        status,
        cell: { kind: "step" },
      });
    }
  });

  test("an ok call with NO reset row after it stays a step (a cancelled reset)", () => {
    const { cells } = stepLayout([call("ok"), tool("t2")], false);
    expect(cells.get("call")).toMatchObject({ kind: "step" });
  });

  test("a compaction row after the call does not merge it (only a reset is the same fact)", () => {
    const { cells } = stepLayout([call("ok"), context("c1", { event: "compact" })], false);
    expect(cells.get("call")).toMatchObject({ kind: "step" });
  });
});

describe("contextRowView: one line, then a capped markdown body", () => {
  const view = (row: ContextRow, full = false) => contextRowView(row, full);

  test("a reset: node, name, the prompt's first line without its markdown marks", () => {
    const v = view(context("c1", { body: "\n## Carry **on** with `the` plan\nsecond line" }));
    expect(v.node).toBe("reset");
    expect(v.name).toBe("Context reset");
    expect(v.subtitle).toBe("Carry on with the plan");
    expect(v.italic).toBe(true);
    expect(v.tappable).toBe(true);
  });

  test("a list bullet and a quote mark on the first line go too; the LINE only", () => {
    expect(view(context("c1", { body: "- **Carry** on" })).subtitle).toBe("Carry on");
    expect(view(context("c1", { body: "1. Carry on" })).subtitle).toBe("Carry on");
    expect(view(context("c1", { body: "> Carry on" })).subtitle).toBe("Carry on");
    // The body keeps its markdown: only the one-line subtitle is stripped.
    expect(view(context("c1", { body: "- **Carry** on" }), true).body?.text).toBe("- **Carry** on");
  });

  test("a compaction: node, name, the figures as its line, no italic", () => {
    const v = view(
      context("c1", { event: "compact", body: "the summary", figures: "ctx 182k → 9k" }),
    );
    expect(v.node).toBe("compact");
    expect(v.name).toBe("Compacted");
    expect(v.subtitle).toBe("ctx 182k → 9k");
    expect(v.italic).toBe(false);
  });

  test("a legacy compaction carries no figures: the name alone, nothing invented", () => {
    const v = view(context("c1", { event: "compact", body: "the summary" }));
    expect(v.subtitle).toBe("");
    expect(v.a11yLabel).toBe("Compacted");
  });

  test("the body is capped at CONTEXT_BODY_LINES source lines, the rest is `hidden`", () => {
    const body = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
    const v = view(context("c1", { body }));
    expect(v.body?.text).toBe(
      Array.from({ length: CONTEXT_BODY_LINES }, (_, i) => `line ${i + 1}`).join("\n"),
    );
    expect(v.body?.hidden).toBe(20 - CONTEXT_BODY_LINES);
    expect(view(context("c1", { body }), true).body).toEqual({ text: body, hidden: 0 });
  });

  test("a fence across the cut is never cut: the cut moves back to its opening line", () => {
    const lines = [
      ...Array.from({ length: 10 }, (_, i) => `line ${i + 1}`),
      "```ts",
      ...Array.from({ length: 5 }, (_, i) => `code ${i + 1}`),
      "```",
    ];
    const v = view(context("c1", { body: lines.join("\n") }));
    expect(v.body?.text.split("\n")).toEqual(lines.slice(0, 10));
    expect(v.body?.hidden).toBe(lines.length - 10);
    expect(v.body?.text).not.toContain("```");
  });

  test("a fence opened on line 1 is cut past its close instead", () => {
    const lines = [
      "```sh",
      ...Array.from({ length: 14 }, (_, i) => `cmd ${i + 1}`),
      "```",
      "after",
    ];
    const v = view(context("c1", { body: lines.join("\n") }));
    expect(v.body?.text.split("\n")).toEqual(lines.slice(0, 16));
    expect(v.body?.hidden).toBe(1);
  });

  test("a blank body: no body at all, and not tappable", () => {
    for (const body of ["", "   \n\n \t"]) {
      const v = view(context("c1", { body }));
      expect(v.body).toBeNull();
      expect(v.tappable).toBe(false);
    }
  });

  test("VoiceOver: the name, then what it holds — the arrow read in words", () => {
    expect(view(context("c1", { body: "\n  Carry on now." })).a11yLabel).toBe(
      "Context reset. Restart prompt: Carry on now.",
    );
    expect(
      view(context("c1", { event: "compact", body: "s", figures: "ctx 182k → ~9k" })).a11yLabel,
    ).toBe("Compacted, context 182k to about 9k");
  });
});

describe("a resync: the same rows without reasoning", () => {
  test("gives the same steps, with no thoughts", () => {
    const live = stepLayout([user("u"), think("r1"), tool("t1"), tool("t2"), text("a")], false);
    const reloaded = stepLayout([user("u"), tool("t1"), tool("t2"), text("a")], false);
    for (const key of ["t1", "t2"]) {
      const b = reloaded.cells.get(key);
      expect(b?.kind).toBe("step");
      expect(b?.kind === "step" ? b.thought : "x").toBeNull();
    }
    // The thought is ONE extra item of the group's list (`ms` unknown after a
    // reload), and no step is invented on its account.
    expect(live.cells.get("r1")).toEqual({ kind: "hidden" });
    expect(reloaded.cells.get("r1")).toBeUndefined();
  });
});

describe("the expanded list: steps and thoughts in order (mobile-tool-group-live D4)", () => {
  test("thoughts and calls alternate on ONE thread, ms from the batch", () => {
    const rows: Row[] = [
      think("r1"),
      tool("a"),
      think("r2"),
      { kind: "reasoning", key: "r3", text: "hm", version: 2, ms: 3000 } as Row,
      tool("b"),
      { kind: "reasoning", key: "r4", text: "hm", version: 2, ms: 2000 } as Row,
    ];
    const { cells } = groupedLayout(rows, false);
    const order = ["r1", "a", "r2", "r3", "b", "r4"].map((k) => cells.get(k)?.kind);
    // The leading thought is the ANCHOR's (finding 3): its own row is hidden.
    expect(order).toEqual(["hidden", "group", "groupThought", "hidden", "member", "groupThought"]);
    // One continuous thread through the list: up = not first, down = not last.
    expect(cells.get("a")).toMatchObject({ lead: { thread: UP_DOWN(false, true), ms: undefined } });
    expect(cells.get("a")).toMatchObject({ step: { thread: UP_DOWN(true, true) } });
    expect(cells.get("r2")).toMatchObject({ thread: UP_DOWN(true, true), ms: 3000 });
    expect(cells.get("b")).toMatchObject({ step: { thread: UP_DOWN(true, true) } });
    expect(cells.get("r4")).toMatchObject({ thread: UP_DOWN(true, false), ms: 2000 });
  });

  test("a batch with neither text nor a placeholder yields no row", () => {
    const rows: Row[] = [
      tool("a"),
      { kind: "reasoning", key: "r", text: "", version: 0 } as Row,
      tool("b"),
    ];
    expect(groupedLayout(rows, false).cells.get("r")).toMatchObject({ kind: "hidden" });
  });

  test("the live tail stays the footer: it is not a node of the list", () => {
    const rows: Row[] = [tool("a"), tool("b"), think("r")];
    const { cells } = groupedLayout(rows, true);
    expect(cells.get("r")).toMatchObject({ kind: "hidden" });
    // Settled (the turn ended): the same batch is the group's own item now.
    expect(groupedLayout(rows, false).cells.get("r")).toMatchObject({ kind: "groupThought" });
  });
});

describe("the waiting row: a call asking for permission (D5)", () => {
  // The ask names the CALL id; a phone row's key is its own (transcript.ts
  // `pushTool`), never the call id — matching the key found nothing on the phone.
  const call = (key: string, status: ToolStatus = "ok"): ToolRow =>
    tool(key, status, { id: `call-${key}` });
  const rows = (): Row[] => [user("u"), call("c1"), call("c2"), call("c3", "running")];

  test("the asked call leaves the slot for its own waiting row; the rest close", () => {
    const { cells, tail } = groupedLayout(rows(), true, undefined, "call-c3");
    // The row KEY is not the call id: it marks nothing.
    expect(groupedLayout(rows(), true, undefined, "c3").cells.get("c3")).toMatchObject({
      kind: "member",
    });
    expect(cells.get("c1")).toMatchObject({
      kind: "group",
      summary: "Ran 2 commands",
      phase: null,
    });
    expect(cells.get("c3")).toMatchObject({ kind: "step", waiting: true });
    // The waiting row is not a live slot: no clock, no blink, and no footer thread.
    expect(tail).toBeNull();
    const asked = cells.get("c3");
    if (asked?.kind !== "step") {
      throw new Error("expected a step");
    }
    const view = stepRowView(
      tool("c3", "running"),
      null,
      false,
      false,
      false,
      asked.waiting === true,
    );
    expect(view).toMatchObject({ dot: "queued", trailing: "waiting for you", live: false });
    expect(view.a11yLabel).toContain("waiting for you");
    // Decision 2: the command is in the ask sheet, so the waiting row has no `$`
    // line even with the switch ON (D4 passes `compact || waiting`).
    expect(view.subline).toBeNull();
  });

  test("an asked FIRST call has no group yet: a waiting step, never `Ran` with zero", () => {
    const { cells } = groupedLayout([user("u"), call("c1", "running")], true, undefined, "call-c1");
    expect(cells.get("c1")).toMatchObject({ kind: "step", waiting: true });
    expect([...cells.values()].some((c) => c.kind === "group")).toBe(false);
  });

  test("cleared, the run re-forms as ONE open group with the call as current", () => {
    const { cells } = groupedLayout(rows(), true);
    expect(cells.get("c1")).toMatchObject({ kind: "group", phase: "tool" });
    expect(cells.get("c3")).toMatchObject({ kind: "member" });
    expect(cells.get("c3")).not.toHaveProperty("waiting", true);
  });

  test("an id no row carries splits nothing", () => {
    const { cells } = groupedLayout(rows(), true, undefined, "nope");
    expect(cells.get("c1")).toMatchObject({ kind: "group", phase: "tool" });
  });
});

describe("errors are said in words (owner rule 6)", () => {
  test("a failed step is counted INSIDE the group (mobile-tool-group-header D1)", () => {
    const { cells } = groupedLayout([tool("a"), tool("b", "error"), text("t")], false);
    expect(cells.get("a")).toMatchObject({
      kind: "group",
      summary: "Ran 2 commands · 1 error",
    });
    expect(cells.get("b")).toMatchObject({ kind: "member" });
  });
});

describe("stepA11yLabel: one VoiceOver element per step", () => {
  test("name, subtitle, status, duration, thought", () => {
    const row = tool("t1", "ok", { durationMs: 14 });
    expect(stepA11yLabel(row, true)).toBe(
      "Bash, ls -la polpo-page.png, succeeded, 14 milliseconds, thought first",
    );
  });

  test("a ranged read: basename, the served lines beside it, one a11y part", () => {
    const row = tool("r", "ok", {
      name: "fs_read",
      label: "Read",
      args: '{"path":"src/routes/auth.ts","offset":40}',
      output: "[src/routes/auth.ts lines 40-120 of 310]\nx",
    });
    const view = stepRowView(row, null, false);
    expect(view.subtitle).toBe("auth.ts");
    expect(view.subtitleTail).toBe(" · lines 40–120 of 310");
    expect(stepA11yLabel(row, false)).toBe("Read, auth.ts · lines 40–120 of 310, succeeded");
    expect(view.a11yLabel).toContain("auth.ts · lines 40–120 of 310");
    // A row with no range carries no tail at all.
    expect(stepRowView(tool("s"), null, false)).not.toHaveProperty("subtitleTail");
  });

  test("each status has a word; nothing unknown is invented", () => {
    const words = {
      ok: "succeeded",
      error: "failed",
      denied: "denied",
      running: "running",
      queued: "queued",
    };
    for (const [status, word] of Object.entries(words)) {
      expect(stepA11yLabel(tool("t", status as ToolStatus), false)).toBe(
        `Bash, ls -la polpo-page.png, ${word}`,
      );
    }
  });

  test("an MCP step reads its server and tool; a diff reads its counts", () => {
    const mcp = tool("t", "error", {
      name: "mcp__playwright__browser_resize",
      label: "mcp__playwright__browser_resize",
      args: '{"width":430,"height":932}',
    });
    expect(stepA11yLabel(mcp, false)).toBe("playwright browser_resize, 430 × 932, failed");
    const edit = tool("t", "ok", {
      name: "fs_edit",
      label: "Update",
      args: '{"path":"src/a.ts"}',
      diff: { added: 3, removed: 1 } as ToolRow["diff"],
    });
    expect(stepA11yLabel(edit, false)).toBe("Update, a.ts, succeeded, 3 added, 1 removed");
  });
});

describe("toggleOpen / isOpen: the screen-owned open set", () => {
  test("adds sorted, removes, never mutates", () => {
    const empty: readonly string[] = [];
    const one = toggleOpen(empty, "b");
    const two = toggleOpen(one, "a");
    expect(empty).toEqual([]);
    expect(one).toEqual(["b"]);
    expect(two).toEqual(["a", "b"]);
    expect(isOpen(two, "a")).toBe(true);
    expect(toggleOpen(two, "a")).toEqual(["b"]);
    expect(isOpen(toggleOpen(two, "a"), "a")).toBe(false);
  });
});

/** docs/feat/mobile-ui-fluidity-s2.md, decision 1: the clock counts from the period's OPENER. */
describe("the live tail's `since`: the stamp of what opened the thinking period", () => {
  const promptAt = (at: number): Row => ({ ...user("u"), at }) as Row;
  const thoughtAt = (key: string, at: number): Row => ({ ...think(key), at }) as Row;
  const since = (rows: readonly Row[]) => stepLayout(rows, true).tail?.since;

  test("the prompt's stamp, and still the prompt's once reasoning starts (no jump back to 0 s)", () => {
    expect(since([promptAt(1000)])).toBe(1000);
    expect(since([promptAt(1000), thoughtAt("r1", 4000)])).toBe(1000);
    expect(since([promptAt(1000), thoughtAt("r1", 4000), thoughtAt("r2", 9000)])).toBe(1000);
  });

  test("a context step's stamp", () => {
    const rows = [promptAt(1000), context("c1", { at: 6000 })];
    expect(since(rows)).toBe(6000);
    expect(since([...rows, thoughtAt("r1", 8000)])).toBe(6000);
  });

  test("a finished parallel batch: the LAST of its results, whichever call it was", () => {
    const batch = [
      promptAt(1000),
      tool("t1", "ok", { at: 2000, endedAt: 9000 }),
      tool("t2", "error", { at: 2000, endedAt: 7000 }),
    ];
    expect(since(batch)).toBe(9000);
    expect(since([...batch, thoughtAt("r1", 12_000)])).toBe(9000);
  });

  test("an EARLIER batch is not the opener (a thought separates the two)", () => {
    const rows = [
      tool("t1", "ok", { endedAt: 9000 }),
      thoughtAt("r1", 9500),
      tool("t2", "ok", { endedAt: 3000 }),
    ];
    expect(since(rows)).toBe(3000);
  });

  test("after assistant text: the first trailing reasoning row's stamp", () => {
    const rows = [promptAt(1000), text("a1"), thoughtAt("r1", 5000), thoughtAt("r2", 8000)];
    expect(since(rows)).toBe(5000);
  });

  test("an opener with no stamp (a history row) falls to the reasoning's stamp", () => {
    expect(since([user("u"), thoughtAt("r1", 5000)])).toBe(5000);
    expect(since([tool("t1", "ok", { at: 2000 }), thoughtAt("r1", 5000)])).toBe(5000);
  });

  test("nothing stamped: no `since` at all (the node shows no number)", () => {
    for (const rows of [
      [user("u")],
      [user("u"), think("r1")],
      [tool("t1", "ok", { at: 2000 })],
      [think("r1")],
    ]) {
      const { tail } = stepLayout(rows, true);
      expect(tail).not.toBeNull();
      expect(tail).not.toHaveProperty("since");
    }
  });
});

describe("liveRow / listData (docs/feat/mobile-ui-fluidity-s4.md)", () => {
  const rowsOf: [string, Row, boolean][] = [
    ["user", user("u"), false],
    ["assistant", text("a"), true],
    ["reasoning", think("r"), true],
    ["tool", tool("t1", "running"), false],
    ["notice", notice("n"), false],
    ["context", context("c"), false],
  ];

  for (const [kind, last, live] of rowsOf) {
    test(`last row ${kind}: live only when it streams AND a turn runs`, () => {
      expect(liveRow([user("u0"), last], true)).toBe(live ? last : null);
      expect(liveRow([user("u0"), last], false)).toBeNull();
    });
  }

  test("no rows: nothing is live", () => {
    expect(liveRow([], true)).toBeNull();
  });

  test("the stand-in is last, carries the live key, and stays equal across calls", () => {
    const settled = [user("u"), tool("t1")];
    const data = listData(settled, "a1");
    expect(data).toHaveLength(3);
    expect(data[0]).toBe(settled[0] as Row);
    expect(data[2]).toEqual({ kind: "live", key: "a1" });
    expect(sameData(data, listData(settled, "a1"))).toBe(true);
  });

  test("no live key: the settled array itself", () => {
    const settled = [user("u")];
    expect(listData(settled, null)).toBe(settled);
  });
});

describe("tool groups: a run of calls is one group row (docs/feat/tool-group.md)", () => {
  const cellOf = (rows: Row[], running: boolean, key: string) =>
    groupedLayout(rows, running).cells.get(key);

  test("the first call anchors the group, the others are members; keys never move", () => {
    const rows = [user("u"), tool("a"), tool("b"), tool("c")];
    const { cells } = groupedLayout(rows, false);
    const a = cells.get("a");
    expect(a?.kind === "group" && a.groupKey).toBe("group:a");
    expect(a?.kind === "group" && a.summary).toBe("Ran 3 commands");
    expect(cells.get("b")).toMatchObject({ kind: "member", groupKey: "group:a" });
    expect(cells.get("c")).toMatchObject({ kind: "member", groupKey: "group:a" });
    expect(cells.has("u")).toBe(false);
  });

  // mobile-tool-group-header decision 1: failures join the phone's group and
  // are counted (the TUI keeps them outside; its own adapter is unchanged).
  test("a failed and a running call are ONE group and the running one is `live`", () => {
    for (const status of ["error", "denied"] as const) {
      const { cells } = groupedLayout([tool("a"), tool("b", status), tool("c", "running")], true);
      const anchor = cells.get("a");
      if (anchor?.kind !== "group") {
        throw new Error("expected a group");
      }
      expect(anchor.summary).toBe("Ran 3 commands · 1 error");
      const view = groupCellView(anchor, false);
      expect(view.header).toEqual({ text: "Ran 3 commands · 1 error", expanded: false });
      expect(view.live).toEqual(expect.objectContaining({ key: "c" }));
    }
  });

  test("failed and denied calls are ONE group with the rest, counted as errors", () => {
    const rows = [
      tool("a"),
      tool("b", "error"),
      tool("c"),
      tool("d", "denied"),
      tool("e"),
      text("t"),
    ];
    const { cells } = groupedLayout(rows, false);
    expect(cells.get("a")).toMatchObject({
      kind: "group",
      groupKey: "group:a",
      summary: "Ran 5 commands · 2 errors",
    });
    for (const key of ["b", "c", "d", "e"]) {
      expect(cells.get(key)).toMatchObject({ kind: "member", groupKey: "group:a" });
    }
  });

  // Reproduced on main (docs/feat/mobile-tool-group-live.md, repro A): a lone call
  // was a plain `step`, so a turn read differently per how many calls it made.
  test("a lone call groups too (minRun 1); text or a sub-agent still ends the run", () => {
    const lone = cellOf([tool("a")], false, "a");
    expect(lone).toMatchObject({ kind: "group", summary: "Ran 1 command", phase: null });
    expect(cellOf([tool("s", "ok", { name: "agent_task" })], false, "s")?.kind).toBe("step");
    const split = [tool("a"), tool("b"), text("t"), tool("c"), tool("d")];
    expect(cellOf(split, false, "a")).toMatchObject({ kind: "group", groupKey: "group:a" });
    expect(cellOf(split, false, "c")).toMatchObject({ kind: "group", groupKey: "group:c" });
  });

  // Review round 1, finding 3: think → call → text, then tap. The header must
  // stay FIRST: the leading thought is drawn by the anchor under it.
  test("a leading thought is drawn under the header, never above it", () => {
    const rows = [think("r1"), tool("a"), tool("b"), text("t")];
    const { cells } = groupedLayout(rows, false);
    expect(cells.get("r1")).toEqual({ kind: "hidden" });
    const anchor = cells.get("a");
    if (anchor?.kind !== "group") {
      throw new Error("expected the anchor");
    }
    expect(groupCellView(anchor, false).lead).toBeNull();
    const open = groupCellView(anchor, true);
    expect(open.header).toMatchObject({ expanded: true });
    expect(open.lead).toMatchObject({ thread: UP_DOWN(false, true) });
  });

  // Review round 1, finding 4: a call that has not finished never reads `Ran …`.
  test("a closed run with a call still running draws it live, not `Ran`", () => {
    const rows = [tool("a", "running"), tool("s", "running", { name: "agent_task" })];
    const cell = groupedLayout(rows, true).cells.get("a");
    expect(cell).toMatchObject({ kind: "group", phase: "tool" });
    expect(cell?.kind === "group" && cell.current.key).toBe("a");
    // The ask is on the 2nd of two parallel calls: the 1st is only queued.
    const asked = groupedLayout([tool("a", "queued"), tool("b", "queued")], true, undefined, "b");
    expect(asked.cells.get("a")).toMatchObject({ kind: "group", phase: "tool" });
    // Settled → `Ran …` as before.
    expect(
      groupedLayout([tool("a"), tool("s", "running", { name: "agent_task" })], true).cells.get("a"),
    ).toMatchObject({
      phase: null,
    });
  });

  // Review round 2: a dead turn's unsettled call never comes back to life.
  test("an old turn's unfinished call is not live in the next turn", () => {
    const rows = [
      user("u1"),
      tool("old", "running"),
      tool("s1", "running", { name: "agent_task" }),
      user("u2"),
      tool("new", "running"),
      tool("s2", "running", { name: "agent_task" }),
    ];
    const { cells } = groupedLayout(rows, true);
    expect(cells.get("old")).toMatchObject({ kind: "group", phase: null });
    expect(cells.get("new")).toMatchObject({ kind: "group", phase: "tool" });
  });

  test("only the tail run of a running turn is live; its current is the running call", () => {
    const rows = [tool("a"), tool("b", "running"), tool("c", "queued")];
    const cell = cellOf(rows, true, "a");
    expect(cell?.kind === "group" && cell.phase).toBe("tool");
    expect(cell?.kind === "group" && cell.current.key).toBe("c");
    const settled = cellOf(rows, false, "a");
    expect(settled?.kind === "group" && settled.phase).toBeNull();
  });

  // Reproduced on main (repro B): while the model thought between two calls, the
  // open group still drew the last FINISHED call (plus `· N done`) AND the
  // «Thinking» footer under it — two live rows.
  test("while it thinks the slot is the footer alone: phase thinking, nothing drawn", () => {
    const rows = [user("u"), tool("c1"), tool("c2"), think("r2")];
    const { cells, tail } = groupedLayout(rows, true);
    const anchor = cells.get("c1");
    expect(anchor).toMatchObject({ kind: "group", phase: "thinking" });
    if (anchor?.kind !== "group") {
      throw new Error("expected a group");
    }
    expect(groupCellView(anchor, false).header).toMatchObject({ expanded: false });
    expect(groupCellView(anchor, false).live).toBeNull();
    expect(tail).toEqual({ thought: "thinking r2", up: false });
  });

  test("no `done` on the phone: neither the cell nor the live view carries it", () => {
    const cell = cellOf([tool("a"), tool("b", "running")], true, "a");
    expect(cell).not.toHaveProperty("done");
    if (cell?.kind !== "group") {
      throw new Error("expected a group");
    }
    expect(groupCellView(cell, false).header).toEqual({
      text: "Ran 2 commands",
      expanded: false,
    });
    expect(groupCellView(cell, false).live).toEqual(expect.objectContaining({ key: "b" }));
  });

  test("groupCellView: closed → header only; open → header + every step", () => {
    const rows = [tool("a"), tool("b")];
    const first = cellOf(rows, false, "a");
    const second = cellOf(rows, false, "b");
    if (first?.kind !== "group" || second?.kind !== "member") {
      throw new Error("expected a group and a member");
    }
    expect(groupCellView(first, false)).toEqual({
      header: { text: "Ran 2 commands", expanded: false },
      live: null,
      step: null,
      lead: null,
    });
    expect(groupCellView(second, false)).toEqual({
      header: null,
      live: null,
      step: null,
      lead: null,
    });
    expect(groupCellView(first, true).header).toEqual({ text: "Ran 2 commands", expanded: true });
    expect(groupCellView(first, true).step).toBe(first.step);
    expect(groupCellView(second, true)).toEqual({
      header: null,
      live: null,
      step: second.step,
      lead: null,
    });
  });

  test("the header is there in every phase; `live` only while a call runs", () => {
    // mobile-tool-group-header D2: from the first call, the header never hides.
    const running = cellOf([tool("a", "running")], true, "a");
    const thinking = cellOf([user("u"), tool("a"), think("r")], true, "a");
    const closed = cellOf([tool("a")], false, "a");
    for (const cell of [running, thinking, closed]) {
      if (cell?.kind !== "group") {
        throw new Error("expected a group");
      }
      expect(groupCellView(cell, false).header).not.toBeNull();
    }
    if (running?.kind !== "group" || thinking?.kind !== "group" || closed?.kind !== "group") {
      throw new Error("expected groups");
    }
    // A lone running call: `Ran 1 command` and the step itself under it.
    expect(groupCellView(running, false).header).toEqual({
      text: "Ran 1 command",
      expanded: false,
    });
    expect(groupCellView(running, false).live).toEqual(expect.objectContaining({ key: "a" }));
    // A finished call followed by a running one: `live` is the running one only.
    const pair = cellOf([tool("a"), tool("b", "running")], true, "a");
    if (pair?.kind !== "group") {
      throw new Error("expected a group");
    }
    expect(groupCellView(pair, false).live).toEqual(expect.objectContaining({ key: "b" }));
    // Thinking / closed: nothing from the cell under the header.
    expect(groupCellView(thinking, false)).toMatchObject({ live: null, step: null });
    expect(groupCellView(closed, false)).toMatchObject({ live: null, step: null });
  });

  test("a running group draws the CURRENT call until tapped open", () => {
    const first = cellOf([tool("a"), tool("b", "running")], true, "a");
    if (first?.kind !== "group") {
      throw new Error("expected a group");
    }
    expect(groupCellView(first, false).header).toEqual({
      text: "Ran 2 commands",
      expanded: false,
    });
    expect(groupCellView(first, false).live).toEqual(expect.objectContaining({ key: "b" }));
    expect(groupCellView(first, true).header).toEqual({ text: "Ran 2 commands", expanded: true });
    expect(groupCellView(first, true).live).toBeNull();
  });
});

describe("no «Thinking» while the turn waits on an ask (docs/fix/browser-ask-banner.md)", () => {
  // Mutation: drop the `askedCallId` check in `isThinking` → red.
  test("an ask pending for the last call: the footer is off, whatever that row's status", () => {
    expect(groupedLayout([user("u"), tool("t1", "ok")], true, () => false, "t1").tail).toBeNull();
    expect(
      groupedLayout([user("u"), tool("t1", "queued")], true, () => false, "t1").tail,
    ).toBeNull();
  });

  test("no ask: a finished last call still shows the footer (unchanged)", () => {
    expect(groupedLayout([user("u"), tool("t1", "ok")], true).tail).toEqual({
      thought: "",
      up: false,
    });
  });
});
