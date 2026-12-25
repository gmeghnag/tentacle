import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { BackgroundAgentRow } from "./background-view.ts";
import {
  EMPTY_EDITOR,
  type EditorState,
  deleteBack as editorDeleteBack,
  deleteForward as editorDeleteForward,
  deleteWord as editorDeleteWord,
  insert as editorInsert,
  insertTokens as editorInsertTokens,
  moveCursor as editorMove,
  moveLine as editorMoveLine,
  moveVertical as editorMoveVertical,
  moveWord as editorMoveWord,
  setValue as editorSet,
} from "./editor.ts";
import {
  type LinkFeed,
  type LinkIndicator,
  type LinkStatusView,
  linkIndicator,
  nextTickMs,
} from "./link-status.ts";
import { type PacerOptions, createRepaintPacer } from "./repaint-pacer.ts";
import type { TokenLabels, TokenLookup } from "./token-text.ts";

/**
 * Seconds elapsed since `since`, re-rendering twice a second so a live timer
 * (e.g. the thinking indicator) stays current.
 */
export function useElapsed(since: number): number {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, []);
  return Math.max(0, Math.floor((Date.now() - since) / 1000));
}

/**
 * The StatusBar's link indicator: subscribes to `link` and re-renders only
 * when the countdown text changes (no timer while the link is up).
 */
export function useLinkIndicator(link?: LinkFeed): LinkIndicator | null {
  const [status, setStatus] = useState<LinkStatusView | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => link?.onLinkStatus(setStatus), [link]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` re-arms the countdown
  useEffect(() => {
    const ms = nextTickMs(status, Date.now());
    if (ms === null) {
      return;
    }
    const id = setTimeout(() => setTick((t) => t + 1), ms);
    return () => clearTimeout(id);
  }, [status, tick]);
  return linkIndicator(status, Date.now());
}

/**
 * The dock's own subscription to a session's background sub-agents
 * (docs/feat/subagent-panel.md Design 5): subscribing HERE, inside the dock,
 * keeps the live counters re-rendering THIS subtree and not the whole `App`
 * (LOW-4's rule, kept). The App's own `onSubagents` stays for the count in the
 * status bar and the quit confirmation.
 */
export function useSubagentRows(
  session: {
    readonly onSubagents?: (listener: (rows: readonly BackgroundAgentRow[]) => void) => () => void;
  } | null,
): readonly BackgroundAgentRow[] {
  const [rows, setRows] = useState<readonly BackgroundAgentRow[]>([]);
  useEffect(() => {
    if (!session?.onSubagents) {
      setRows([]);
      return;
    }
    return session.onSubagents((next) => setRows(next));
  }, [session]);
  return rows;
}

/**
 * A 1 Hz clock while `on` (the dock's live counters: `1m 12s`), 0 while off —
 * no timer at all when the list is hidden.
 */
export function useDockClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) {
      return;
    }
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

export interface PaintScheduler {
  /** Coalesce rapid updates: repaint at most once per `frameMs` (streaming text). */
  scheduleFlush(): void;
  /** Repaint now, cancelling any pending throttled flush (discrete events). */
  flushNow(): void;
  /** A key / mouse / scroll chunk arrived: drop any stretched interval at once. */
  noteInput(): void;
}

/**
 * Decouples *when the screen repaints* from *when state changes*. The transcript
 * is mutated into a ref (not React state) to avoid a render per streamed token;
 * this forces the repaint — throttled for the hot text stream, immediate for
 * discrete events — so render cost never couples to token arrival rate.
 */
export function usePaintScheduler(
  frameMs: number,
  pacerOptions?: Partial<PacerOptions>,
  now: () => number = () => performance.now(),
): PaintScheduler {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The interval ADAPTS to the measured cost of the last paint
  // (`repaint-pacer.ts`, docs/fix/tui-adaptive-repaint.md); `frameMs` is its floor.
  const pacer = useRef<ReturnType<typeof createRepaintPacer> | null>(null);
  pacer.current ??= createRepaintPacer({
    minMs: frameMs,
    maxMs: Math.max(frameMs, 250),
    share: 0.25,
    alpha: 0.5,
    ...pacerOptions,
  });
  const clock = useRef(now);
  clock.current = now;
  const paint = useCallback(() => {
    pacer.current?.paintStart(clock.current());
    bump();
  }, []);
  // Runs after EVERY commit; closes the measurement `paint` opened (a commit
  // nobody asked for through the scheduler has no open start: ignored).
  useEffect(() => {
    pacer.current?.paintEnd(clock.current());
  });
  const flushNow = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    paint();
  }, [paint]);
  const arm = useCallback(() => {
    timer.current = setTimeout(() => {
      timer.current = null;
      paint();
    }, pacer.current?.frameMs() ?? frameMs);
  }, [frameMs, paint]);
  const scheduleFlush = useCallback(() => {
    if (!timer.current) {
      arm();
    }
  }, [arm]);
  const noteInput = useCallback(() => {
    pacer.current?.reset();
    // A flush already waiting out a stretched interval is re-armed at the floor:
    // the person must not wait for the stretch they just cancelled.
    if (timer.current) {
      clearTimeout(timer.current);
      arm();
    }
  }, [arm]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return { scheduleFlush, flushNow, noteInput };
}

export interface LineEditor extends EditorState {
  insert(text: string): void;
  /** Insert attachment markers, spaced from non-whitespace neighbours. */
  insertTokens(tokens: readonly string[]): void;
  deleteBack(): void;
  /** Delete the unit after the cursor (forward delete). */
  deleteForward(): void;
  /** Move by `delta` chars; `extend` selects (Shift) instead of moving. */
  moveCursor(delta: number, extend?: boolean): void;
  /** Delete the previous (-1) / next (1) word, or the selection. */
  deleteWord(dir: -1 | 1, tokens?: TokenLookup): void;
  /** Jump one word; `extend` selects (Shift+Option/Ctrl). */
  moveWord(dir: -1 | 1, extend?: boolean, tokens?: TokenLookup): void;
  /** Home/End within the current logical line; `extend` selects. */
  moveLine(edge: "start" | "end", extend?: boolean): void;
  /** One logical line up/down preserving the visual column; `extend` selects. */
  moveVertical(dir: -1 | 1, extend?: boolean, tokens?: TokenLabels): void;
  /** Replace the whole value (cursor defaults to the end). */
  set(value: string, cursor?: number): void;
  /** Replace the value with `f(current value)` (cursor at the end): no stale draft. */
  update(f: (value: string) => string): void;
  /** Clear to empty. */
  reset(): void;
}

/**
 * The prompt line's editable text, as state plus the pure `editor.ts`
 * operations. All editing routes through here so no control key can leak into
 * the buffer (see `editor.ts`).
 */
export function useLineEditor(): LineEditor {
  const [state, setState] = useState<EditorState>(EMPTY_EDITOR);
  const insert = useCallback((text: string) => setState((s) => editorInsert(s, text)), []);
  const insertTokens = useCallback(
    (tokens: readonly string[]) => setState((s) => editorInsertTokens(s, tokens)),
    [],
  );
  const deleteBack = useCallback(() => setState((s) => editorDeleteBack(s)), []);
  const deleteForward = useCallback(() => setState((s) => editorDeleteForward(s)), []);
  const deleteWord = useCallback(
    (dir: -1 | 1, tokens?: TokenLookup) => setState((s) => editorDeleteWord(s, dir, tokens)),
    [],
  );
  const moveCursor = useCallback(
    (delta: number, extend = false) => setState((s) => editorMove(s, delta, extend)),
    [],
  );
  const moveWord = useCallback(
    (dir: -1 | 1, extend = false, tokens?: TokenLookup) =>
      setState((s) => editorMoveWord(s, dir, extend, tokens)),
    [],
  );
  const moveLine = useCallback(
    (edge: "start" | "end", extend = false) => setState((s) => editorMoveLine(s, edge, extend)),
    [],
  );
  const moveVertical = useCallback(
    (dir: -1 | 1, extend = false, tokens?: TokenLabels) =>
      setState((s) => editorMoveVertical(s, dir, extend, tokens)),
    [],
  );
  const set = useCallback(
    (value: string, cursor?: number) => setState(editorSet(value, cursor)),
    [],
  );
  const update = useCallback(
    (f: (value: string) => string) => setState((s) => editorSet(f(s.value))),
    [],
  );
  const reset = useCallback(() => setState(EMPTY_EDITOR), []);
  return {
    ...state,
    insert,
    insertTokens,
    deleteBack,
    deleteForward,
    deleteWord,
    moveCursor,
    moveWord,
    moveLine,
    moveVertical,
    set,
    update,
    reset,
  };
}
