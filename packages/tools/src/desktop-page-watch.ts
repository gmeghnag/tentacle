/**
 * The page check of a picture that is already RUNNING (feat/never-capture-origins):
 * a lease's live stream or a person's view was fine when it started, then that
 * browser went somewhere else. Every turn (1 s) asks again what each watched
 * browser window shows. What ends the picture:
 *
 * - a never-capture site or a browser's own page: the answer itself;
 * - a page nobody can name, or one still loading (what is drawn may be the page before):
 *   the SECOND answer in a row. A page that is loading has no address for a moment,
 *   and one miss must not close every view on every click;
 * - a helper that does not answer: {@link DESKTOP_PAGE_WATCH_WAIT} turns;
 * - whatever the mix, {@link DESKTOP_PAGE_WATCH_LIMIT} turns since the last page
 *   that was fine was asked about. This is the real bound: no page is streamed
 *   longer than that after it changed.
 *
 * Counted in turns, not in time, so a late timer never ends a healthy picture.
 * PURE but for the injected timer.
 */
import type { PageVerdict } from "@tentacle/core";

/** How often a running picture's page is asked again. */
export const DESKTOP_PAGE_WATCH_MS = 1_000;
/** Answers in a row that name no page and end the picture. */
export const DESKTOP_PAGE_WATCH_MISSES = 2;
/** Turns one question may go unanswered. */
export const DESKTOP_PAGE_WATCH_WAIT = 2;
/** Turns since the last fine answer was ASKED for: the most a changed page is shown. */
export const DESKTOP_PAGE_WATCH_LIMIT = 4;

/** Why a picture ended here: `LiveGoneDetail`'s and the view's `ended` words. */
export type PageWatchEnd = "never-page" | "page-unknown";

/**
 * Which of `page-unknown`'s cases it was: for the daemon's log, never the phone, and
 * never the address or the title. `no-address`: the page gave none, twice. `unreadable`:
 * the helper could not say. `no-answer`: it did not answer in time. `stale`: no fine
 * answer for too long, whatever the mix. `loading`: the page was still being drawn,
 * twice in a row.
 */
export type PageUnknownCause = "no-address" | "unreadable" | "no-answer" | "stale" | "loading";

export interface PageWatchOptions<Target> {
  /** What is watched NOW, by helper token. Empty → the timer stops. */
  readonly watched: () => ReadonlyMap<string, Target>;
  /** `signal` aborts once the picture ended: nobody waits for that answer. */
  readonly check: (
    target: Target,
    signal: AbortSignal,
  ) => Promise<PageVerdict | "loading" | undefined>;
  readonly end: (token: string, reason: PageWatchEnd, cause?: PageUnknownCause) => void;
  /** A repeating timer; returns its cancel. */
  readonly every: (fn: () => void, ms: number) => () => void;
}

interface Watched {
  /** Turns since the last fine answer was asked for. */
  stale: number;
  misses: number;
  /** The question that is out: for how many turns, and how to drop it. */
  asking?: { turns: number; readonly stop: AbortController };
}

export class PageWatch<Target> {
  private cancel: (() => void) | undefined;
  private readonly states = new Map<string, Watched>();

  constructor(private readonly options: PageWatchOptions<Target>) {}

  /** A picture may have begun: run while there is a browser window to watch. */
  start(): void {
    if (this.cancel !== undefined || this.options.watched().size === 0) return;
    this.cancel = this.options.every(() => this.turn(), DESKTOP_PAGE_WATCH_MS);
  }

  private turn(): void {
    const watched = this.options.watched();
    for (const token of [...this.states.keys()]) if (!watched.has(token)) this.forget(token);
    if (watched.size === 0) {
      this.cancel?.();
      this.cancel = undefined;
      return;
    }
    for (const [token, target] of watched) {
      const state = this.states.get(token) ?? { stale: 0, misses: 0 };
      this.states.set(token, state);
      state.stale += 1;
      if (state.asking !== undefined) state.asking.turns += 1;
      if ((state.asking?.turns ?? 0) >= DESKTOP_PAGE_WATCH_WAIT) {
        this.finish(token, "page-unknown", "no-answer");
      } else if (state.stale >= DESKTOP_PAGE_WATCH_LIMIT) {
        this.finish(token, "page-unknown", "stale");
      } else if (state.asking === undefined) {
        void this.ask(token, target, state);
      }
    }
  }

  private async ask(token: string, target: Target, state: Watched): Promise<void> {
    const asking = { turns: 0, stop: new AbortController() };
    state.asking = asking;
    const verdict = await this.options
      .check(target, asking.stop.signal)
      .catch((): PageVerdict => "unknown");
    // That picture ended meanwhile (and the token may name a new one).
    if (this.states.get(token) !== state) return;
    state.asking = undefined;
    if (verdict === undefined) {
      state.misses = 0;
      state.stale = asking.turns;
      return;
    }
    if (verdict === "never" || verdict === "internal") {
      this.finish(token, "never-page");
      return;
    }
    state.misses += 1;
    if (state.misses >= DESKTOP_PAGE_WATCH_MISSES) {
      this.finish(
        token,
        "page-unknown",
        verdict === "loading" ? "loading" : verdict === "unknown" ? "unreadable" : "no-address",
      );
    }
  }

  private finish(token: string, reason: PageWatchEnd, cause?: PageUnknownCause): void {
    this.forget(token);
    this.options.end(token, reason, cause);
  }

  private forget(token: string): void {
    this.states.get(token)?.asking?.stop.abort();
    this.states.delete(token);
  }
}
