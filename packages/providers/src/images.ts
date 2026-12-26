// Moved to `@tentacle/kernel` (docs/feat/tentacle-devkit.md S1): this old path stays
// so deep imports keep resolving; removing it is its own task.
//
// BOUND (plan review round 2, nit 2; S1 review finding 2): the kernel knows no
// desktop — no frame tools by default, generic names (`MAX_FRAMES`,
// `framesOmitted`) and a generic note. Tentacle's functions here keep the desktop
// scope's defaults, names and words, byte for byte as before the move.
import { DESKTOP_FRAME_TOOL_NAMES } from "@tentacle/core";
import * as kernel from "@tentacle/kernel/internal/providers/images";

export * from "@tentacle/kernel/internal/providers/images";

/** Tentacle's name for the kernel's frame budget (the desktop frames). */
export { MAX_FRAMES as MAX_DESKTOP_FRAMES } from "@tentacle/kernel/internal/providers/images";

/** The desktop scope's note on an omitted frame (its tools, its words). */
export function desktopFrameNote(label: string): string {
  return `[image omitted: only the newest ${kernel.MAX_FRAMES} desktop frames are sent — take a new desktop_shot if you need one — ${label}]`;
}

/** Tentacle's image options: the kernel's, the omitted frames also as `desktopOmitted`. */
export type ImageBuildOptions = kernel.ImageBuildOptions & {
  readonly desktopOmitted?: ReadonlySet<string>;
};

/** Tentacle's selection: the kernel's, the omitted frames also as `desktopOmitted`. */
export type RequestImageSelection = kernel.RequestImageSelection & {
  readonly desktopOmitted: Set<string>;
};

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
): ReturnType<typeof kernel.selectToolImages> & { readonly desktopOmitted: Set<string> } {
  const out = kernel.selectToolImages(messages, keep, desktopKeep, frameTools);
  return { ...out, desktopOmitted: out.framesOmitted };
}

/** `selectRequestImages`, desktop frame tools bound. */
export function selectRequestImages(
  messages: Parameters<typeof kernel.selectRequestImages>[0],
  keep: number,
  toolKeep: number,
  maxImageBytes: number,
  budget?: kernel.RequestImageBudget,
  frameTools: readonly string[] = DESKTOP_FRAME_TOOL_NAMES,
): RequestImageSelection {
  const out = kernel.selectRequestImages(
    messages,
    keep,
    toolKeep,
    maxImageBytes,
    budget,
    frameTools,
  );
  return { ...out, desktopOmitted: out.framesOmitted };
}

/** `buildImageOptions`, desktop frame tools and note bound. */
export async function buildImageOptions(
  request: Parameters<typeof kernel.buildImageOptions>[0],
  limits: Parameters<typeof kernel.buildImageOptions>[1],
  toolKeep?: number,
  budget?: kernel.RequestImageBudget,
  frameTools: readonly string[] = DESKTOP_FRAME_TOOL_NAMES,
  frameNote: (label: string) => string = desktopFrameNote,
): Promise<ImageBuildOptions> {
  const out = await kernel.buildImageOptions(
    request,
    limits,
    toolKeep,
    budget,
    frameTools,
    frameNote,
  );
  return out.framesOmitted === undefined ? out : { ...out, desktopOmitted: out.framesOmitted };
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

/** `toolResultImages`, the desktop note bound; reads `desktopOmitted` as `framesOmitted`. */
export function toolResultImages(
  m: Parameters<typeof kernel.toolResultImages>[0],
  options: ImageBuildOptions,
): ReturnType<typeof kernel.toolResultImages> {
  const framesOmitted = options.framesOmitted ?? options.desktopOmitted;
  return kernel.toolResultImages(m, {
    frameNote: desktopFrameNote,
    ...options,
    ...(framesOmitted === undefined ? {} : { framesOmitted }),
  });
}
