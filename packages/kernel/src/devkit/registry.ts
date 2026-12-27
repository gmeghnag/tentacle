/**
 * What the opaque public `Model` and `Tool` stand for (docs/feat/tentacle-devkit.md
 * S3a): module-level `WeakMap`s, so the public types never name a kernel type.
 * Kept apart from the factories so no public `.d.ts` reaches this file (and
 * through it `model.ts` / `tool.ts`): the API report's closure allowlist.
 */
import type { ModelProvider } from "../model.ts";
import type { KernelTool } from "../tool.ts";
import { DevkitUsageError } from "./errors.ts";
import type { Model, Tool } from "./types.ts";

const providers = new WeakMap<Model, ModelProvider>();
const kernelTools = new WeakMap<Tool, KernelTool>();

export function registerModel(provider: ModelProvider, id: string): Model {
  const model: Model = Object.freeze({ id });
  providers.set(model, provider);
  return model;
}

export function registerTool(tool: Tool, kernel: KernelTool): Tool {
  kernelTools.set(tool, kernel);
  return tool;
}

/** The provider behind a factory-made `Model`. */
export function providerOf(model: Model): ModelProvider {
  const provider = typeof model === "object" && model !== null ? providers.get(model) : undefined;
  if (provider === undefined) {
    throw new DevkitUsageError(
      "runAgent: this model was not made by createOpenAICompatible or createAnthropic",
    );
  }
  return provider;
}

/** The kernel tool behind a `defineTool`-made `Tool`. */
export function kernelToolOf(tool: Tool): KernelTool {
  const kernel = typeof tool === "object" && tool !== null ? kernelTools.get(tool) : undefined;
  if (kernel === undefined) {
    throw new DevkitUsageError(`runAgent: tool ${String(tool?.name)} was not made by defineTool`);
  }
  return kernel;
}
