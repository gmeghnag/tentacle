/** `/attach <path>` — its own body lives with the attachments (`attachCommand`). */
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "attachCommand">;

export const command = {
  name: "/attach",
  description: "attach a file (image, PDF) to your next message",
  run: (ctx: Ctx, raw: string): void => ctx.attachCommand(raw),
};
