import { describe, expect, test } from "bun:test";
import { listModels } from "../src/list-models.ts";
import { propsFacts, showVision, windowFromModelsRow } from "../src/server-facts.ts";
import llamacppProps from "./fixtures/llamacpp-props.json";
import ollamaPs from "./fixtures/ollama-ps.json";
import ollamaShow from "./fixtures/ollama-show.json";

// docs/feat/model-providers-s2.md D1: per-id facts off the same `/models` body,
// plus llama.cpp `/props` and Ollama `/api/show`. The fixtures are recorded
// ANSWER SHAPES (a real local Ollama `/api/ps` + `/api/show`, a real llama.cpp
// `/props`), kept as data so the parser is pinned to what servers send.

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string | undefined;
}

/** A fake `fetch` that answers by URL and records every request. */
function fake(routes: Record<string, () => Response>) {
  const seen: Seen[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({
      url,
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const route = routes[url];
    return route !== undefined ? route() : new Response("no", { status: 404 });
  }) as typeof fetch;
  return { fn, seen };
}

const json = (value: unknown) => () => Response.json(value);

describe("model facts: the shared parsers", () => {
  test("windowFromModelsRow: max_model_len, else meta.n_ctx, never n_ctx_train", () => {
    expect(windowFromModelsRow({ id: "a", max_model_len: 8192 })).toBe(8192);
    expect(windowFromModelsRow({ id: "a", meta: { n_ctx: 4096, n_ctx_train: 131072 } })).toBe(4096);
    expect(windowFromModelsRow({ id: "a", meta: { n_ctx_train: 131072 } })).toBeUndefined();
    expect(windowFromModelsRow({ id: "a", max_model_len: 0 })).toBeUndefined();
    expect(windowFromModelsRow(null)).toBeUndefined();
  });

  test("propsFacts: the nested per-slot window wins, and modalities give vision", () => {
    expect(propsFacts(llamacppProps)).toEqual({ window: 4096, images: true });
    expect(propsFacts({ n_ctx: 130048 })).toEqual({ window: 130048 });
    // A server that says nothing is unknown, never `false`.
    expect(propsFacts({})).toEqual({});
    expect(propsFacts({ modalities: {} })).toEqual({});
    expect(propsFacts({ modalities: { vision: false } })).toEqual({ images: false });
  });

  test("showVision: capabilities decide; nothing said stays unknown", () => {
    expect(showVision(ollamaShow)).toBe(false);
    expect(showVision({ capabilities: ["completion", "vision"] })).toBe(true);
    expect(showVision({ capabilities: [] })).toBeUndefined();
    expect(showVision({})).toBeUndefined();
  });
});

describe("listModels: per-id facts", () => {
  test("a /models row's window is kept per id; a row that says nothing stays absent", async () => {
    const f = fake({
      "https://api.example.com/v1/models": json({
        data: [{ id: "a", max_model_len: 8192 }, { id: "b", meta: { n_ctx: 4096 } }, { id: "c" }],
      }),
    });
    const found = await listModels({
      kind: "openai",
      baseURL: "https://api.example.com/v1",
      fetch: f.fn,
    });
    expect(found).toEqual({
      kind: "ok",
      ids: ["a", "b", "c"],
      id: "a",
      facts: { a: { contextWindow: 8192 }, b: { contextWindow: 4096 } },
    });
    // A cloud server is asked nothing else.
    expect(f.seen.length).toBe(1);
  });

  test("a local llama.cpp: /props gives the window and vision; no key goes there", async () => {
    const f = fake({
      "http://127.0.0.1:8080/v1/models": json({ data: [{ id: "qwen2.5-vl" }] }),
      "http://127.0.0.1:8080/props": json(llamacppProps),
      "http://127.0.0.1:8080/api/ps": () => new Response("no", { status: 404 }),
    });
    const found = await listModels({
      kind: "openai",
      baseURL: "http://127.0.0.1:8080/v1",
      apiKey: "secret",
      fetch: f.fn,
    });
    expect(found).toEqual({
      kind: "ok",
      ids: ["qwen2.5-vl"],
      id: "qwen2.5-vl",
      facts: { "qwen2.5-vl": { contextWindow: 4096, images: true } },
    });
    const models = f.seen.find((entry) => entry.url.endsWith("/v1/models"));
    expect(models?.headers.authorization).toBe("Bearer secret");
    for (const entry of f.seen.filter((s) => !s.url.endsWith("/v1/models"))) {
      expect(entry.headers.authorization).toBeUndefined();
    }
  });

  test("a local Ollama: the loaded id's runtime window and its /api/show vision", async () => {
    const f = fake({
      "http://127.0.0.1:11434/v1/models": json({ data: [{ id: "llama3:8b" }, { id: "qwen3:8b" }] }),
      "http://127.0.0.1:11434/api/ps": json(ollamaPs),
      "http://127.0.0.1:11434/api/show": json(ollamaShow),
    });
    const found = await listModels({
      kind: "openai",
      baseURL: "http://127.0.0.1:11434/v1",
      apiKey: "secret",
      fetch: f.fn,
    });
    expect(found).toEqual({
      kind: "ok",
      ids: ["llama3:8b", "qwen3:8b"],
      id: "qwen3:8b",
      facts: {
        "llama3:8b": { images: false },
        "qwen3:8b": { contextWindow: 40960, images: false },
      },
    });
    const shows = f.seen.filter((entry) => entry.url.endsWith("/api/show"));
    expect(shows.map((entry) => entry.method)).toEqual(["POST", "POST"]);
    expect(shows.some((entry) => entry.body?.includes("qwen3:8b"))).toBe(true);
    for (const entry of f.seen.filter((s) => !s.url.endsWith("/v1/models"))) {
      expect(entry.headers.authorization).toBeUndefined();
    }
  });

  test("/api/show is capped at 20 ids and asked 4 at a time", async () => {
    const data = Array.from({ length: 30 }, (_, index) => ({ id: `m${index}` }));
    let inFlight = 0;
    let peak = 0;
    const seenShows: string[] = [];
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/show")) {
        seenShows.push(String(init?.body));
        inFlight++;
        peak = Math.max(peak, inFlight);
        await Promise.resolve();
        inFlight--;
        return Response.json({ capabilities: ["completion"] });
      }
      if (url.endsWith("/api/ps")) {
        return Response.json({ models: [] });
      }
      return Response.json({ data });
    }) as typeof fetch;
    const found = await listModels({
      kind: "openai",
      baseURL: "http://127.0.0.1:11434/v1",
      fetch: f,
    });
    expect(seenShows.length).toBe(20);
    expect(peak).toBeLessThanOrEqual(4);
    if (found.kind !== "ok") {
      throw new Error("expected ok");
    }
    expect(Object.keys(found.facts ?? {}).length).toBe(20);
    expect(found.facts?.m0).toEqual({ images: false });
    expect(found.facts?.m29).toBeUndefined();
  });

  test("a server that says nothing about images leaves the fact absent, not false", async () => {
    const f = fake({
      "http://127.0.0.1:11434/v1/models": json({ data: [{ id: "a" }] }),
      "http://127.0.0.1:11434/api/ps": json({ models: [] }),
      "http://127.0.0.1:11434/api/show": json({ capabilities: [] }),
    });
    const found = await listModels({
      kind: "openai",
      baseURL: "http://127.0.0.1:11434/v1",
      fetch: f.fn,
    });
    expect(found).toEqual({ kind: "ok", ids: ["a"], id: "a" });
  });

  test("a /models row's window survives when the local server says nothing", async () => {
    const f = fake({
      "http://127.0.0.1:8080/v1/models": json({ data: [{ id: "a", max_model_len: 2048 }] }),
    });
    const found = await listModels({
      kind: "openai",
      baseURL: "http://127.0.0.1:8080/v1",
      fetch: f.fn,
    });
    expect(found).toEqual({
      kind: "ok",
      ids: ["a"],
      id: "a",
      facts: { a: { contextWindow: 2048 } },
    });
  });
});
