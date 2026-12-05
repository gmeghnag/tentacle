import { describe, expect, test } from "bun:test";
import { layoutTranscript, stripAnsi, transcriptLines } from "../src/render-lines.ts";
import type { DisplayItem, ToolItem } from "../src/state.ts";
import {
  type GroupProjectOptions,
  type ShownItem,
  projectToolGroups,
} from "../src/tool-group-items.ts";

// docs/feat/tui-group-step-preview.md B: an open, collapsed group whose current step
// has settled draws that step's body exactly like a lone call.
const body = Array.from(
  { length: 12 },
  (_, i) => `${String(i + 1).padStart(6)}\tline ${i + 1}`,
).join("\n");
const read = (id: string, path: string, status: ToolItem["status"] = "ok"): ToolItem => ({
  kind: "tool",
  id,
  name: "fs_read",
  args: JSON.stringify({ path }),
  status,
  resultText: status === "running" ? "" : body,
  durationMs: 100,
});
const base: GroupProjectOptions = {
  running: true,
  expandedIds: [],
  expandAll: false,
  now: 0,
  stepSince: new Map(),
};
const rowsOf = (items: readonly ShownItem[], extra = {}): string[] =>
  transcriptLines(items, { expandAll: false, width: 80, ...extra }).map((l) =>
    stripAnsi(l).trimEnd(),
  );

describe("B: an open group's settled current step draws its body", () => {
  test("same rows as the call drawn alone; header only once the next one runs", () => {
    const a = read("a", "src/a.ts");
    const b = read("b", "src/b.ts");
    const own = rowsOf([b as DisplayItem]);
    expect(own.join("\n")).toContain("ctrl+o to expand");
    const open = projectToolGroups([a, b], base);
    expect(open[0]?.kind).toBe("group");
    expect(rowsOf(open)).toEqual(own);
    const b2 = read("b", "src/b.ts", "running");
    const next = rowsOf(projectToolGroups([a, b2], base));
    expect(next.length).toBe(1);
    expect(next[0]).toContain("Read src/b.ts");
  });
  test("a running shell current keeps `● …` + `⎿ $ cmd`", () => {
    const sh: ToolItem = {
      kind: "tool",
      id: "s",
      name: "shell",
      args: JSON.stringify({ command: "bun test", description: "Run the tests" }),
      status: "running",
      resultText: "",
      durationMs: 0,
    };
    const out = rowsOf(projectToolGroups([read("a", "a.ts"), sh], base));
    expect(out[0]).toContain("Run the tests");
    expect(out[1]).toContain("$ bun test");
  });
  test("8. cache: the same group object with another previewLines → other row count", () => {
    const open = projectToolGroups([read("a", "a.ts"), read("b", "b.ts")], base);
    // `layoutTranscript` goes through the per-item row cache (`itemRows`).
    const six = layoutTranscript(open, { expandAll: false, width: 80, previewLines: 6 });
    const two = layoutTranscript(open, { expandAll: false, width: 80, previewLines: 2 });
    expect(two.total).toBeLessThan(six.total);
  });
});
