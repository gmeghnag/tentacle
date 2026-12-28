/**
 * `compact: "auto"` and `contextWindow` on the public façade
 * (docs/feat/tentacle-devkit.md S3c-2, revision 1). The model server is the
 * injected `fetch` at its real boundary: it routes the summariser's requests
 * (recognised by their system prompt), the conversation's rounds and the
 * window probes, and logs every fetch.
 *
 * Window arithmetic used below (`planContextBudget`): W = 16 000 → margin
 * ceil(W / 50) = 320; a request is `full` when W − prompt − 320 < 4096, i.e.
 * prompt > 11 584 tokens. The devkit counts 3 chars/token (+4 per message).
 */
import { describe, expect, test } from "bun:test";
import { DEVKIT_SUMMARY_HEAD, estimatePrompt } from "../src/devkit/context.ts";
import {
  type AgentEvent,
  ContextWindowFullError,
  DevkitUsageError,
  type Message,
  type Model,
  createAnthropic,
  createOpenAICompatible,
  defineTool,
  runAgent,
} from "../src/index.ts";
import { TRUNCATION_REASK_NOTE } from "../src/loop.ts";

const W = 16_000;

interface Logged {
  readonly method: string;
  readonly url: string;
  readonly body: Record<string, unknown> | undefined;
}

type Answer = Response | Promise<Response>;

const sse = (chunks: readonly unknown[]): Response =>
  new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });

/** An OpenAI-compatible text reply. */
function say(
  text: string,
  finish: "stop" | "length" = "stop",
  usage = { prompt_tokens: 100, completion_tokens: 10 },
): Response {
  return sse([
    { choices: [{ index: 0, delta: { content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: finish }], usage },
  ]);
}

/** An OpenAI-compatible tool call. */
function call(id: string, args: string, usage = { prompt_tokens: 100, completion_tokens: 5 }) {
  return sse([
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              { index: 0, id, type: "function", function: { name: "lookup", arguments: args } },
            ],
          },
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage },
  ]);
}

const refusal = (): Response =>
  new Response(
    JSON.stringify({ error: { message: "This model's maximum context length is 16000 tokens" } }),
    { status: 400, headers: { "content-type": "application/json" } },
  );

const isSummary = (body: Record<string, unknown> | undefined): boolean => {
  const messages = body?.messages as { content?: unknown }[] | undefined;
  const first = messages?.[0]?.content;
  return typeof first === "string" && first.startsWith("You compress a conversation");
};

/** A routing fake: `round(n, body)` for the conversation, `summary(n, body)` for the summariser. */
function fake(script: {
  round: (n: number, body: Record<string, unknown>) => Answer;
  summary?: (n: number, body: Record<string, unknown>, signal?: AbortSignal) => Answer;
  probe?: (url: string) => Response | undefined;
}) {
  const log: Logged[] = [];
  let rounds = 0;
  let summaries = 0;
  const f = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    log.push({ method, url, body });
    if (method === "GET") {
      return script.probe?.(url) ?? new Response("not found", { status: 404 });
    }
    if (!url.endsWith("/chat/completions")) {
      return new Response("not found", { status: 404 });
    }
    if (body !== undefined && isSummary(body)) {
      summaries++;
      return (
        script.summary?.(summaries, body, init?.signal ?? undefined) ?? say(`BRIEF ${summaries}`)
      );
    }
    rounds++;
    return script.round(rounds, body ?? {});
  }) as unknown as typeof fetch;
  const posts = () => log.filter((l) => l.method === "POST" && l.url.endsWith("/chat/completions"));
  return {
    fetch: f,
    log,
    rounds: () => posts().filter((l) => !isSummary(l.body)),
    summaries: () => posts().filter((l) => isSummary(l.body)),
  };
}

const openai = (f: typeof fetch, contextWindow?: number, maxTokens?: number): Model =>
  createOpenAICompatible({
    baseURL: "http://m/v1",
    model: "m",
    fetch: f,
    retry: false,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
  });

/** `pairs` user/assistant exchanges of `chars` each, then the latest question. */
function longChat(pairs: number, chars: number): Message[] {
  const out: Message[] = [];
  for (let i = 0; i < pairs; i++) {
    out.push({ role: "user", content: `q${i} ${"u".repeat(chars)}` });
    out.push({ role: "assistant", content: `a${i} ${"a".repeat(chars)}` });
  }
  out.push({ role: "user", content: "and the latest question?" });
  return out;
}

async function collect(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of run) {
    out.push(e);
  }
  return out;
}

const lookup = (result: string) =>
  defineTool<{ q: string }>({
    name: "lookup",
    description: "Look something up",
    parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
    run: async () => result,
  });

const contents = (body: Record<string, unknown> | undefined): string[] =>
  ((body?.messages as { content?: unknown }[] | undefined) ?? []).map((m) => String(m.content));

describe("compact: auto — preflight", () => {
  test("1. a history over the declared window: not sent; summary; the round re-sent compacted", async () => {
    const srv = fake({ round: () => say("ANSWER") });
    const chat = longChat(8, 2400);
    const run = runAgent({
      model: openai(srv.fetch, W),
      messages: chat,
      system: "SYS",
      compact: "auto",
    });
    const events = await collect(run);
    const result = await run.result;
    // The oversized request was never sent: the only round is the compacted retry.
    expect(srv.rounds()).toHaveLength(1);
    expect(srv.summaries().length).toBeGreaterThanOrEqual(1);
    const sent = contents(srv.rounds()[0]?.body);
    expect(sent[0]).toBe("SYS");
    expect(sent[1]).toStartWith(`${DEVKIT_SUMMARY_HEAD}\n\n`);
    expect(sent.at(-1)).toBe("and the latest question?");
    // Two `user` messages in a row (summary + a tail on `user`) go out as such (R7b).
    const roles = ((srv.rounds()[0]?.body?.messages as { role: string }[]) ?? []).map(
      (m) => m.role,
    );
    expect(roles.slice(0, 2)).toEqual(["system", "user"]);
    const kinds = events.map((e) => e.type);
    expect(kinds.indexOf("compaction")).toBeGreaterThanOrEqual(0);
    expect(kinds.indexOf("compaction")).toBeLessThan(kinds.indexOf("turn_end"));
    // `result.messages`: the compacted conversation, the `system` option excluded.
    expect(result.messages[0]?.role).toBe("user");
    expect(String(result.messages[0]?.content)).toStartWith(DEVKIT_SUMMARY_HEAD);
    expect(result.messages.some((m) => m.content === "SYS")).toBe(false);
    expect(result.messages.at(-1)).toEqual({ role: "assistant", content: "ANSWER" });
    expect(result.stop).toBe("end_turn");
  });

  test("12. anchored on the measured prompt: compacts BEFORE a round the bare estimate lets through", async () => {
    // The devkit's REAL estimate (3 chars/token + 4 per message + the tool JSON):
    // round 1 (6 × 3 003 chars + the question) = 6 088 tokens, far under the
    // `full` line (11 584). The server MEASURES 11 500 for it. Round 2 adds the
    // tool call and a 600-char result: bare estimate 6 301 (`warn`: sent, the
    // bug), anchored 11 500 + 213 = 11 713 > 11 584 (`full`: compacted first).
    const srv = fake({
      round: (n) =>
        n === 1
          ? call("c1", '{"q":"x"}', { prompt_tokens: 11_500, completion_tokens: 5 })
          : say("DONE"),
    });
    const history = longChat(3, 3000);
    const before = estimatePrompt(
      history.map((m) => ({ role: m.role, content: String(m.content) })),
      [],
      undefined,
    );
    expect(before).toBeLessThan(11_584 - 100);
    const run = runAgent({
      model: openai(srv.fetch, W),
      messages: history,
      tools: [lookup("r".repeat(600))],
      compact: "auto",
    });
    await collect(run);
    await run.result;
    // Order: round 1, then the summary, then round 2 (compacted).
    const order = srv.log
      .filter((l) => l.method === "POST" && l.url.endsWith("/chat/completions"))
      .map((l) => (isSummary(l.body) ? "summary" : "round"));
    expect(order[0]).toBe("round");
    expect(order[1]).toBe("summary");
    expect(order.at(-1)).toBe("round");
    expect(contents(srv.rounds()[1]?.body)[0]).toStartWith(DEVKIT_SUMMARY_HEAD);
  });
});

describe("compact: auto — server refusal and length", () => {
  test("2. a 400 «maximum context length» → compaction and a retry; without compact → ContextWindowFullError", async () => {
    const srv = fake({ round: (n) => (n === 1 ? refusal() : say("OK")) });
    const run = runAgent({
      model: openai(srv.fetch, 100_000),
      messages: longChat(3, 300),
      compact: "auto",
    });
    const events = await collect(run);
    expect((await run.result).stop).toBe("end_turn");
    expect(events.some((e) => e.type === "compaction")).toBe(true);
    expect(srv.rounds()).toHaveLength(2);

    const bare = fake({ round: () => refusal() });
    const plain = runAgent({ model: openai(bare.fetch, 100_000), messages: longChat(3, 300) });
    plain.result.catch(() => undefined);
    const error = await plain.result.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ContextWindowFullError);
    expect((error as ContextWindowFullError).stage).toBe("refused");
    expect(bare.summaries()).toHaveLength(0);
  });

  test("3. a `length` stop at a full window → compaction, the cut text kept, the re-ask note at the tail", async () => {
    const srv = fake({
      round: (n) =>
        n === 1
          ? say("cut repl", "length", { prompt_tokens: 15_000, completion_tokens: 700 })
          : say("REST"),
    });
    const run = runAgent({
      model: openai(srv.fetch, W),
      messages: longChat(3, 300),
      compact: "auto",
    });
    const events = await collect(run);
    const result = await run.result;
    // A compaction, not the loop's plain output-limit re-ask (which also ends on the note).
    expect(events.filter((e) => e.type === "compaction")).toHaveLength(1);
    expect(srv.summaries()).toHaveLength(1);
    const retry = contents(srv.rounds()[1]?.body);
    expect(retry[0]).toStartWith(DEVKIT_SUMMARY_HEAD);
    expect(retry.at(-1)).toBe(TRUNCATION_REASK_NOTE);
    expect(retry.at(-2)).toBe("cut repl");
    expect(result.messages.at(-1)).toEqual({ role: "assistant", content: "REST" });
  });
});

describe("compact: auto — failures", () => {
  test("4. a second fill in the run → ContextWindowFullError after ONE compaction", async () => {
    const big = "R".repeat(40_000);
    const srv = fake({ round: () => call("c", '{"q":"x"}') });
    const run = runAgent({
      model: openai(srv.fetch, W),
      messages: [{ role: "user", content: "go" }],
      tools: [lookup(big)],
      compact: "auto",
    });
    const events: AgentEvent[] = [];
    const error = await (async () => {
      try {
        for await (const e of run) {
          events.push(e);
        }
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(ContextWindowFullError);
    expect(events.filter((e) => e.type === "compaction")).toHaveLength(1);
    await expect(run.result).rejects.toBeInstanceOf(ContextWindowFullError);
  });

  test("4b. a summary that fits but leaves the retry full → one compaction, then the error, usage carried", async () => {
    // A small history the server refuses (one summary chunk), and a summary
    // too big for the window: the retry is `full` again → the second fill.
    const srv = fake({
      round: () => refusal(),
      summary: () =>
        say("S".repeat(40_000), "stop", { prompt_tokens: 3000, completion_tokens: 13_000 }),
    });
    const run = runAgent({
      model: openai(srv.fetch, W),
      messages: longChat(3, 300),
      compact: "auto",
    });
    const events: AgentEvent[] = [];
    const error = await (async () => {
      try {
        for await (const e of run) {
          events.push(e);
        }
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(ContextWindowFullError);
    expect((error as ContextWindowFullError).stage).toBe("preflight");
    // The refused round only: the retry was never sent.
    expect(srv.rounds()).toHaveLength(1);
    expect(srv.summaries()).toHaveLength(1);
    expect(events.filter((e) => e.type === "compaction")).toHaveLength(1);
    const calls = srv.summaries().length;
    expect((error as ContextWindowFullError).usage).toEqual({
      promptTokens: 3000 * calls,
      completionTokens: 13_000 * calls,
    });
  });

  test("5. an empty summary → ContextWindowFullError (cause: the summariser's), no round sent", async () => {
    const srv = fake({
      round: () => say("never"),
      summary: () => say("   "),
    });
    const run = runAgent({
      model: openai(srv.fetch, W),
      messages: longChat(8, 2400),
      compact: "auto",
    });
    const error = await run.result.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ContextWindowFullError);
    const cause = (error as Error).cause as Error | undefined;
    expect(cause?.name).toBe("CompactError");
    expect(cause?.message).toBe("the model returned an empty summary");
    expect(srv.rounds()).toHaveLength(0);
  });

  test("6. a cancel during the summary → cancelled, the history untouched", async () => {
    const controller = new AbortController();
    const srv = fake({
      round: () => say("never"),
      summary: (_n, _body, signal) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
          controller.abort();
        }),
    });
    const chat = longChat(8, 2400);
    const run = runAgent({
      model: openai(srv.fetch, W),
      messages: chat,
      compact: "auto",
      signal: controller.signal,
    });
    const result = await run.result;
    expect(result.stop).toBe("cancelled");
    expect(result.messages).toEqual(chat);
    expect(srv.rounds()).toHaveLength(0);
  });
});

describe("contextWindow and the probe", () => {
  test("8a. contextWindow not a positive integer → DevkitUsageError from the factory", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        createOpenAICompatible({ baseURL: "http://m/v1", model: "m", contextWindow: bad }),
      ).toThrow(DevkitUsageError);
      expect(() => createAnthropic({ model: "m", apiKey: "k", contextWindow: bad })).toThrow(
        DevkitUsageError,
      );
    }
    expect(() =>
      runAgent({
        model: openai(fake({ round: () => say("x") }).fetch),
        messages: [],
        compact: "yes" as "auto",
      }),
    ).toThrow(DevkitUsageError);
  });

  test("8b. compact: auto with no window anywhere → result rejects DevkitUsageError; no model POST", async () => {
    const srv = fake({ round: () => say("never") });
    const run = runAgent({
      model: openai(srv.fetch),
      messages: [{ role: "user", content: "hi" }],
      compact: "auto",
    });
    await expect(run.result).rejects.toBeInstanceOf(DevkitUsageError);
    expect(srv.log.filter((l) => l.method === "POST")).toHaveLength(0);
    expect(srv.log.every((l) => l.method === "GET")).toBe(true);
  });

  const props = (nCtx: number) => (url: string) =>
    url.endsWith("/props")
      ? new Response(JSON.stringify({ default_generation_settings: { n_ctx: nCtx } }))
      : undefined;

  test("9. a LOWER declared window wins over the server's; a higher one does not", async () => {
    const big = longChat(8, 2400); // ≈ 13k tokens: full in 16k, fits in 100k
    const window = async (declared: number, server: number): Promise<number | undefined> => {
      const srv = fake({ round: () => say("ok"), probe: props(server) });
      const run = runAgent({ model: openai(srv.fetch, declared), messages: big });
      return run.result.then(
        () => undefined,
        (e: unknown) => (e instanceof ContextWindowFullError ? e.window : -1),
      );
    };
    expect(await window(W, 100_000)).toBe(W);
    expect(await window(100_000, W)).toBe(W);
    expect(await window(100_000, 200_000)).toBeUndefined();
  });

  test("11. the summary's usage is in result.usage and on the compaction event, never a usage event", async () => {
    const srv = fake({
      round: () => say("A", "stop", { prompt_tokens: 50, completion_tokens: 5 }),
      summary: (n) => say(`B${n}`, "stop", { prompt_tokens: 1000, completion_tokens: 100 }),
    });
    const run = runAgent({
      model: openai(srv.fetch, W),
      messages: longChat(8, 2400),
      compact: "auto",
    });
    const events = await collect(run);
    const result = await run.result;
    const calls = srv.summaries().length;
    const usageEvents = events.flatMap((e) => (e.type === "usage" ? [e.usage] : []));
    expect(usageEvents).toEqual([{ promptTokens: 50, completionTokens: 5 }]);
    const compaction = events.find((e) => e.type === "compaction");
    expect(compaction?.type === "compaction" ? compaction.usage : undefined).toEqual({
      promptTokens: 1000 * calls,
      completionTokens: 100 * calls,
    });
    expect(result.usage).toEqual({
      promptTokens: 50 + 1000 * calls,
      completionTokens: 5 + 100 * calls,
    });
  });

  test("the declared window clamps max_tokens to the room (a known output cap)", async () => {
    const srv = fake({ round: () => say("ok") });
    const run = runAgent({
      model: openai(srv.fetch, W, 32_768),
      messages: [{ role: "user", content: "hi" }],
    });
    await run.result;
    const max = srv.rounds()[0]?.body?.max_tokens;
    expect(typeof max).toBe("number");
    expect(max as number).toBeLessThan(W);
  });
});
