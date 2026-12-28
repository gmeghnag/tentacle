import type { LoopStopReason } from "../loop.ts";
import type { StopReason } from "./types.ts";

/** The loop's stop → the public one. A token budget is never offered; if it is hit anyway, `max_rounds`. */
export function stopOf(reason: LoopStopReason): StopReason {
  switch (reason) {
    case "end_turn":
    case "cancelled":
      return reason;
    case "max_iterations":
    case "max_token_budget":
      return "max_rounds";
  }
}
