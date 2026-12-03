/** `/copy` — the last assistant reply to the clipboard. */
import { info, warning } from "@tentacle/core";
import { lastAssistantText } from "../commands.ts";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "pushNotice" | "stateRef" | "clipboard">;

export const command = {
  name: "/copy",
  description: "copy the last assistant reply to the clipboard",
  run: (ctx: Ctx): void => {
    const text = lastAssistantText(ctx.stateRef.current.items);
    if (!text) {
      ctx.pushNotice(info("No assistant reply to copy."));
      return;
    }
    void ctx.clipboard(text).then(
      () => ctx.pushNotice(info("Copied last reply to the clipboard.")),
      () => ctx.pushNotice(warning("Clipboard unavailable.")),
    );
  },
};
