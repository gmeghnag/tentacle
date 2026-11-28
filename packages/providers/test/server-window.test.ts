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

/** One empty OpenAI SSE reply, enough to run a real `stream()` to completion. */
const OPENAI_SSE = `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;

async function drain(provider: ModelProvider): Promise<void> {
  for await (const _event of provider.stream({ messages: [{ role: "user", content: "hi" }] })) {
    // drain
  }
}

/** A route keyed by URL path, 404 for everything it does not name. */
function byPath(routes: Record<string, () => Response>): Route {
  return (url) => routes[new URL(url).pathname]?.() ?? new Response("", { status: 404 });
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
    expect(calls.length).toBe(3); // /props + /models + /api/ps, once
    const ok = openai(() => Response.json({ n_ctx: 8192 }));
    await ok.provider.serverContextWindow();
    expect(await ok.provider.serverContextWindow()).toBe(8192);
    expect(ok.calls.length).toBe(1);
  });
});

describe("Ollama's live window (/api/ps)", () => {
  // docs/fix/context-window-engines.md D1: `/props` 404, `/v1/models` without a
  // window, the runtime window only in `/api/ps` while the model is loaded.
  test("P1: the loaded model's context_length", async () => {
    const { provider, calls } = openai(
      byPath({
        "/v1/models": () =>
          Response.json({
            object: "list",
            data: [{ id: "qwen3:0.6b", object: "model", created: 1, owned_by: "library" }],
          }),
        "/api/ps": () =>
          Response.json({
            models: [{ name: "qwen3:0.6b", model: "qwen3:0.6b", context_length: 32768 }],
          }),
      }),
      "qwen3:0.6b",
    );
    expect(await provider.serverContextWindow()).toBe(32768);
    expect(calls).toEqual([
      "http://h:8080/props",
      "http://h:8080/v1/models",
      "http://h:8080/api/ps",
    ]);
  });

  test("P1b: `/api/ps` at the server ROOT (baseURL minus /v1)", async () => {
    const { provider } = openai(
      byPath({
        "/api/ps": () => Response.json({ models: [{ model: "m", context_length: 8192 }] }),
      }),
    );
    expect(await provider.serverContextWindow()).toBe(8192);
  });

  test("P2: `qwen3` matches the loaded `qwen3:latest`; a stranger does not", async () => {
    const tagged = openai(
      byPath({
        "/api/ps": () =>
          Response.json({ models: [{ name: "qwen3:latest", context_length: 4096 }] }),
      }),
      "qwen3",
    );
    expect(await tagged.provider.serverContextWindow()).toBe(4096);
    const stranger = openai(
      byPath({
        "/api/ps": () => Response.json({ models: [{ name: "other:7b", context_length: 4096 }] }),
      }),
      "qwen3",
    );
    expect(await stranger.provider.serverContextWindow()).toBeUndefined();
  });

  test("P3: `/api/show` (the TRAINED size) is never asked", async () => {
    const { provider, calls } = openai(
      byPath({
        "/api/show": () => Response.json({ model_info: { "qwen3.context_length": 40960 } }),
        "/api/ps": () => Response.json({ models: [{ name: "m", context_length: 32768 }] }),
      }),
    );
    expect(await provider.serverContextWindow()).toBe(32768);
    expect(calls.some((url) => url.includes("/api/show"))).toBe(false);
  });

  test("P4: a model not loaded is re-probed ONCE per request sent, then memoised", async () => {
    let loaded = false;
    const { provider, calls } = openai((url) => {
      if (url.endsWith("/chat/completions")) {
        loaded = true;
        return new Response(OPENAI_SSE, { headers: { "content-type": "text/event-stream" } });
      }
      if (url.endsWith("/api/ps")) {
        return Response.json({
          models: loaded ? [{ name: "m", context_length: 32768 }] : [],
        });
      }
      return new Response("", { status: 404 });
    });
    expect(await provider.serverContextWindow()).toBeUndefined();
    const before = calls.length;
    expect(await provider.serverContextWindow()).toBeUndefined();
    expect(calls.length).toBe(before); // no request since: no new probe
    await drain(provider);
    expect(await provider.serverContextWindow()).toBe(32768);
    const after = calls.length;
    expect(await provider.serverContextWindow()).toBe(32768);
    expect(calls.length).toBe(after);
  });

  test("P4b: the re-probe cap — three, one per request sent, then memoised", async () => {
    const { provider, calls } = openai((url) =>
      url.endsWith("/chat/completions")
        ? new Response(OPENAI_SSE, { headers: { "content-type": "text/event-stream" } })
        : url.endsWith("/api/ps")
          ? Response.json({ models: [] })
          : new Response("", { status: 404 }),
    );
    await provider.serverContextWindow();
    for (let i = 0; i < 4; i++) {
      await drain(provider);
      expect(await provider.serverContextWindow()).toBeUndefined();
    }
    const probes = calls.filter((url) => url.endsWith("/api/ps")).length;
    expect(probes).toBe(1 + 3);
  });

  test("P4c: a matching row without context_length is memoised, never re-probed", async () => {
    const { provider, calls } = openai((url) =>
      url.endsWith("/chat/completions")
        ? new Response(OPENAI_SSE, { headers: { "content-type": "text/event-stream" } })
        : url.endsWith("/api/ps")
          ? Response.json({ models: [{ name: "m" }] })
          : new Response("", { status: 404 }),
    );
    expect(await provider.serverContextWindow()).toBeUndefined();
    await drain(provider);
    expect(await provider.serverContextWindow()).toBeUndefined();
    expect(calls.filter((url) => url.endsWith("/api/ps")).length).toBe(1);
  });
});

describe("Strata's /v1/models meta.n_ctx", () => {
  test("P5: meta.n_ctx is the window, meta.n_ctx_train is never used", async () => {
    const { provider } = openai(
      byPath({
        "/v1/models": () =>
          Response.json({ data: [{ id: "m", meta: { n_ctx: 65536, n_ctx_train: 131072 } }] }),
      }),
    );
    expect(await provider.serverContextWindow()).toBe(65536);
    const trainedOnly = openai(
      byPath({
        "/v1/models": () => Response.json({ data: [{ id: "m", meta: { n_ctx_train: 131072 } }] }),
      }),
    );
    expect(await trainedOnly.provider.serverContextWindow()).toBeUndefined();
  });

  test("P5b: max_model_len beats meta.n_ctx within the same row", async () => {
    const { provider } = openai(
      byPath({
        "/v1/models": () =>
          Response.json({ data: [{ id: "m", max_model_len: 8192, meta: { n_ctx: 65536 } }] }),
      }),
    );
    expect(await provider.serverContextWindow()).toBe(8192);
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
