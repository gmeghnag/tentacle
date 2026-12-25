/**
 * Which plain tools need arguments, derived from their OWN schemas
 * (docs/fix/guard-sees-full-action.md, code review round 2). The laptop uses
 * it for an ask from an older daemon, which carries no `args`: for a tool that
 * needs arguments the guard would decide on the title alone, so that ask is
 * the person's; a tool with genuinely no arguments still reaches the guard.
 * Pure: no tool is run, only its schema is read.
 */
import type { Tool, ToolArgumentsNeed } from "@tentacle/core";
import { builtinTools } from "./builtins.ts";
import { createContextResetTool } from "./context-reset.ts";
import { SCHEDULE_CREATE_TOOL_NAME, scheduleCreateInput } from "./schedule.ts";
import { WORKLOAD_SHELL_TOOL_NAME, workloadShellSchema } from "./workload-shell.ts";

type Schema = Pick<Tool, "inputSchema">["inputSchema"];

/**
 * `"none"` only for a tool with GENUINELY no arguments: an object schema that
 * declares no property at all (and accepts `{}`). Optional properties still
 * carry the action (`schedule_create`'s prompt), so they read `"required"`,
 * as does any other shape or a throw.
 */
export function argumentsNeedOf(schema: Schema): "none" | "required" {
  try {
    const shape = (schema as { shape?: unknown }).shape;
    const declared =
      shape !== null && typeof shape === "object" ? Object.keys(shape as object).length : -1;
    return declared === 0 && schema.safeParse({}).success ? "none" : "required";
  } catch {
    return "required";
  }
}

/**
 * The laptop's table over the host tools it knows (the built-ins and the other
 * ask-level tools of this package), plus `extra`. A tool it does not know (an
 * MCP tool of a pod, a newer tool) is `"unknown"`: the person decides.
 */
export function laptopToolArguments(
  extra: readonly { readonly name: string; readonly inputSchema: Schema }[] = [],
): (tool: string) => ToolArgumentsNeed {
  const known: { readonly name: string; readonly inputSchema: Schema }[] = [
    ...builtinTools,
    createContextResetTool() as unknown as Tool,
    { name: WORKLOAD_SHELL_TOOL_NAME, inputSchema: workloadShellSchema },
    { name: SCHEDULE_CREATE_TOOL_NAME, inputSchema: scheduleCreateInput },
    ...extra,
  ];
  const table = new Map(known.map((t) => [t.name, argumentsNeedOf(t.inputSchema)]));
  return (tool) => table.get(tool) ?? "unknown";
}
