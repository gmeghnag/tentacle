import { describe, expect, test } from "bun:test";
import { setGlyphHost } from "../src/glyphs.ts";
import { layoutTranscript, sliceLaid, stripAnsi, transcriptLines } from "../src/render-lines.ts";
import type { DisplayItem, ToolItem } from "../src/state.ts";
import { theme } from "../src/theme.ts";
import {
  type GroupProjectOptions,
  type ShownItem,
  projectToolGroups,
  stampRunning,
} from "../src/tool-group-items.ts";

const tool = (
  id: string,
  name: string,
  args: object,
  status: ToolItem["status"] = "ok",
  resultText = "",
): ToolItem => ({
  kind: "tool",
  id,
  name,
  args: JSON.stringify(args),
  status,
  resultText,
  durationMs: 120,
});
const text = (t: string): DisplayItem => ({ kind: "assistant", text: t });
const base: GroupProjectOptions = {
  running: false,
  expandedIds: [],
  expandAll: false,
  now: 0,
  stepSince: new Map(),
};
const plain = (items: readonly ShownItem[], width = 80): string[] =>
  transcriptLines(items, { expandAll: false, width }).map((l) => stripAnsi(l).trimEnd());

const nine: DisplayItem[] = [
  { kind: "user", text: "go" },
  ...Array.from({ length: 7 }, (_, i) => tool(`t${i}`, "fs_read", { path: `f${i}` }, "ok", "x")),
  tool("s1", "shell", { command: "ls" }, "ok", "exit=0\n"),
  tool("s2", "shell", { command: "bun test" }, "error", "exit=1\nfail"),
  text("done"),
];

describe("projectToolGroups", () => {
  test("nothing groups → the very same array", () => {
    const items: DisplayItem[] = [{ kind: "user", text: "go" }, tool("a", "grep", {}), text("x")];
    expect(projectToolGroups(items, base)).toBe(items);
    expect(projectToolGroups([], base)).toEqual([]);
  });
  test("collapsed: one group item in place of its members", () => {
    const out = projectToolGroups(nine, base);
    expect(out.map((i) => i.kind)).toEqual(["user", "group", "assistant"]);
    const g = out[1];
    expect(g?.kind === "group" ? g.summary : "").toBe("Ran 7 tools · 2 commands · 1 error");
    expect(g?.kind === "group" ? g.id : "").toBe("group:t0");
  });
  test("expanded (id or expandAll): header followed by its calls", () => {
    for (const o of [{ expandedIds: ["group:t0"] }, { expandAll: true }]) {
      const out = projectToolGroups(nine, { ...base, ...o });
      expect(out.map((i) => i.kind)).toEqual([
        "user",
        "group",
        ...Array(9).fill("tool"),
        "assistant",
      ]);
    }
  });
  test("pending ask is drawn alone and ends the run; answered, it merges", () => {
    const items: DisplayItem[] = [
      tool("a", "grep", {}),
      tool("b", "grep", {}),
      tool("c", "shell", { command: "rm x" }, "running"),
      tool("d", "grep", {}, "queued"),
      tool("e", "grep", {}, "queued"),
    ];
    const asked = projectToolGroups(items, { ...base, running: true, askedCallId: "c" });
    expect(asked.map((i) => i.kind)).toEqual(["group", "tool", "group"]);
    const merged = projectToolGroups(items, { ...base, running: true });
    expect(merged.map((i) => i.kind)).toEqual(["group"]);
  });
  test("agent_task and a chart are never members", () => {
    const items: DisplayItem[] = [
      tool("a", "grep", {}),
      tool("b", "agent_task", {}),
      tool("c", "grep", {}),
      tool("d", "chart", {}),
      tool("e", "grep", {}),
    ];
    expect(projectToolGroups(items, base)).toBe(items);
  });
  test("identity: unchanged → same objects; doneNote flips → a new object", () => {
    const items: DisplayItem[] = [
      tool("a", "grep", {}),
      tool("b", "shell", { command: "sleep 9" }, "running"),
    ];
    const o = { ...base, running: true, stepSince: new Map([["b", 0]]) };
    const x1 = projectToolGroups(items, { ...o, now: 1000 });
    const x2 = projectToolGroups(items, { ...o, now: 2000 });
    expect(x2[0]).toBe(x1[0] as ShownItem);
    const x3 = projectToolGroups(items, { ...o, now: 6000 });
    expect(x3[0]).not.toBe(x1[0] as ShownItem);
    expect(x3[0]?.kind === "group" ? x3[0].doneNote : "").toBe("· 1 done");
    // the expanded view keeps its own slot: asking for it does not evict the shown one
    projectToolGroups(items, { ...o, now: 6000, expandAll: true });
    expect(projectToolGroups(items, { ...o, now: 6001 })[0]).toBe(x3[0] as ShownItem);
  });
});

describe("stampRunning", () => {
  test("stamps a call first seen running, keeps it, drops it when settled", () => {
    const run = tool("a", "shell", {}, "running");
    const m1 = stampRunning(new Map(), [run], 100);
    expect(m1.get("a")).toBe(100);
    const m2 = stampRunning(m1, [run], 900);
    expect(m2).toBe(m1);
    expect(stampRunning(m2, [tool("a", "shell", {}, "ok")], 999).size).toBe(0);
  });
});

describe("group rows", () => {
  const running: DisplayItem[] = [
    { kind: "user", text: "fix the feed" },
    tool("c1", "fs_read", { path: "feeds.json" }, "ok", "{}"),
    tool("c2", "grep", { pattern: "rss" }, "ok", "x"),
    tool("c3", "shell", { command: "bun test", description: "Run the tests" }, "error", "exit=1"),
    tool("c4", "shell", { command: "sleep 9", description: "Fetch every feed once" }, "running"),
  ];
  test("open: the current step's own header + `⎿ $ cmd` rows, no hint", () => {
    const out = projectToolGroups(running, { ...base, running: true });
    expect(plain(out)).toEqual([
      "❯ fix the feed",
      "",
      "● Fetch every feed once 0.1s",
      "⎿ $ sleep 9",
    ]);
    // byte-identical to the member's own rows
    const own = transcriptLines([running[4] as DisplayItem], { expandAll: false, width: 80 });
    expect(transcriptLines(out.slice(1), { expandAll: false, width: 80 })).toEqual(own);
  });
  test("closed: `❯ Ran …`, dim, no ctrl+o hint, no ✗", () => {
    const closed = [...running.slice(0, 4), tool("c4", "shell", { command: "x" }), text("ok")];
    const out = projectToolGroups(closed, { ...base });
    const lines = transcriptLines(out, { expandAll: false, width: 80 });
    expect(plain(out)[2]).toBe("❯ Ran 2 tools · 2 commands · 1 error");
    expect(plain(out).join("\n")).not.toContain("ctrl+o");
    expect(plain(out).join("\n")).not.toContain("✗");
    expect(lines[2]).toBe(theme.subtle("❯ Ran 2 tools · 2 commands · 1 error")); // dim, nothing else
  });
  test("expanded header uses ⌄ (ASCII v, > for the closed one)", () => {
    const items = running.slice(0, 4);
    const exp = projectToolGroups(items, { ...base, expandedIds: ["group:c1"] });
    expect(plain(exp)[2]).toBe("⌄ Ran 2 tools · 1 command · 1 error");
    setGlyphHost({ platform: "win32", env: {} });
    try {
      expect(plain(exp)[2]).toBe("v Ran 2 tools · 1 command · 1 error");
      expect(plain(projectToolGroups(items, base))[2]).toBe("> Ran 2 tools · 1 command · 1 error");
    } finally {
      setGlyphHost(null);
    }
  });
  test("parity: transcriptLines ≡ layoutTranscript rows, ids and toggleRows", () => {
    for (const o of [{}, { expandedIds: ["group:t0"] }, { expandAll: true }]) {
      const items = projectToolGroups(nine, { ...base, ...o });
      const opts = { expandAll: false, width: 60, ...o };
      const layout = layoutTranscript(items, opts);
      const rows = sliceLaid(layout.laid, 0, layout.total).map((l) => stripAnsi(l).trimEnd());
      const logical = transcriptLines(items, opts).map((l) => stripAnsi(l).trimEnd());
      expect(rows).toEqual(logical);
    }
    const layout = layoutTranscript(projectToolGroups(nine, base), { expandAll: false, width: 60 });
    const g = layout.laid.find((l) => l.id === "group:t0");
    expect(g?.toggleRows).toBe(1);
  });
  test("narrow terminal: the summary row never wraps", () => {
    const rows = plain(projectToolGroups(nine, base), 12);
    expect(rows.filter((r) => r.startsWith("❯ Ran")).length).toBe(1);
    expect(rows.every((r) => r.length <= 12)).toBe(true);
  });
});
