/**
 * `/compact` — its own three guards (the mid-turn one is the review's MEDIUM 1:
 * compaction under a live turn would rewrite the history being streamed), then
 * the machinery, which is an App-level driver function (`startCompaction()`)
 * because it owns the compaction refs and later moves with S9a
 * (docs/feat/app-decomposition.md M5).
 */
import { info } from "@tentacle/core";
import type { CommandContext } from "./context.ts";

type Ctx = Pick<
  CommandContext,
  "pushNotice" | "sessionRef" | "stateRef" | "busyCompacting" | "startCompaction"
>;

export const command = {
  name: "/compact",
  description: "summarise the conversation to free up context",
  run: (ctx: Ctx): void => {
    const session = ctx.sessionRef.current;
    if (!session?.compact) {
      ctx.pushNotice(info("Compaction isn't available for this session."));
      return;
    }
    if (ctx.stateRef.current.running) {
      ctx.pushNotice(info("Can't compact while a turn is running."));
      return;
    }
    if (ctx.busyCompacting()) {
      ctx.pushNotice(info("A compaction is already running."));
      return;
    }
    // The notice is NOT pushed here: `startCompaction()` owns it, because it is
    // the half that knows the compaction actually began (its session-gone early
    // return must stay silent). Pushing it here too printed the line twice —
    // the review's MEDIUM 1, pinned by app-command-failure-arms.test.tsx.
    ctx.startCompaction();
  },
};
