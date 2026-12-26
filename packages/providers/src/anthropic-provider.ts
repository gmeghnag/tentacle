// Moved to `@tentacle/kernel` (docs/feat/tentacle-devkit.md S1): this old path stays
// so deep imports keep resolving; removing it is its own task.
//
// BOUND (plan review round 2, nit 2): tentacle's provider treats its desktop
// frame tools as frames, with the desktop note, unless the config names others.
import { DESKTOP_FRAME_TOOL_NAMES } from "@tentacle/core";
import {
  type AnthropicProviderConfig,
  AnthropicProvider as KernelAnthropicProvider,
} from "@tentacle/kernel/internal/providers/anthropic";
import { desktopFrameNote } from "./images.ts";

export * from "@tentacle/kernel/internal/providers/anthropic";

export class AnthropicProvider extends KernelAnthropicProvider {
  constructor(config: AnthropicProviderConfig) {
    super({
      ...config,
      frameTools: config.frameTools ?? DESKTOP_FRAME_TOOL_NAMES,
      frameNote: config.frameNote ?? desktopFrameNote,
    });
  }
}
