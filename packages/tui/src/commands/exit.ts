/**
 * `/quit` (`/exit` is gone) — END the session and leave; `requestQuit`
 * decides (`quitCommandStep`): exit, ask first, or stop the turn and exit when
 * it has settled. `/close` used to be a second name for this act
 * (docs/eval/session-verbs.md D3): it now answers with one line instead.
 */
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "requestQuit">;

export const command = {
  name: "/quit",
  description: "end this session and quit",
  run: (ctx: Ctx): void => ctx.requestQuit(false),
};
