/**
 * The screen's data feed (docs/feat/mobile-session-view.md 12c): what a session
 * YIELDS → the transcript fold's inputs. Pure, injected, React-free (AGENTS §7):
 * `SessionScreen.tsx` only calls `activity`/`ownTurn`, and this module decides
 * every bracket.
 *
 * The decision it owns is the TURN BRACKET (`turn_started` / `turn_ended`),
 * which the fold cannot make for itself: a `RemoteSession` streams a turn's
 * `SessionEvent`s and closes the stream, but only the consumer knows whether the
 * turn ENDED (a `turn_end` event arrived), was CANCELLED (its end says so), was
 * CUT (the stream closed with no end event — a link loss, F8/F9) or was LOST
 * (the stream threw). A wrong outcome is a lie in the transcript ("that turn was
 * interrupted" over a turn that ended), so it is decided here, once:
 *
 * - a `turn` ACTIVITY (another device's turn, or one already running at attach)
 *   opens a FOREIGN bracket, then feeds its events; its `cancel()` is kept for
 *   the composer's Stop (decision 15, F10);
 * - this phone's own `send()` opens an OWN bracket the same way, so a turn folds
 *   identically whichever device started it — F10's whole point;
 * - an end `reason` of `cancelled` is CANCELLED; any other end reason is ENDED;
 * - a stream that closed with NO `turn_end` was INTERRUPTED (a re-attach's
 *   resync replaces the rows, F8);
 * - a stream that THREW is LOST (`TURN_LOST_NOTICE`) — unless what it threw was
 *   the client's `TurnFailedError`, the ONE throw the daemon STATED as a model
 *   failure: that one shows the model's own error (docs/fix/mobile-turn-error.md).
 */
import type { SessionActivity, SessionEvent } from "@tentacle/client";
import { TurnFailedError } from "@tentacle/client";
import type { AttachmentRef } from "@tentacle/protocol";
import { type ErrorShape, errorShape } from "./app-log.ts";
import type { QueueTrace } from "./queue-trace.ts";
import { createBatcher, createSlicer } from "./stream-batch.ts";
import {
  type LocalPhoto,
  type State,
  type TranscriptInput,
  type TurnOutcome,
  apply,
} from "./transcript.ts";

/**
 * A turn end's reason, derived from the client's OWN union rather than by naming
 * `@tentacle/agent`'s `AgentStopReason`: the app package must not reference the
 * agent at all (plan P8 — the TUI's `resume.ts` pulling it at runtime is exactly
 * what this slice avoids).
 */
type StopReason = Extract<SessionEvent, { readonly type: "turn_end" }>["reason"];

/** What a turn's stream said about how it ended. */
export interface TurnEndFacts {
  /** A `turn_end` event arrived: the daemon stated the turn's end. */
  readonly ended: boolean;
  /** Its `reason`, when one arrived. */
  readonly reason?: StopReason;
  /** The stream threw instead of closing (a cut link, a failed send). */
  readonly threw?: true;
  /**
   * The stream threw the client's `TurnFailedError`: the DAEMON stated this turn
   * failed on the model (`turn_end{stopReason:"error"}`), so the phone shows its
   * words instead of «the stream was lost» (docs/fix/mobile-turn-error.md).
   * Every other throw leaves this absent and stays LOST.
   */
  readonly failed?: { readonly message: string };
  /**
   * What a throwing stream threw, as the log may carry it: the error CLASS and
   * its numeric code, never its message (`app-log.ts` `errorShape`; F16). Carried
   * to the `turn-end` trace line so a device capture names the next LOST
   * stream's trigger — the notice alone cannot, and the notification path's
   * words are not ours (docs/fix/mobile-stream-lost-repeat.md, slice 2).
   */
  readonly cause?: ErrorShape;
}

/** The outcome to fold for a stream that closed: one of the five, never guessed. */
export function turnOutcome(facts: TurnEndFacts): TurnOutcome {
  // A real cut wins even over a stated failure: nothing reached the phone.
  if (facts.threw === true) {
    return "lost";
  }
  if (facts.failed !== undefined) {
    return "failed";
  }
  if (facts.ended !== true) {
    return "interrupted";
  }
  return facts.reason === "cancelled" ? "cancelled" : "ended";
}

/** The `cancel` of a foreign turn, as the composer's Stop needs it. */
export interface ForeignTurn {
  readonly turnId: string;
  cancel(): void;
}

export interface SessionFeedDeps {
  /** The fold state, read fresh at each input (a captured copy loses an update). */
  readonly state: () => State;
  /**
   * One folded input: hand back the new state. `cause` is `"stream"` when the
   * input was a streamed text/reasoning delta — the screen may coalesce the
   * re-render those cause (docs/fix/mobile-fan-jank-device.md); every other
   * input is shown at once.
   */
  readonly put: (next: State, cause?: "stream") => void;
  /** The foreign turn now stoppable (the composer's Stop), or null when none runs. */
  readonly setForeign: (turn: ForeignTurn | null) => void;
  /**
   * The history was REPLACED (a `/clear`, a resync, a `history_reset`): what the
   * fold just dropped took the measured context fill with it, and the figure the
   * daemon counted at open described that same chat — so it must be asked
   * again, not left on the header's bar (the TUI's `forgetContextFill` +
   * `askContext`, `packages/tui/src/useSessionLink.ts:350-353`; Review round 1,
   * MEDIUM 2). The fold owns the RULE, the caller owns the request.
   */
  readonly onHistoryReplaced?: () => void;
  /**
   * The turn bracket CLOSED (any outcome). The TUI clears its rows there
   * (`packages/tui/src/queued.ts` `onTurnEnd`) because it has no daemon list;
   * this frontend's rows ARE the daemon's full `queued` report, which the turn's
   * end already re-sends, so nothing is cleared here
   * (docs/fix/mobile-queued-stuck.md) — only the DIAGNOSTIC reads it: the rows
   * the composer still shows the moment the turn is over.
   */
  readonly onTurnClosed?: () => void;
  /**
   * The queue-diagnosis trace (docs/fix/mobile-queued-stuck.md). This module is
   * the one place a TURN BRACKET opens and closes, so the turn's own lines are
   * emitted here — a screen-side diff of the folded state would have to guess
   * the outcome the bracket already decided.
   */
  readonly trace?: QueueTrace;
  /**
   * The RECEIPT clock of a live row (epoch ms; docs/fix/mobile-open-at-end.md,
   * slice B). Called when the fold CREATES a row — a prompt, the first delta of
   * a message, a tool call — and never on an upsert, so a streaming message's
   * time is when it started arriving. Absent (a unit fold): no live row carries a
   * time; history rows always take the daemon's.
   */
  readonly now?: () => number;
  /**
   * The ingestion budget's clock and timer (docs/feat/mobile-ui-fluidity-s6.md):
   * a backlog is folded in slices, yielding between them. Absent (a unit feed):
   * every event folds as it is read.
   */
  readonly slice?: {
    readonly clock: () => number;
    readonly schedule: (fn: () => void, ms: number) => () => void;
  };
  /**
   * One event of `turnId`'s stream was folded (docs/fix/mobile-stale-running.md):
   * the stamp the bracket's reconcile compares with its read. A stream that
   * folded anything after the `session/list` read was issued is ALIVE, so its
   * bracket is never closed.
   */
  readonly onTurnFold?: (turnId: string) => void;
  /**
   * The daemon ACKED `turnId`'s prompt (the own send's `accepted`). The
   * reconcile never closes an own bracket whose prompt is not yet acked: the
   * daemon may not have seen it at all when its `running: false` was read.
   */
  readonly onTurnAcked?: (turnId: string) => void;
}

/**
 * This phone's own prompt (owner B4). The client never re-delivers the
 * sender's prompt ("our own prompt is already on screen", `remote-session.ts`),
 * so the feed draws it once the daemon took it: at its ACK (`accepted`), else at
 * the stream's FIRST event — the ack can come long before the first event (a
 * model still thinking: docs/fix/mobile-chat-glitches.md, bug 2). A refusal
 * before the ack gives the words back to the field and leaves no row. A stream
 * whose first event IS that prompt (a reset replay) is not doubled.
 */
export interface OwnPrompt {
  readonly text: string;
  readonly attachments?: readonly AttachmentRef[];
  /**
   * The LOCAL copy of each ref this phone just uploaded (fix/mobile-media-live
   * item 2): the only pixels that exist for a fresh send — the daemon has no
   * read-back method (`thumbnails.ts:19-25`). Absent for a text-only prompt, an
   * outbox retry whose copies are gone, and any ref from another device.
   */
  readonly photos?: readonly LocalPhoto[];
  /**
   * The attached files' row labels (`[pdf: report.pdf]`), docs/feat/pdf-read.md
   * D7: the compose half knows their NAMES, and that is all it knows — the page
   * count is the daemon's fact and never travels back on the turn. A PDF-only
   * prompt ("" + these) IS a row: the labels alone say what was asked.
   */
  readonly documents?: readonly string[];
}

export interface SessionFeed {
  /** Fold one session-level activity (`history`, `turn`, `closed`). */
  activity(activity: SessionActivity): void;
  /** Open an OWN bracket, feed `events`, and close the bracket with its outcome.
   * Rejects with the stream's error once its LOST outcome is folded: a caller
   * that owns the turn must see a refusal (12c F13 / 13d F7). `accepted`
   * resolves at the daemon's ack: the prompt is drawn then (once). */
  ownTurn(
    turnId: string,
    events: AsyncIterable<SessionEvent>,
    prompt?: OwnPrompt,
    accepted?: Promise<void>,
  ): Promise<void>;
  /**
   * A send-now's SUCCESSOR turn (own; its prompt is the daemon's `user_message`,
   * never drawn here). Its bracket opens only once every stream this feed is
   * folding has closed: the request is acked while the cancelled turn still
   * streams its end, and one transcript holds ONE turn bracket at a time — the
   * old turn's `turn_ended` must never close the new one
   * (docs/fix/mobile-queued-stuck.md (b)). The events wait, buffered, in the
   * client meanwhile.
   */
  successorTurn(turnId: string, events: AsyncIterable<SessionEvent>): Promise<void>;
  /** A stream this feed already folded ended (`link` drops flush nothing: events are immediate). */
  link(up: boolean): void;
  /**
   * Stop folding `turnId`'s stream, because the daemon already reported the turn
   * over (docs/fix/mobile-stale-running.md). Its remaining events and its own end
   * put NOTHING (a late `turn_end` must not speak for a turn this feed stopped
   * watching), its GATE SLOT is released at once so a queued stream proceeds, the
   * stream is `return()`-ed (best effort: only asked), and the fold's promise
   * settles, so a successor turn is not left waiting on a stream that ended.
   */
  abandon(turnId: string): void;
}

/**
 * Arrival order across the budget's yields. A stream that yielded mid-backlog is
 * BEHIND: events it had already received (its `turn_end` maybe among them) are
 * still unread, and the yield lets a later input in. Whatever arrives meanwhile
 * WAITS, and is let through in arrival order, one per task, so a stream it opens
 * drains (or falls behind itself) before the next one is applied.
 */
function createGate(slice: SessionFeedDeps["slice"]) {
  let behind = 0;
  const waiting: (() => void)[] = [];
  let pumping = false;
  const pump = (): void => {
    if (slice === undefined || pumping || behind > 0 || waiting.length === 0) {
      return;
    }
    pumping = true;
    slice.schedule(() => {
      pumping = false;
      if (behind === 0) {
        waiting.shift()?.();
      }
      pump();
    }, 0);
  };
  /** Run `input` now, or after everything that arrived before it. */
  const run = (input: () => void): void => {
    if (behind === 0 && waiting.length === 0) {
      input();
    } else {
      waiting.push(input);
    }
  };
  return {
    run,
    /** `run` for a stream's fold: its promise settles as the fold's does. */
    stream: (start: () => Promise<void>): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        run(() => {
          start().then(resolve, reject);
        });
      }),
    fellBehind(): void {
      behind += 1;
    },
    caughtUp(): void {
      behind -= 1;
      pump();
    },
  };
}

type Gate = ReturnType<typeof createGate>;

/**
 * One stream's ingestion budget (docs/feat/mobile-ui-fluidity-s6.md). A live
 * stream waits between its events and each folds at once. A BACKLOG is drained
 * with no wait: once it has folded for a slice the loop yields to the event
 * loop, and from there prose is held and merged until the budget, a type switch,
 * a non-prose event, the stream's end — or, once the backlog drains into
 * silence, the next task — releases it. From its first yield until it drains or
 * ends, the stream is behind (`createGate`).
 */
function createPace(
  slice: NonNullable<SessionFeedDeps["slice"]>,
  fold: (event: SessionEvent) => void,
  gate: Gate,
) {
  const slicer = createSlicer();
  // Never released by time: see `createBatcher`.
  const batcher = createBatcher(Number.POSITIVE_INFINITY);
  let backlog = false;
  /** Cancels the armed flush of held prose; null when none is armed. */
  let deferred: (() => void) | null = null;
  const release = (): void => {
    deferred?.();
    deferred = null;
    for (const held of batcher.flush()) {
      fold(held);
    }
  };
  let behind = false;
  const caughtUp = (): void => {
    if (behind) {
      behind = false;
      gate.caughtUp();
    }
  };
  /**
   * Arm the next task's flush. It can only run once the loop is parked on an
   * empty queue (a yield cancels it first): what is held is folded, so a delta
   * never waits for the NEXT event, and the stream is live again.
   */
  const arm = (): void => {
    deferred ??= slice.schedule(() => {
      deferred = null;
      release();
      backlog = false;
      slicer.reset();
      caughtUp();
    }, 0);
  };
  return {
    arrive(): void {
      slicer.arrive(slice.clock());
    },
    release,
    /** The stream ended, however it did (its bracket is closed): nothing is unread. */
    end(): void {
      release();
      caughtUp();
    },
    /** Deal with one event. A promise back: the slice is spent, await it (a yield). */
    take(event: SessionEvent): Promise<void> | null {
      if (!backlog) {
        fold(event);
      } else {
        for (const out of batcher.push(event, 0)) {
          fold(out);
        }
        if (batcher.pending()) {
          arm();
        }
      }
      if (!slicer.done(slice.clock())) {
        return null;
      }
      release();
      backlog = true;
      slicer.reset();
      if (!behind) {
        behind = true;
        gate.fellBehind();
      }
      return new Promise<void>((resolve) => {
        slice.schedule(() => {
          // Armed even with nothing held: the drain may have nothing left.
          arm();
          resolve();
        }, 0);
      });
    },
  };
}

/**
 * One delta of a stream, folded in arrival order. The returned promise REJECTS
 * with the stream's own error (after the outcome is folded): a caller that owns
 * the turn has to see a refusal (`TurnInProgress` before the ack) to give the
 * person's text back (12c F13 / 13d F7), and swallowing it here is what made a
 * refused send vanish. A foreign turn's caller ignores it (`activity`): nothing
 * of ours is at stake there.
 */
function foldStream(
  deps: SessionFeedDeps,
  gate: Gate,
  turnId: string,
  own: boolean,
  stream: AsyncIterable<SessionEvent>,
  prompt?: OwnPrompt,
  accepted?: Promise<void>,
  /** Handed the fold's `abandon` (the feed keeps it by turn id). */
  register?: (abandon: () => void) => void,
): Promise<void> {
  deps.put(apply(deps.state(), { type: "turn_started", turnId, own }));
  deps.trace?.({ kind: "turn-start", turnId, own });
  /** The stream was stopped by the screen (the daemon says its turn is over). */
  let abandoned = false;
  /** Resolves the fold's promise early; see `abandon`. */
  let wake: (() => void) | null = null;
  const stopped = new Promise<void>((resolve) => {
    wake = resolve;
  });
  // Held explicitly so `abandon` can ask the producer to stop: `for await`
  // hides the iterator.
  const iterator = stream[Symbol.asyncIterator]();
  /**
   * The receipt time of a row this fold CREATES (slice B). `apply` only stamps a
   * row it creates, so an upsert (a later delta of the same message) keeps the
   * time it first had — the whole point of passing it per input.
   */
  const now = (): number | undefined =>
    deps.now?.(); /** The own prompt, drawn once at the ack or the first event (null once drawn or skipped). */
  let pending: OwnPrompt | null =
    prompt !== undefined &&
    (prompt.text !== "" ||
      (prompt.attachments?.length ?? 0) > 0 ||
      (prompt.documents?.length ?? 0) > 0)
      ? prompt
      : null;
  const drawPrompt = (first: SessionEvent | null): void => {
    if (pending === null || abandoned) {
      return;
    }
    const own = pending;
    pending = null;
    if (first?.type === "user_message" && first.text === own.text) {
      return;
    }
    deps.put(
      apply(
        deps.state(),
        {
          // `own_prompt`, not `user_message`: this one carries the phone's LOCAL
          // files too, so the bubble draws the photo it just sent (item 2).
          type: "own_prompt",
          text: own.text,
          ...(own.attachments !== undefined && own.attachments.length > 0
            ? { attachments: own.attachments }
            : {}),
          ...(own.photos !== undefined && own.photos.length > 0 ? { photos: own.photos } : {}),
          ...(own.documents !== undefined && own.documents.length > 0
            ? { documents: own.documents }
            : {}),
        } as TranscriptInput,
        now(),
      ),
    );
  };
  /** The bracket closed: a late ack draws nothing after the turn's end. */
  let closed = false;
  void accepted?.then(() => {
    deps.onTurnAcked?.(turnId);
    if (!closed) {
      drawPrompt(null);
    }
  });
  const finish = (facts: TurnEndFacts): void => {
    if (abandoned) {
      return; // the screen already closed it: a late end puts nothing
    }
    closed = true;
    const outcome = turnOutcome(facts);
    deps.put(
      apply(deps.state(), {
        type: "turn_ended",
        turnId,
        outcome,
        ...(facts.failed === undefined ? {} : { message: facts.failed.message }),
      }),
    );
    deps.trace?.({
      kind: "turn-end",
      turnId,
      outcome,
      ...(facts.cause === undefined ? {} : { cause: facts.cause }),
    });
    deps.onTurnClosed?.();
    if (!own) {
      deps.setForeign(null);
    }
  };
  /** One event (or a backlog's merged prose) into the transcript. */
  const fold = (event: SessionEvent): void => {
    if (abandoned) {
      return;
    }
    deps.onTurnFold?.(turnId);
    // The receipt clock: a row this event CREATES takes it (a delta that only
    // extends an existing row keeps that row's own time). A `history_reset`
    // ignores it — its rows take the daemon's `times`.
    deps.put(
      apply(deps.state(), event as TranscriptInput, now()),
      event.type === "text" || event.type === "reasoning" ? "stream" : undefined,
    );
    if (event.type === "history_reset") {
      // The reset REPLACED the history mid-turn: its fill is gone with it.
      deps.onHistoryReplaced?.();
    }
  };
  const pace = deps.slice === undefined ? null : createPace(deps.slice, fold, gate);
  /**
   * The screen stopped this fold (docs/fix/mobile-stale-running.md): nothing it
   * still receives is folded, its suspended fold gets its gate slot back NOW
   * (closing the bracket alone would leave a queued stream waiting behind it),
   * the producer is asked to stop, and the fold's promise SETTLES — a stream the
   * feed no longer folds must not keep a successor turn waiting behind it.
   */
  const abandon = (): void => {
    if (abandoned) {
      return;
    }
    abandoned = true;
    closed = true;
    pace?.end();
    // Best effort, never awaited: an async generator queues `return` behind a
    // pending `next`, so the settle below is what actually ends the fold here.
    void Promise.resolve(iterator.return?.(undefined)).catch(() => {});
    wake?.();
  };
  register?.(abandon);
  const loop = (async () => {
    let ended = false;
    let reason: StopReason | undefined;
    try {
      while (true) {
        const step = await iterator.next();
        if (step.done === true) {
          break;
        }
        const event = step.value;
        pace?.arrive();
        drawPrompt(event);
        if (event.type === "turn_end") {
          ended = true;
          reason = event.reason;
        }
        if (pace === null) {
          fold(event);
          continue;
        }
        const pause = pace.take(event);
        if (pause !== null) {
          await pause;
        }
      }
      pace?.release();
    } catch (error) {
      // The stream threw: its outcome can never arrive (`remote-session.ts`
      // `fail`). A link that died is said as LOST, never as a silent stop
      // (F8/F19); a turn the DAEMON stated as failed on the model is the one
      // exception — the client raises THAT one as `TurnFailedError`, so the
      // phone shows the real error instead of «the stream was lost»
      // (docs/fix/mobile-turn-error.md). The error still reaches whoever awaited
      // this, which is how a refusal gets its text back. What a backlog still
      // held arrived BEFORE the end.
      pace?.release();
      finish(
        error instanceof TurnFailedError
          ? { ended: false, failed: { message: error.message }, cause: errorShape(error) }
          : { ended: false, threw: true, cause: errorShape(error) },
      );
      pace?.end();
      throw error;
    }
    finish(ended ? { ended, ...(reason === undefined ? {} : { reason }) } : { ended: false });
    pace?.end();
  })();
  // An abandoned fold's loop can still wake and throw: the race holds both, so
  // nothing is an unhandled rejection and the caller sees the fold settle.
  return Promise.race([loop, stopped]);
}

export function createSessionFeed(deps: SessionFeedDeps): SessionFeed {
  /** Every stream being folded now, settled either way (`successorTurn` waits on them). */
  const folding = new Set<Promise<void>>();
  const track = (fold: Promise<void>): Promise<void> => {
    const settled = fold.then(
      () => {},
      () => {},
    );
    folding.add(settled);
    void settled.then(() => folding.delete(settled));
    return fold;
  };
  const gate = createGate(deps.slice);
  /** Fold one stream, in its turn: at once unless something is ahead of it. */
  const inOrder = (start: () => Promise<void>): Promise<void> => track(gate.stream(start));
  /** How each running turn's fold can be stopped, by turn id (the reconcile's `abandon`). */
  const abandoners = new Map<string, () => void>();
  /**
   * `inOrder`, keeping the fold's `abandon` reachable by turn id. Dropped when
   * the fold settles, unless a newer fold of the same turn took the slot.
   */
  const inOrderTurn = (
    turnId: string,
    start: (register: (abandon: () => void) => void) => Promise<void>,
  ): Promise<void> => {
    let mine: (() => void) | null = null;
    const done = inOrder(() =>
      start((abandon) => {
        mine = abandon;
        abandoners.set(turnId, abandon);
      }),
    );
    void done
      .catch(() => {})
      .then(() => {
        if (mine !== null && abandoners.get(turnId) === mine) {
          abandoners.delete(turnId);
        }
      });
    return done;
  };
  const applyActivity = (activity: Exclude<SessionActivity, { kind: "turn" }>): void => {
    switch (activity.kind) {
      case "history":
        deps.trace?.({
          kind: "history",
          reason: activity.reason,
          messages: activity.messages.length,
        });
        deps.put(
          apply(deps.state(), {
            type: "history",
            messages: activity.messages,
            ...(activity.times ? { times: activity.times } : {}),
            reason: activity.reason,
          }),
        );
        // `context_reset` APPENDS (the chat those figures described is still
        // on screen) and `compact` keeps it, saying so once. Anything else
        // (null, `clear`) REPLACED what was shown, so the context figure is
        // about a conversation that no longer exists.
        if (activity.reason === null || activity.reason === "clear") {
          deps.onHistoryReplaced?.();
        }
        return;
      case "job_end":
        deps.put(apply(deps.state(), { type: "job_end", exit: activity.exit }, deps.now?.()));
        return;
      case "closed":
        deps.put(apply(deps.state(), { type: "closed", reason: activity.reason }));
        // The session is over: nothing foreign is stoppable any more.
        deps.setForeign(null);
        return;
    }
  };
  return {
    activity(activity) {
      if (activity.kind !== "turn") {
        gate.run(() => applyActivity(activity));
        return;
      }
      // Its failure is folded as LOST inside `foldStream`; nothing of OURS
      // comes back to the field, so the rejection is not for a caller here.
      void inOrderTurn(activity.turnId, (register) => {
        const turn: ForeignTurn = { turnId: activity.turnId, cancel: activity.cancel };
        deps.setForeign(turn);
        return foldStream(
          deps,
          gate,
          activity.turnId,
          false,
          activity.events,
          undefined,
          undefined,
          register,
        );
      }).catch(() => {});
    },
    ownTurn: (turnId, events, prompt, accepted) =>
      inOrderTurn(turnId, (register) =>
        foldStream(deps, gate, turnId, true, events, prompt, accepted, register),
      ),
    successorTurn: (turnId, events) =>
      track(
        Promise.all([...folding]).then(() =>
          inOrderTurn(turnId, (register) =>
            foldStream(deps, gate, turnId, true, events, undefined, undefined, register),
          ),
        ),
      ),
    abandon(turnId) {
      abandoners.get(turnId)?.();
    },
    // About now, not about any place in the transcript: never waits.
    link(up) {
      deps.trace?.({ kind: "link", state: up ? "up" : "down" });
      deps.put(apply(deps.state(), { type: "link", status: up ? "up" : "down" }));
    },
  };
}
