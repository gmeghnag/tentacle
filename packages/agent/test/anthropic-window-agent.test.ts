/**
 * Tentacle's Anthropic path never probes the window (docs/feat/tentacle-devkit.md
 * S3c-2 design 2, revision 1 R5): the probe is the devkit's opt-in. Through
 * the retry wrapper tentacle uses, the agent's window info has no `server`
 * field and no `/models` request is made, so `budgetWindow` never moves.
 */
import { describe, expect, test } from "bun:test";
import type { ExecutionEnvironment } from "@tentacle/core";
import { AnthropicProvider, RetryingModelProvider } from "@tentacle/kernel/internal";
import { ToolRegistry } from "@tentacle/tools";
import { Agent } from "../src/agent.ts";

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

describe("tentacle's Anthropic provider and the window probe", () => {
  test("no server window, no /models fetch: the budget window stays the configured one", async () => {
    const urls: string[] = [];
    const f = (async (input: unknown, init?: RequestInit) => {
      urls.push(`${init?.method ?? "GET"} ${String(input)}`);
      return new Response(JSON.stringify({ max_input_tokens: 1_000_000 }), { status: 200 });
    }) as unknown as typeof fetch;
    const model = new RetryingModelProvider(
      new AnthropicProvider({ baseURL: "http://a/v1", model: "claude-opus-5-6", fetch: f }),
      {},
    );
    const agent = new Agent({
      model,
      tools: new ToolRegistry(),
      env: noopEnv,
      systemPrompt: "SYS",
      contextBudget: { window: 128_000, implicitWindow: 128_000 },
    });
    const usage = await agent.contextUsage([{ role: "user", content: "hi" }]);
    expect(usage.window).toEqual({ configured: 128_000, effective: 128_000 });
    expect(urls.some((u) => u.includes("/models"))).toBe(false);
  });
});
