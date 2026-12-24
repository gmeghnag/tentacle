// <protocol:bump imports>
import { step as step45 } from "./decision-guard.ts";
/**
 * The registry: protocol number → the step that translates INTO it from the
 * number below (docs/feat/protocol-n-minus-1.md D2/D10). `bun run protocol:bump`
 * writes the lines between the markers when it assigns a number to a
 * `protocol.d/` note (a note names its step `compat/<slug>.ts`, which exports
 * `step`); `bun run release` refuses when it does not cover
 * `(MIN_PROTOCOL_VERSION, PROTOCOL_VERSION]` and asks to prune what is at or
 * below `MIN_PROTOCOL_VERSION`. Never edited by hand.
 */
import type { WireStep } from "./types.ts";
// </protocol:bump imports>

export const STEPS: Readonly<Record<number, WireStep>> = {
  // <protocol:bump steps>
  45: step45,
  // </protocol:bump steps>
};
