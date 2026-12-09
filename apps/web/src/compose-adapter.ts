/**
 * The browser's queue, over the phone's pure `compose-queue.ts`
 * (docs/feat/web-app-chat.md §7-§8). One difference, and it is the point of
 * this module: `session/reclaim` is NOT on the web allowlist, so the page never
 * reclaims. `handBackStep` still decides which of MY returned rows go back in
 * the field (once: `handedBack`), but its reclaim list is DROPPED here — there
 * is no field for it in `QueueStep`. Another device's returned rows are listed
 * read-only (Take is a reclaim). The daemon keeps those rows under `returned`
 * until another device reclaims them; no text is lost or doubled.
 */
import type { QueueState } from "@tentacle/protocol";
import {
  type BubbleAction,
  type BubbleContext,
  type OwnIds,
  type PendingBubble,
  type QueuedRows,
  type ReturnedRow,
  addRow,
  bubbleActions,
  handBackStep,
  markAcked,
  onReject,
  pendingBubbles,
  returnedOthers,
  settleOwn,
  shownRows,
} from "../../mobile/src/compose-queue.ts";

export interface ComposeState {
  /** My rows not yet acked or listed by the daemon. */
  readonly local: QueuedRows;
  /** Ids this tab minted → the text typed here (memory only: a tab is one life). */
  readonly own: OwnIds;
  /** My returned ids already put back in the field. */
  readonly handedBack: ReadonlySet<string>;
  /** The daemon's last queue report. */
  readonly daemon: QueueState | undefined;
}

export const initialCompose: ComposeState = {
  local: [],
  own: new Map(),
  handedBack: new Set(),
  daemon: undefined,
};

/** What one queue report does: the next state, the text for the field, the banner. No reclaim. */
export interface QueueStep {
  readonly state: ComposeState;
  readonly giveText: string;
  readonly notice: string;
}

export interface ComposeView {
  readonly pending: readonly (PendingBubble & { readonly actions: readonly BubbleAction[] })[];
  /** Another device's returned rows: shown, never taken here. */
  readonly others: readonly ReturnedRow[];
}

/** Enter while a turn runs: the row shows at once, before the ack. */
export function queued(s: ComposeState, text: string, id: string): ComposeState {
  const own = new Map(s.own);
  own.set(id, text);
  return { ...s, local: addRow(s.local, text, id), own };
}

export function acked(s: ComposeState, id: string): ComposeState {
  return { ...s, local: markAcked(s.local, id) };
}

/** The enqueue was refused: the row goes, its text goes back to the field. */
export function rejected(
  s: ComposeState,
  id: string,
): { readonly state: ComposeState; readonly text: string } {
  const text = s.local.find((r) => r.id === id)?.text ?? "";
  return { state: { ...s, local: onReject(s.local, id, new Set()).rows }, text };
}

/** Edit / Cancel withdrew `ids` (`session/unqueue`). */
export function unqueued(s: ComposeState, ids: readonly string[]): ComposeState {
  const gone = new Set(ids);
  return { ...s, local: s.local.filter((r) => !gone.has(r.id)) };
}

export function onQueueState(s: ComposeState, q: QueueState, stoppedHere: boolean): QueueStep {
  const step = handBackStep({
    state: q,
    own: s.own,
    handedBack: s.handedBack,
    // Nothing is ever in flight: the page sends no reclaim (§8).
    reclaiming: new Set(),
    stoppedHere,
  });
  const own = settleOwn(
    s.own,
    q,
    s.local.map((r) => r.id),
  );
  return {
    state: { ...s, own, handedBack: step.handedBack, daemon: q },
    giveText: step.text,
    notice: step.notice,
  };
}

export function composeView(s: ComposeState, ctx: BubbleContext): ComposeView {
  const bubbles = pendingBubbles(shownRows(s.local, s.daemon, s.own));
  return {
    pending: bubbles.map((bubble) => ({ ...bubble, actions: bubbleActions(bubble, ctx) })),
    others: s.daemon ? returnedOthers(s.daemon, s.own) : [],
  };
}
