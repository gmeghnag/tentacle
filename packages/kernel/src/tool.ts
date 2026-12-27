/**
 * A tool the kernel can advertise and run (docs/feat/tentacle-devkit.md S1).
 *
 * JSON Schema first: `parameters` is what the model receives, verbatim.
 * Validation is the tool's own `validate` (a Zod schema plugs in through the
 * `./zod` adapter); without one, the input must be a JSON object carrying the
 * schema's top-level `required` keys. Every failure is an error RESULT, never a
 * throw, so a bad call becomes feedback to the model (as tentacle's
 * `ToolRegistry.execute` does).
 */
import type { JsonSchema, ToolDefinition } from "./model.ts";

export type ToolValidation<I> =
  | { readonly ok: true; readonly value: I }
  | { readonly ok: false; readonly error: string };

export interface KernelToolContext {
  readonly signal: AbortSignal;
  readonly toolCallId: string;
}

export interface KernelToolResult {
  readonly content: string;
  readonly isError?: true;
}

export interface KernelTool<I = unknown> {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
  validate?(input: unknown): ToolValidation<I>;
  execute(input: I, ctx: KernelToolContext): Promise<string | KernelToolResult>;
}

/** What the model is told the tool is. */
export function toolDefinition(tool: KernelTool): ToolDefinition {
  return { name: tool.name, description: tool.description, parameters: tool.parameters };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The schema-only check: a JSON object with every top-level `required` key. */
function checkRequired(parameters: JsonSchema, input: unknown): ToolValidation<unknown> {
  if (!isObject(input)) {
    return { ok: false, error: "arguments must be a JSON object" };
  }
  const required = Array.isArray(parameters.required) ? parameters.required : [];
  const missing = required.filter((key) => typeof key === "string" && !(key in input));
  return missing.length > 0
    ? { ok: false, error: `missing required: ${missing.join(", ")}` }
    : { ok: true, value: input };
}

/** Parse `rawArguments` (the model's JSON string; empty = `{}`) and validate it. */
export function parseToolInput<I>(tool: KernelTool<I>, rawArguments: string): ToolValidation<I> {
  let parsed: unknown;
  try {
    parsed = rawArguments.trim() === "" ? {} : JSON.parse(rawArguments);
  } catch {
    return { ok: false, error: `invalid JSON arguments for ${tool.name}` };
  }
  const checked =
    tool.validate?.(parsed) ?? (checkRequired(tool.parameters, parsed) as ToolValidation<I>);
  return checked.ok
    ? checked
    : { ok: false, error: `invalid arguments for ${tool.name}: ${checked.error}` };
}

/** Parse, validate and run one call; every failure is an error result. */
export async function runTool<I>(
  tool: KernelTool<I>,
  rawArguments: string,
  ctx: KernelToolContext,
): Promise<KernelToolResult> {
  let input: ToolValidation<I>;
  try {
    input = parseToolInput(tool, rawArguments);
  } catch (error) {
    // A throwing validator is the tool's bug, still an error RESULT (S3a).
    return { content: `invalid arguments for ${tool.name}: ${String(error)}`, isError: true };
  }
  if (!input.ok) {
    return { content: input.error, isError: true };
  }
  try {
    const out = await tool.execute(input.value, ctx);
    return typeof out === "string" ? { content: out } : out;
  } catch (error) {
    return { content: `tool ${tool.name} failed: ${String(error)}`, isError: true };
  }
}
