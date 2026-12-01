/**
 * docs/feat/subagent-slug-model.md: the model on EVERY sub-agent row (the
 * inherited one dimmed — luminance only), and the child's NAME (the slug the
 * model gave it, else `agent #N`) wherever a person reads it. The key stays the
 * wire id everywhere.
 */
import { describe, expect, test } from "bun:test";
import { backgroundListView, rowText } from "../src/background-list.ts";
import {
  type BackgroundAgentRow,
  agentLabel,
  backgroundNames,
  unnamedLabel,
} from "../src/background-view.ts";
import { inputRuleText } from "../src/status-line.ts";

const row = (i: number, extra: Partial<BackgroundAgentRow> = {}): BackgroundAgentRow => ({
  id: `sa-${i}`,
  agentType: "explore",
  description: `task ${i}`,
  toolUses: 3,
  tokens: 1200,
  startedAt: 0,
  tail: [],
  ...extra,
});

const view = (opts: Partial<Parameters<typeof backgroundListView>[0]> = {}) =>
  backgroundListView({
    rows: [],
    jobs: [],
    askingId: null,
    focus: { kind: "input" },
    width: 120,
    now: 60_000,
    mainModel: "opus-main",
    ...opts,
  });

/** The model segment of a painted row (its text starts with the model). */
const modelSeg = (r: { segments: readonly { text: string; tone: string }[] }, model: string) =>
  r.segments.find((s) => s.text.trimEnd() === model);

describe("the model on every row (D1, D2, D3)", () => {
  test("an inherited row shows the MAIN model, dimmed; another model is full ink", () => {
    const v = view({ rows: [row(1), row(2, { model: "qwen" })] });
    const [inherited, other] = v.rows;
    expect(rowText(inherited ?? { segments: [] })).toContain("opus-main");
    expect(rowText(other ?? { segments: [] })).toContain("qwen");
    expect(modelSeg(inherited ?? { segments: [] }, "opus-main")?.tone).toBe("dim");
    expect(modelSeg(other ?? { segments: [] }, "qwen")?.tone).toBe("normal");
  });

  test("all inherited: the column is still there, on every row (repro A)", () => {
    const v = view({ rows: [row(1), row(2)] });
    for (const r of v.rows) expect(rowText(r)).toContain("opus-main");
  });

  test("the tone ignores the selection: a selected row keeps dim / normal", () => {
    for (const selected of ["sa-1", "sa-2"]) {
      const v = view({
        rows: [row(1), row(2, { model: "qwen" })],
        focus: { kind: "list", selected, armed: false, typing: false },
      });
      expect(modelSeg(v.rows[0] ?? { segments: [] }, "opus-main")?.tone).toBe("dim");
      expect(modelSeg(v.rows[1] ?? { segments: [] }, "qwen")?.tone).toBe("normal");
    }
  });

  test("a shell job's model cell is blank, and the columns stay aligned", () => {
    const v = view({
      rows: [row(1)],
      jobs: [{ id: "bg-3", command: "watch", startedAt: 0 }],
    });
    const [agent, job] = v.rows.map(rowText);
    expect(job).not.toContain("opus-main");
    expect((agent ?? "").indexOf("task 1")).toBe((job ?? "").indexOf("watch"));
  });

  test("below 60 cells the model column leaves ALL rows", () => {
    const v = view({ rows: [row(1), row(2, { model: "qwen" })], width: 56 });
    for (const r of v.rows) {
      expect(rowText(r)).not.toContain("opus-main");
      expect(rowText(r)).not.toContain("qwen");
    }
  });
});

describe("the label (D9 + amendment 4)", () => {
  test("a named row paints its slug, an unnamed one `agent #N`, never `sa-N`", () => {
    const v = view({ rows: [row(1, { name: "fix-tests" }), row(2)] });
    const [a, b] = v.rows.map(rowText);
    expect(a).toContain("fix-tests");
    expect(b).toContain("agent #2");
    for (const line of [a, b]) expect(line).not.toContain("sa-");
  });

  test("two rows with ONE name both show `agent #N` (a pod cannot make them read alike)", () => {
    const rows = [row(1, { name: "dup" }), row(2, { name: "dup" })];
    expect(agentLabel("sa-1", rows)).toBe("agent #1");
    expect(agentLabel("sa-2", rows)).toBe("agent #2");
  });

  test("an invalid or id-shaped name is no name", () => {
    expect(agentLabel("sa-1", [row(1, { name: "Evil\u001b[31m" })])).toBe("agent #1");
    expect(agentLabel("sa-1", [row(1, { name: "sa-2" })])).toBe("agent #1");
  });

  test("a frozen row (gone from the list) still names itself", () => {
    expect(agentLabel("sa-4", [row(1)], row(4, { name: "ended-one" }))).toBe("ended-one");
    // …unless a live row now carries the same name.
    expect(agentLabel("sa-4", [row(1, { name: "x" })], row(4, { name: "x" }))).toBe("agent #4");
  });

  test("a child's id is `agent #N`, a job's `job #N`, any other id itself", () => {
    // docs/feat/job-rows-s3.md D6 added the job half: ONE rule for both clients.
    expect(unnamedLabel("sa-12")).toBe("agent #12");
    expect(unnamedLabel("bg-3")).toBe("job #3");
    expect(unnamedLabel("x-3")).toBe("x-3");
  });

  test("armed meta says `stop <slug>? ctrl+x`", () => {
    const v = view({
      rows: [row(1, { name: "fix-tests" })],
      focus: { kind: "list", selected: "sa-1", armed: true, typing: false },
    });
    expect(v.rows[0]?.meta).toBe("stop fix-tests? ctrl+x");
  });

  test("the input rule paints the label; the quit names are labels", () => {
    expect(
      inputRuleText({ kind: "target", id: "sa-1", label: "fix-tests", ended: false }, "m", 100),
    ).toStartWith("─ → fix-tests · enter sends");
    expect(backgroundNames([row(1, { name: "fix-tests" }), row(2)])).toEqual([
      "fix-tests",
      "agent #2",
    ]);
  });
});
