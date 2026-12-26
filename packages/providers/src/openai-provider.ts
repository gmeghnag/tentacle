// Moved to `@tentacle/kernel` (docs/feat/tentacle-devkit.md S1): this old path stays
// so deep imports keep resolving; removing it is its own task.
//
// BOUND (plan review round 2, nit 2): tentacle's provider treats its desktop
// frame tools as frames, with the desktop note, unless the config names others.
import { DESKTOP_FRAME_TOOL_NAMES } from "@tentacle/core";
import {
  OpenAIProvider as KernelOpenAIProvider,
  type OpenAIProviderConfig,
} from "@tentacle/kernel/internal/providers/openai";
import { desktopFrameNote } from "./images.ts";

export * from "@tentacle/kernel/internal/providers/openai";

export class OpenAIProvider extends KernelOpenAIProvider {
  constructor(config: OpenAIProviderConfig) {
    super({
      ...config,
      frameTools: config.frameTools ?? DESKTOP_FRAME_TOOL_NAMES,
      frameNote: config.frameNote ?? desktopFrameNote,
    });
  }
}
