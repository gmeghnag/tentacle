import { info } from "@tentacle/core";
import { pairRequestStep } from "../pair-view.ts";
/**
 * `/pair` (docs/feat/remote-access-pair.md S1.5) — pair a phone from inside THIS
 * TUI. One line, like `/remote-control`: the refusals are `pair-view.ts`'s words
 * (`pairRequestStep`), and the window itself is `usePairView`'s, driven from App.
 *
 * It is NOT session-mutating (it never starts a turn), so it is allowed mid-turn.
 * The confirm it raises is answered by a key on THIS computer only: it never goes
 * through the permission broker (OD3/P2), so auto-accept cannot add a device.
 */
import type { CommandContext } from "./context.ts";

type Ctx = Pick<CommandContext, "pairAvailable" | "hopBusy" | "requestPair" | "pushNotice">;

export const command = {
  name: "/pair",
  description: "pair a phone with this project (scan the code, compare, y)",
  run: (ctx: Ctx): void => {
    const step = pairRequestStep({ hasFeed: ctx.pairAvailable, hopBusy: ctx.hopBusy() });
    if (step.kind === "line") {
      ctx.pushNotice(info(step.text));
      return;
    }
    ctx.requestPair();
  },
};
