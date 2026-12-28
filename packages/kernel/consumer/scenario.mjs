// The core journey against the INSTALLED package (docs/feat/tentacle-devkit.md
// «Core user journey»; the scenario is ../test/fixtures/journey.json, the same
// file the source test reads). Runtime-neutral: Node, Bun and workerd run it.

/** @param {readonly string[]} rounds */
function server(rounds) {
  /** @type {string[]} */
  const bodies = [];
  /** @type {typeof fetch} */
  const fetchImpl = async (_url, init) => {
    bodies.push(String(init?.body ?? ""));
    const body = rounds[bodies.length - 1] ?? rounds[rounds.length - 1] ?? "";
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: fetchImpl, bodies };
}

/**
 * Run the journey on both APIs and the Zod adapter; return a JSON outcome.
 * @param {typeof import("@tentacle-so/devkit")} devkit
 * @param {typeof import("@tentacle-so/devkit/zod")} devkitZod
 * @param {typeof import("zod").z} z
 * @param {any} fx the fixture
 */
export async function runJourney(devkit, devkitZod, z, fx) {
  const { createAnthropic, createOpenAICompatible, defineTool, runAgent } = devkit;
  const make = {
    "openai-compatible": (/** @type {typeof fetch} */ f) =>
      createOpenAICompatible({ baseURL: "http://m/v1", model: "m", fetch: f, retry: false }),
    anthropic: (/** @type {typeof fetch} */ f) =>
      createAnthropic({ baseURL: "http://m/v1", model: "m", apiKey: "k", fetch: f, retry: false }),
  };
  const image = new TextEncoder().encode(fx.imageText);
  const imageB64 = btoa(fx.imageText);
  /** @type {Record<string, unknown>} */
  const apis = {};
  for (const [api, spec] of Object.entries(fx.apis)) {
    const srv = server(spec.rounds);
    /** @type {unknown[]} */
    const calls = [];
    const tool = defineTool({
      ...fx.tool,
      run: async (/** @type {unknown} */ input) => {
        calls.push(input);
        return fx.toolResult;
      },
    });
    const run = runAgent({
      model: make[/** @type {keyof typeof make} */ (api)](srv.fetch),
      tools: [tool],
      system: fx.system,
      maxRounds: 8,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: fx.prompt },
            { type: "image", data: image, mimeType: fx.imageMimeType },
          ],
        },
      ],
    });
    /** @type {any[]} */
    const events = [];
    for await (const event of run) {
      events.push(event);
    }
    const result = await run.result;

    // cancel mid-stream
    const controller = new AbortController();
    /** @type {typeof fetch} */
    const slow = async (_url, init) => {
      const head = (spec.rounds[1] ?? "")
        .split("\n\n")
        .slice(0, spec.cancelHeadChunks)
        .join("\n\n");
      const stream = new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode(`${head}\n\n`));
          init?.signal?.addEventListener("abort", () =>
            ctrl.error(new DOMException("aborted", "AbortError")),
          );
          setTimeout(() => controller.abort(), 5);
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    };
    const cancelRun = runAgent({
      model: make[/** @type {keyof typeof make} */ (api)](slow),
      tools: [tool],
      signal: controller.signal,
      messages: [{ role: "user", content: fx.prompt }],
    });
    /** @type {any[]} */
    const cancelEvents = [];
    for await (const event of cancelRun) {
      cancelEvents.push(event);
    }
    const cancelled = await cancelRun.result;

    // compaction (S3c): the server refuses round 1 as too large → one summary → round 2
    const cx = spec.compaction;
    /** @type {string[]} */
    const cxBodies = [];
    let cxRounds = 0;
    /** @type {typeof fetch} */
    const cxFetch = async (url, init) => {
      if ((init?.method ?? "GET") === "GET") {
        return new Response("not found", { status: 404 });
      }
      const body = String(init?.body ?? "");
      if (!String(url).match(/\/(chat\/completions|messages)$/)) {
        return new Response("not found", { status: 404 });
      }
      cxBodies.push(body);
      const sseOf = (/** @type {string} */ text) =>
        new Response(text, { headers: { "content-type": "text/event-stream" } });
      if (body.includes(fx.compaction.summaryMarker)) {
        return sseOf(cx.summary);
      }
      cxRounds++;
      return cxRounds === 1
        ? new Response(cx.refusal.body, {
            status: cx.refusal.status,
            headers: { "content-type": "application/json" },
          })
        : sseOf(cx.answer);
    };
    const cxModel =
      api === "anthropic"
        ? createAnthropic({
            baseURL: "http://m/v1",
            model: "m",
            apiKey: "k",
            fetch: cxFetch,
            retry: false,
            contextWindow: fx.compaction.contextWindow,
          })
        : createOpenAICompatible({
            baseURL: "http://m/v1",
            model: "m",
            fetch: cxFetch,
            retry: false,
            contextWindow: fx.compaction.contextWindow,
          });
    const cxRun = runAgent({
      model: cxModel,
      compact: "auto",
      messages: [{ role: "user", content: fx.prompt }],
    });
    /** @type {any[]} */
    const cxEvents = [];
    for await (const event of cxRun) {
      cxEvents.push(event);
    }
    const cxResult = await cxRun.result;

    apis[api] = {
      compaction: {
        events: cxEvents.filter((e) => e.type !== "usage").map((e) => e.type),
        stop: cxResult.stop,
        usage: cxResult.usage,
        summaryFirst: String(cxResult.messages[0]?.content ?? "").startsWith(
          fx.compaction.summaryHead,
        ),
        retryCarriesSummary: (cxBodies.at(-1) ?? "").includes(fx.compaction.summaryHead),
      },
      imageInFirstRequest: (srv.bodies[0] ?? "").includes(imageB64),
      toolInputs: calls,
      toolResultInSecondRequest: (srv.bodies[1] ?? "").includes(fx.toolResult),
      events: events.filter((e) => e.type !== "usage").map((e) => e.type),
      texts: events.filter((e) => e.type === "text").map((e) => e.delta),
      stop: result.stop,
      jsonSafe:
        JSON.stringify(JSON.parse(JSON.stringify(result.messages))) ===
        JSON.stringify(result.messages),
      cancel: {
        stop: cancelled.stop,
        last: cancelEvents.at(-1),
        assistants: cancelled.messages.filter((m) => m.role === "assistant").length,
      },
    };
  }

  // ./zod on the installed zod
  const zt = devkitZod.zodTool({
    name: "add_item",
    description: "Add an item",
    schema: z.object({ id: z.string(), qty: z.number().int().default(1) }),
    run: async ({ id, qty }) => `${qty} × ${id}`,
  });
  let usageError = "";
  try {
    runAgent({ model: { id: "foreign" }, messages: [] });
  } catch (error) {
    usageError = error instanceof devkit.DevkitUsageError ? "DevkitUsageError" : String(error);
  }
  return { apis, zod: { parameters: zt.parameters }, usageError };
}

/**
 * Every expectation, one list of failures (empty = pass).
 * @param {any} outcome
 * @param {any} fx
 */
export function check(outcome, fx) {
  /** @type {string[]} */
  const failures = [];
  const eq = (
    /** @type {string} */ what,
    /** @type {unknown} */ got,
    /** @type {unknown} */ want,
  ) => {
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      failures.push(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    }
  };
  for (const api of Object.keys(fx.apis)) {
    const o = outcome.apis[api];
    eq(`${api} (a) image base64 in the first request`, o.imageInFirstRequest, true);
    eq(`${api} (b) tool input`, o.toolInputs, [fx.expect.toolInput]);
    eq(`${api} (b) tool result in the second request`, o.toolResultInSecondRequest, true);
    eq(`${api} (c) events`, o.events, fx.expect.events);
    eq(`${api} (c) texts`, o.texts, fx.expect.texts);
    eq(`${api} (d) stop`, o.stop, fx.expect.stop);
    eq(`${api} result.messages JSON-safe`, o.jsonSafe, true);
    eq(`${api} cancel stop`, o.cancel.stop, "cancelled");
    eq(`${api} cancel last event`, o.cancel.last, { type: "turn_end", stop: "cancelled" });
    eq(`${api} cancel: no half assistant message`, o.cancel.assistants, 0);
    const cx = fx.compaction.expect;
    eq(`${api} compaction events`, o.compaction.events, cx.events);
    eq(`${api} compaction stop`, o.compaction.stop, cx.stop);
    eq(`${api} compaction usage (summary + answer)`, o.compaction.usage, cx.usage);
    eq(`${api} compaction: summary first in result.messages`, o.compaction.summaryFirst, true);
    eq(`${api} compaction: the retry carries the summary`, o.compaction.retryCarriesSummary, true);
  }
  eq("zod 4 parameters", outcome.zod.parameters, {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      id: { type: "string" },
      qty: { default: 1, type: "integer", minimum: -9007199254740991, maximum: 9007199254740991 },
    },
    required: ["id"],
  });
  eq("a foreign Model", outcome.usageError, "DevkitUsageError");
  return failures;
}
