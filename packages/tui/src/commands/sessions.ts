/**
 * `/sessions` — the panel opens at once in its loading state, then shows the
 * daemon's list (no "current" session is captured here: it is read live when
 * rendered and used, R3-1). `/sessions <id>` switches straight to the session
 * an id or a unique prefix names (docs/feat/session-short-id.md D7), under the
 * same refusals as Enter in the panel.
 */
import { info } from "@tentacle/core";
import { sessionsPanel } from "../panel.ts";
import {
  sessionsArg,
  sessionsByRef,
  sessionsChoose,
  sessionsListError,
} from "../sessions-panel.ts";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<
  CommandContext,
  | "pushNotice"
  | "sessions"
  | "openPanel"
  | "switchTo"
  | "sessionRef"
  | "stateRef"
  | "busyCompacting"
  | "switchingRef"
>;

export const command = {
  name: "/sessions",
  description: "list this daemon's sessions and switch (/sessions <id>: switch to it)",
  run: (ctx: Ctx, raw = ""): void => {
    const sessions = ctx.sessions;
    if (!sessions) {
      ctx.pushNotice(info("Sessions aren't available on this runtime."));
      return;
    }
    const ref = sessionsArg(raw);
    if (ref === "") {
      ctx.openPanel(
        sessionsPanel(Date.now()),
        () => sessions.list().then((view) => sessionsPanel(Date.now(), view)),
        sessionsListError,
      );
      return;
    }
    void sessions.all().then(
      (view) => {
        const named = sessionsByRef(view, ref);
        if (named.kind === "notice") {
          ctx.pushNotice(named.text);
          return;
        }
        // Read LIVE after the list landed: a turn or a switch may have started
        // while it was read, and Enter's refusals must hold here too.
        const busy = ctx.stateRef.current.running || ctx.busyCompacting();
        const choice = sessionsChoose(
          named.entry,
          ctx.sessionRef.current?.sessionId ?? null,
          busy,
          ctx.switchingRef.current,
        );
        if (choice.kind === "refused") {
          ctx.pushNotice(choice.text);
        } else if (choice.kind === "stay") {
          ctx.pushNotice(info("Already in that session."));
        } else {
          ctx.switchTo(choice.id, choice.reopen);
        }
      },
      (error: unknown) => ctx.pushNotice(sessionsListError(error)),
    );
  },
};
