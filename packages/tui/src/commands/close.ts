/**
 * `/close` is GONE (docs/eval/session-verbs.md D3): `/quit` ends the session and
 * leaves, and two names for one act was the problem. The word stays registered
 * only to ANSWER — one line, nothing closed, nothing quit — so a person typing
 * it is told, not quietly obeyed.
 */
import { warning } from "@tentacle/core";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "pushNotice">;

export const command = {
  name: "/close",
  description: "no longer exists — /quit ends the session and leaves",
  hidden: true as const,
  run: (ctx: Ctx): void => {
    ctx.pushNotice(warning("/close is now /quit: it ends this session and leaves"));
  },
};
