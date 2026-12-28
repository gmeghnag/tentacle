/**
 * Without `compact` and without `contextWindow`, a run is S3's, byte for byte
 * (docs/feat/tentacle-devkit.md S3c-2 design 3, revision 1 R6): the SAME
 * fetches — count, method, URL, body — as before S3c. The fixtures were
 * recorded on the S3c-1 commit (no S3c-2 code). Re-record only on purpose:
 * `DEVKIT_OFF_WRITE=1 bun test packages/kernel/test/devkit-compact-off.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAnthropic, createOpenAICompatible, defineTool, runAgent } from "../src/index.ts";
import scenario from "./fixtures/journey.json";

const FIXTURES = join(import.meta.dir, "fixtures", "compact-off");
const WRITE = process.env.DEVKIT_OFF_WRITE === "1";

function golden(name: string, actual: unknown): void {
  const path = join(FIXTURES, `${name}.json`);
  if (WRITE || !existsSync(path)) {
    if (!WRITE) {
      throw new Error(`missing golden ${path} (record with DEVKIT_OFF_WRITE=1)`);
    }
    mkdirSync(FIXTURES, { recursive: true });
    writeFileSync(path, `${JSON.stringify(actual, null, 2)}\n`);
  }
  expect(JSON.stringify(actual)).toBe(JSON.stringify(JSON.parse(readFileSync(path, "utf8"))));
}

/** Serves the recorded rounds in order; logs EVERY fetch (a probe GET included). */
function server(rounds: readonly string[]) {
  const log: { method: string; url: string; body: unknown }[] = [];
  let n = 0;
  const f = (async (input: unknown, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    log.push({
      method,
      url: String(input),
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null,
    });
    if (method === "GET") {
      return new Response("not found", { status: 404 });
    }
    const body = rounds[n++] ?? rounds[rounds.length - 1] ?? "";
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { fetch: f, log };
}

const tool = () =>
  defineTool<{ id: string }>({ ...scenario.tool, run: async () => scenario.toolResult });

const ask = [{ role: "user" as const, content: "Where is order 42?" }];

describe("no compact, no contextWindow: S3's fetches, byte for byte", () => {
  for (const api of ["openai-compatible", "anthropic"] as const) {
    test(api, async () => {
      const srv = server(scenario.apis[api].rounds);
      const model =
        api === "anthropic"
          ? createAnthropic({
              baseURL: "http://m/v1",
              model: "m",
              apiKey: "k",
              fetch: srv.fetch,
              retry: false,
            })
          : createOpenAICompatible({
              baseURL: "http://m/v1",
              model: "m",
              fetch: srv.fetch,
              retry: false,
            });
      const run = runAgent({ model, messages: ask, tools: [tool()], system: "SYS" });
      for await (const _ of run) {
        // drain
      }
      const result = await run.result;
      golden(api, { log: srv.log, messages: result.messages, usage: result.usage });
    });
  }
});
