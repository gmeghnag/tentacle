/** `/mcp` — the servers' reachability and their tools, as a panel. */
import { info, unavailableHere } from "@tentacle/core";
import { mcpStatusError } from "../commands.ts";
import { mcpPanel } from "../panel.ts";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "pushNotice" | "mcpStatus" | "openPanel">;

export const command = {
  name: "/mcp",
  description: "MCP servers: reachability, tools — and on/off for this session",
  run: (ctx: Ctx): void => {
    const mcpStatus = ctx.mcpStatus;
    if (!mcpStatus) {
      ctx.pushNotice(info(unavailableHere("MCP status")));
      return;
    }
    ctx.openPanel(
      mcpPanel(),
      () => mcpStatus().then((servers) => mcpPanel(servers)),
      mcpStatusError,
    );
  },
};
