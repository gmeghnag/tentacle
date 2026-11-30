/**
 * docs/feat/desktop-control-d3.md, decision O1: one `turnId` per turn, on the
 * `ToolContext` every call of that turn sees, and `onTurnFinished` fired exactly
 * once when the turn ends — normally, by an error, or by a cancel.
 *
 * Why it is load-bearing: the desktop control lease is live only inside its own
 * turn (`desktop-lease.ts`, `leaseStatus`), so this id is what makes a missed
 * turn-end harmless — the next turn's id differs, and every action asks again.
 */
import { describe, expect, test } from "bun:test";
import type {
  ChatRequest,
  ExecutionEnvironment,
  ModelProvider,
  StreamEvent,
  Tool,
  ToolContext,
} from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { z } from "zod";
import { Agent, type AgentEvent } from "../src/index.ts";

/** A model whose turns are scripted; records every request it receives. */
class ScriptedProvider implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;

  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}

  async *stream(_request: ChatRequest): AsyncIterable<StreamEvent> {
    const events = this.script[this.turn++] ?? [{ type: "done" }];
    for (const event of events) {
      yield event;
    }
  }
}

const noopEnv: ExecutionEnvironment = {
  id: "noop",
  exec() {
    throw new Error("unused");
  },
  readFile() {
    throw new Error("unused");
  },
  writeFile() {
    throw new Error("unused");
  },
};

/** Records the `turnId` of every context a call runs under. */
function turnIdTool(seen: (string | undefined)[]): Tool<{ text: string }> {
  return {
    name: "echo",
    description: "Echo text back, recording the turn it ran in.",
    inputSchema: z.object({ text: z.string() }),
    permission: "none",
    async execute(input, ctx: ToolContext) {
      seen.push(ctx.turnId);
      return { content: input.text };
    },
  };
}

const oneToolCall: readonly StreamEvent[] = [
  { type: "tool_call", toolCall: { id: "c1", name: "echo", arguments: '{"text":"hi"}' } },
  { type: "done" },
];

const done: readonly StreamEvent[] = [{ type: "text", delta: "ok" }, { type: "done" }];

async function collect(gen: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const event of gen) {
    out.push(event);
  }
  return out;
}

describe("ToolContext.turnId (D3 O1)", () => {
  // Mutation: mint the id once per Agent instead of once per runMessages → both
  // turns share it and a missed turn-end would leave the lease alive → red.
  test("two turns of one agent get different ids", async () => {
    const seen: (string | undefined)[] = [];
    const model = new ScriptedProvider([oneToolCall, done, oneToolCall, done]);
    const agent = new Agent({
      model,
      tools: new ToolRegistry().register(turnIdTool(seen)),
      env: noopEnv,
    });

    await collect(agent.run("s1", [{ role: "user", content: "go" }]));
    await collect(agent.run("s1", [{ role: "user", content: "go" }]));

    expect(seen.length).toBe(2);
    expect(typeof seen[0]).toBe("string");
    expect(seen[0]).not.toBe(seen[1]);
  });

  // Mutation: pass no turnId in the tool context → red (`undefined`).
  test("the id the tool saw is the one onTurnFinished reports", async () => {
    const seen: (string | undefined)[] = [];
    const finished: [string, string][] = [];
    const model = new ScriptedProvider([oneToolCall, done]);
    const agent = new Agent({
      model,
      tools: new ToolRegistry().register(turnIdTool(seen)),
      env: noopEnv,
      onTurnFinished: (sessionId, turnId) => finished.push([sessionId, turnId]),
    });

    await collect(agent.run("s1", [{ role: "user", content: "go" }]));

    expect(finished).toEqual([["s1", seen[0] as string]]);
  });
});

describe("AgentConfig.onTurnFinished", () => {
  // Mutation: call it before the turn's last event (or twice) → red.
  test("fires exactly once, after a normal end", async () => {
    const finished: [string, string][] = [];
    const agent = new Agent({
      model: new ScriptedProvider([done]),
      tools: new ToolRegistry(),
      env: noopEnv,
      onTurnFinished: (sessionId, turnId) => finished.push([sessionId, turnId]),
    });

    const events = await collect(agent.run("s1", [{ role: "user", content: "hi" }]));

    expect(events.at(-1)).toEqual({ type: "turn_end", reason: "end_turn" });
    expect(finished.length).toBe(1);
    expect(finished[0]?.[0]).toBe("s1");
  });

  // Mutation: no `finally` (a plain call at the end) → an error skips it → red.
  test("fires once when the model throws", async () => {
    const finished: string[] = [];
    const model: ModelProvider = {
      id: "boom",
      // biome-ignore lint/correctness/useYield: it throws before yielding, as a real cut stream does.
      async *stream(): AsyncIterable<StreamEvent> {
        throw new Error("provider down");
      },
    };
    const agent = new Agent({
      model,
      tools: new ToolRegistry(),
      env: noopEnv,
      onTurnFinished: (_sessionId, turnId) => finished.push(turnId),
    });

    await expect(collect(agent.run("s1", [{ role: "user", content: "hi" }]))).rejects.toThrow(
      "provider down",
    );
    expect(finished.length).toBe(1);
  });

  // Mutation: same → a cancelled turn is the common case (Ctrl+C) → red.
  test("fires once when the turn is cancelled", async () => {
    const finished: string[] = [];
    const ac = new AbortController();
    const agent = new Agent({
      model: new ScriptedProvider([done]),
      tools: new ToolRegistry(),
      env: noopEnv,
      onTurnFinished: (_sessionId, turnId) => finished.push(turnId),
    });
    ac.abort();

    const events = await collect(agent.run("s1", [{ role: "user", content: "hi" }], ac.signal));

    expect(events).toEqual([{ type: "turn_end", reason: "cancelled" }]);
    expect(finished.length).toBe(1);
  });

  // Absent callback: the loop must not care (every existing caller omits it).
  test("is optional", async () => {
    const agent = new Agent({
      model: new ScriptedProvider([done]),
      tools: new ToolRegistry(),
      env: noopEnv,
    });
    const events = await collect(agent.run("s1", [{ role: "user", content: "hi" }]));
    expect(events.at(-1)).toEqual({ type: "turn_end", reason: "end_turn" });
  });
});
