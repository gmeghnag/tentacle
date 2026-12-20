import { type Notice, info } from "@tentacle/core";
import type { AppRow } from "@tentacle/protocol";
/**
 * `/quit` (`/exit`) and `/clear` — the two ways this TUI ends something
 * (docs/feat/app-decomposition.md S8): the quit's decision and its
 * confirmation, the clear's step decision and refusals, and the reset that
 * really clears. Every DECISION stays where it was and stays pure —
 * `quitCommandStep` / `quitConfirmText` (`commands.ts`), `clearCommandStep` /
 * `clearErrorNotice` / `clearNoopNotice` (`clear-command.ts`),
 * `backgroundCount` / `backgroundNames` (`background-view.ts`) — and this hook
 * is the executor for them, owning nothing but the wiring.
 *
 * That is the §7 split, and it is why this hook holds NO state of its own: every
 * ref these three bodies touch is ALSO written or read by a driver this slice
 * does not own (Fable H1 — the 25 effects stay in `App`, in today's order: the
 * original 20 plus session-hop's 2 and pair's 2 + desktop-whole-pc's 1):
 *
 * - `exitPendingRef` — read by the turn's settle (`App`'s `streamTurn`: a quit
 *   asked for mid-turn exits there) and by the key snapshot (S3);
 * - `clearingRef` / `ownClearsRef` — written by the `watch` activity effect (a
 *   `history{clear}` releases the latch and zeroes the own count) and by
 *   `swapSession` (a session-link swap);
 * - `clearAfterTurnRef` — written here, taken by the turn's settle;
 * - `runClearRef` — the forward reference the turn's settle calls (stop-then-
 *   clear), assigned by `App` right after this hook returns;
 * - `stoppedHereRef` / `abortRef` / `sessionRef` / `stateRef` / `foreignRef` /
 *   `compactingRef` / the dock's `subagentsRef` + `jobRowsRef` — every one of
 *   them is shared with at least one layer `App` keeps.
 *
 * They arrive as port fields, the same way S4's `useMouse` takes `selectionRef`
 * and S6's `useAttachments` takes `uploadCtrlRef`: a ref is passed in, never
 * re-created here — so each read site keeps its identifier (Fable M1) and its
 * source (Fable H3: a ref read stays a ref read, so two keys with no render
 * between them behave exactly as today).
 *
 * This hook declares NO effect, so `App`'s effect list is untouched (H1).
 */
import { type MutableRefObject, useCallback } from "react";
import type { SessionController } from "./app-types.ts";
import { liveAppCount } from "./apps-view.ts";
import type { DockJobRow } from "./background-list.ts";
import { backgroundCount, backgroundNames } from "./background-view.ts";
import type { BackgroundAgentRow } from "./background-view.ts";
import { clearCommandStep, clearErrorNotice, clearNoopNotice } from "./clear-command.ts";
import { type QuitConfirmFacts, quitCommandStep } from "./commands.ts";
import type { ScheduleDockRow } from "./schedule-view.ts";
import type { DisplayState } from "./state.ts";

/**
 * A detached run's TUI (docs/fix/detach-live.md A2): `/quit` closes the
 * session for every TUI on it. The host counts the others and acts after Ink
 * unmounted; the App only reports what the user chose and what happened.
 *
 * It lives here, next to the executor that reads it (plan H4(1): a hook slice
 * takes its own types with it), and is re-exported from `App.tsx` and
 * `index.ts` exactly as before — so no importer moves.
 */
export interface RunQuit {
  /** Other live TUIs on this same session (laptop presence). */
  othersOnSession(): number;
  /** The user confirmed: this TUI's quit closes the session for all. */
  closeForAll(): void;
  /** Another TUI closed the session: this one leaves, nothing to save or delete. */
  closedElsewhere(reason: "closed" | "deleted" | "gone"): void;
}

/**
 * The narrow port the quit and the clear execute through: the App's own state,
 * setters, refs and callbacks. A port FIELD keeps its current identity rule
 * (Fable H2) — a `useCallback` keeps its dep array, a prop keeps being a prop,
 * a `useRef` object stays THE same object — and the callbacks below destructure
 * the fields and name them in deps, never `host`.
 */
export interface QuitClearHost {
  /** The live session (a clear's reset, a swap's target) and the display state. */
  readonly sessionRef: MutableRefObject<SessionController | null>;
  readonly stateRef: MutableRefObject<DisplayState>;
  /** What Esc/Ctrl+C aborts: the streamed turn's controller. */
  readonly abortRef: MutableRefObject<AbortController | null>;
  /** Another device's streamed turn, or null: its own state is not mine to stop. */
  readonly foreignRef: MutableRefObject<AbortController | null>;
  /** A quit asked for mid-turn: exit when the turn has settled (and was saved). */
  readonly exitPendingRef: MutableRefObject<boolean>;
  /**
   * This exit IS a typed quit: the App's exit wrapper ends a daemon-hosted
   * session then (`closeOnQuit`, docs/eval/session-verbs.md D3). Set here, by
   * the only place a `y`/a command decides to leave.
   */
  readonly quitExitRef: MutableRefObject<boolean>;
  /**
   * The `/quit` that left answered `y` to «close it for all»: what `closeOnQuit`
   * is told (`forAll`). Set with `quitExitRef`, by the same two exits.
   */
  readonly quitForAllRef: MutableRefObject<boolean>;
  /** A `/clear` of this TUI's is in flight; the wake gate reads it too. */
  readonly clearingRef: MutableRefObject<boolean>;
  /** How many of this TUI's cleared histories have not arrived yet (C6/L6a). */
  readonly ownClearsRef: MutableRefObject<number>;
  /** A clear waiting for the own turn it stopped to end (read by the settle). */
  readonly clearAfterTurnRef: MutableRefObject<boolean>;
  /** This TUI stopped the current turn itself (`handBackRows`' notice). */
  readonly stoppedHereRef: MutableRefObject<boolean>;
  /** `/compact`'s latch: a clear is refused while one holds the session. */
  readonly compactingRef: MutableRefObject<boolean>;
  /** The forward reference the turn's settle calls; `App` assigns it after this. */
  readonly runClearRef: MutableRefObject<(() => void) | null>;
  /** The dock's rows (S5): a quit counts the children and jobs it would lose. */
  readonly subagentsRef: MutableRefObject<readonly BackgroundAgentRow[] | undefined>;
  readonly jobRowsRef: MutableRefObject<readonly DockJobRow[] | undefined>;
  /**
   * The session's ARMED scheduled wakes (cron-tool S5, M6): a quit that CLOSES
   * the session ends them, so it asks first. Read at quit time, like the jobs'.
   */
  readonly schedulesRef: MutableRefObject<readonly ScheduleDockRow[] | undefined>;
  /** The published apps (session apps D10): a quit that closes takes them offline. */
  readonly appsRef: MutableRefObject<readonly AppRow[] | undefined>;
  /** `/quit`'s confirmation facts (the dialog's state is App's: it renders it). */
  readonly setQuitConfirm: (facts: QuitConfirmFacts | null) => void;
  /** A detached run's TUI: `/quit` closes for all, and `others` is asked live. */
  readonly runQuit: RunQuit | undefined;
  /** `connect`: quitting only detaches, so a job or a turn is not lost. */
  readonly detachOnQuit: boolean;
  /** The runtime's `/quit` ENDS a daemon-hosted session: called by the exit (`forAll` = confirmed). */
  readonly closeOnQuit: ((forAll: boolean) => void) | undefined;
  /**
   * How many OTHER clients are on the daemon-hosted session (the phone, a
   * `connect`): asked ONCE, before the quit decision, when this runtime has a
   * `closeOnQuit` — a `/quit` here ENDS the session and the person must know
   * (docs/feat/tui-detach.md's owner amendment). Absent → nothing is asked.
   */
  readonly othersOnSession?: () => Promise<number>;
  /**
   * That ONE answer, once it lands: null until it does. A PORT field like every
   * other ref here (S8's H1/M2): a latch created in this hook would be a second
   * source for a fact the App already owns the refs of.
   */
  readonly othersProbeRef: MutableRefObject<number | null>;
  /** A system line (`○`); a command's multi-line answer goes through `pushReply`. */
  readonly pushNotice: (notice: Notice) => void;
  readonly wakeIfPending: () => void;
  /** Quit the TUI (Ink's `useApp().exit`). */
  readonly exit: () => void;
  /**
   * docs/feat/session-hop-ux OD6: the session is being REPLACED, so a hop fact
   * about the old one (its place, its cwd) is dropped instead of riding the new
   * conversation's first prompt. Absent: nothing to drop.
   */
  readonly clearHopPending?: () => void;
}

/** What `App` names from this feature. The identifiers are the pre-S8 ones. */
export interface QuitClearLayer {
  /** `/quit`'s decision (`quitCommandStep`) and its `y` confirmation. */
  requestQuit(confirmed: boolean, closeForAll?: boolean): void;
  /** Ask the daemon to reset the conversation; the `history{clear}` replaces it. */
  runClear(): void;
  /** `/clear`'s step (`clearCommandStep`): its refusals and the hand-off. */
  requestClear(): void;
}

export function useQuitClear(host: QuitClearHost): QuitClearLayer {
  // Destructured so the callbacks' deps name FIELDS, never the port (Fable H2).
  const {
    sessionRef,
    stateRef,
    abortRef,
    foreignRef,
    exitPendingRef,
    quitExitRef,
    quitForAllRef,
    clearingRef,
    ownClearsRef,
    clearAfterTurnRef,
    stoppedHereRef,
    compactingRef,
    runClearRef,
    subagentsRef,
    jobRowsRef,
    schedulesRef,
    appsRef,
    setQuitConfirm,
    runQuit,
    detachOnQuit,
    closeOnQuit,
    othersOnSession,
    othersProbeRef,
    pushNotice,
    clearHopPending,
    wakeIfPending,
    exit,
  } = host;

  /**
   * `/quit` and `/exit`: the decision is `quitCommandStep`'s (A1); `confirmed`
   * is the `y` of its confirmation. Another device's turn is not mine to stop
   * on the way out (C4), but a run TUI's quit ends the session, so it stops
   * that one too. On a daemon-hosted session the count of other clients is
   * asked once first (`othersOnSession`): the dialog then names the phone it
   * would close the session under.
   */
  const decideQuit = useCallback(
    (confirmed: boolean, closeForAll: boolean): void => {
      const agents = backgroundCount(subagentsRef.current);
      // A running SHELL job dies with the session too (owner Q3 (a)) — but only a
      // quit that CLOSES it loses one, so a `connect` detach passes none.
      const jobs = detachOnQuit ? 0 : (jobRowsRef.current?.length ?? 0);
      // A scheduled wake lives in the SESSION (cron-tool D6): a quit that ends
      // it ends them all, and nobody would be left to be woken. A `connect`
      // quit only detaches, so the daemon keeps them armed.
      const scheduleIds = detachOnQuit ? [] : (schedulesRef.current ?? []).map((row) => row.id);
      // A published app goes offline with its session (session apps D9).
      const apps = detachOnQuit ? 0 : liveAppCount(appsRef.current);
      // The daemon's other clients (`othersOnSession`, and a run TUI's own count).
      const seen = Math.max(runQuit?.othersOnSession() ?? 0, othersProbeRef.current ?? 0);
      const others = confirmed ? 0 : seen;
      // «Close for all» is ONLY a `y` to a dialog that said another client was
      // attached — and that fact is the ANSWERED dialog's, never re-derived from
      // this hook's own ref (review round 4 MEDIUM 1: a stale probe made a `y` to
      // a child-only dialog send `session/close{}`).
      const forAll = confirmed && closeForAll;
      const step = quitCommandStep({
        running: stateRef.current.running,
        exitPending: exitPendingRef.current,
        foreign: foreignRef.current !== null,
        detaches: detachOnQuit,
        endsSession: runQuit !== undefined || closeOnQuit !== undefined,
        others,
        agents: confirmed ? 0 : agents,
        jobs: confirmed ? 0 : jobs,
        schedules: confirmed ? 0 : scheduleIds.length,
        apps: confirmed ? 0 : apps,
        confirmed,
      });
      if (step === "confirm") {
        setQuitConfirm({
          others,
          agents,
          jobs,
          ...(scheduleIds.length === 0 ? {} : { scheduleIds }),
          ...(apps === 0 ? {} : { apps }),
          ...(stateRef.current.running ? { turn: true } : {}),
          names: backgroundNames(subagentsRef.current),
        });
        return;
      }
      if (step === "exit") {
        // A typed quit: the App's exit wrapper ends a daemon-hosted session
        // (`closeOnQuit`, docs/feat/session-verbs.md D3) before leaving.
        quitExitRef.current = true;
        quitForAllRef.current = forAll;
        exit();
        return;
      }
      // The same, for the exit the settle runs once the stopped turn is saved.
      quitExitRef.current = true;
      quitForAllRef.current = forAll;
      exitPendingRef.current = true;
      pushNotice(
        info(
          "Stopping the turn so it is saved before exiting",
          "/quit or Ctrl+C again to quit now",
        ),
      );
      abortRef.current?.abort();
    },
    // Every ref here is a STABLE object (the App's own `useRef`) arriving as a
    // port field: naming them keeps the identity rule (Fable H2) and never
    // re-creates this callback.
    [
      abortRef,
      appsRef,
      closeOnQuit,
      detachOnQuit,
      exit,
      exitPendingRef,
      foreignRef,
      jobRowsRef,
      othersProbeRef,
      pushNotice,
      quitExitRef,
      quitForAllRef,
      runQuit,
      schedulesRef,
      setQuitConfirm,
      stateRef,
      subagentsRef,
    ],
  );

  /**
   * The ONE entry point `/quit`, `/exit`, the dialog's `y` and Ctrl+C use. A
   * daemon-hosted session is asked about its OTHER clients ONCE, before the
   * decision (docs/feat/tui-detach.md's owner amendment): the probe is async, the
   * decision is not, so the answer lands in `othersProbeRef` and the decision
   * runs again. A failed probe answers 0 — the close then stays `ifLast`.
   */
  const requestQuit = useCallback(
    (confirmed: boolean, closeForAll = false): void => {
      // Probed on EVERY unconfirmed request: a phone may attach after the last one.
      if (!confirmed && othersOnSession !== undefined) {
        void othersOnSession().then(
          (count) => {
            othersProbeRef.current = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
            decideQuit(false, false);
          },
          () => {
            othersProbeRef.current = 0;
            decideQuit(false, false);
          },
        );
        return;
      }
      decideQuit(confirmed, closeForAll);
    },
    [decideQuit, othersOnSession, othersProbeRef],
  );

  /**
   * Ask the daemon to reset the conversation (docs/feat/clear-keeps-jobs.md).
   * The transcript is replaced by the `history{clear}` activity, never here; a
   * refusal changes nothing and says so. Nothing escapes: both settle paths are
   * guarded (a throw in a void promise would be an unhandled rejection).
   */
  const runClear = useCallback((): void => {
    const session = sessionRef.current;
    if (!session) {
      return;
    }
    // Called ON the session: under `connect` this is the `RemoteSession` CLASS
    // instance, whose `clear` reads `this` (`this.openForReset()`) — a method
    // taken off the object and called alone loses `this`
    // (docs/fix/clear-connect-unbound.md).
    const clear = session.clear.bind(session);
    clearingRef.current = true;
    // OD6: the conversation being dropped may have had a hop fact pending; the
    // new one must not be told "you are in <the old place>". (A ref read at call
    // time, like every other seam here: it is not a render value.)
    clearHopPending?.();
    // The open a reset needs comes FIRST (review M1): it can ATTACH a session
    // another device keeps live, and that attach's snapshot is a
    // `history{reason: null}` — which releases the latch and zeroes the
    // own-clear count. Arming the count before it made my own `/clear` look like
    // another device's ("cleared on another device"). The latch still goes up
    // first: it also gates the wake a clear must delay.
    const send = (): void => {
      clearingRef.current = true;
      ownClearsRef.current += 1;
      let call: Promise<unknown>;
      try {
        call = clear();
      } catch (error) {
        call = Promise.reject(error);
      }
      void call.then(
        (result) => {
          try {
            if (sessionRef.current !== session) {
              return;
            }
            // The answer comes BEFORE the cleared history (the barrier makes the
            // client read a snapshot): the latch stays up until the `history`
            // activity applies it (review H2) — it wakes from there. Only a clear
            // that did nothing (no session open yet: `{0, 0}`, no history coming)
            // lets go here (review L6b) — and, with a chat on screen, says so
            // (docs/fix/clear-silent-noop.md: a silent no-op is a §7 drop).
            const r = result as { before?: number; after?: number } | undefined;
            if (r?.before === 0 && r.after === 0) {
              clearingRef.current = false;
              if (ownClearsRef.current > 0) {
                ownClearsRef.current -= 1;
              }
              const noop = clearNoopNotice({
                before: 0,
                after: 0,
                // A conversation on screen: any prompt or tool row. A fresh
                // session's welcome line is neither, so it stays quiet.
                chatShown: stateRef.current.items.some(
                  (i) => i.kind === "user" || i.kind === "tool",
                ),
              });
              if (noop !== null) {
                pushNotice(noop);
              }
              wakeIfPending();
            }
          } catch {
            // Nothing to do: the cleared chat arrives through the history activity.
          }
        },
        (error: unknown) => {
          try {
            if (sessionRef.current === session) {
              const message = error instanceof Error ? error.message : String(error);
              clearingRef.current = false;
              // A dropped link ("not retried") may have landed: its history (a
              // replay or a snapshot) is then still MINE — keep the count (L6a);
              // a snapshot (`reason: null`) zeroes it. Any other error replaced nothing.
              if (!/not retried/i.test(message) && ownClearsRef.current > 0) {
                ownClearsRef.current -= 1;
              }
              pushNotice(clearErrorNotice(message));
              // The gate held a wake back: nothing else would start it (review H2d).
              wakeIfPending();
            }
          } catch {
            // Nothing to do: the notice is a courtesy.
          }
        },
      );
    };
    // Settles only once the attach snapshot (if any) has been applied: the
    // bookkeeping above is armed after it, never before (review M1).
    void Promise.resolve(session.openForReset?.()).then(
      () => {
        if (sessionRef.current === session) {
          send();
        }
      },
      (error: unknown) => {
        try {
          if (sessionRef.current === session) {
            // Nothing was armed: the count was never raised here.
            clearingRef.current = false;
            pushNotice(clearErrorNotice(error instanceof Error ? error.message : String(error)));
            // The gate held a wake back: nothing else would start it (H2d).
            wakeIfPending();
          }
        } catch {
          // Nothing to do: the notice is a courtesy.
        }
      },
    );
  }, [clearingRef, clearHopPending, ownClearsRef, pushNotice, sessionRef, stateRef, wakeIfPending]);

  /**
   * `/clear`'s step (docs/feat/app-decomposition.md M5): the refusals, the
   * latch and the stop-then-clear hand-off. The decision is
   * `clearCommandStep`'s; this only carries it out.
   */
  const requestClear = useCallback((): void => {
    const step = clearCommandStep({
      running: stateRef.current.running,
      ownTurn: foreignRef.current === null,
      compacting: compactingRef.current,
      clearing: clearingRef.current,
    });
    if (step === "busy") {
      pushNotice(info("A /clear is already running"));
    } else if (step === "compacting") {
      pushNotice(info("Can't clear while a compaction is running"));
    } else if (step === "stop_then_clear" && abortRef.current) {
      // Stop the own turn like Esc; the clear runs when it has settled.
      clearAfterTurnRef.current = true;
      stoppedHereRef.current = true;
      abortRef.current.abort();
    } else {
      // Another device's running turn: the daemon answers TurnInProgress.
      runClearRef.current?.();
    }
  }, [
    abortRef,
    clearAfterTurnRef,
    clearingRef,
    compactingRef,
    foreignRef,
    pushNotice,
    runClearRef,
    stateRef,
    stoppedHereRef,
  ]);

  return { requestQuit, runClear, requestClear };
}
