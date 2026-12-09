/**
 * A full context window is not the output limit (docs/feat/context-exhaustion-s2.md).
 *
 * The 27/11 shape: window 115000 configured, a `length` stop after ~1k tokens
 * because the prompt already filled it. Before this slice: four model calls,
 * "continue" re-asks, a silent `end_turn`. Now: one call, `ContextFullError`.
 */
import { describe, expect, test } from "bun:test";
import type {
  ChatMessage,
  ChatRequest,
  ExecutionEnvironment,
  ModelProvider,
  StreamEvent,
  Tool,
} from "@tentacle/core";
import { ContextFullError } from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { z } from "zod";
import type { AgentConfig, AgentEvent } from "../src/index.ts";
import { Agent } from "../src/index.ts";
import { createSubagentRunner } from "../src/subagent.ts";

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

const noopTool: Tool = {
  name: "noop",
  description: "does nothing",
  inputSchema: z.object({}),
  permission: "none",
  execute: () => Promise.resolve({ content: "ok", isError: false }),
};

const WINDOW = 115_000;
const CAP = 32_768;
const MARGIN = WINDOW / 50; // 2300

interface Extras {
  readonly maxOutputTokens?: number;
  readonly serverContextWindow?: () => Promise<number | undefined>;
  readonly countTokens?: (request: ChatRequest) => Promise<number | undefined>;
}

/** One scripted round per model call; records every request. */
function scripted(
  script: readonly (readonly StreamEvent[] | Error)[],
  extras: Extras = { maxOutputTokens: CAP },
): ModelProvider & { readonly requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  let round = 0;
  return {
    id: "scripted",
    requests,
    ...extras,
    async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
      requests.push(request);
      const step = script[round++] ?? [{ type: "done", stopReason: "stop" }];
      if (step instanceof Error) {
        throw step;
      }
      for (const event of step) {
        yield event;
      }
    },
  };
}

/** A structural `ModelRequestError` (core matches by name/status/body, never instanceof). */
class FakeRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`model request failed (${status}): ${body}`);
    this.name = "ModelRequestError";
  }
}

async function drive(
  agent: Agent,
  messages: ChatMessage[],
): Promise<{ events: AgentEvent[]; error?: unknown }> {
  const events: AgentEvent[] = [];
  try {
    for await (const e of agent.runMessages(messages, "s1", undefined, undefined, {
      newFrom: messages.length - 1,
    })) {
      events.push(e);
    }
  } catch (error) {
    return { events, error };
  }
  return { events };
}

function agentWith(model: ModelProvider, extra: Partial<AgentConfig> = {}): Agent {
  return new Agent({
    model,
    tools: new ToolRegistry(),
    env: noopEnv,
    contextBudget: { window: WINDOW },
    ...extra,
  });
}

/** One finished turn whose `done` measured `promptTokens`: the next turn is anchored there. */
const anchoredRound = (promptTokens: number): StreamEvent[] => [
  { type: "text", delta: "ok" },
  { type: "done", stopReason: "stop", usage: { promptTokens, completionTokens: 1 } },
];

describe("a length stop at a full window", () => {
  test("the repro shape: ONE call, no re-ask, ContextFullError(length), streamed text kept", async () => {
    const full: StreamEvent[] = [
      { type: "text", delta: "partial" },
      {
        type: "done",
        stopReason: "length",
        usage: { promptTokens: 113_900, completionTokens: 1_000 },
      },
    ];
    const model = scripted([full, full, full, full]);
    const messages: ChatMessage[] = [{ role: "user", content: "resettati e vai avanti" }];
    const { events, error } = await drive(agentWith(model), messages);
    expect(model.requests.length).toBe(1);
    expect(events.some((e) => e.type === "turn_notice")).toBe(false);
    expect(events.some((e) => e.type === "context_note")).toBe(false);
    expect(error).toBeInstanceOf(ContextFullError);
    expect(error instanceof ContextFullError ? error.stage : undefined).toBe("length");
    expect(error instanceof ContextFullError ? error.message : "").toContain(
      "context window is full",
    );
    expect(messages.at(-1)).toMatchObject({ role: "assistant", content: "partial" });
  });

  test("a length stop with a cut tool call at a full window → ContextFullError, the call never runs", async () => {
    let ran = 0;
    const tool: Tool = {
      ...noopTool,
      execute: () => {
        ran += 1;
        return Promise.resolve({ content: "ok", isError: false });
      },
    };
    const model = scripted([
      [
        { type: "tool_call", toolCall: { id: "c1", name: "noop", arguments: "{" } },
        {
          type: "done",
          stopReason: "length",
          usage: { promptTokens: 113_900, completionTokens: 1_000 },
        },
      ],
    ]);
    const { error } = await drive(agentWith(model, { tools: new ToolRegistry().register(tool) }), [
      { role: "user", content: "go" },
    ]);
    expect(error).toBeInstanceOf(ContextFullError);
    expect(ran).toBe(0);
  });

  test("guard: a real output limit (completion = cap) keeps today's single re-ask", async () => {
    const model = scripted(
      [
        [
          { type: "text", delta: "long" },
          {
            type: "done",
            stopReason: "length",
            usage: { promptTokens: 500, completionTokens: 1000 },
          },
        ],
        [
          { type: "text", delta: " end" },
          { type: "done", stopReason: "stop" },
        ],
      ],
      { maxOutputTokens: 1000 },
    );
    const { events, error } = await drive(agentWith(model), [{ role: "user", content: "hi" }]);
    expect(error).toBeUndefined();
    expect(events.filter((e) => e.type === "turn_notice")).toEqual([
      { type: "turn_notice", cause: "output_limit", action: "continue", outcome: "retrying" },
    ]);
    expect(model.requests.length).toBe(2);
  });

  test("guard: cap unknown and no usage → today's output_limit re-ask", async () => {
    const model = scripted(
      [
        [
          { type: "text", delta: "x" },
          { type: "done", stopReason: "length" },
        ],
        [{ type: "done", stopReason: "stop" }],
      ],
      {},
    );
    const { events } = await drive(agentWith(model), [{ role: "user", content: "hi" }]);
    expect(events.filter((e) => e.type === "turn_notice")[0]).toEqual({
      type: "turn_notice",
      cause: "output_limit",
      action: "continue",
      outcome: "retrying",
    });
  });
});

describe("the clamp", () => {
  test("anchored prompt 100k → max_tokens = window − prompt − margin (≈ 12700)", async () => {
    const model = scripted([anchoredRound(100_000), [{ type: "done", stopReason: "stop" }]]);
    const agent = agentWith(model);
    const messages: ChatMessage[] = [{ role: "user", content: "a" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "b" });
    await drive(agent, messages);
    const sent = model.requests[1]?.maxTokens ?? -1;
    // The anchor plus a few counted tokens for the two messages after it.
    expect(sent).toBeLessThanOrEqual(WINDOW - 100_000 - MARGIN);
    expect(sent).toBeGreaterThan(WINDOW - 100_000 - MARGIN - 100);
  });

  test("small prompt → the configured cap", async () => {
    const model = scripted([[{ type: "done", stopReason: "stop" }]]);
    await drive(agentWith(model), [{ role: "user", content: "hi" }]);
    expect(model.requests[0]?.maxTokens).toBe(CAP);
  });

  test("guard: cap unknown → max_tokens NOT set (request shape unchanged)", async () => {
    const model = scripted([[{ type: "done", stopReason: "stop" }]], {});
    await drive(agentWith(model), [{ role: "user", content: "hi" }]);
    expect(model.requests[0]?.maxTokens).toBeUndefined();
  });

  test("guard: no contextBudget → nothing changes", async () => {
    const model = scripted([[{ type: "done", stopReason: "stop" }]]);
    await drive(new Agent({ model, tools: new ToolRegistry(), env: noopEnv }), [
      { role: "user", content: "hi" },
    ]);
    expect(model.requests[0]?.maxTokens).toBeUndefined();
  });

  test("the final (step-limit) request is clamped too", async () => {
    const model = scripted([
      [
        { type: "tool_call", toolCall: { id: "c1", name: "noop", arguments: "{}" } },
        {
          type: "done",
          stopReason: "tool_calls",
          usage: { promptTokens: 100_000, completionTokens: 5 },
        },
      ],
      [
        { type: "text", delta: "report" },
        { type: "done", stopReason: "stop" },
      ],
    ]);
    await drive(
      agentWith(model, { tools: new ToolRegistry().register(noopTool), maxIterations: 1 }),
      [{ role: "user", content: "go" }],
    );
    expect(model.requests.length).toBe(2);
    const final = model.requests[1]?.maxTokens ?? -1;
    expect(final).toBeLessThanOrEqual(WINDOW - 100_000 - MARGIN);
    expect(final).toBeGreaterThan(WINDOW - 100_000 - MARGIN - 200);
  });
});

describe("pre-flight", () => {
  test("anchored prompt 112k → the request is NOT sent, ContextFullError(preflight)", async () => {
    const model = scripted([anchoredRound(112_000)]);
    const agent = agentWith(model);
    const messages: ChatMessage[] = [{ role: "user", content: "a" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "b" });
    const { error } = await drive(agent, messages);
    expect(model.requests.length).toBe(1);
    expect(error instanceof ContextFullError ? error.stage : undefined).toBe("preflight");
    expect(error instanceof ContextFullError ? error.message : "").toContain("it was not sent");
  });

  test("the exact count says 90k → the request IS sent, clamped", async () => {
    const model = scripted([anchoredRound(112_000), anchoredRound(0)], {
      maxOutputTokens: CAP,
      countTokens: async () => 90_000,
    });
    const agent = agentWith(model);
    const messages: ChatMessage[] = [{ role: "user", content: "a" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "b" });
    const { error } = await drive(agent, messages);
    expect(error).toBeUndefined();
    expect(model.requests.length).toBe(2);
    expect(model.requests[1]?.maxTokens).toBe(Math.min(CAP, WINDOW - 90_000 - MARGIN));
  });
});

describe("a server refusal", () => {
  test("a 400 'exceeds the available context size' → ContextFullError(refused) with the server's words", async () => {
    const model = scripted([
      new FakeRequestError(
        400,
        '{"error":{"code":400,"message":"the request exceeds the available context size","type":"exceed_context_size_error"}}',
      ),
    ]);
    const { error } = await drive(agentWith(model), [{ role: "user", content: "hi" }]);
    expect(error instanceof ContextFullError ? error.stage : undefined).toBe("refused");
    expect(error instanceof ContextFullError ? error.message : "").toContain(
      "exceeds the available context size",
    );
  });

  test("guard: an unrelated 400 → the original error", async () => {
    const original = new FakeRequestError(400, '{"error":{"message":"bad tool schema"}}');
    const model = scripted([original]);
    const { error } = await drive(agentWith(model), [{ role: "user", content: "hi" }]);
    expect(error).toBe(original);
  });
});

describe("the effective window", () => {
  test("server 32000 under config 115000 → the clamp and the awareness line use 32000", async () => {
    const model = scripted([[{ type: "done", stopReason: "stop" }]], {
      maxOutputTokens: CAP,
      serverContextWindow: async () => 32_000,
    });
    const messages: ChatMessage[] = [{ role: "user", content: "word ".repeat(2_000) }];
    await drive(
      agentWith(model, { contextAwareness: { window: WINDOW, stepPercent: 1 } }),
      messages,
    );
    const sent = model.requests[0]?.maxTokens ?? -1;
    expect(sent).toBeLessThan(32_000 - 640);
    expect(sent).toBeGreaterThan(32_000 - 640 - 6_000);
    expect(messages[0]?.contextUsage?.window).toBe(32_000);
  });

  test("server 130048 over config 115000 → 115000 used (a larger server window is ignored)", async () => {
    const model = scripted([[{ type: "done", stopReason: "stop" }]], {
      maxOutputTokens: CAP,
      serverContextWindow: async () => 130_048,
    });
    const messages: ChatMessage[] = [{ role: "user", content: "word ".repeat(2_000) }];
    await drive(
      agentWith(model, { contextAwareness: { window: WINDOW, stepPercent: 1 } }),
      messages,
    );
    expect(model.requests[0]?.maxTokens).toBe(CAP);
    expect(messages[0]?.contextUsage?.window).toBe(WINDOW);
  });

  test("contextUsage reports configured · server · effective", async () => {
    const model = scripted([], { maxOutputTokens: CAP, serverContextWindow: async () => 32_000 });
    const usage = await agentWith(model).contextUsage([{ role: "user", content: "hi" }]);
    expect(usage.window).toEqual({ configured: WINDOW, server: 32_000, effective: 32_000 });
    const none = await new Agent({ model, tools: new ToolRegistry(), env: noopEnv }).contextUsage([
      { role: "user", content: "hi" },
    ]);
    expect(none.window).toBeUndefined();
  });
});

describe("a default window the user never chose (review round 1, M1)", () => {
  /** The wiring's shape when `contextWindow` is the built-in default. */
  const implicit = { contextBudget: { window: WINDOW, implicitWindow: WINDOW } };

  test("anchored prompt 100k → the cap is not clamped (request shape unchanged)", async () => {
    const model = scripted([anchoredRound(100_000), [{ type: "done", stopReason: "stop" }]]);
    const agent = agentWith(model, implicit);
    const messages: ChatMessage[] = [{ role: "user", content: "a" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "b" });
    await drive(agent, messages);
    expect(model.requests[1]?.maxTokens).toBeUndefined();
  });

  test("anchored prompt 112k → the request IS sent (no pre-flight refusal)", async () => {
    const model = scripted([anchoredRound(112_000), anchoredRound(0)]);
    const agent = agentWith(model, implicit);
    const messages: ChatMessage[] = [{ role: "user", content: "a" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "b" });
    const { error } = await drive(agent, messages);
    expect(error).toBeUndefined();
    expect(model.requests.length).toBe(2);
  });

  test("a length stop near the default window → today's output-limit re-ask, not ContextFullError", async () => {
    const full: StreamEvent[] = [
      { type: "text", delta: "partial" },
      {
        type: "done",
        stopReason: "length",
        usage: { promptTokens: 113_900, completionTokens: 1_000 },
      },
    ];
    const model = scripted([full, [{ type: "done", stopReason: "stop" }]]);
    const { events, error } = await drive(agentWith(model, implicit), [
      { role: "user", content: "go" },
    ]);
    expect(error instanceof ContextFullError).toBe(false);
    expect(events.some((e) => e.type === "turn_notice")).toBe(true);
  });

  test("the server reports a window → the budget is hard again (clamped to it)", async () => {
    const model = scripted([[{ type: "done", stopReason: "stop" }]], {
      maxOutputTokens: CAP,
      serverContextWindow: async () => 32_000,
    });
    await drive(agentWith(model, implicit), [{ role: "user", content: "word ".repeat(2_000) }]);
    expect(model.requests[0]?.maxTokens ?? CAP).toBeLessThan(32_000 - 640);
  });

  test("a refusal maps with no known window: the server's words, and no invented size", async () => {
    const model = scripted([
      new FakeRequestError(
        400,
        '{"error":{"code":"context_length_exceeded","message":"the prompt does not fit","type":"invalid_request_error"}}',
      ),
    ]);
    const { error } = await drive(agentWith(model, implicit), [{ role: "user", content: "hi" }]);
    expect(error instanceof ContextFullError ? error.stage : undefined).toBe("refused");
    expect(error instanceof ContextFullError ? error.window : 1).toBeUndefined();
    const message = error instanceof ContextFullError ? error.message : "";
    expect(message).toContain("does not fit");
    expect(message).not.toContain("128");
    expect(message).not.toContain("k tokens");
  });

  test("guard: an unrelated 400 stays the original error", async () => {
    const original = new FakeRequestError(400, '{"error":{"message":"bad tool schema"}}');
    const { error } = await drive(agentWith(scripted([original]), implicit), [
      { role: "user", content: "hi" },
    ]);
    expect(error).toBe(original);
  });

  test("a refusal maps even with NO contextBudget configured at all", async () => {
    const model = scripted([
      new FakeRequestError(
        400,
        '{"error":{"message":"request exceeds the context window (32768)"}}',
      ),
    ]);
    const agent = new Agent({ model, tools: new ToolRegistry(), env: noopEnv });
    const { error } = await drive(agent, [{ role: "user", content: "hi" }]);
    expect(error instanceof ContextFullError ? error.stage : undefined).toBe("refused");
    expect(error instanceof ContextFullError ? error.message : "").toContain(
      "exceeds the context window",
    );
  });

  test("the server reports a LARGER window → the server's window is used, not the default (review round 2)", async () => {
    const extras = { maxOutputTokens: CAP, serverContextWindow: async () => 262_144 };
    const model = scripted([anchoredRound(125_000), anchoredRound(0)], extras);
    const agent = agentWith(model, implicit);
    const messages: ChatMessage[] = [{ role: "user", content: "a" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "b" });
    const { error } = await drive(agent, messages);
    expect(error).toBeUndefined();
    expect(model.requests.length).toBe(2);
    // Clamped against 262k, so the full cap fits: 262144 - ~125k ≫ CAP.
    expect(model.requests[1]?.maxTokens).toBe(CAP);
    const usage = await agent.contextUsage(messages);
    expect(usage.window?.effective).toBe(262_144);
  });

  test("a sub-agent whose chosen model inherits the default window stays soft; its own window is hard", async () => {
    const run = async (contextWindow: number): Promise<number | undefined> => {
      const child = scripted([[{ type: "done", stopReason: "stop" }]]);
      const runner = createSubagentRunner({
        model: scripted([]),
        modelFor: () => ({ provider: child, contextWindow }),
        env: noopEnv,
        tools: new ToolRegistry(),
        contextBudget: { window: 128_000, implicitWindow: 128_000 },
      });
      await runner.run({ type: "general", description: "d", prompt: "go" });
      return child.requests[0]?.maxTokens;
    };
    expect(await run(128_000)).toBeUndefined();
    // Its own 32k window clamps (the prompt and margin come off it).
    expect(await run(32_000)).toBeLessThan(32_000);
  });

  test("a window other than the default (a models entry / frontmatter set it) → hard", async () => {
    const model = scripted([anchoredRound(112_000)]);
    const agent = agentWith(model, {
      contextBudget: { window: WINDOW, implicitWindow: 128_000 },
    });
    const messages: ChatMessage[] = [{ role: "user", content: "a" }];
    await drive(agent, messages);
    messages.push({ role: "user", content: "b" });
    const { error } = await drive(agent, messages);
    expect(error instanceof ContextFullError ? error.stage : undefined).toBe("preflight");
  });
});
