/** `/copy` — the last assistant reply to the clipboard. */
import { info, warning } from "@tentacle/core";
import { lastAssistantText } from "../commands.ts";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "pushNotice" | "stateRef" | "clipboard" | "onCopied">;

export const command = {
  name: "/copy",
  description: "copy the last assistant reply to the clipboard",
  run: (ctx: Ctx): void => {
    const text = lastAssistantText(ctx.stateRef.current.items);
    if (!text) {
      ctx.pushNotice(info("No assistant reply to copy yet"));
      return;
    }
    // Success is the status bar's line (D14), never a transcript notice.
    void ctx.clipboard(text).then(
      () => ctx.onCopied?.(text.length),
      () => ctx.pushNotice(warning("Couldn't copy", "no clipboard here")),
    );
  },
};
