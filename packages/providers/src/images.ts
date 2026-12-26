// Moved to `@tentacle/kernel` (docs/feat/tentacle-devkit.md S1): this old path stays
// so deep imports keep resolving; removing it is its own task.
//
// BOUND (plan review round 2, nit 2): the kernel's frame-tool default is none;
// tentacle's selection functions keep its desktop frame tools as the default.
import { DESKTOP_FRAME_TOOL_NAMES } from "@tentacle/core";
import * as kernel from "@tentacle/kernel/internal/providers/images";

export * from "@tentacle/kernel/internal/providers/images";

/** `selectToolImageIds`, desktop frame tools bound. */
export function selectToolImageIds(
  messages: Parameters<typeof kernel.selectToolImageIds>[0],
  keep?: number,
  desktopKeep?: number,
  frameTools: readonly string[] = DESKTOP_FRAME_TOOL_NAMES,
): ReturnType<typeof kernel.selectToolImageIds> {
  return kernel.selectToolImageIds(messages, keep, desktopKeep, frameTools);
}

/** `selectToolImages`, desktop frame tools bound. */
export function selectToolImages(
  messages: Parameters<typeof kernel.selectToolImages>[0],
  keep?: number,
  desktopKeep?: number,
  frameTools: readonly string[] = DESKTOP_FRAME_TOOL_NAMES,
): ReturnType<typeof kernel.selectToolImages> {
  return kernel.selectToolImages(messages, keep, desktopKeep, frameTools);
}

/** `selectRequestImages`, desktop frame tools bound. */
export function selectRequestImages(
  messages: Parameters<typeof kernel.selectRequestImages>[0],
  keep: number,
  toolKeep: number,
  maxImageBytes: number,
  budget?: kernel.RequestImageBudget,
  frameTools: readonly string[] = DESKTOP_FRAME_TOOL_NAMES,
): kernel.RequestImageSelection {
  return kernel.selectRequestImages(messages, keep, toolKeep, maxImageBytes, budget, frameTools);
}

/** `buildImageOptions`, desktop frame tools bound. */
export function buildImageOptions(
  request: Parameters<typeof kernel.buildImageOptions>[0],
  limits: Parameters<typeof kernel.buildImageOptions>[1],
  toolKeep?: number,
  budget?: kernel.RequestImageBudget,
  frameTools: readonly string[] = DESKTOP_FRAME_TOOL_NAMES,
): Promise<kernel.ImageBuildOptions> {
  return kernel.buildImageOptions(request, limits, toolKeep, budget, frameTools);
}

/** `resolveImages`, desktop frame tools bound. */
export function resolveImages(
  req: Parameters<typeof kernel.resolveImages>[0],
  keep?: number,
  maxImageBytes?: number,
  toolKeep?: number,
  budget?: kernel.RequestImageBudget,
  frameTools: readonly string[] = DESKTOP_FRAME_TOOL_NAMES,
): Promise<kernel.ResolvedImages> {
  return kernel.resolveImages(req, keep, maxImageBytes, toolKeep, budget, frameTools);
}
