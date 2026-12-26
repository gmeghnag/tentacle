/**
 * Core journey (docs/feat/tentacle-devkit.md «Core user journey»): a server
 * route runs `runAgent` with an image and a tool against an OpenAI-compatible
 * endpoint (and Anthropic) → the model calls the tool, gets its result and
 * answers → the route streams `text`/`tool_*` events and ends with `end_turn`.
 * The model server is faked at its real boundary: the injected `fetch` serving
 * recorded SSE.
 *
 * RED in S1 by design (`runAgent` is a stub that rejects, `src/run.ts`); green
 * in S2a; re-pointed at the public façade in S3. It fails on the assertions,
 * not on an import. In S1 the cases are `test.failing`, so the gate stays green
 * while they are red AND turns red the moment one passes: S2a makes them `test`.
 */
import { describe, expect, test } from "bun:test";
import {
  AnthropicProvider,
  type KernelTool,
  type ModelProvider,
  OpenAIProvider,
  type RunAgentEvent,
  type RunAgentResult,
  runAgent,
} from "../src/index.ts";

// `test.failing` exists in Bun's runtime; this bun-types version does not declare it.
const failing = (test as unknown as { failing: typeof test }).failing;

const IMAGE = new TextEncoder().encode("PNG-bytes-of-a-receipt");
const IMAGE_B64 = btoa(String.fromCharCode(...IMAGE));
const TOOL_RESULT = "order 42: shipped on 2026-12-20";

const sse = (events: readonly unknown[]): string =>
  events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");

const OPENAI_ROUNDS = [
  `${sse([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: { name: "get_order", arguments: '{"id":"42"}' },
              },
            ],
          },
        },
      ],
    },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  ])}data: [DONE]\n\n`,
  `${sse([
    { choices: [{ delta: { content: "Your order " } }] },
    { choices: [{ delta: { content: "has shipped." }, finish_reason: "stop" }] },
  ])}data: [DONE]\n\n`,
];

const ANTHROPIC_ROUNDS = [
  sse([
    { type: "message_start", message: { usage: { input_tokens: 10 } } },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "call_1", name: "get_order" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: '{"id":"42"}' },
    },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]),
  sse([
    { type: "message_start", message: { usage: { input_tokens: 20 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Your order " } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "has shipped." } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } },
    { type: "message_stop" },
  ]),
];

/** A model server that serves `rounds` in order and records every request body. */
function server(rounds: readonly string[]): { fetch: typeof fetch; bodies: string[] } {
  const bodies: string[] = [];
  const f = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    const body = rounds[bodies.length - 1] ?? rounds[rounds.length - 1] ?? "";
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { fetch: f, bodies };
}

function orderTool(calls: unknown[]): KernelTool<{ id: string }> {
  return {
    name: "get_order",
    description: "Look up an order by id",
    parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    execute: async (input) => {
      calls.push(input);
      return TOOL_RESULT;
    },
  };
}

interface Outcome {
  readonly events: RunAgentEvent[];
  readonly result: RunAgentResult | undefined;
  readonly error: unknown;
}

async function drive(
  model: ModelProvider,
  tools: KernelTool[],
  signal?: AbortSignal,
): Promise<Outcome> {
  const run = runAgent({
    model,
    tools,
    system: "You are the shop's support assistant.",
    maxRounds: 8,
    ...(signal === undefined ? {} : { signal }),
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Where is the order on this receipt?" },
          { type: "image", data: IMAGE, mimeType: "image/png" },
        ],
      },
    ],
  });
  const events: RunAgentEvent[] = [];
  let error: unknown;
  let result: RunAgentResult | undefined;
  try {
    for await (const event of run) {
      events.push(event);
    }
    result = await run.result;
  } catch (e) {
    error = e;
  }
  return { events, result, error };
}

const APIS: [string, readonly string[], (f: typeof fetch) => ModelProvider][] = [
  [
    "openai-compatible",
    OPENAI_ROUNDS,
    (f) => new OpenAIProvider({ baseURL: "http://m/v1", model: "m", images: true, fetch: f }),
  ],
  [
    "anthropic",
    ANTHROPIC_ROUNDS,
    (f) => new AnthropicProvider({ baseURL: "http://m/v1", model: "m", apiKey: "k", fetch: f }),
  ],
];

for (const [api, rounds, make] of APIS) {
  describe(`journey — ${api}`, () => {
    failing(
      "image in, tool called with parsed args, result sent back, answer streamed, end_turn",
      async () => {
        const srv = server(rounds);
        const calls: unknown[] = [];
        const out = await drive(make(srv.fetch), [orderTool(calls)]);
        // (a) the image bytes, base64, in the first request
        expect(srv.bodies[0] ?? "").toContain(IMAGE_B64);
        // (b) the tool got the parsed args; its result is in the second request
        expect(calls).toEqual([{ id: "42" }]);
        expect(srv.bodies[1] ?? "").toContain(TOOL_RESULT);
        // (c) the event sequence
        expect(out.events.map((e) => e.type)).toEqual([
          "tool_start",
          "tool_result",
          "text",
          "text",
          "turn_end",
        ]);
        expect(
          out.events.filter((e) => e.type === "text").map((e) => ("delta" in e ? e.delta : "")),
        ).toEqual(["Your order ", "has shipped."]);
        // (d) the stop
        expect(out.error).toBeUndefined();
        expect(out.result?.stop).toBe("end_turn");
      },
    );

    failing("cancel mid-stream → cancelled, no half-written assistant message", async () => {
      const controller = new AbortController();
      const bodies: string[] = [];
      const slow = (async (_url: unknown, init?: RequestInit) => {
        bodies.push(String(init?.body ?? ""));
        const first = api === "anthropic" ? (ANTHROPIC_ROUNDS[1] ?? "") : (OPENAI_ROUNDS[1] ?? "");
        const head = first
          .split("\n\n")
          .slice(0, api === "anthropic" ? 3 : 1)
          .join("\n\n");
        const stream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(new TextEncoder().encode(`${head}\n\n`));
            init?.signal?.addEventListener("abort", () =>
              ctrl.error(new DOMException("aborted", "AbortError")),
            );
            setTimeout(() => controller.abort(), 5);
          },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }) as unknown as typeof fetch;
      const out = await drive(make(slow), [orderTool([])], controller.signal);
      expect(out.result?.stop).toBe("cancelled");
      expect(out.events.at(-1)).toEqual({ type: "turn_end", stop: "cancelled" });
      expect(out.result?.messages.filter((m) => m.role === "assistant")).toEqual([]);
    });
  });
}
