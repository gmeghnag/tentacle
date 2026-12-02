/**
 * The turn bracket's and the header title's reconciliation against the daemon's
 * own truth (docs/fix/mobile-stale-running.md): a turn that ended while this
 * phone was away (a backgrounded app, a daemon restart, a link nobody noticed
 * was dead) leaves `transcript.turn` open forever, and the title the route
 * carried forever, because both only ever move on a LIVE signal (a settled
 * stream, a live `onTitle` notice). Nothing compared them with the daemon.
 *
 * Pure and React-free (AGENTS §7): the controller wires it, this module decides.
 * The one read it is given is a `session/list` page taken at R
 * (`readIssuedAtSeq`), whose row for this session says `running` and `title`.
 *
 * The load-bearing premise, and why the guards below are exactly it: a read
 * issued at R that reports `running: false` proves that every turn whose bracket
 * was opened BEFORE R, and which has folded no event since R, is no longer
 * running daemon-side. A turn that starts after R opens a NEW bracket after R
 * (excluded by `openedAtSeq < readIssuedAtSeq`); a bracket that folds an event
 * after R is alive (excluded by `lastFoldSeq < readIssuedAtSeq`); and an own
 * prompt the daemon never acknowledged may simply not have arrived yet
 * (excluded by `acked`). Anything unproven is KEPT — never a silent clear on no
 * answer.
 */

/** The open bracket, as the fold holds it plus when it opened (a fold stamp). */
export interface ReconcileBracket {
  readonly turnId: string;
  /** This phone's own turn: its prompt may not have reached the daemon yet. */
  readonly own: boolean;
  /** The stamp the bracket opened at (a monotonic counter, never a clock). */
  readonly openedAtSeq: number;
}

/** The daemon's row for this session, as `session/list` reports it. */
export interface ReconcileRow {
  readonly running: boolean;
  readonly title: string;
}

export interface TurnReconcileInput {
  /** The bracket the fold holds now, or `null` (nothing to reconcile). */
  readonly bracket: ReconcileBracket | null;
  /** The stamp taken when the `session/list` read was ISSUED (R). */
  readonly readIssuedAtSeq: number;
  /**
   * The stamp of the LAST event folded for `bracket`'s turn (its own opening
   * stamp when it folded none): `>= readIssuedAtSeq` means the stream is alive.
   */
  readonly lastFoldSeq: number;
  /** The daemon is known to have taken this prompt (its ack, or a folded event). */
  readonly acked: boolean;
  /** This session's row from the read; `undefined` = off the page, or no answer. */
  readonly row: ReconcileRow | undefined;
}

export interface TurnReconcileDecision {
  /** The turn to close (with outcome `ended`), or `null` to keep it open. */
  readonly close: { readonly turnId: string } | null;
}

/** Decide whether the shown bracket is a turn the daemon says is over. */
export function reconcileTurn(input: TurnReconcileInput): TurnReconcileDecision {
  const keep: TurnReconcileDecision = { close: null };
  if (input.row === undefined || input.row.running) {
    return keep; // no answer, or the daemon says something runs
  }
  const bracket = input.bracket;
  if (bracket === null) {
    return keep;
  }
  if (bracket.openedAtSeq >= input.readIssuedAtSeq) {
    return keep; // opened at/after the read: the read cannot speak for it
  }
  if (input.lastFoldSeq >= input.readIssuedAtSeq) {
    return keep; // folded an event after the read: the stream is alive
  }
  if (bracket.own && !input.acked) {
    return keep; // our own prompt may not have reached the daemon yet
  }
  return { close: { turnId: bracket.turnId } };
}

export interface TitleReconcileInput {
  /** This session's row from the read; `undefined` = off the page, or no answer. */
  readonly row: { readonly title: string } | undefined;
  /** The stamp taken when the read was issued (R). */
  readonly readIssuedAtSeq: number;
  /** The stamp of the last LIVE title notice this screen applied (0 = none). */
  readonly noticeSeq: number;
}

/**
 * The daemon's word for "this session has no name yet" — the first line of a
 * fresh session, before any prompt names it (`packages/protocol/src/session.ts`,
 * `daemon/src/session-list.ts`). It is NOT a title: a read carrying it has no
 * news about what this screen shows.
 */
const DAEMON_UNTITLED = "(empty)";

/**
 * The title to show, or `null` to keep what is shown. A live notice that arrived
 * AFTER the read wins (the read is older news than the notice), and a row the
 * daemon has no name for says nothing (a session created on the phone keeps the
 * route's «(new)» until its first prompt names it).
 */
export function reconcileTitle(input: TitleReconcileInput): string | null {
  if (input.row === undefined) {
    return null;
  }
  if (input.noticeSeq > input.readIssuedAtSeq) {
    return null;
  }
  if (input.row.title.trim() === DAEMON_UNTITLED) {
    return null; // the daemon has no name for it yet: keep what is shown
  }
  return input.row.title;
}
