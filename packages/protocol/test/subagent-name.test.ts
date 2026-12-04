/**
 * docs/feat/subagent-slug-model.md — the model may NAME a child (`agent_task
 * {name}`), and that name rides the wire row and the log marker.
 *
 * Both carriers are additive optional fields (strip schemas): a `name` sent is
 * kept, a frame without one still parses, and the grammar lives HERE so every
 * reader validates a name the same way.
 */
import { describe, expect, test } from "bun:test";
import {
  LogSubagentBackgroundEntrySchema,
  SUBAGENT_NAME_MAX,
  SubagentRowSchema,
  isSubagentName,
} from "../src/index.ts";

const row = {
  id: "sa-1",
  callId: "call_1",
  agentType: "general",
  description: "map the repo",
  state: "running",
  toolUses: 3,
  tokens: 1200,
  startedAt: 0,
  tail: [],
};

const marker = {
  id: "e1",
  seq: 1,
  ts: 1,
  type: "subagent_background",
  agentId: "sa-1",
  callId: "call_1",
  agentType: "general",
  description: "map the repo",
};

describe("subagent-slug-model: isSubagentName", () => {
  test("accepts a slug, a single letter and the longest name", () => {
    expect(isSubagentName("fix-tests")).toBe(true);
    expect(isSubagentName("a")).toBe(true);
    expect(isSubagentName("a".repeat(SUBAGENT_NAME_MAX))).toBe(true);
    expect(isSubagentName(`${"a".repeat(SUBAGENT_NAME_MAX - 1)}9`)).toBe(true);
  });

  test("refuses an over-long name", () => {
    expect(isSubagentName("a".repeat(SUBAGENT_NAME_MAX + 1))).toBe(false);
  });

  test("refuses anything it must not coerce", () => {
    for (const bad of [
      "Fix",
      "FIX",
      " fix",
      "fix ",
      "1abc",
      "-a",
      "fix_tests",
      "",
      "é",
      "fix tests",
    ]) {
      expect(isSubagentName(bad)).toBe(false);
    }
  });

  test("refuses an id-shaped name: a label never impersonates another item's id", () => {
    for (const idShaped of ["sa-3", "bg-1", "sc-2"]) {
      expect(isSubagentName(idShaped)).toBe(false);
    }
    // …but a slug that merely mentions a prefix is a name.
    expect(isSubagentName("sa-fix")).toBe(true);
    expect(isSubagentName("sa-")).toBe(true);
  });
});

describe("subagent-slug-model: the wire row keeps a name", () => {
  test("keeps it", () => {
    expect(SubagentRowSchema.parse({ ...row, name: "fix-tests" }).name).toBe("fix-tests");
  });

  test("a row without one still parses (an older daemon)", () => {
    expect("name" in SubagentRowSchema.parse(row)).toBe(false);
  });

  test("lenient: a hostile value parses and the reader drops it", () => {
    // No bound here (a pod's daemon is not trusted, §7) — the client cuts.
    const parsed = SubagentRowSchema.parse({ ...row, name: "Evil\u001b[31m".repeat(40) });
    expect(parsed.name).toBeDefined();
    expect(isSubagentName(String(parsed.name))).toBe(false);
  });
});

describe("subagent-slug-model: the log marker keeps a name", () => {
  test("keeps it", () => {
    expect(LogSubagentBackgroundEntrySchema.parse({ ...marker, name: "fix-tests" }).name).toBe(
      "fix-tests",
    );
  });

  test("a marker without one still parses (an older build's log)", () => {
    expect("name" in LogSubagentBackgroundEntrySchema.parse(marker)).toBe(false);
  });
});
