/**
 * A privacy notice is marked shown only when IT is yielded
 * (docs/feat/mobile-sensors-tools.md D5; docs/feat/tentacle-devkit.md S2a,
 * second review finding 1). A consumer that stops after the first of two
 * DISTINCT notices never saw the second, so the next turn must still show it.
 */
import { expect, test } from "bun:test";
import type { ChatRequest, ExecutionEnvironment, StreamEvent, Tool } from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { z } from "zod";
import { Agent } from "../src/index.ts";

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

const sensor = (name: string, notice: string): Tool => ({
  name,
  description: name,
  inputSchema: z.object({}),
  permission: "none",
  offerNotice: () => notice,
  async execute() {
    return { content: "ok" };
  },
});

test("two distinct notices, the consumer stops after the first: the second is shown next turn", async () => {
  const agent = new Agent({
    model: {
      id: "m",
      async *stream(_request: ChatRequest): AsyncIterable<StreamEvent> {
        yield { type: "text", delta: "ok" };
        yield { type: "done", stopReason: "stop" };
      },
    },
    tools: new ToolRegistry()
      .register(sensor("pulse", "heart rate goes to the provider"))
      .register(sensor("steps", "step count goes to the provider")),
    env: noopEnv,
  });
  const messages = [{ role: "user" as const, content: "hi" }];
  const first: string[] = [];
  for await (const event of agent.runMessages(messages, "s")) {
    if (event.type === "privacy_notice") {
      first.push(event.text);
      break;
    }
  }
  expect(first).toEqual(["heart rate goes to the provider"]);

  messages.push({ role: "user", content: "again" });
  const second: string[] = [];
  for await (const event of agent.runMessages(messages, "s")) {
    if (event.type === "privacy_notice") {
      second.push(event.text);
    }
  }
  expect(second).toEqual(["step count goes to the provider"]);
});
