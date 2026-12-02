import { describe, expect, test } from "bun:test";
import {
  DONE_AFTER_MS,
  type GroupInput,
  type GroupStatus,
  doneNote,
  groupSummary,
  toolRunGroups,
} from "../src/tool-run-groups.ts";

let seq = 0;
const t = (name: string, status: GroupStatus = "ok", solo = false): GroupInput => ({
  id: `c${seq++}`,
  name,
  status,
  solo,
});
const many = (n: number, name = "fs_read"): GroupInput[] =>
  Array.from({ length: n }, () => t(name));

describe("toolRunGroups", () => {
  test("empty / one call / only gaps → no group", () => {
    expect(toolRunGroups([], false)).toEqual([]);
    expect(toolRunGroups([t("fs_read")], false)).toEqual([]);
    expect(toolRunGroups(["gap", t("fs_read"), "gap", t("grep"), "gap"], false)).toEqual([]);
  });
  test("two calls → one group; nine → 7 tools · 2 commands", () => {
    expect(toolRunGroups(many(2), false)).toHaveLength(1);
    const rows = [...many(7), t("shell"), t("shell")];
    const [g] = toolRunGroups(rows, false);
    expect(g?.members).toHaveLength(9);
    expect(g ? groupSummary(g) : "").toBe("Ran 7 tools · 2 commands");
  });
  test("errors and denied count; running/queued do not", () => {
    const [g] = toolRunGroups(
      [t("shell", "error"), t("grep", "denied"), t("grep", "running"), t("x", "queued")],
      true,
    );
    expect(g?.errors).toBe(2);
  });
  test("boundaries: text, user, notice (gap) split runs", () => {
    const gs = toolRunGroups([...many(2), "gap", ...many(3)], false);
    expect(gs.map((g) => g.members.length)).toEqual([2, 3]);
  });
  test("solo (agent_task / block / pending ask) ends a run and is no member", () => {
    const gs = toolRunGroups([...many(2), t("agent_task", "ok", true), ...many(2)], false);
    expect(gs.map((g) => g.members)).toEqual([
      [0, 1],
      [3, 4],
    ]);
    expect(toolRunGroups([t("a"), t("b", "running", true), t("c")], true)).toEqual([]);
  });
  test("transparent keeps the run", () => {
    const [g] = toolRunGroups([t("a"), "transparent", t("b")], false);
    expect(g?.members).toEqual([0, 2]);
  });
  test("open only for the running tail", () => {
    expect(toolRunGroups(many(2), true)[0]?.open).toBe(true);
    expect(toolRunGroups(many(2), false)[0]?.open).toBe(false);
    const gs = toolRunGroups([...many(2), "gap", ...many(2)], true);
    expect(gs.map((g) => g.open)).toEqual([false, true]);
    expect(toolRunGroups([...many(2), "transparent"], true)[0]?.open).toBe(true);
    expect(toolRunGroups([...many(2), t("agent_task", "running", true)], true)[0]?.open).toBe(
      false,
    );
  });
  test("current = live member, else last; done counts settled", () => {
    const [g] = toolRunGroups([t("a"), t("b", "running"), t("c", "queued")], true);
    expect(g?.current).toBe(2);
    expect(g?.done).toBe(1);
    const [h] = toolRunGroups([t("a"), t("b")], false);
    expect(h?.current).toBe(1);
  });
});

describe("groupSummary", () => {
  const s = (tools: number, commands: number, errors: number) =>
    groupSummary({ tools, commands, errors });
  test("plurals and dropped zero parts", () => {
    expect(s(1, 0, 0)).toBe("Ran 1 tool");
    expect(s(0, 1, 0)).toBe("Ran 1 command");
    expect(s(2, 0, 0)).toBe("Ran 2 tools");
    expect(s(0, 3, 0)).toBe("Ran 3 commands");
    expect(s(7, 2, 1)).toBe("Ran 7 tools · 2 commands · 1 error");
    expect(s(1, 1, 2)).toBe("Ran 1 tool · 1 command · 2 errors");
  });
});

describe("toolRunGroups minRun (docs/feat/mobile-tool-group-live.md D1)", () => {
  test("minRun: 1 → a lone call is a group; the default still is not", () => {
    expect(toolRunGroups([t("shell")], false)).toEqual([]);
    const [g] = toolRunGroups([t("shell")], false, { minRun: 1 });
    if (!g) throw new Error("no group");
    expect(g.members).toEqual([0]);
    expect(groupSummary(g)).toBe("Ran 1 command");
    const [tool] = toolRunGroups([t("fs_read")], false, { minRun: 1 });
    expect(tool ? groupSummary(tool) : "").toBe("Ran 1 tool");
    expect(toolRunGroups([], false, { minRun: 1 })).toEqual([]);
  });
  test("minRun: 1 keeps the boundaries and the open rule", () => {
    const gs = toolRunGroups(["gap", t("fs_read"), "gap", t("shell"), "gap"], false, { minRun: 1 });
    expect(gs.map((g) => g.members)).toEqual([[1], [3]]);
    expect(toolRunGroups([t("agent_task", "ok", true)], false, { minRun: 1 })).toEqual([]);
    expect(toolRunGroups([t("a")], true, { minRun: 1 })[0]?.open).toBe(true);
    expect(toolRunGroups([t("a")], false, { minRun: 1 })[0]?.open).toBe(false);
    // A 2-call run is the SAME group either way (the option only lowers the floor).
    expect(toolRunGroups(many(2), false, { minRun: 1 })).toEqual(toolRunGroups(many(2), false));
  });
});

describe("doneNote", () => {
  test("threshold at 5 s", () => {
    const [g] = toolRunGroups([t("a"), t("b", "running")], true);
    if (!g) throw new Error("no group");
    expect(doneNote(g, 0, DONE_AFTER_MS - 1)).toBe("");
    expect(doneNote(g, 0, DONE_AFTER_MS + 1)).toBe("· 1 done");
  });
  test("unknown since, closed group, done = 0 → empty", () => {
    const [g] = toolRunGroups([t("a"), t("b", "running")], true);
    const [closed] = toolRunGroups([t("a"), t("b")], false);
    const [z] = toolRunGroups([t("a", "running"), t("b", "queued")], true);
    if (!g || !closed || !z) throw new Error("no group");
    expect(doneNote(g, undefined, 99999)).toBe("");
    expect(doneNote(closed, 0, 99999)).toBe("");
    expect(doneNote(z, 0, 99999)).toBe("");
  });
});
