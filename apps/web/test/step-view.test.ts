/**
 * docs/feat/web-v2-rail.md: the web renders the phone own projection. Mutations:
 * pass the folded reasoning text into `stepRowView` -> the canary test goes red;
 * drop `isBlock` from `stepLayout` -> the chart test goes red.
 */
import { describe, expect, test } from "bun:test";
import type { Row, ToolRow, ToolStatus } from "../../mobile/src/transcript-rows.ts";
import { type RailItem, railItems, thinkingView } from "../src/step-view.ts";

const CANARY = "SECRET-REASONING-CANARY";
const SENTENCE = "Run the build";
const shell = (key: string, status: ToolStatus, extra: Partial<ToolRow> = {}): ToolRow => ({
  kind: "tool",
  key,
  id: `c-${key}`,
  name: "shell",
  label: "Bash",
  args: JSON.stringify({ command: `make ${key}`, description: SENTENCE }),
  status,
  ...extra,
});
const reasoning = (key: string, text = CANARY, ms = 2000): Row => ({
  kind: "reasoning",
  key,
  text,
  version: text.length,
  ms,
});
const user: Row = { kind: "user", key: "u", text: "go" } as unknown as Row;
const isBlock = (r: ToolRow): boolean => r.key === "chart";
const kinds = (items: readonly RailItem[]): string[] => items.map((i) => i.kind);
const base = { running: false, isBlock, openGroups: [], openSteps: [] } as const;

const turn: Row[] = [
  user,
  reasoning("r1"),
  shell("a", "ok", { durationMs: 300, output: "exit=0\nfine" }),
  shell("b", "error", { durationMs: 900, output: "exit=125\nboom" }),
  shell("c", "ok", { durationMs: 100, output: "exit=0\nok" }),
];

describe("railItems", () => {
  test("a run of calls is one header in the phone words; closed shows no member", () => {
    const { items } = railItems({ ...base, rows: turn });
    const head = items.find((i) => i.kind === "groupHeader");
    expect(head?.kind === "groupHeader" ? head.text : null).toBe("Ran 3 commands · 1 error");
    expect(head?.kind === "groupHeader" ? head.expanded : null).toBe(false);
    expect(kinds(items)).toEqual(["row", "groupHeader"]);
  });

  test("open: the members follow, the failing one says exit 125 in words", () => {
    const { items } = railItems({ ...base, rows: turn, openGroups: ["group:a"] });
    const steps = items.filter((i) => i.kind === "step");
    expect(steps).toHaveLength(3);
    const failed = steps.find((i) => i.kind === "step" && i.row.key === "b");
    expect(failed?.kind === "step" ? failed.view.exitSuffix : null).toBe("exit 125");
    expect(failed?.kind === "step" ? failed.view.dot : null).toBe("error");
    expect(items.some((i) => i.kind === "thought")).toBe(true);
  });

  test("reasoning text never reaches any item, open or closed", () => {
    for (const openGroups of [[], ["group:a"]]) {
      const { items } = railItems({ ...base, rows: turn, openGroups, openSteps: ["a", "b", "c"] });
      expect(JSON.stringify(items)).not.toContain(CANARY);
    }
  });

  test("a lone call is a group too: «Ran 1 command»", () => {
    const { items } = railItems({ ...base, rows: [user, shell("a", "ok")] });
    const head = items.find((i) => i.kind === "groupHeader");
    expect(head?.kind === "groupHeader" ? head.text : null).toBe("Ran 1 command");
  });

  test("a block (chart) is a plain row and ends the run", () => {
    const rows: Row[] = [
      shell("a", "ok"),
      shell("b", "ok"),
      shell("chart", "ok"),
      shell("d", "ok"),
    ];
    const { items } = railItems({ ...base, rows });
    expect(kinds(items)).toEqual(["groupHeader", "row", "groupHeader"]);
    const plain = items[1];
    expect(plain?.kind === "row" ? plain.row.key : null).toBe("chart");
  });

  test("a running call: the status is a word, the live step sits under the header", () => {
    const { items } = railItems({
      ...base,
      running: true,
      rows: [user, shell("a", "running", { at: 1000 })],
    });
    expect(kinds(items)).toEqual(["row", "groupHeader", "step"]);
    const step = items[2];
    expect(step?.kind === "step" ? step.word : null).toBe("running");
    expect(step?.kind === "step" ? step.view.dot : null).toBe("running");
  });

  test("the live tail: Thinking with a steady clock, none when no start is known", () => {
    const r = railItems({ ...base, running: true, rows: [user, reasoning("r", "", 0)] });
    expect(r.tail).not.toBeNull();
    expect(thinkingView(1000, 13000)).toEqual({ word: "Thinking", seconds: "12 s" });
    expect(thinkingView(undefined, 5).seconds).toBe("");
  });

  test("an orphan thought shows only its duration", () => {
    const { items } = railItems({ ...base, rows: [user, reasoning("r", CANARY, 12000)] });
    const t = items.find((i) => i.kind === "thought");
    expect(t?.kind === "thought" ? t.label : null).toBe("Thought · 12 s");
  });

  test("reload convergence: the same rows give the same items", () => {
    const a = railItems({ ...base, rows: turn, openGroups: ["group:a"] });
    const b = railItems({ ...base, rows: [...turn], openGroups: ["group:a"] });
    expect(b).toEqual(a);
  });
});
