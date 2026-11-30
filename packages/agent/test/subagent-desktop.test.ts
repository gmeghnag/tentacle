/**
 * The `desktop_*` tools are the PARENT's, never a child's
 * (docs/feat/desktop-control-d1.md F): the desktop is the session's, every call
 * asks the owner in the conversation they watch, and a child has no image store
 * for a shot. `general` is `tools: "all"`, so only the "never a child" filter in
 * `subagent.ts` can drop them — pinned here against a parent registry holding
 * all three (real tools, over a backend that is never reached). Mutation: drop
 * the `DESKTOP_TOOL_NAMES` line from the filter → red.
 */
import { describe, expect, test } from "bun:test";
import type { ChatRequest, ExecutionEnvironment, ModelProvider, StreamEvent } from "@tentacle/core";
import {
  DESKTOP_TOOL_NAMES,
  ToolRegistry,
  createDesktopToolset,
  fsReadTool,
} from "@tentacle/tools";
import { BUILTIN_AGENT_TYPES, createSubagentRunner } from "../src/subagent.ts";

const env: ExecutionEnvironment = {
  id: "rec",
  exec: async () => ({ stdout: "ran", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

function parentRegistry(): ToolRegistry {
  const set = createDesktopToolset({
    backend: { call: () => Promise.reject(new Error("never reached")) },
    neverCapture: [],
  });
  return new ToolRegistry()
    .register(fsReadTool)
    .registerAll(set.tools({ maxEdge: 1568, maxImageBytes: 1_000_000 }));
}

function recorder(offered: string[][]): ModelProvider {
  return {
    id: "rec",
    async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
      offered.push((request.tools ?? []).map((tool) => tool.name));
      yield { type: "text", delta: "report" };
      yield { type: "done" };
    },
  };
}

describe("desktop D1: a child agent is never offered the desktop tools", () => {
  test('a `general` child (tools: "all") gets none, from a parent that holds all three', async () => {
    const offered: string[][] = [];
    const { run } = createSubagentRunner({
      model: recorder(offered),
      env,
      tools: parentRegistry(),
      types: BUILTIN_AGENT_TYPES,
    });
    await run({ description: "d", prompt: "go", type: "general" });
    expect(offered[0]).toBeDefined();
    for (const name of DESKTOP_TOOL_NAMES) expect(offered[0]).not.toContain(name);
    // Non-vacuity: another parent tool IS offered.
    expect(offered[0]).toContain("fs_read");
  });
});
