/**
 * Sampling options on the public façade (owner 2026-12-27, «Execution — S3
 * sampling options»): the kernel's existing fields, on the OpenAI-compatible
 * factory AND per `runAgent` call (the call's value wins), only
 * temperature/topP/topK on Anthropic, and an unsupported one there refused
 * BEFORE any request. Asserted on the request bodies the injected `fetch` sees.
 */
import { describe, expect, test } from "bun:test";
import {
  DevkitUsageError,
  type Model,
  createAnthropic,
  createOpenAICompatible,
  runAgent,
} from "../src/index.ts";
import scenario from "./fixtures/journey.json";

const OPENAI_TEXT = scenario.apis["openai-compatible"].rounds[1] ?? "";
const ANTHROPIC_TEXT = scenario.apis.anthropic.rounds[1] ?? "";

function server(reply: string): { fetch: typeof fetch; bodies: Record<string, unknown>[] } {
  const bodies: Record<string, unknown>[] = [];
  const f = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return new Response(reply, { headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { fetch: f, bodies };
}

const ask = [{ role: "user" as const, content: "hi" }];
const pick = (body: Record<string, unknown> | undefined, keys: readonly string[]) =>
  Object.fromEntries(
    keys.filter((k) => body !== undefined && k in body).map((k) => [k, body?.[k]]),
  );

const OPENAI_KEYS = [
  "temperature",
  "top_p",
  "top_k",
  "min_p",
  "presence_penalty",
  "frequency_penalty",
  "repetition_penalty",
  "seed",
];

describe("OpenAI-compatible", () => {
  test("every factory option reaches the body under its wire name (no seed: the kernel has none)", async () => {
    const srv = server(OPENAI_TEXT);
    const model = createOpenAICompatible({
      baseURL: "http://m/v1",
      model: "m",
      fetch: srv.fetch,
      retry: false,
      temperature: 0.2,
      topP: 0.9,
      topK: 40,
      minP: 0.05,
      presencePenalty: 0.1,
      frequencyPenalty: 0.3,
      repetitionPenalty: 1.1,
    });
    await runAgent({ model, messages: ask }).result;
    expect(pick(srv.bodies[0], OPENAI_KEYS)).toEqual({
      temperature: 0.2,
      top_p: 0.9,
      top_k: 40,
      min_p: 0.05,
      presence_penalty: 0.1,
      frequency_penalty: 0.3,
      repetition_penalty: 1.1,
    });
  });

  test("a runAgent call's values win over the factory's; unset ones keep the factory's", async () => {
    const srv = server(OPENAI_TEXT);
    const model = createOpenAICompatible({
      baseURL: "http://m/v1",
      model: "m",
      fetch: srv.fetch,
      retry: false,
      temperature: 0.2,
      topP: 0.5,
      topK: 40,
    });
    await runAgent({
      model,
      messages: ask,
      temperature: 0.7,
      topP: 0.95,
      minP: 0.1,
      presencePenalty: 0.4,
      frequencyPenalty: 0.6,
      repetitionPenalty: 1.2,
    }).result;
    expect(pick(srv.bodies[0], OPENAI_KEYS)).toEqual({
      temperature: 0.7,
      top_p: 0.95,
      top_k: 40,
      min_p: 0.1,
      presence_penalty: 0.4,
      frequency_penalty: 0.6,
      repetition_penalty: 1.2,
    });
  });

  test("nothing set → nothing sent (the server's defaults)", async () => {
    const srv = server(OPENAI_TEXT);
    const model = createOpenAICompatible({ baseURL: "http://m/v1", model: "m", fetch: srv.fetch });
    await runAgent({ model, messages: ask }).result;
    expect(pick(srv.bodies[0], OPENAI_KEYS)).toEqual({});
  });
});

describe("Anthropic", () => {
  const anthropic = (f: typeof fetch, extra: Record<string, number> = {}): Model =>
    createAnthropic({
      baseURL: "http://m/v1",
      model: "m",
      apiKey: "k",
      fetch: f,
      retry: false,
      ...extra,
    });

  test("temperature, topP, topK from the factory, overridden per call", async () => {
    const srv = server(ANTHROPIC_TEXT);
    const model = anthropic(srv.fetch, { temperature: 0.2, topP: 0.5, topK: 40 });
    await runAgent({ model, messages: ask }).result;
    await runAgent({ model, messages: ask, topP: 0.9, topK: 10 }).result;
    const keys = ["temperature", "top_p", "top_k"];
    expect(pick(srv.bodies[0], keys)).toEqual({ temperature: 0.2, top_p: 0.5, top_k: 40 });
    expect(pick(srv.bodies[1], keys)).toEqual({ temperature: 0.2, top_p: 0.9, top_k: 10 });
  });

  for (const field of ["minP", "presencePenalty", "frequencyPenalty", "repetitionPenalty"]) {
    test(`a runAgent call with ${field} on an Anthropic model → DevkitUsageError, no request`, () => {
      const srv = server(ANTHROPIC_TEXT);
      expect(() => runAgent({ model: anthropic(srv.fetch), messages: ask, [field]: 0.5 })).toThrow(
        DevkitUsageError,
      );
      expect(srv.bodies).toEqual([]);
    });

    test(`createAnthropic with ${field} (a JS caller) → DevkitUsageError`, () => {
      expect(() => anthropic(server(ANTHROPIC_TEXT).fetch, { [field]: 0.5 })).toThrow(
        DevkitUsageError,
      );
    });
  }

  test("a non-numeric value is refused before any request", () => {
    const srv = server(OPENAI_TEXT);
    const model = createOpenAICompatible({ baseURL: "http://m/v1", model: "m", fetch: srv.fetch });
    expect(() => runAgent({ model, messages: ask, topK: "40" as unknown as number })).toThrow(
      DevkitUsageError,
    );
    expect(srv.bodies).toEqual([]);
  });
});
