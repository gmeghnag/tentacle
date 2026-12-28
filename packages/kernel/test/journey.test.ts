/**
 * Core journey (docs/feat/tentacle-devkit.md «Core user journey»): a server
 * route runs `runAgent` with an image and a tool against an OpenAI-compatible
 * endpoint (and Anthropic) → the model calls the tool, gets its result and
 * answers → the route streams `text`/`tool_*` events and ends with `end_turn`.
 * The model server is faked at its real boundary: the injected `fetch` serving
 * recorded SSE.
 *
 * S1: red by design (a stub `runAgent`); S2a: green over the internal
 * `runAgent`; S3a: re-pointed at the PUBLIC façade (`../src/index.ts`), the
 * scenario in `fixtures/journey.json` — the same file the compiled-package CI
 * (`consumer/journey.mjs`) runs, so the two cannot drift.
 */
import { describe, expect, test } from "bun:test";
import {
  type AgentEvent,
  type AgentResult,
  type Model,
  type Tool,
  createAnthropic,
  createOpenAICompatible,
  defineTool,
  runAgent,
} from "../src/index.ts";
import scenario from "./fixtures/journey.json";

const IMAGE = new TextEncoder().encode(scenario.imageText);
const IMAGE_B64 = btoa(scenario.imageText);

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

function orderTool(calls: unknown[]): Tool {
  return defineTool<{ id: string }>({
    ...scenario.tool,
    run: async (input) => {
      calls.push(input);
      return scenario.toolResult;
    },
  });
}

interface Outcome {
  readonly events: AgentEvent[];
  readonly result: AgentResult | undefined;
  readonly error: unknown;
}

async function drive(model: Model, tools: Tool[], signal?: AbortSignal): Promise<Outcome> {
  const run = runAgent({
    model,
    tools,
    system: scenario.system,
    maxRounds: 8,
    ...(signal === undefined ? {} : { signal }),
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: scenario.prompt },
          { type: "image", data: IMAGE, mimeType: scenario.imageMimeType },
        ],
      },
    ],
  });
  const events: AgentEvent[] = [];
  let error: unknown;
  let result: AgentResult | undefined;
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

const APIS: [keyof typeof scenario.apis, (f: typeof fetch) => Model][] = [
  [
    "openai-compatible",
    (f) => createOpenAICompatible({ baseURL: "http://m/v1", model: "m", fetch: f, retry: false }),
  ],
  [
    "anthropic",
    (f) =>
      createAnthropic({ baseURL: "http://m/v1", model: "m", apiKey: "k", fetch: f, retry: false }),
  ],
];

for (const [api, make] of APIS) {
  const { rounds, cancelHeadChunks } = scenario.apis[api];
  describe(`journey — ${api}`, () => {
    test("image in, tool called with parsed args, result sent back, answer streamed, end_turn", async () => {
      const srv = server(rounds);
      const calls: unknown[] = [];
      const out = await drive(make(srv.fetch), [orderTool(calls)]);
      // (a) the image bytes, base64, in the first request
      expect(srv.bodies[0] ?? "").toContain(IMAGE_B64);
      // (b) the tool got the parsed args; its result is in the second request
      expect(calls).toEqual([scenario.expect.toolInput]);
      expect(srv.bodies[1] ?? "").toContain(scenario.toolResult);
      // (c) the event sequence (usage events are the run's own, filtered here)
      const events = out.events.filter((e) => e.type !== "usage");
      expect(events.map((e): string => e.type)).toEqual(scenario.expect.events);
      expect(
        events.filter((e) => e.type === "text").map((e) => ("delta" in e ? e.delta : "")),
      ).toEqual(scenario.expect.texts);
      // (d) the stop
      expect(out.error).toBeUndefined();
      expect(out.result?.stop).toBe(scenario.expect.stop as "end_turn");
    });

    test("cancel mid-stream → cancelled, no half-written assistant message", async () => {
      const controller = new AbortController();
      const slow = (async (_url: unknown, init?: RequestInit) => {
        const head = (rounds[1] ?? "").split("\n\n").slice(0, cancelHeadChunks).join("\n\n");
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

    test("compaction (S3c): round 1 refused as too large → one summary → the round re-sent compacted", async () => {
      const cx = scenario.apis[api].compaction;
      const bodies: string[] = [];
      let roundsSent = 0;
      const f = (async (url: unknown, init?: RequestInit) => {
        const body = String(init?.body ?? "");
        if (
          (init?.method ?? "GET") === "GET" ||
          !/\/(chat\/completions|messages)$/.test(String(url))
        ) {
          return new Response("not found", { status: 404 });
        }
        bodies.push(body);
        const sse = (text: string) =>
          new Response(text, { headers: { "content-type": "text/event-stream" } });
        if (body.includes(scenario.compaction.summaryMarker)) {
          return sse(cx.summary);
        }
        roundsSent++;
        return roundsSent === 1
          ? new Response(cx.refusal.body, { status: cx.refusal.status })
          : sse(cx.answer);
      }) as unknown as typeof fetch;
      const model =
        api === "anthropic"
          ? createAnthropic({
              baseURL: "http://m/v1",
              model: "m",
              apiKey: "k",
              fetch: f,
              retry: false,
              contextWindow: scenario.compaction.contextWindow,
            })
          : createOpenAICompatible({
              baseURL: "http://m/v1",
              model: "m",
              fetch: f,
              retry: false,
              contextWindow: scenario.compaction.contextWindow,
            });
      const run = runAgent({
        model,
        compact: "auto",
        messages: [{ role: "user", content: scenario.prompt }],
      });
      const events: AgentEvent[] = [];
      for await (const event of run) {
        events.push(event);
      }
      const result = await run.result;
      expect(events.filter((e) => e.type !== "usage").map((e): string => e.type)).toEqual(
        scenario.compaction.expect.events,
      );
      expect(result.stop).toBe("end_turn");
      expect(result.usage).toEqual(scenario.compaction.expect.usage);
      expect(String(result.messages[0]?.content)).toStartWith(scenario.compaction.summaryHead);
      expect(bodies.at(-1) ?? "").toContain(scenario.compaction.summaryHead);
      expect(roundsSent).toBe(2);
    });
  });
}
