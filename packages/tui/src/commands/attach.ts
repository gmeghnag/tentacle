/**
 * `/attach` is GONE (docs/feat/session-verbs.md, owner decision): `attach` now
 * means "put this terminal on a live session" (`tentacle attach`), so the file
 * one is `/attachment`. The word stays registered only to ANSWER — one line,
 * nothing attached — so a person typing it is told, never silently obeyed.
 */
import { warning } from "@tentacle/core";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "pushNotice">;

export const command = {
  name: "/attach",
  description: "no longer exists — /attachment attaches a file to your next message",
  hidden: true as const,
  run: (ctx: Ctx): void => {
    ctx.pushNotice(
      warning("/attach is now /attachment: it attaches a file (image, PDF) to your next message"),
    );
  },
};
