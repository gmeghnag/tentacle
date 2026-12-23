/**
 * `/exit` is GONE (owner decision 2 of docs/feat/session-verbs.md): `/quit` is the
 * one name. Like `/close`, the word stays registered only to ANSWER — one line,
 * nothing closed, nothing quit — so a person typing it is told, not obeyed.
 */
import { warning } from "@tentacle/core";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "pushNotice">;

export const command = {
  name: "/exit",
  description: "no longer exists — /quit ends the session and leaves",
  hidden: true as const,
  run: (ctx: Ctx): void => {
    ctx.pushNotice(warning("/exit is now /quit: it ends this session and leaves"));
  },
};
