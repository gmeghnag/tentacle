/**
 * The turn tap of the voice conversation mode (docs/feat/voice-tui-conversation.md):
 * a pure fold from the turn driver's `SessionEvent`s to the adapter's inputs, so
 * `streamTurn` only forwards them. One synthesised turn id per streamed turn.
 */
import type { SessionEvent } from "./state.ts";
import type { AdapterInput } from "./voice-conversation.ts";

export interface TapState {
  readonly turnId: string;
  readonly started: boolean;
}

export function tapStart(turnId: string): TapState {
  return { turnId, started: false };
}

/** The adapter inputs one event yields (in order), and the next tap state. */
export function tapEvent(
  tap: TapState,
  event: SessionEvent,
  own: boolean,
  atMs: number,
): { readonly tap: TapState; readonly inputs: readonly AdapterInput[] } {
  const inputs: AdapterInput[] = [];
  let next = tap;
  const relevant =
    event.type === "text" || event.type === "tool_start" || event.type === "turn_end";
  if (!tap.started && relevant) {
    inputs.push({ kind: "turnStarted", turnId: tap.turnId, own });
    next = { ...tap, started: true };
  }
  if (event.type === "text") {
    inputs.push({ kind: "text", turnId: tap.turnId, text: event.delta });
  } else if (event.type === "tool_start") {
    inputs.push({ kind: "toolStart", tool: event.name, atMs });
  } else if (event.type === "turn_end") {
    inputs.push({ kind: "turnEnded", turnId: tap.turnId });
  }
  return { tap: next, inputs };
}
