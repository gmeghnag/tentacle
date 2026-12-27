/**
 * `defineTool` (docs/feat/tentacle-devkit.md S3a). A `Tool` is a stateless
 * descriptor; its `KernelTool` lives in a module-level `WeakMap`, so a tool
 * that `defineTool` did not make is a `DevkitUsageError` at `runAgent`.
 */
import type { KernelTool } from "../tool.ts";
import { DevkitUsageError } from "./errors.ts";
import { registerTool } from "./registry.ts";
import type { Tool, ToolSpec } from "./types.ts";

/** A tool the model may call: JSON Schema `parameters`, an optional `validate`, and `run`. */
export function defineTool<I = unknown>(spec: ToolSpec<I>): Tool {
  if (typeof spec.name !== "string" || spec.name === "" || typeof spec.run !== "function") {
    throw new DevkitUsageError("defineTool: a tool needs a name and a run function");
  }
  const validate = spec.validate;
  const kernel: KernelTool<I> = {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    ...(validate !== undefined ? { validate: (input: unknown) => validate.call(spec, input) } : {}),
    execute: async (input, ctx) => {
      const out = await spec.run(input, ctx);
      if (typeof out === "string") {
        return out;
      }
      return out.isError === true
        ? { content: out.content, isError: true }
        : { content: out.content };
    },
  };
  const tool: Tool = Object.freeze({
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
  });
  return registerTool(tool, kernel as KernelTool);
}
