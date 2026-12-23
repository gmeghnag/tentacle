/**
 * Turn taint (docs/feat/turn-taint.md): once a turn has READ web content, the
 * risky actions it then asks for get a full confirm — never the unasked lend,
 * the AUTO answer or (later) the countdown. PURE: no I/O, no clock.
 *
 * The taint is keyed by `(sessionId, turnId)`: a steer keeps its turn's id, a
 * new person prompt mints a new one (`agent.ts` `runMessages`), so a new prompt
 * clears the taint with no clearing code — a new turn simply has another key.
 */
/**
 * Every action class the desktop's gate can name. The browser plugin has no
 * taint (docs/feat/browser-asks-simplify.md D3, owner 2026-12-22: separate
 * scopes), so no browser word is left here.
 */
export type RiskClass =
  | "terminal"
  | "launch"
  | "clipboard_write"
  | "chord"
  | "close"
  // desktop-risk-gate
  | "pay"
  | "send"
  | "delete"
  | "publish";

/**
 * THE tunable list (owner Q3, 2026-12-17, PROVISIONAL «sì, per ora»): the
 * classes that, in a turn that has read web content, get a full confirm
 * instead of the countdown / the unasked lend / the AUTO answer — whole-PC
 * included. Relaxing friction = removing a class here (+ its pinned test in
 * `packages/core/test/turn-taint.test.ts`).
 */
export const ESCALATE_AFTER_WEB: ReadonlySet<RiskClass> = new Set<RiskClass>([
  "terminal",
  "launch",
  "clipboard_write",
  "chord",
  "pay",
  "send",
  "delete",
  "publish",
]);

/** What a turn has read: the names of its sources, deduped, capped. Empty = clean. */
export interface TurnTaint {
  readonly sources: readonly string[];
}

/** At most this many sources are kept per turn (memory bound, note length). */
export const TAINT_SOURCES_CAP = 8;

/** The source named when a read's origin is unknown (or recovered from history). */
export const UNKNOWN_WEB_SOURCE = "a web page";

/** Does `risk` get a full confirm in a turn with this taint? */
export function escalatesAfterWeb(
  risk: RiskClass,
  taint: TurnTaint | undefined,
  set: ReadonlySet<RiskClass> = ESCALATE_AFTER_WEB,
): boolean {
  return taint !== undefined && taint.sources.length > 0 && set.has(risk);
}

/** «after reading example.com» · «after reading example.com, news.site and 2 more». */
export function taintNote(taint: TurnTaint): string {
  const shown = taint.sources.slice(0, 2);
  const more = taint.sources.length - shown.length;
  const list = shown.length === 0 ? UNKNOWN_WEB_SOURCE : shown.join(", ");
  return more > 0 ? `after reading ${list} and ${more} more` : `after reading ${list}`;
}

/** The per-daemon store: one entry per session, for its CURRENT turn only. */
export class TurnTaints {
  private readonly entries = new Map<string, { turnId: string; sources: string[] }>();

  /** This turn read `source`. A different `turnId` replaces the session's entry. */
  mark(sessionId: string, turnId: string, source: string): void {
    const name = source.trim() === "" ? UNKNOWN_WEB_SOURCE : source.trim();
    const entry = this.entries.get(sessionId);
    if (entry === undefined || entry.turnId !== turnId) {
      this.entries.set(sessionId, { turnId, sources: [name] });
      return;
    }
    if (!entry.sources.includes(name) && entry.sources.length < TAINT_SOURCES_CAP) {
      entry.sources.push(name);
    }
  }

  /**
   * The taint of exactly `(sessionId, turnId)`; `undefined` = clean. No
   * fallback over the history (docs/feat/browser-asks-simplify.md, Execution
   * S1): the only one there was counted the browser plugin's calls, the
   * browser→desktop bridge the owner's separate-scopes rule removes; a desktop
   * call in the history cannot say it looked at a browser window.
   */
  view(sessionId: string, turnId: string): TurnTaint | undefined {
    const entry = this.entries.get(sessionId);
    return entry !== undefined && entry.turnId === turnId && entry.sources.length > 0
      ? { sources: [...entry.sources] }
      : undefined;
  }

  /** The turn ended: drop its entry (only a matching one — another turn's stays). */
  turnFinished(sessionId: string, turnId: string): void {
    if (this.entries.get(sessionId)?.turnId === turnId) {
      this.entries.delete(sessionId);
    }
  }
}
