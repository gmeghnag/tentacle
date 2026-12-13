/**
 * S5a (docs/feat/model-session-params.md D1/D2): a model entry's
 * `temperature`/`topP`/`reasoningEffort` are provider DEFAULTS — the request's
 * own value wins, and neither set means the field is absent. A server that
 * refuses one of the newer fields costs ONE retry, never a failed turn.
 *
 * Mutations that must turn these red: drop the `?? defaults.X` → the default
 * test sees no field; send always → the absent test sees one; skip the retry →
 * the 400 test rejects.
 */
import { describe, expect, test } from "bun:test";
import type { ChatRequest } from "@tentacle/core";
import { AnthropicProvider } from "../src/anthropic-provider.ts";
import { OpenAIProvider } from "../src/openai-provider.ts";
import { createModelProvider } from "../src/select-provider.ts";

type Body = Record<string, unknown>;

const OPENAI_SSE = `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\ndata: [DONE]\n\n`;
const ANTHROPIC_SSE = [
  "event: message_start",
  `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 1 } } })}`,
  "",
  "event: message_stop",
  `data: ${JSON.stringify({ type: "message_stop" })}`,
  "",
  "",
].join("\n");

/**
 * Records every body; `status(body)` decides the answer (default 200) and
 * `detail(body)` the 400 body, so a test can say WHICH field the error names.
 */
function endpoint(
  sse: string,
  status: (body: Body) => number = () => 200,
  detail: (body: Body) => string = () => "bad request",
) {
  const bodies: Body[] = [];
  const fetchImpl = (async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as Body;
    bodies.push(body);
    const code = status(body);
    if (code !== 200) {
      return new Response(detail(body), { status: code });
    }
    return new Response(sse, { headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { bodies, fetchImpl };
}

const plain: ChatRequest = { messages: [{ role: "user", content: "ciao" }] };

async function drain(provider: { stream(r: ChatRequest): AsyncIterable<unknown> }): Promise<void> {
  for await (const _ of provider.stream(plain)) {
    // drain
  }
}

describe("S5a the OpenAI-compatible wire carries the configured defaults", () => {
  test("temperature, top_p and reasoning_effort come from the model entry", async () => {
    const fake = endpoint(OPENAI_SSE);
    const provider = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      temperature: 0.3,
      topP: 0.9,
      reasoningEffort: "low",
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies[0]?.temperature).toBe(0.3);
    expect(fake.bodies[0]?.top_p).toBe(0.9);
    expect(fake.bodies[0]?.reasoning_effort).toBe("low");
  });

  test("the request's own value wins over the default", async () => {
    const fake = endpoint(OPENAI_SSE);
    const provider = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      temperature: 0.3,
      topP: 0.9,
      reasoningEffort: "low",
      fetch: fake.fetchImpl,
    });
    for await (const _ of provider.stream({
      ...plain,
      temperature: 0.1,
      topP: 0.5,
      reasoningEffort: "high",
    })) {
      // drain
    }
    expect(fake.bodies[0]?.temperature).toBe(0.1);
    expect(fake.bodies[0]?.top_p).toBe(0.5);
    expect(fake.bodies[0]?.reasoning_effort).toBe("high");
  });

  test("unset on both sides sends nothing (the server's default)", async () => {
    const fake = endpoint(OPENAI_SSE);
    const provider = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect("temperature" in (fake.bodies[0] ?? {})).toBe(false);
    expect("top_p" in (fake.bodies[0] ?? {})).toBe(false);
    expect("reasoning_effort" in (fake.bodies[0] ?? {})).toBe(false);
  });

  test("`off` is the existing do-not-reason pair, and a voice turn still wins", async () => {
    const fake = endpoint(OPENAI_SSE);
    const provider = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      reasoningEffort: "off",
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies[0]?.reasoning_effort).toBe("none");
    expect(fake.bodies[0]?.chat_template_kwargs).toEqual({ enable_thinking: false });

    // `reasoning:"off"` (a voice turn) beats an explicit level, as before.
    for await (const _ of provider.stream({
      ...plain,
      reasoning: "off",
      reasoningEffort: "high",
    })) {
      // drain
    }
    expect(fake.bodies[1]?.reasoning_effort).toBe("none");
  });

  test("a 400 on top_p costs ONE retry without it, and it is remembered", async () => {
    const fake = endpoint(
      OPENAI_SSE,
      (body) => (body.top_p !== undefined ? 400 : 200),
      () => '{"error":{"message":"top_p is not supported"}}',
    );
    const provider = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      topP: 0.9,
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies).toHaveLength(2);
    expect(fake.bodies[0]?.top_p).toBe(0.9);
    expect(fake.bodies[1]?.top_p).toBeUndefined();
    // Remembered: the next turn never tries top_p again.
    await drain(provider);
    expect(fake.bodies).toHaveLength(3);
    expect(fake.bodies[2]?.top_p).toBeUndefined();
  });

  test("a 400 naming top_p drops ONLY top_p, and only that is remembered", async () => {
    const fake = endpoint(
      OPENAI_SSE,
      (body) => (body.top_p !== undefined ? 400 : 200),
      () => '{"error":{"message":"top_p is not supported"}}',
    );
    const provider = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      topP: 0.9,
      reasoningEffort: "medium",
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies).toHaveLength(2);
    expect(fake.bodies[1]?.top_p).toBeUndefined();
    // Not named: the configured effort must survive.
    expect(fake.bodies[1]?.reasoning_effort).toBe("medium");
    await drain(provider);
    expect(fake.bodies).toHaveLength(3);
    expect(fake.bodies[2]?.top_p).toBeUndefined();
    expect(fake.bodies[2]?.reasoning_effort).toBe("medium");
  });

  test("an UNNAMED 400 retries without both but latches neither", async () => {
    const fake = endpoint(OPENAI_SSE, (body) =>
      body.top_p !== undefined || body.reasoning_effort !== undefined ? 400 : 200,
    );
    const provider = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      topP: 0.9,
      reasoningEffort: "medium",
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies).toHaveLength(2);
    expect(fake.bodies[1]?.top_p).toBeUndefined();
    expect(fake.bodies[1]?.reasoning_effort).toBeUndefined();
    // No permanent drop: the next turn tries the configured values again.
    await drain(provider);
    expect(fake.bodies).toHaveLength(4);
    expect(fake.bodies[2]?.top_p).toBe(0.9);
    expect(fake.bodies[2]?.reasoning_effort).toBe("medium");
  });

  test("a 400 on reasoning_effort retries once without it, keeping temperature", async () => {
    const fake = endpoint(OPENAI_SSE, (body) => (body.reasoning_effort !== undefined ? 400 : 200));
    const provider = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      temperature: 0.4,
      reasoningEffort: "medium",
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies).toHaveLength(2);
    expect(fake.bodies[1]?.reasoning_effort).toBeUndefined();
    expect(fake.bodies[1]?.temperature).toBe(0.4);
  });
});

describe("S5a the Anthropic wire carries the configured defaults", () => {
  test("temperature, top_p and output_config.effort come from the model entry", async () => {
    const fake = endpoint(ANTHROPIC_SSE);
    const provider = new AnthropicProvider({
      baseURL: "http://x/v1",
      model: "m",
      apiKey: "k",
      temperature: 0.2,
      topP: 0.8,
      reasoningEffort: "high",
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies[0]?.temperature).toBe(0.2);
    expect(fake.bodies[0]?.top_p).toBe(0.8);
    expect(fake.bodies[0]?.output_config).toEqual({ effort: "high" });
  });

  test("the request's own value wins, and unset sends nothing", async () => {
    const fake = endpoint(ANTHROPIC_SSE);
    const provider = new AnthropicProvider({
      baseURL: "http://x/v1",
      model: "m",
      apiKey: "k",
      temperature: 0.2,
      topP: 0.8,
      fetch: fake.fetchImpl,
    });
    for await (const _ of provider.stream({ ...plain, temperature: 0.1, topP: 0.5 })) {
      // drain
    }
    expect(fake.bodies[0]?.temperature).toBe(0.1);
    expect(fake.bodies[0]?.top_p).toBe(0.5);
    expect("output_config" in (fake.bodies[0] ?? {})).toBe(false);

    const bare = new AnthropicProvider({
      baseURL: "http://x/v1",
      model: "m",
      apiKey: "k",
      fetch: fake.fetchImpl,
    });
    await drain(bare);
    expect("temperature" in (fake.bodies[1] ?? {})).toBe(false);
    expect("top_p" in (fake.bodies[1] ?? {})).toBe(false);
  });

  test("`off` asks for nothing, exactly as before: no output_config", async () => {
    const fake = endpoint(ANTHROPIC_SSE);
    const provider = new AnthropicProvider({
      baseURL: "http://x/v1",
      model: "m",
      apiKey: "k",
      reasoningEffort: "off",
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect("output_config" in (fake.bodies[0] ?? {})).toBe(false);
  });

  test("a 400 naming output_config drops ONLY it, and only that is remembered", async () => {
    const fake = endpoint(
      ANTHROPIC_SSE,
      (body) => (body.output_config !== undefined ? 400 : 200),
      () => '{"type":"error","error":{"message":"output_config: extra inputs are not permitted"}}',
    );
    const provider = new AnthropicProvider({
      baseURL: "http://x/v1",
      model: "m",
      apiKey: "k",
      temperature: 0.2,
      topP: 0.8,
      reasoningEffort: "low",
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies).toHaveLength(2);
    expect("output_config" in (fake.bodies[1] ?? {})).toBe(false);
    expect(fake.bodies[1]?.top_p).toBe(0.8);
    expect(fake.bodies[1]?.temperature).toBe(0.2);
    // Remembered: the next turn skips only the named field.
    await drain(provider);
    expect(fake.bodies).toHaveLength(3);
    expect("output_config" in (fake.bodies[2] ?? {})).toBe(false);
    expect(fake.bodies[2]?.top_p).toBe(0.8);
  });

  test("an UNNAMED 400 retries without both but latches neither", async () => {
    const fake = endpoint(ANTHROPIC_SSE, (body) =>
      body.top_p !== undefined || body.output_config !== undefined ? 400 : 200,
    );
    const provider = new AnthropicProvider({
      baseURL: "http://x/v1",
      model: "m",
      apiKey: "k",
      topP: 0.8,
      reasoningEffort: "low",
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies).toHaveLength(2);
    expect(fake.bodies[1]?.top_p).toBeUndefined();
    expect("output_config" in (fake.bodies[1] ?? {})).toBe(false);
    // No permanent drop: the next turn tries the configured values again.
    await drain(provider);
    expect(fake.bodies).toHaveLength(4);
    expect(fake.bodies[2]?.top_p).toBe(0.8);
    expect(fake.bodies[2]?.output_config).toEqual({ effort: "low" });
  });
});

/**
 * docs/feat/model-sampling-params.md: the five extra keys travel like `top_p`.
 * The three non-standard ones (`top_k`, `min_p`, `repetition_penalty`) share
 * ONE retry flag on OpenAI; an Anthropic model takes only `top_k`.
 *
 * Mutations that must turn these red: remove `!dropSampling.extra` → the
 * remembered-retry test sees the group again; drop `?? defaults.topK` → the
 * default test sees no field.
 */
describe("the five extra sampling keys on the wire", () => {
  test("OpenAI: each lands with its wire name, unset sends none", async () => {
    const all = endpoint(OPENAI_SSE);
    const provider = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      topK: 20,
      minP: 0.05,
      presencePenalty: 1.5,
      frequencyPenalty: 0.5,
      repetitionPenalty: 1.1,
      fetch: all.fetchImpl,
    });
    await drain(provider);
    expect(all.bodies[0]).toMatchObject({
      top_k: 20,
      min_p: 0.05,
      presence_penalty: 1.5,
      frequency_penalty: 0.5,
      repetition_penalty: 1.1,
    });

    const none = endpoint(OPENAI_SSE);
    const bare = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      fetch: none.fetchImpl,
    });
    await drain(bare);
    for (const key of [
      "top_k",
      "min_p",
      "presence_penalty",
      "frequency_penalty",
      "repetition_penalty",
    ]) {
      expect(key in (none.bodies[0] ?? {})).toBe(false);
    }
  });

  test("OpenAI: the request's value wins over the default", async () => {
    const fake = endpoint(OPENAI_SSE);
    const provider = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      topK: 20,
      presencePenalty: 1.5,
      fetch: fake.fetchImpl,
    });
    for await (const _ of provider.stream({
      ...plain,
      topK: 50,
      presencePenalty: 0.25,
    })) {
      // drain
    }
    expect(fake.bodies[0]?.top_k).toBe(50);
    expect(fake.bodies[0]?.presence_penalty).toBe(0.25);
  });

  test("OpenAI: a 400 naming top_k costs ONE retry without the group, latching it", async () => {
    const fake = endpoint(
      OPENAI_SSE,
      (body) => (body.top_k !== undefined ? 400 : 200),
      () => '{"error":{"message":"unknown field top_k"}}',
    );
    const provider = new OpenAIProvider({
      baseURL: "http://x/v1",
      model: "m",
      topK: 20,
      minP: 0.05,
      presencePenalty: 1.5,
      frequencyPenalty: 0.5,
      repetitionPenalty: 1.1,
      topP: 0.9,
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies).toHaveLength(2);
    const retried = fake.bodies[1] ?? {};
    for (const key of ["top_k", "min_p", "repetition_penalty"]) {
      expect(key in retried).toBe(false);
    }
    // The standard pair and `top_p` are kept.
    expect(retried.presence_penalty).toBe(1.5);
    expect(retried.frequency_penalty).toBe(0.5);
    expect(retried.top_p).toBe(0.9);
    // Remembered: the next turn omits the group with no second 400.
    await drain(provider);
    expect(fake.bodies).toHaveLength(3);
    expect("top_k" in (fake.bodies[2] ?? {})).toBe(false);
    expect(fake.bodies[2]?.presence_penalty).toBe(1.5);
  });

  test("Anthropic: top_k is carried, the four others are NEVER in the body", async () => {
    const fake = endpoint(ANTHROPIC_SSE);
    const provider = createModelProvider({
      provider: "anthropic",
      baseURL: "http://x/v1",
      model: "m",
      apiKey: "k",
      topK: 20,
      minP: 0.05,
      presencePenalty: 1.5,
      frequencyPenalty: 0.5,
      repetitionPenalty: 1.1,
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies[0]?.top_k).toBe(20);
    for (const key of ["min_p", "presence_penalty", "frequency_penalty", "repetition_penalty"]) {
      expect(key in (fake.bodies[0] ?? {})).toBe(false);
    }
  });

  test("Anthropic: a 400 naming top_k drops only it, latched", async () => {
    const fake = endpoint(
      ANTHROPIC_SSE,
      (body) => (body.top_k !== undefined ? 400 : 200),
      () => "top_k: unsupported",
    );
    const provider = new AnthropicProvider({
      baseURL: "http://x/v1",
      model: "m",
      apiKey: "k",
      topK: 20,
      topP: 0.8,
      fetch: fake.fetchImpl,
    });
    await drain(provider);
    expect(fake.bodies).toHaveLength(2);
    expect("top_k" in (fake.bodies[1] ?? {})).toBe(false);
    expect(fake.bodies[1]?.top_p).toBe(0.8);
    await drain(provider);
    expect(fake.bodies).toHaveLength(3);
    expect("top_k" in (fake.bodies[2] ?? {})).toBe(false);
  });

  test("Anthropic countTokens: the body has no top_k", async () => {
    let body: Body = {};
    const fake = (async (_url: unknown, init?: { body?: unknown }) => {
      body = JSON.parse(String(init?.body)) as Body;
      return new Response(JSON.stringify({ input_tokens: 3 }), {
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const provider = new AnthropicProvider({
      baseURL: "http://x/v1",
      model: "m",
      apiKey: "k",
      topK: 20,
      fetch: fake,
    });
    await provider.countTokens({ ...plain, topK: 20 });
    expect("top_k" in body).toBe(false);
  });
});
