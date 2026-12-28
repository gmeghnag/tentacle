/**
 * `@tentacle-so/devkit/zod` — a Zod 4 schema as a devkit tool
 * (docs/feat/tentacle-devkit.md S3a, R10). Zod is an OPTIONAL peer: only this
 * subpath loads it (`zod/v4/core`, in zod ≥ 3.25 and zod 4); the façade never
 * does (`test/web-runtime.test.ts`). Built through `defineTool`, so it reaches
 * only the public surface.
 *
 * Zod-4-core schemas only (they carry `_zod`): zod 4's `import { z } from
 * "zod"`, or zod 3.25's `import { z } from "zod/v4"`. A classic v3 schema is
 * refused LOUDLY when the tool is defined, never turned into a bad schema.
 * The JSON Schema is the INPUT side (`io: "input"`): what the model must
 * write, so a field with a `.default()` is optional to it.
 */
import { type $ZodType, type output, safeParse, toJSONSchema } from "zod/v4/core";
import { DevkitUsageError } from "./devkit/errors.ts";
import { defineTool } from "./devkit/tool.ts";
import type { JsonSchema, Tool, ToolContext, ToolOutput } from "./devkit/types.ts";

export interface ZodToolSpec<S extends $ZodType> {
  readonly name: string;
  readonly description: string;
  readonly schema: S;
  run(input: output<S>, ctx: ToolContext): Promise<ToolOutput>;
}

/** A tool whose parameters and validation come from one Zod 4 schema. */
export function zodTool<S extends $ZodType>(spec: ZodToolSpec<S>): Tool {
  const schema: unknown = spec.schema;
  if (typeof schema !== "object" || schema === null || !("_zod" in schema)) {
    throw new DevkitUsageError(
      "@tentacle-so/devkit/zod needs a Zod 4 schema: take z from zod/v4 (zod ≥ 3.25) or zod (zod 4)",
    );
  }
  return defineTool<output<S>>({
    name: spec.name,
    description: spec.description,
    parameters: toJSONSchema(spec.schema, { io: "input" }) as JsonSchema,
    validate(input) {
      const result = safeParse(spec.schema, input);
      return result.success
        ? { ok: true, value: result.data as output<S> }
        : { ok: false, error: result.error.message };
    },
    run: (input, ctx) => spec.run(input, ctx),
  });
}
