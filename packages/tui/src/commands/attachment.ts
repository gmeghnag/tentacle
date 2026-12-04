/**
 * `/attachment <path>` — attach a FILE to the next message. Its body lives with
 * the attachments (`attachCommand`). Renamed from `/attach` by the owner
 * (docs/feat/session-verbs.md, promotion decisions): the word `attach` now means
 * "put this terminal on a live session", so the file one had to move — and
 * `/attach` answers «/attach is now /attachment» (`attach.ts`).
 */
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "attachCommand">;

export const command = {
  name: "/attachment",
  description: "attach a file (image, PDF) to your next message",
  run: (ctx: Ctx, raw: string): void => ctx.attachCommand(raw),
};
