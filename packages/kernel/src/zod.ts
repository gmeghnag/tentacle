/**
 * `@tentacle/kernel/zod` — a Zod schema as a kernel tool (docs/feat/tentacle-devkit.md
 * S1). Zod and `zod-to-json-schema` are OPTIONAL peers: only this subpath loads
 * them; the kernel entry never does (`test/web-runtime.test.ts`). The JSON Schema
 * is derived exactly as tentacle's `ToolRegistry.definitions` does it
 * (`target: "openApi3"`).
 */
import type { ZodType, ZodTypeDef } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { JsonSchema } from "./model.ts";
import type { KernelTool, KernelToolContext, KernelToolResult } from "./tool.ts";

export interface ZodToolSpec<I> {
  readonly name: string;
  readonly description: string;
  readonly schema: ZodType<I, ZodTypeDef, unknown>;
  execute(input: I, ctx: KernelToolContext): Promise<string | KernelToolResult>;
}

export function zodTool<I>(spec: ZodToolSpec<I>): KernelTool<I> {
  return {
    name: spec.name,
    description: spec.description,
    parameters: zodToJsonSchema(spec.schema, { target: "openApi3" }) as JsonSchema,
    validate(input) {
      const result = spec.schema.safeParse(input);
      return result.success
        ? { ok: true, value: result.data }
        : { ok: false, error: result.error.message };
    },
    execute: (input, ctx) => spec.execute(input, ctx),
  };
}
