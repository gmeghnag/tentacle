/**
 * One title call at a time, per daemon (docs/feat/auto-title-default.md
 * OD1/OD3). Pure: no I/O, no model, one timer.
 *
 * A local server often serves every session of the process, so a per-session
 * rule is not enough: a title call in one session must never queue behind — or
 * in front of — a real turn in another. Hence, in ONE place:
 *
 * - a turn (or a compaction) starting in ANY session aborts every title call,
 *   synchronously, before its own model call (`takeSlot`);
 * - a session whose call was aborted stays WANTED, and the next quiet moment
 *   restarts the first waiting one, in join order;
 * - nothing starts while a turn runs or another title call is in flight, and
 *   never inside the caller's synchronous stretch (the steering-window rule:
 *   `wake` only schedules one timer).
 *
 * The `SessionHost` owns one and hands it to its sessions; a session built
 * without one gets its own (structurally alone, which is the old behaviour).
 */

/** What the gate needs of a session; `HostedSession` is the implementer. */
export interface TitleGateMember {
  /** A turn or a compaction holds this session's slot. */
  readonly running: boolean;
  /** This session's title call is in flight. */
  readonly titling: boolean;
  /** This session wants a title at the next quiet moment. */
  readonly titleWanted: boolean;
  /** Abort the call in flight, synchronously. Not a failure. */
  abortTitle(): void;
  /** Start the waiting call if this session still may (it clears the wish). */
  startTitle(): void;
}

export class TitleGate {
  /** Insertion order = join order = who gets the next slot first. */
  private readonly members = new Set<TitleGateMember>();
  /** The one pending run (a macrotask); `null` = none scheduled. */
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Register a session; the returned function deregisters it (a close). */
  join(member: TitleGateMember): () => void {
    this.members.add(member);
    return () => {
      this.members.delete(member);
    };
  }

  /** The slot is taken: no title call survives it. Synchronous, all members. */
  takeSlot(): void {
    for (const member of this.members) {
      member.abortTitle();
    }
  }

  /** Quiet: no member runs a turn and no title call is in flight. */
  free(): boolean {
    for (const member of this.members) {
      if (member.running || member.titling) {
        return false;
      }
    }
    return true;
  }

  /**
   * Ask for a run on the next macrotask — outside the steering window — if
   * nothing is running then. One timer at a time; it re-reads the live state.
   */
  wake(): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.free()) {
        return;
      }
      for (const member of this.members) {
        if (!member.titleWanted) {
          continue;
        }
        member.startTitle();
        // It started: one call at a time (OD3). It DECLINED — a failure cap, a
        // session that may not, a model taken away — and drops its wish with
        // the decline, so the next waiting one goes in this same macrotask. A
        // decline must never strand the queue (Review round 1, F1/F2).
        if (member.titling) {
          return;
        }
      }
    }, 0);
  }
}
