/**
 * `/detach` (docs/feat/tui-detach.md) — one line, like `/remote-control`: the
 * grammar (`parseDetach`), the place/mode table (`detachStep`) and the whole
 * machine (build, plan, commit) are shared with `/move`; the difference is a
 * spec flag and what happens after it settles (the TUI exits). This file only
 * hands the typed line over.
 */
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "requestDetach">;

export const command = {
  name: "/detach",
  description: "leave this session behind, without ending it (cancel)",
  run: (ctx: Ctx, raw: string): void => ctx.requestDetach(raw),
};
