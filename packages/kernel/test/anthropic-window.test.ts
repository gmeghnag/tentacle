/**
 * The Anthropic window probe (docs/feat/tentacle-devkit.md S3c-2 design 2,
 * revision 1 R5): opt-in per instance, the Models API's `max_input_tokens`,
 * the known-window table on a miss, `undefined` past it; never rejects.
 */
import { describe, expect, test } from "bun:test";
import { AnthropicProvider, RetryingModelProvider } from "../src/internal.ts";

function models(answer: (url: string) => Response | Promise<Response>) {
  const urls: string[] = [];
  const f = (async (input: unknown, init?: RequestInit) => {
    urls.push(`${init?.method ?? "GET"} ${String(input)}`);
    return answer(String(input));
  }) as unknown as typeof fetch;
  return { fetch: f, urls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("AnthropicProvider window probe", () => {
  test("without probeWindow there is NO serverContextWindow property (per instance, not the prototype)", () => {
    const provider = new AnthropicProvider({ baseURL: "http://a/v1", model: "claude-opus-5-6" });
    expect("serverContextWindow" in provider).toBe(false);
    expect("serverContextWindow" in AnthropicProvider.prototype).toBe(false);
  });

  test("the Models API's max_input_tokens, read once (memoised)", async () => {
    const srv = models(() => json({ id: "m", max_input_tokens: 123_456 }));
    const provider = new AnthropicProvider({
      baseURL: "http://a/v1",
      model: "m",
      apiKey: "k",
      fetch: srv.fetch,
      probeWindow: true,
    });
    expect(await provider.serverContextWindow?.()).toBe(123_456);
    expect(await provider.serverContextWindow?.()).toBe(123_456);
    expect(srv.urls).toEqual(["GET http://a/v1/models/m"]);
  });

  test("a 404 (a gateway with no /models) → the known table; an unknown id → undefined", async () => {
    const miss = models(() => json({ error: "nope" }, 404));
    const known = new AnthropicProvider({
      baseURL: "http://a/v1",
      model: "claude-haiku-4-5",
      fetch: miss.fetch,
      probeWindow: true,
    });
    expect(await known.serverContextWindow?.()).toBe(200_000);
    const alias = new AnthropicProvider({
      baseURL: "http://a/v1",
      model: "anthropic.claude-opus-5-6",
      fetch: miss.fetch,
      probeWindow: true,
    });
    expect(await alias.serverContextWindow?.()).toBeUndefined();
  });

  test("a throwing fetch or a malformed body never rejects", async () => {
    const thrown = models(() => Promise.reject(new Error("offline")));
    const a = new AnthropicProvider({
      baseURL: "http://a/v1",
      model: "claude-opus-5-6",
      fetch: thrown.fetch,
      probeWindow: true,
    });
    expect(await a.serverContextWindow?.()).toBe(1_000_000);
    const bad = models(() => json({ max_input_tokens: "lots" }));
    const b = new AnthropicProvider({
      baseURL: "http://a/v1",
      model: "x",
      fetch: bad.fetch,
      probeWindow: true,
    });
    expect(await b.serverContextWindow?.()).toBeUndefined();
  });

  test("through the retry wrapper, an unflagged provider reports nothing and fetches nothing", async () => {
    const srv = models(() => json({ max_input_tokens: 999 }));
    const wrapped = new RetryingModelProvider(
      new AnthropicProvider({ baseURL: "http://a/v1", model: "m", fetch: srv.fetch }),
      {},
    );
    expect(await wrapped.serverContextWindow()).toBeUndefined();
    expect(srv.urls).toEqual([]);
  });
});
