/** `/tools` — the session's built-in tools, what each costs the context, and on/off (docs/feat/tool-toggles.md D7). */
import { info, unavailableHere } from "@tentacle/core";
import { toolsListError } from "../commands.ts";
import { toolsPanel } from "../panel.ts";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "pushNotice" | "sessionRef" | "openPanel">;

export const command = {
  name: "/tools",
  description: "built-in tools: what each costs the context — and on/off for this session",
  run: (ctx: Ctx): void => {
    const session = ctx.sessionRef.current;
    if (!session?.tools) {
      ctx.pushNotice(info(unavailableHere("the tool list")));
      return;
    }
    const list = session.tools.bind(session);
    ctx.openPanel(
      toolsPanel(),
      () => list().then((result) => toolsPanel(result.tools, result.unavailable)),
      toolsListError,
    );
  },
};
