/**
 * Kernel tools (docs/feat/tentacle-devkit.md S1): JSON Schema first, the Zod
 * adapter in `./zod`. Every failure is an error RESULT the model reads, as
 * tentacle's `ToolRegistry.execute` does; the schema reaches the model verbatim.
 */
import { describe, expect, test } from "bun:test";
import { z as z3 } from "zod";
import { z } from "zod/v4";
import { kernelToolOf } from "../src/devkit/registry.ts";
import { DevkitUsageError } from "../src/index.ts";
import { type KernelTool, parseToolInput, runTool, toolDefinition } from "../src/internal.ts";
import { zodTool } from "../src/zod.ts";

const ctx = { signal: new AbortController().signal, toolCallId: "c1" };

const schema = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
};

function jsonTool(seen: unknown[] = []): KernelTool<{ id: string }> {
  return {
    name: "get_order",
    description: "Look up an order",
    parameters: schema,
    execute: async (input, c) => {
      seen.push({ input, toolCallId: c.toolCallId });
      return `order ${input.id}`;
    },
  };
}

describe("JSON-Schema tool", () => {
  test("its definition is the schema verbatim", () => {
    expect(toolDefinition(jsonTool())).toEqual({
      name: "get_order",
      description: "Look up an order",
      parameters: schema,
    });
  });

  test("valid arguments run it with the parsed input and the call id", async () => {
    const seen: unknown[] = [];
    expect(await runTool(jsonTool(seen), '{"id":"42"}', ctx)).toEqual({ content: "order 42" });
    expect(seen).toEqual([{ input: { id: "42" }, toolCallId: "c1" }]);
  });

  test("bad JSON, a non-object and a missing required key are error results; it never runs", async () => {
    const seen: unknown[] = [];
    const tool = jsonTool(seen);
    expect(await runTool(tool, "{nope", ctx)).toEqual({
      content: "invalid JSON arguments for get_order",
      isError: true,
    });
    expect(await runTool(tool, "[1]", ctx)).toEqual({
      content: "invalid arguments for get_order: arguments must be a JSON object",
      isError: true,
    });
    expect(await runTool(tool, "", ctx)).toEqual({
      content: "invalid arguments for get_order: missing required: id",
      isError: true,
    });
    expect(seen).toEqual([]);
  });

  test("a tool's own validate wins over the schema check", () => {
    const tool: KernelTool<number> = {
      ...jsonTool(),
      execute: async () => "x",
      validate: (input) =>
        typeof input === "object" && input !== null && "n" in input
          ? { ok: true, value: Number((input as { n: unknown }).n) }
          : { ok: false, error: "need n" },
    };
    expect(parseToolInput(tool, '{"n":"7"}')).toEqual({ ok: true, value: 7 });
    expect(parseToolInput(tool, '{"id":"1"}')).toEqual({
      ok: false,
      error: "invalid arguments for get_order: need n",
    });
  });

  test("a throwing tool becomes an error result, and a structured result passes through", async () => {
    const boom: KernelTool = {
      ...jsonTool(),
      execute: async () => Promise.reject(new Error("db down")),
    };
    expect(await runTool(boom, '{"id":"1"}', ctx)).toEqual({
      content: "tool get_order failed: Error: db down",
      isError: true,
    });
    const err: KernelTool = {
      ...jsonTool(),
      execute: async () => ({ content: "no such order", isError: true }),
    };
    expect(await runTool(err, '{"id":"1"}', ctx)).toEqual({
      content: "no such order",
      isError: true,
    });
  });
});

describe("Zod adapter (Zod 4 core, R10)", () => {
  const input = z.object({ id: z.string(), qty: z.number().int().default(1) });
  const seen: unknown[] = [];
  const tool = zodTool({
    name: "add_item",
    description: "Add an item",
    schema: input,
    run: async (value) => {
      seen.push(value);
      return "ok";
    },
  });
  const kernel = kernelToolOf(tool);

  test("parameters: the INPUT-side JSON Schema (draft 2020-12; a defaulted field optional)", () => {
    expect(tool.parameters).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        id: { type: "string" },
        qty: {
          default: 1,
          type: "integer",
          minimum: -9007199254740991,
          maximum: 9007199254740991,
        },
      },
      required: ["id"],
    });
    expect(kernel.parameters).toBe(tool.parameters);
  });

  test("validates and transforms through Zod (defaults applied); a type error is an error result", async () => {
    expect(await runTool(kernel, '{"id":"a"}', ctx)).toEqual({ content: "ok" });
    expect(seen).toEqual([{ id: "a", qty: 1 }]);
    const bad = await runTool(kernel, '{"id":"a","qty":1.5}', ctx);
    expect(bad.isError).toBe(true);
    expect(bad.content).toStartWith("invalid arguments for add_item: ");
    expect(seen).toHaveLength(1);
  });

  test("a classic Zod 3 schema is refused loudly when the tool is defined", () => {
    expect(() =>
      zodTool({
        name: "old",
        description: "",
        schema: z3.object({ id: z3.string() }) as never,
        run: async () => "never",
      }),
    ).toThrow(DevkitUsageError);
  });
});

describe("validate inside the try (S3a)", () => {
  test("a throwing validate is an error result, never a rejection", async () => {
    const seen: unknown[] = [];
    const tool: KernelTool<{ id: string }> = {
      ...jsonTool(seen),
      validate: () => {
        throw new Error("validator bug");
      },
    };
    expect(await runTool(tool, '{"id":"1"}', ctx)).toEqual({
      content: "invalid arguments for get_order: Error: validator bug",
      isError: true,
    });
    expect(seen).toEqual([]);
  });
});
