/**
 * `/remote-control` (docs/feat/remote-access.md RA5 D1) — one line, like `/move`:
 * the grammar (`parseRemoteControl`), the turn boundary (`hopStep`) and the whole
 * machine (build, plan, commit) are shared with `/move`; only the WORDS differ,
 * and they are `remote-control-view.ts`'s. This file hands the typed line over,
 * saying which of the two commands it is so the App picks the right parser.
 */
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "requestHop">;

export const command = {
  name: "/remote-control",
  description: "let your phones follow and drive this session (off · cancel)",
  run: (ctx: Ctx, raw: string): void => ctx.requestHop(raw, "remote-control"),
};
