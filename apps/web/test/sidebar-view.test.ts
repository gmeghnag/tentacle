/**
 * docs/feat/web-chat-polish.md Tests §5: the 4B column. «Agents in this
 * session» exists ONLY with sub-agents (owner); states are words; a hostile or
 * duplicated name falls back to `agent #N`. Mutation: show the group always → red.
 */
import { describe, expect, test } from "bun:test";
import type { SubagentRow } from "@tentacle/protocol";
import { expiresFact, sidebarView } from "../src/sidebar-view.ts";
import type { AskRow } from "../src/web-asks.ts";

const H = 3_600_000;
const M = 60_000;
const granted = {
  computerName: "Studio Mac",
  expiresAt: 7 * H + 31 * M + 30_000,
  projectLabel: "~/project",
  scope: "chat" as const,
};
const sub = (id: string, over: Partial<SubagentRow> = {}): SubagentRow => ({
  id,
  callId: `c-${id}`,
  agentType: "explore",
  description: "map the repo",
  state: "running",
  toolUses: 7,
  tokens: 0,
  startedAt: 0,
  tail: [],
  ...over,
});
const ask = (origin: "main" | "other"): AskRow => ({
  id: `a-${origin}`,
  kind: "permission",
  words: "Shell · ls",
  asker: null,
  origin,
  view: null,
});
const base = { granted, title: "Fix the build", subagents: [], asks: [], running: false, now: 0 };

describe("sidebarView — modern shell (T5)", () => {
  test("waiting: null with 0 asks, a counted phrase with 1 and 2", () => {
    expect(sidebarView(base).waiting).toBeNull();
    expect(sidebarView({ ...base, asks: [ask("main")] }).waiting).toEqual({
      count: 1,
      words: "1 waiting on your phone",
    });
    expect(sidebarView({ ...base, asks: [ask("main"), ask("other")] }).waiting).toEqual({
      count: 2,
      words: "2 waiting on your phone",
    });
  });
  test("every fact has a glyph and a non-empty word for the rail", () => {
    for (const f of sidebarView(base).facts) {
      expect(f.glyph).not.toBe("");
      expect(f.short).not.toBe("");
    }
  });
});

describe("sidebarView", () => {
  test("no sub-agents → agents is null (the group is not drawn)", () => {
    expect(sidebarView(base).agents).toBeNull();
    expect(sidebarView({ ...base, running: true, asks: [ask("main")] }).agents).toBeNull();
  });

  test("the facts, in order; Project omitted when the grant has none", () => {
    const facts = sidebarView(base).facts;
    expect(facts.map((f) => f.label)).toEqual([
      "Session",
      "Computer",
      "Project",
      "Permissions",
      "Approvals",
      "Expires",
    ]);
    expect(facts.find((f) => f.label === "Project")).toEqual({
      label: "Project",
      value: "~/project",
      mono: true,
      glyph: "▣",
      short: "Project",
    });
    expect(facts.find((f) => f.label === "Approvals")?.value).toBe("on your phone");
    expect(facts.find((f) => f.label === "Permissions")?.value).toBe("Chat");
    const { projectLabel: _drop, ...noProject } = granted;
    const without = sidebarView({ ...base, granted: noProject }).facts.map((f) => f.label);
    expect(without).not.toContain("Project");
    expect(without).toHaveLength(5);
  });

  test("Expires: the local clock time and the countdown", () => {
    const d = new Date(granted.expiresAt);
    const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    expect(expiresFact(granted.expiresAt, 0)).toBe(`at ${hhmm} · in 7 h 31 min`);
    expect(expiresFact(granted.expiresAt, granted.expiresAt)).toBe(`at ${hhmm} · expired`);
  });

  test("one sub-agent → [main, child]; states in words", () => {
    const v = sidebarView({ ...base, subagents: [sub("sa-1", { name: "mapper" })], running: true });
    expect(v.agents).toEqual([
      { key: "main", kind: "main", role: "Main agent", name: null, status: "working" },
      {
        key: "sa-1",
        kind: "child",
        role: "Sub-agent",
        name: "mapper",
        status: "running · 7 tool uses",
      },
    ]);
    const one = sidebarView({ ...base, subagents: [sub("sa-1", { toolUses: 1 })] });
    expect(one.agents?.[0]?.status).toBe("idle");
    expect(one.agents?.[1]?.status).toBe("running · 1 tool use");
  });

  test("main waiting: counts only the main agent's asks", () => {
    const v = sidebarView({
      ...base,
      running: true,
      subagents: [sub("sa-1")],
      asks: [ask("main"), ask("other")],
    });
    expect(v.agents?.[0]?.status).toBe("waiting on your phone · 1 request");
    const two = sidebarView({
      ...base,
      subagents: [sub("sa-1")],
      asks: [ask("main"), { ...ask("main"), id: "x" }],
    });
    expect(two.agents?.[0]?.status).toBe("waiting on your phone · 2 requests");
  });

  test("duplicate or invalid names → unnamed labels; a free-string state shown as is", () => {
    const v = sidebarView({
      ...base,
      subagents: [
        sub("sa-1", { name: "twin" }),
        sub("sa-2", { name: "twin" }),
        sub("sa-3", { name: "Not A Name!", state: "paused-by-newer-daemon" }),
      ],
    });
    expect(v.agents?.slice(1).map((a) => a.name)).toEqual(["agent #1", "agent #2", "agent #3"]);
    expect(v.agents?.[3]?.status).toBe("paused-by-newer-daemon · 7 tool uses");
  });
});
