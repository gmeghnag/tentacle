/**
 * docs/feat/subagent-slug-model.md on the phone: the child's NAME (its slug,
 * else `agent #N` — never `sa-N`) and its model on every live row, the
 * inherited one dimmed (luminance only, D1/D2).
 */
import { describe, expect, test } from "bun:test";
import type { SubagentRow } from "@tentacle/protocol";
import { type ActivityInput, MAIN_MODEL_FALLBACK, activityView } from "../src/activity.ts";
import { detailView, stopConfirm } from "../src/subagent-detail.ts";
import { subagentLabel, unnamedLabel } from "../src/subagent-label.ts";

function child(id: string, over: Partial<SubagentRow> = {}): SubagentRow {
  return {
    id,
    callId: `call-${id}`,
    agentType: "explore",
    description: `task ${id}`,
    state: "running",
    toolUses: 2,
    tokens: 100,
    startedAt: 0,
    tail: [],
    ...over,
  };
}

const NONE: ActivityInput = {
  subagents: null,
  jobs: null,
  finished: [],
  reports: new Map(),
  opened: [],
  schedules: undefined,
};

const rowsOf = (input: Partial<ActivityInput>) =>
  activityView({ ...NONE, ...input }, 0).groups[0]?.rows ?? [];

describe("the label (D9 + amendment 4)", () => {
  test("a named child reads as its slug; an unnamed one as `agent #N`", () => {
    const [named, plain] = rowsOf({
      subagents: [child("sa-1", { name: "fix-tests" }), child("sa-2")],
    });
    expect(named?.label).toBe("fix-tests");
    expect(named?.meta.startsWith("fix-tests · ")).toBe(true);
    expect(plain?.label).toBe("agent #2");
    expect(plain?.meta).not.toContain("sa-2");
    // The KEY stays the id.
    expect(named?.id).toBe("sa-1");
  });

  test("an invalid, id-shaped or duplicated name is no name", () => {
    expect(subagentLabel("sa-1", [child("sa-1", { name: "Evil\u001b[31m" })])).toBe("agent #1");
    expect(subagentLabel("sa-1", [child("sa-1", { name: "sa-9" })])).toBe("agent #1");
    const dup = [child("sa-1", { name: "x" }), child("sa-2", { name: "x" })];
    expect(subagentLabel("sa-1", dup)).toBe("agent #1");
    expect(subagentLabel("sa-2", dup)).toBe("agent #2");
    // docs/feat/job-rows-s3.md D6: a job's id is `job #N` (source: core).
    expect(unnamedLabel("bg-4")).toBe("job #4");
  });

  test("the detail's placeholder and the stop title use the label", () => {
    const row = child("sa-3", { name: "map-repo" });
    const v = detailView({ kind: "live", row }, [], 0, { rows: [row] });
    expect(v.label).toBe("map-repo");
    expect(v.placeholder).toBe("Message map-repo…");
    expect(stopConfirm({ kind: "child", id: "sa-3", label: v.label }).title).toBe("Stop map-repo?");
  });
});

describe("the model on every live row (D1/D2)", () => {
  test("inherited → the header's model, dim; another model → full ink", () => {
    const [inherited, other] = rowsOf({
      subagents: [child("sa-1"), child("sa-2", { model: "qwen" })],
      mainModel: "opus",
    });
    expect(inherited?.metaParts.find((p) => p.text === "opus")?.dim).toBe(true);
    expect(other?.metaParts.find((p) => p.text === "qwen")?.dim).toBe(false);
    // Every other part is the dimmed caption.
    expect(inherited?.metaParts.filter((p) => !p.dim)).toEqual([]);
  });

  test("no header model → `main model`, dimmed", () => {
    const [row] = rowsOf({ subagents: [child("sa-1")], mainModel: null });
    const part = row?.metaParts.find((p) => p.text === MAIN_MODEL_FALLBACK);
    expect(part?.dim).toBe(true);
  });

  test("the detail of a live child names the model too", () => {
    const row = child("sa-1");
    const v = detailView({ kind: "live", row }, [], 0, { rows: [row], mainModel: "opus" });
    expect(v.metaParts.find((p) => p.text === "opus")?.dim).toBe(true);
  });
});
