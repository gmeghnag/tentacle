/**
 * The page check of a picture that is already RUNNING (feat/never-capture-origins):
 * a lease's live stream or a person's view was fine when it started, then that
 * browser went somewhere else. Every turn asks again what each watched browser
 * window shows.
 *
 * A never-capture site ends it at once. No answer (no address, or a helper that
 * could not say) ends it at the SECOND turn in a row: a page that is loading has
 * no address for a moment, and one miss must not close every view on every click.
 * So a page nobody can name is streamed for at most two turns. PURE but for the
 * injected timer.
 */
import type { PageVerdict } from "@tentacle/core";

/** How often a running picture's page is asked again. */
export const DESKTOP_PAGE_WATCH_MS = 1_000;
/** Turns in a row without an answer that end the picture. */
export const DESKTOP_PAGE_WATCH_MISSES = 2;

/** Why a picture ended here: `LiveGoneDetail`'s and the view's `ended` words. */
export type PageWatchEnd = "never-page" | "page-unknown";

export interface PageWatchOptions<Target> {
  /** What is watched NOW, by helper token. Empty → the timer stops. */
  readonly watched: () => ReadonlyMap<string, Target>;
  readonly check: (target: Target) => Promise<PageVerdict | undefined>;
  /** End that picture; one that ended while the helper looked is simply not found. */
  readonly end: (token: string, reason: PageWatchEnd) => void;
  /** A repeating timer; returns its cancel. */
  readonly every: (fn: () => void, ms: number) => () => void;
}

export class PageWatch<Target> {
  private cancel: (() => void) | undefined;
  private readonly misses = new Map<string, number>();
  private readonly asking = new Set<string>();

  constructor(private readonly options: PageWatchOptions<Target>) {}

  /** A picture may have begun: run while there is a browser window to watch. */
  start(): void {
    if (this.cancel !== undefined || this.options.watched().size === 0) return;
    this.cancel = this.options.every(() => this.turn(), DESKTOP_PAGE_WATCH_MS);
  }

  private turn(): void {
    const watched = this.options.watched();
    for (const token of this.misses.keys()) if (!watched.has(token)) this.misses.delete(token);
    if (watched.size === 0) {
      this.cancel?.();
      this.cancel = undefined;
      return;
    }
    for (const [token, target] of watched) {
      // A slow helper is asked once, not once a turn.
      if (!this.asking.has(token)) void this.ask(token, target);
    }
  }

  private async ask(token: string, target: Target): Promise<void> {
    this.asking.add(token);
    const verdict = await this.options.check(target).catch((): PageVerdict => "unknown");
    this.asking.delete(token);
    if (verdict === undefined) {
      this.misses.delete(token);
      return;
    }
    if (verdict === "never") {
      this.options.end(token, "never-page");
      return;
    }
    const misses = (this.misses.get(token) ?? 0) + 1;
    this.misses.set(token, misses);
    if (misses >= DESKTOP_PAGE_WATCH_MISSES) this.options.end(token, "page-unknown");
  }
}
