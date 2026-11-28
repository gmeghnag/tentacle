import { describe, expect, test } from "bun:test";
import type { ModelProvider, StreamEvent } from "@tentacle/core";
import {
  ANTHROPIC_DEFAULT_MAX_TOKENS,
  AnthropicProvider,
  OpenAIProvider,
  RetryingModelProvider,
} from "../src/index.ts";

// docs/feat/context-exhaustion-s2.md D2/D3/D8.

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;

function fakeFetch(route: Route): {
  fetch: typeof fetch;
  calls: string[];
  auth: (string | null)[];
} {
  const calls: string[] = [];
  const auth: (string | null)[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    auth.push(new Headers(init?.headers).get("authorization"));
    return route(url, init);
  }) as typeof fetch;
  return { fetch: f, calls, auth };
}

function openai(route: Route, model = "m", apiKey?: string) {
  const fake = fakeFetch(route);
  const provider = new OpenAIProvider({
    baseURL: "http://h:8080/v1",
    model,
    fetch: fake.fetch,
    ...(apiKey ? { apiKey } : {}),
  });
  return { provider, ...fake };
}

describe("OpenAIProvider.serverContextWindow", () => {
  test("llama.cpp /props nested default_generation_settings.n_ctx, at the server root, with the bearer", async () => {
    const { provider, calls, auth } = openai(
      (url) =>
        url === "http://h:8080/props"
          ? Response.json({ default_generation_settings: { n_ctx: 32768 }, n_ctx: 130048 })
          : new Response("no", { status: 404 }),
      "m",
      "k",
    );
    expect(await provider.serverContextWindow()).toBe(32768);
    expect(calls).toEqual(["http://h:8080/props"]);
    expect(auth[0]).toBe("Bearer k");
  });

  test("top-level n_ctx when the nested one is missing", async () => {
    const { provider } = openai(() => Response.json({ n_ctx: 130048 }));
    expect(await provider.serverContextWindow()).toBe(130048);
  });

  test("vLLM /models max_model_len for the MATCHING id", async () => {
    const { provider, calls } = openai((url) =>
      url.endsWith("/v1/models")
        ? Response.json({
            data: [
              { id: "other", max_model_len: 1000 },
              { id: "m", max_model_len: 65536 },
            ],
          })
        : new Response("", { status: 404 }),
    );
    expect(await provider.serverContextWindow()).toBe(65536);
    expect(calls).toEqual(["http://h:8080/props", "http://h:8080/v1/models"]);
  });

  test("both missing / garbage → undefined", async () => {
    const { provider } = openai((url) =>
      url.endsWith("/props")
        ? new Response("not json", { status: 200 })
        : Response.json({ data: [{ id: "other", max_model_len: 9 }] }),
    );
    expect(await provider.serverContextWindow()).toBeUndefined();
    const zero = openai(() => Response.json({ n_ctx: 0, data: [] }));
    expect(await zero.provider.serverContextWindow()).toBeUndefined();
  });

  test("a transport failure → undefined, never a rejection", async () => {
    const { provider } = openai(() => {
      throw new Error("ECONNREFUSED");
    });
    expect(await provider.serverContextWindow()).toBeUndefined();
  });

  test("a hung server → undefined within the probe bound", async () => {
    const { provider } = openai(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const started = Date.now();
    expect(await provider.serverContextWindow()).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(5000);
  }, 10_000);

  test("two calls → ONE probe (memoised, failures too)", async () => {
    const { provider, calls } = openai(() => new Response("", { status: 404 }));
    await provider.serverContextWindow();
    await provider.serverContextWindow();
    expect(calls.length).toBe(2); // /props + /models, once
    const ok = openai(() => Response.json({ n_ctx: 8192 }));
    await ok.provider.serverContextWindow();
    expect(await ok.provider.serverContextWindow()).toBe(8192);
    expect(ok.calls.length).toBe(1);
  });
});

describe("maxOutputTokens", () => {
  test("OpenAI-compatible: the configured cap, undefined when none", () => {
    expect(
      new OpenAIProvider({ baseURL: "http://h/v1", model: "m" }).maxOutputTokens,
    ).toBeUndefined();
    expect(
      new OpenAIProvider({ baseURL: "http://h/v1", model: "m", maxTokens: 32768 }).maxOutputTokens,
    ).toBe(32768);
  });

  test("Anthropic: the configured cap, else the default it always sends", () => {
    expect(new AnthropicProvider({ baseURL: "http://h/v1", model: "m" }).maxOutputTokens).toBe(
      ANTHROPIC_DEFAULT_MAX_TOKENS,
    );
    expect(
      new AnthropicProvider({ baseURL: "http://h/v1", model: "m", maxTokens: 1000 })
        .maxOutputTokens,
    ).toBe(1000);
  });
});

describe("Anthropic model_context_window_exceeded", () => {
  test("maps to stopReason length, not a completed reply", async () => {
    const events = [
      {
        type: "message_start",
        message: {
          id: "x",
          role: "assistant",
          content: [],
          usage: { input_tokens: 5, output_tokens: 1 },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial" } },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "model_context_window_exceeded" },
        usage: { output_tokens: 3 },
      },
      { type: "message_stop" },
    ];
    const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
    const provider = new AnthropicProvider({
      baseURL: "http://h/v1",
      model: "m",
      apiKey: "k",
      fetch: (async () =>
        new Response(sse, {
          headers: { "content-type": "text/event-stream" },
        })) as unknown as typeof fetch,
    });
    const out: StreamEvent[] = [];
    for await (const e of provider.stream({ messages: [{ role: "user", content: "hi" }] })) {
      out.push(e);
    }
    const done = out.find((e) => e.type === "done");
    expect(done?.type === "done" ? done.stopReason : undefined).toBe("length");
  });
});

describe("RetryingModelProvider forwards", () => {
  test("maxOutputTokens and serverContextWindow from the inner provider", async () => {
    const inner: ModelProvider = {
      id: "i",
      maxOutputTokens: 4242,
      serverContextWindow: async () => 9999,
      async *stream() {},
    };
    const wrapped = new RetryingModelProvider(inner);
    expect(wrapped.maxOutputTokens).toBe(4242);
    expect(await wrapped.serverContextWindow()).toBe(9999);
    const bare = new RetryingModelProvider({
      id: "b",
      async *stream() {},
    });
    expect(bare.maxOutputTokens).toBeUndefined();
    expect(await bare.serverContextWindow()).toBeUndefined();
  });
});
