/**
 * docs/feat/desktop-latency-trace.md: model and tool spans on an injected clock.
 */
import { describe, expect, test } from "bun:test";
import type {
  ChatMessage,
  ExecutionEnvironment,
  ModelProvider,
  StreamEvent,
  Tool,
  TraceSpan,
} from "@tentacle/core";
import { ToolRegistry } from "@tentacle/tools";
import { z } from "zod";
import { Agent } from "../src/index.ts";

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

/** A clock that advances 10 ms per read, so every span has a known width. */
function ticking() {
  let t = 0;
  return () => {
    t += 10;
    return t;
  };
}

class Provider implements ModelProvider {
  readonly id = "scripted";
  private turn = 0;
  constructor(private readonly script: readonly (readonly StreamEvent[])[]) {}
  async *stream(): AsyncIterable<StreamEvent> {
    const events = this.script[this.turn++] ?? [{ type: "done" }];
    for (const event of events) yield event;
  }
}

const probe: Tool<{ path: string }> = {
  name: "probe",
  description: "probe",
  inputSchema: z.object({ path: z.string() }),
  permission: "none",
  async execute() {
    return { content: "ok" };
  },
};

async function run(trace: ((s: TraceSpan) => void) | undefined, now: () => number) {
  const agent = new Agent({
    model: new Provider([
      [
        { type: "text", delta: "hi" },
        { type: "tool_call", toolCall: { id: "c1", name: "probe", arguments: '{"path":"a"}' } },
        { type: "done" },
      ],
      [{ type: "text", delta: "bye" }, { type: "done" }],
    ]),
    tools: new ToolRegistry().register(probe),
    env: noopEnv,
    now,
    ...(trace ? { trace } : {}),
  });
  const messages: ChatMessage[] = [{ role: "user", content: "go" }];
  const types: string[] = [];
  for await (const event of agent.runMessages(messages, "s1")) types.push(event.type);
  return { messages, types };
}

describe("agent latency trace", () => {
  test("model:ttft precedes model:decode per round, and tool:<name> wraps the tool", async () => {
    const spans: TraceSpan[] = [];
    await run((s) => spans.push(s), ticking());
    const phases = spans.map((s) => s.phase);
    expect(phases[0]).toBe("model:ttft");
    expect(phases[1]).toBe("model:decode");
    expect(phases).toContain("tool:probe");
    expect(phases.filter((p) => p === "model:ttft").length).toBe(2);
    for (const span of spans) {
      expect(span.ok).toBe(true);
      expect(span.ms).toBeGreaterThan(0);
    }
    const tool = spans.find((s) => s.phase === "tool:probe");
    // a clock that moves 10 ms per read: the tool span covers the inner `timed` reads
    expect(tool?.ms).toBe(30);
  });

  test("a throwing sink never fails the turn", async () => {
    const { types } = await run(() => {
      throw new Error("disk full");
    }, ticking());
    expect(types).toContain("turn_end");
  });

  test("with no trace the events are identical and the clock is read less", async () => {
    let readsOff = 0;
    const off = await run(undefined, () => {
      readsOff++;
      return readsOff;
    });
    let readsOn = 0;
    const on = await run(
      () => {},
      () => {
        readsOn++;
        return readsOn;
      },
    );
    expect(off.types).toEqual(on.types);
    expect(readsOn).toBeGreaterThan(readsOff);
  });
});
