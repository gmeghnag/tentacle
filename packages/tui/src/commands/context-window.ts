/**
 * `/context` — the context window: configured · server · in use, and the fill
 * (docs/feat/context-exhaustion-s2.md D6). Read fresh from the daemon; an older
 * daemon (no `window`) → the window this TUI knows, server unknown.
 */
import { describeContextWindow } from "../context-window-view.ts";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "pushNotice" | "sessionRef" | "contextTokens" | "contextWindow">;

export const command = {
  name: "/context",
  description: "show the context window: configured · server · in use",
  run: (ctx: Ctx): void => {
    const session = ctx.sessionRef.current;
    const window = ctx.contextWindow();
    const fallback = (): void =>
      ctx.pushNotice(`Context — ${describeContextWindow(undefined, ctx.contextTokens(), window)}`);
    if (session?.context === undefined) {
      fallback();
      return;
    }
    void session.context().then(
      (open) => {
        // An answer for a session the view has since left is dropped.
        if (ctx.sessionRef.current !== session) {
          return;
        }
        const used = ctx.contextTokens() ?? open.used;
        ctx.pushNotice(`Context — ${describeContextWindow(open.window, used, window)}`);
      },
      () => {
        if (ctx.sessionRef.current === session) {
          fallback();
        }
      },
    );
  },
};
