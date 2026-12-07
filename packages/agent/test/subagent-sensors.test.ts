/**
 * The `sensor_*` tools are the PARENT's, never a child's
 * (docs/feat/mobile-sensors-tools.md F2): the readings are the owner's health
 * data, and a child agent is not the conversation they watch. `general` is
 * `tools: "all"`, so only the "never a child" filter in `subagent.ts` can drop
 * them. Mutation: drop the `SENSOR_TOOL_NAMES` line from that filter → red.
 */
import { describe, expect, test } from "bun:test";
import type {
  ChatRequest,
  ExecutionEnvironment,
  ModelProvider,
  SensorReader,
  StreamEvent,
} from "@tentacle/core";
import { SENSOR_TOOL_NAMES, ToolRegistry, createSensorTools, fsReadTool } from "@tentacle/tools";
import { BUILTIN_AGENT_TYPES, createSubagentRunner } from "../src/subagent.ts";

const env: ExecutionEnvironment = {
  id: "rec",
  exec: async () => ({ stdout: "ran", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

const reader: SensorReader = {
  hasSources: () => true,
  sources: () => [],
  batches: () => [],
};

function parentRegistry(): ToolRegistry {
  return new ToolRegistry()
    .register(fsReadTool)
    .registerAll(createSensorTools(reader, () => 1_000));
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

describe("sensors D5: a child agent is never offered the sensor tools", () => {
  test('a `general` child (tools: "all") gets none, from a parent that holds both', async () => {
    const offered: string[][] = [];
    const { run } = createSubagentRunner({
      model: recorder(offered),
      env,
      tools: parentRegistry(),
      types: BUILTIN_AGENT_TYPES,
    });
    await run({ description: "d", prompt: "go", type: "general" });
    expect(offered[0]).toBeDefined();
    for (const name of SENSOR_TOOL_NAMES) expect(offered[0]).not.toContain(name);
    // Non-vacuity: another parent tool IS offered.
    expect(offered[0]).toContain("fs_read");
  });
});
