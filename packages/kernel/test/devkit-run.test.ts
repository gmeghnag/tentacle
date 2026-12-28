/**
 * The public `runAgent`'s lifecycle (docs/feat/tentacle-devkit.md «Design —
 * S3a» 4, the S2a review's finding 4 closed): an EAGER run whose `result`
 * settles with or without iteration, `break` = cancel, one iteration only,
 * usage, `approve`, misuse refused, no ES2024 API. The model server is the
 * injected `fetch` serving recorded SSE (the journey's fixture).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { stopOf } from "../src/devkit/stop.ts";
import {
  type AgentEvent,
  DevkitUsageError,
  ImageVerifyUnavailableError,
  type Model,
  createAnthropic,
  createOpenAICompatible,
  defineTool,
  runAgent,
} from "../src/index.ts";
import scenario from "./fixtures/journey.json";

const ANTHROPIC = scenario.apis.anthropic.rounds;

/** Settles `p` or THROWS after `ms` (AGENTS §9). */
async function within<T>(ms: number, p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`still pending after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function server(rounds: readonly string[]): { fetch: typeof fetch; bodies: string[] } {
  const bodies: string[] = [];
  const f = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    const body = rounds[bodies.length - 1] ?? rounds[rounds.length - 1] ?? "";
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { fetch: f, bodies };
}

const anthropic = (f: typeof fetch): Model =>
  createAnthropic({ baseURL: "http://m/v1", model: "m", apiKey: "k", fetch: f, retry: false });

function orderTool(ran: unknown[] = []) {
  return defineTool<{ id: string }>({
    ...scenario.tool,
    run: async (input) => {
      ran.push(input);
      return scenario.toolResult;
    },
  });
}

const ask = [{ role: "user" as const, content: "Where is order 42?" }];

async function collect(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of run) {
    out.push(e);
  }
  return out;
}

describe("runAgent — lifecycle", () => {
  test("1. never iterated: the run still completes and `result` resolves", async () => {
    const srv = server(ANTHROPIC);
    const run = runAgent({ model: anthropic(srv.fetch), messages: ask, tools: [orderTool()] });
    const result = await within(2000, run.result);
    expect(result.stop).toBe("end_turn");
    expect(result.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(srv.bodies).toHaveLength(2);
  });

  test("2. `break` after the first text → cancelled, the fetch saw the abort, no half message", async () => {
    let sawAbort = false;
    const slow = (async (_url: unknown, init?: RequestInit) => {
      const head = (ANTHROPIC[1] ?? "").split("\n\n").slice(0, 3).join("\n\n");
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode(`${head}\n\n`));
          init?.signal?.addEventListener("abort", () => {
            sawAbort = true;
            ctrl.error(new DOMException("aborted", "AbortError"));
          });
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const run = runAgent({ model: anthropic(slow), messages: ask });
    for await (const event of run) {
      if (event.type === "text") {
        break;
      }
    }
    const result = await within(2000, run.result);
    expect(result.stop).toBe("cancelled");
    expect(sawAbort).toBe(true);
    expect(result.messages).toEqual(ask);
  });

  test("3. a second iteration is a DevkitUsageError", async () => {
    const run = runAgent({ model: anthropic(server(ANTHROPIC).fetch), messages: ask });
    await collect(run);
    expect(() => run[Symbol.asyncIterator]()).toThrow(DevkitUsageError);
  });

  test("4. `usage` events per round, `result.usage` their sum", async () => {
    const run = runAgent({
      model: anthropic(server(ANTHROPIC).fetch),
      messages: ask,
      tools: [orderTool()],
    });
    const events = await collect(run);
    const usages = events.flatMap((e) => (e.type === "usage" ? [e.usage] : []));
    expect(usages).toHaveLength(scenario.apis.anthropic.usageEvents);
    const result = await run.result;
    expect(result.usage).toEqual({
      promptTokens: usages.reduce((n, u) => n + u.promptTokens, 0),
      completionTokens: usages.reduce((n, u) => n + u.completionTokens, 0),
    });
    expect(result.usage.completionTokens).toBe(9);
  });

  test("4b. a run with no usage reported sums to zero", async () => {
    const srv = server(scenario.apis["openai-compatible"].rounds);
    const model = createOpenAICompatible({
      baseURL: "http://m/v1",
      model: "m",
      fetch: srv.fetch,
      retry: false,
    });
    const result = await runAgent({ model, messages: ask, tools: [orderTool()] }).result;
    expect(result.usage).toEqual({ promptTokens: 0, completionTokens: 0 });
  });
});

describe("runAgent — approve", () => {
  for (const [label, answer, note] of [
    ["false", false, "The user denied this tool call."],
    ["{ deny }", { deny: "Not on weekends." }, "Not on weekends."],
  ] as const) {
    test(`5. approve → ${label}: the call never runs; the model reads the denial`, async () => {
      const ran: unknown[] = [];
      const srv = server(ANTHROPIC);
      const seen: string[] = [];
      const run = runAgent({
        model: anthropic(srv.fetch),
        messages: ask,
        tools: [orderTool(ran)],
        approve: async (call) => {
          seen.push(call.name);
          return answer;
        },
      });
      const events = await collect(run);
      expect(seen).toEqual(["get_order"]);
      expect(ran).toEqual([]);
      expect(events.find((e) => e.type === "tool_result")).toEqual({
        type: "tool_result",
        callId: "call_1",
        content: note,
        isError: true,
      });
      expect(srv.bodies[1] ?? "").toContain(note);
    });
  }

  test("5. approve → true runs it", async () => {
    const ran: unknown[] = [];
    const run = runAgent({
      model: anthropic(server(ANTHROPIC).fetch),
      messages: ask,
      tools: [orderTool(ran)],
      approve: async () => true,
    });
    expect((await run.result).stop).toBe("end_turn");
    expect(ran).toEqual([{ id: "42" }]);
  });

  test("5. a throwing approve fails the run (fail-closed: the call never runs)", async () => {
    const ran: unknown[] = [];
    const run = runAgent({
      model: anthropic(server(ANTHROPIC).fetch),
      messages: ask,
      tools: [orderTool(ran)],
      approve: async () => {
        throw new Error("policy service down");
      },
    });
    await expect(collect(run)).rejects.toThrow("policy service down");
    await expect(run.result).rejects.toThrow("policy service down");
    expect(ran).toEqual([]);
  });
});

describe("runAgent — misuse and runtimes", () => {
  test("6. a Model no factory made, or a Tool defineTool did not make → DevkitUsageError", () => {
    expect(() => runAgent({ model: { id: "fake" }, messages: ask })).toThrow(DevkitUsageError);
    const model = anthropic(server(ANTHROPIC).fetch);
    const tool = { name: "x", description: "", parameters: {} };
    expect(() => runAgent({ model, messages: ask, tools: [tool] })).toThrow(DevkitUsageError);
  });

  describe("7. no ES2024 API (Node 20)", () => {
    const saved = Promise.withResolvers;
    afterEach(() => {
      Promise.withResolvers = saved;
    });
    test("a run on a globalThis without Promise.withResolvers completes", async () => {
      // @ts-expect-error — simulating Node 20, where it does not exist.
      Promise.withResolvers = undefined;
      const run = runAgent({ model: anthropic(server(ANTHROPIC).fetch), messages: ask });
      await collect(run);
      expect((await run.result).stop).toBe("end_turn");
    });
  });

  test("malformed base64 image → DevkitUsageError, no request", async () => {
    const srv = server(ANTHROPIC);
    const run = runAgent({
      model: anthropic(srv.fetch),
      messages: [
        {
          role: "user",
          content: [{ type: "image", data: "%%not base64%%", mimeType: "image/png" }],
        },
      ],
    });
    await expect(run.result).rejects.toBeInstanceOf(DevkitUsageError);
    expect(srv.bodies).toEqual([]);
  });

  describe("no Web Crypto (a non-secure browser page)", () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis.crypto, "subtle");
    afterEach(() => {
      // `subtle` is usually a prototype getter: drop the own override, or restore an own one.
      if (saved === undefined) {
        Reflect.deleteProperty(globalThis.crypto, "subtle");
      } else {
        Object.defineProperty(globalThis.crypto, "subtle", saved);
      }
      expect(globalThis.crypto.subtle).toBeDefined();
    });
    test("an image → ImageVerifyUnavailableError before any request", async () => {
      Object.defineProperty(globalThis.crypto, "subtle", { value: undefined, configurable: true });
      const srv = server(ANTHROPIC);
      const run = runAgent({
        model: anthropic(srv.fetch),
        messages: [
          {
            role: "user",
            content: [{ type: "image", data: new Uint8Array([1, 2]), mimeType: "image/png" }],
          },
        ],
      });
      await expect(run.result).rejects.toBeInstanceOf(ImageVerifyUnavailableError);
      expect(srv.bodies).toEqual([]);
    });
  });

  test("two concurrent runs sharing a Tool keep their images apart", async () => {
    const tool = orderTool();
    const a = server(ANTHROPIC);
    const b = server(ANTHROPIC);
    const image = (text: string) => ({
      role: "user" as const,
      content: [{ type: "image" as const, data: btoa(text), mimeType: "image/png" }],
    });
    const [ra, rb] = await Promise.all([
      runAgent({ model: anthropic(a.fetch), messages: [image("AAA-image")], tools: [tool] }).result,
      runAgent({ model: anthropic(b.fetch), messages: [image("BBB-image")], tools: [tool] }).result,
    ]);
    expect(a.bodies[0]).toContain(btoa("AAA-image"));
    expect(a.bodies[0]).not.toContain(btoa("BBB-image"));
    expect(b.bodies[0]).toContain(btoa("BBB-image"));
    expect(ra.messages[0]).toEqual(image("AAA-image"));
    expect(rb.messages[0]).toEqual(image("BBB-image"));
  });

  test("max_rounds; a token-budget stop (never offered) maps to max_rounds", async () => {
    const run = runAgent({
      model: anthropic(server([ANTHROPIC[0] ?? "", ANTHROPIC[1] ?? ""]).fetch),
      messages: ask,
      tools: [orderTool()],
      maxRounds: 1,
    });
    expect((await run.result).stop).toBe("max_rounds");
    expect(stopOf("max_token_budget")).toBe("max_rounds");
  });
});

describe("runAgent — an error reaches the reader once (Review — S3 nit 2)", () => {
  test("a reader waiting when the run fails gets the error once, then done", async () => {
    const failing = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return new Response("bad request", { status: 400 });
    }) as unknown as typeof fetch;
    const run = runAgent({ model: anthropic(failing), messages: ask });
    const it = run[Symbol.asyncIterator]();
    // Pending BEFORE the failure lands: the error goes to this waiting reader.
    await expect(within(2000, it.next())).rejects.toThrow("status 400");
    expect(await within(2000, it.next())).toEqual({ done: true, value: undefined });
    await expect(run.result).rejects.toThrow("status 400");
  });
});
