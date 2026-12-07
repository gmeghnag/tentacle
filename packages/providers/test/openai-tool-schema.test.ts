import { describe, expect, test } from "bun:test";
import { OpenAIProvider } from "../src/index.ts";

// docs/fix/openai-tool-schema-2020.md: tool schemas go out in JSON Schema
// 2020-12 on the OpenAI-compatible wire, so grammar-compiling servers accept them.
const sentParameters = async (parameters: Record<string, unknown>): Promise<unknown> => {
  let body: { tools?: { function: { parameters: unknown } }[] } = {};
  const provider = new OpenAIProvider({
    baseURL: "http://localhost:1/v1",
    model: "test-model",
    fetch: (async (_url: unknown, init?: { body?: unknown }) => {
      body = JSON.parse(String(init?.body));
      const done = JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] });
      return new Response(`data: ${done}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof fetch,
  });
  for await (const _ of provider.stream({
    messages: [{ role: "user", content: "hi" }],
    tools: [{ name: "t", description: "d", parameters }],
  })) {
    // drain
  }
  return body.tools?.[0]?.function.parameters;
};

describe("OpenAIProvider tool schema dialect", () => {
  test("boolean exclusiveMinimum + minimum becomes numeric exclusiveMinimum", async () => {
    // Mutation: drop toDraft2020 in toWireTool → the boolean goes out again.
    expect(await sentParameters({ type: "integer", exclusiveMinimum: true, minimum: 0 })).toEqual({
      type: "integer",
      exclusiveMinimum: 0,
    });
  });

  test("nullable becomes a type union with null", async () => {
    expect(await sentParameters({ type: "string", nullable: true })).toEqual({
      type: ["string", "null"],
    });
  });

  test("tuple items become prefixItems", async () => {
    expect(
      await sentParameters({ type: "array", items: [{ type: "string" }, { type: "number" }] }),
    ).toEqual({ type: "array", prefixItems: [{ type: "string" }, { type: "number" }] });
  });

  test("a schema already in 2020-12 form is sent unchanged", async () => {
    const s = {
      type: "object",
      properties: {
        a: { type: "integer", exclusiveMinimum: 0 },
        b: { type: ["string", "null"] },
        c: { type: "array", prefixItems: [{ type: "string" }] },
      },
    };
    expect(await sentParameters(structuredClone(s))).toEqual(s);
  });

  test("a nested OpenAPI-style bound is normalised too", async () => {
    expect(
      await sentParameters({
        type: "object",
        properties: { offset: { type: "integer", exclusiveMinimum: true, minimum: 0 } },
      }),
    ).toEqual({
      type: "object",
      properties: { offset: { type: "integer", exclusiveMinimum: 0 } },
    });
  });

  test("the caller's parameters object is not mutated", async () => {
    const p = {
      type: "object",
      properties: { n: { type: "integer", exclusiveMinimum: true, minimum: 0, nullable: true } },
    };
    const before = structuredClone(p);
    await sentParameters(p);
    expect(p).toEqual(before);
  });
});
