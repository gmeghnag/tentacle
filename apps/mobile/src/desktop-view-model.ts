/**
 * «Watch a window» (docs/feat/desktop-live-view-phone.md), React-free: the hub
 * entry's facts, the picker, the person's own VIEW-ONLY live view, and what the
 * screen says over the picture.
 *
 * Rules pinned here:
 * - the time left is THIS phone's receipt time plus `expiresInMs`, never the
 *   computer's clock;
 * - **which end is mine** (`ended` names no view): once a notice named my view,
 *   the first notice without it is my end; before that only a notice received
 *   after the open's reply counts;
 * - a failed stream restarts by itself ONCE (the allowance comes back after a
 *   minute of connected picture); after an END nothing reopens by itself;
 * - an open whose reply lands after Close is answered with a stop;
 * - Close ends the view, «Stop tentacle» ends the agent's lease: two ids, never one.
 */
import { DESKTOP_OLD_DAEMON, type SessionDesktopLeaseNotice } from "@tentacle/client";
import type { DesktopViewOpenResult, DesktopWindowsResult } from "@tentacle/protocol";
import { chartLang } from "./chart-hero.ts";
import {
  type DesktopLiveEvent,
  type DesktopLiveView,
  type LiveAttemptSession,
  type LiveFailure,
  createLiveAttempt,
} from "./desktop-live-attempt.ts";
import { type DesktopViewWords, desktopViewWords } from "./desktop-view-copy.ts";
import { sanitizeDisplay } from "./display-text.ts";
import type { LiveQuality, LiveQualityHolder } from "./live-quality-store.ts";
import { type LiveQualityControl, liveQualityControl } from "./live-quality-view.ts";

const TICK_MS = 1_000;
/** A connected picture this long earns the automatic restart back (P10). */
export const VIEW_RESTART_AFTER_MS = 60_000;
/** The daemon's ceiling on the time ahead; «+30 min» dims within a minute of it. */
export const VIEW_MAX_AHEAD_MS = 4 * 60 * 60_000;
const NEAR_MAX_MS = 60_000;

type Refusal = { readonly ok: false; readonly reason: string };
type Answer = { readonly ok: boolean; readonly reason?: string };

/** The `RemoteSession` members the view uses. */
export interface DesktopViewSession extends LiveAttemptSession {
  desktopWindows(): Promise<DesktopWindowsResult | Refusal>;
  desktopViewOpen(windowId: string, app: string): Promise<DesktopViewOpenResult | Refusal>;
  desktopLeaseStop(id: string): Promise<Answer>;
  desktopLeaseExtend(id: string, seen: number): Promise<Answer>;
}

// --- the hub's entry (1A) ----------------------------------------------------

export interface WatchFacts {
  readonly link: "up" | "down";
  /** The session's newest `phoneView`; `undefined`: no helper there, or an older daemon. */
  readonly phoneView:
    | { readonly available: boolean; readonly why?: string | undefined }
    | undefined;
  /** This phone's own view is open. */
  readonly mine: boolean;
}

/** The hub item: `emptyLabel` is why it is dimmed, `null` when it opens. */
export interface WatchEntry {
  readonly label: string;
  readonly detail: string | null;
  readonly emptyLabel: string | null;
  /** This phone's view is open: the item carries the `live` badge. */
  readonly live: boolean;
  /** What the badge is SPOKEN as. */
  readonly liveLabel: string;
}

export function watchEntry(facts: WatchFacts, words: DesktopViewWords): WatchEntry {
  const base = { label: words.entry, liveLabel: words.openNow };
  if (facts.mine) return { ...base, detail: words.openNow, emptyLabel: null, live: true };
  const why = dimmedWhy(facts, words);
  return { ...base, detail: why === null ? words.entryDetail : null, emptyLabel: why, live: false };
}

function dimmedWhy(facts: WatchFacts, words: DesktopViewWords): string | null {
  if (facts.link === "down") return words.noLink;
  if (facts.phoneView === undefined) return words.noHelper;
  if (facts.phoneView.available) return null;
  switch (facts.phoneView.why) {
    case "off":
      return words.off;
    case "no-stream":
    case "old-helper":
      return words.updateHelper;
    case "no-helper":
      return words.noHelper;
    default:
      return words.notHere;
  }
}

// --- the picker (2A) -----------------------------------------------------------

export interface WatchRow {
  readonly id: string;
  readonly app: string;
  readonly title: string;
  /** The word «in front», on the front window's row only. */
  readonly inFront: string | null;
  /** «Opening…» on the tapped row while the computer opens it. */
  readonly opening: string | null;
}

export interface WatchGroup {
  readonly app: string;
  /** The app's initial: the helper sends no icon. */
  readonly initial: string;
  readonly rows: readonly WatchRow[];
}

interface Win {
  readonly id: string;
  /** As the daemon named it: what an open echoes back. */
  readonly rawApp: string;
  readonly app: string;
  readonly title: string;
  readonly focused: boolean;
}

/** An app's or a window's text is any text a program chose: inert, one line. */
const clean = (text: string): string =>
  sanitizeDisplay(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
    text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " "),
  );

/** Grouped by app; the group with the front window is first, and so is its row. */
export function watchGroups(
  windows: readonly Win[],
  opening: string | null,
  words: DesktopViewWords,
): readonly WatchGroup[] {
  const front = windows.find((w) => w.focused);
  const ordered =
    front === undefined ? windows : [front, ...windows.filter((w) => w.id !== front.id)];
  const groups = new Map<string, WatchRow[]>();
  for (const w of ordered) {
    const rows = groups.get(w.app) ?? [];
    rows.push({
      id: w.id,
      app: w.app,
      title: w.title,
      inFront: w.id === front?.id ? words.inFront : null,
      opening: w.id === opening ? words.opening : null,
    });
    groups.set(w.app, rows);
  }
  return [...groups].map(([app, rows]) => ({
    app,
    initial: [...app][0]?.toUpperCase() ?? "?",
    rows,
  }));
}

/** «3 minimised or on another Space · 1 not shown», a zero part left out. */
export function watchFooter(
  hidden: number,
  notShown: number,
  words: DesktopViewWords,
): string | null {
  const parts = [
    ...(hidden > 0 ? [words.hiddenCount(hidden)] : []),
    ...(notShown > 0 ? [words.notShownCount(notShown)] : []),
  ];
  return parts.length === 0 ? null : parts.join(" · ");
}

export interface WatchMessage {
  readonly title: string;
  readonly detail: string | null;
}

/** A refusal's words, from its code; `during` says what failed when the code says nothing. */
export function refusalMessage(
  reason: string,
  during: "list" | "open",
  words: DesktopViewWords,
): WatchMessage {
  switch (reason) {
    case "disabled":
      return { title: words.off, detail: words.disabledDetail };
    case "locked":
      return { title: words.locked, detail: words.lockedDetail };
    case "unsupported":
      return { title: words.updateHelper, detail: null };
    case DESKTOP_OLD_DAEMON:
      return { title: words.oldDaemon, detail: null };
    default:
      return { title: during === "list" ? words.listFailed : words.openFailed, detail: null };
  }
}

// --- the live screen (3B, 3C) ---------------------------------------------------

export type WatchActionId = "windows" | "retry" | "reopen";
export interface WatchAction {
  readonly id: WatchActionId;
  readonly label: string;
}

/** The words over the picture, with what to do next; Close is always in the strip. */
export interface WatchOver extends WatchMessage {
  readonly actions: readonly WatchAction[];
}

export type DesktopWatchView =
  | {
      readonly kind: "picker";
      readonly title: string;
      readonly closeLabel: string;
      readonly refreshLabel: string;
      readonly body:
        | { readonly kind: "loading"; readonly text: string }
        | {
            readonly kind: "list";
            readonly groups: readonly WatchGroup[];
            readonly footer: string | null;
          }
        | { readonly kind: "empty"; readonly message: WatchMessage; readonly footer: string | null }
        | {
            readonly kind: "refused";
            readonly message: WatchMessage;
            readonly retryLabel: string;
          };
      /** «That window isn't available any more», over a list read again. */
      readonly line: string | null;
    }
  | {
      readonly kind: "live";
      /** «Mail — Inbox»: kept in memory on this phone only. */
      readonly title: string;
      /** «View only · 24:10 left»; without a time once the view ended. */
      readonly sub: string;
      readonly closeLabel: string;
      /** `null` once the view ended. */
      readonly extend: { readonly label: string; readonly enabled: boolean } | null;
      readonly quality: LiveQualityControl | null;
      /** The agent controls this same window: its own line and its own Stop. */
      readonly agent: {
        readonly text: string;
        readonly stopLabel: string;
        readonly leaseId: string;
      } | null;
      readonly note: string | null;
      readonly over: WatchOver | null;
      /** The window is off the screen: its last frame stays, dimmed. */
      readonly dim: boolean;
      readonly video: DesktopLiveView;
      readonly pictureLabel: string;
    };

/** Why my view is over, as the state said it. */
interface Ended {
  readonly code: string;
  /** Another phone's name, for `superseded`. */
  readonly device?: string;
}

export function endedOver(ended: Ended, words: DesktopViewWords): WatchOver {
  const windows: WatchAction = { id: "windows", label: words.windows };
  const reopen: WatchAction = { id: "reopen", label: words.reopen };
  const say = (title: string, action: WatchAction): WatchOver => ({
    title,
    detail: null,
    actions: [action],
  });
  switch (ended.code) {
    case "window-closed":
      return say(words.windowClosed, windows);
    case "hotkey":
    case "menu":
    case "controls-lost":
      return say(words.stopped, windows);
    case "expired":
      return say(words.expired, reopen);
    case "detached":
    case "failed":
    case "helper-exited":
      return say(words.lostConnection, reopen);
    case "idle":
      return say(words.idle, reopen);
    case "superseded":
      return say(words.superseded(ended.device ?? words.anotherPhone), reopen);
    default:
      return say(words.ended, windows);
  }
}

export interface DesktopViewDeps {
  readonly now: () => number;
  readonly onChange: () => void;
  readonly locale: () => string;
  readonly schedule?: (fn: () => void, ms: number) => { cancel(): void };
  readonly quality?: LiveQualityHolder;
}

export interface DesktopView {
  /** The session is attached (its state follows through `feed`). */
  attach(session: DesktopViewSession): void;
  /** The session's newest desktop state: the same notice the lease banner gets. */
  feed(session: DesktopViewSession, notice: SessionDesktopLeaseNotice): void;
  setLink(link: "up" | "down"): void;
  /** The app is in the foreground. */
  setActive(active: boolean): void;
  /** The screen is really up (no native sheet, no lock): the stream follows it. */
  setShown(shown: boolean): void;
  /** The hub entry's facts: no clock in them. */
  entry(): WatchEntry;
  view(): DesktopWatchView | null;
  /** The hub's tap: opens the picker; with a view open it changes nothing. */
  open(): void;
  /** Read the windows again (Refresh, and Retry on a refusal). */
  refresh(): void;
  pick(windowId: string): void;
  act(action: WatchActionId): void;
  extend(): Promise<void>;
  close(): void;
  stopAgent(leaseId: string): Promise<void>;
  setQuality(quality: LiveQuality): Promise<void>;
  liveOffer(attempt: number, sdp: string): void;
  liveEvent(attempt: number, event: DesktopLiveEvent): void;
  /** The session detached: the view is over, the screen stays and says so. */
  detach(): void;
  /** The screen left the session: stream and view are stopped. */
  dispose(): void;
}

type Phase =
  | { readonly kind: "closed" }
  | { readonly kind: "listing" }
  | { readonly kind: "list" }
  | { readonly kind: "refused"; readonly reason: string; readonly during: "list" | "open" }
  | { readonly kind: "live" };

interface Mine {
  readonly viewId: string;
  readonly window: Win;
  /** A notice has named it: from then on its absence is its end. */
  named: boolean;
  /** This phone's clock. */
  expiresAt: number;
  extensions: number;
}

export function createDesktopView(deps: DesktopViewDeps): DesktopView {
  const schedule =
    deps.schedule ??
    ((fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      return { cancel: () => clearTimeout(timer) };
    });
  let session: DesktopViewSession | null = null;
  let notice: SessionDesktopLeaseNotice | null = null;
  let link: "up" | "down" = "up";
  let active = true;
  let shown = false;
  let disposed = false;
  let phase: Phase = { kind: "closed" };
  let windows: readonly Win[] = [];
  let hiddenCount = 0;
  let notShownCount = 0;
  let line: "gone" | null = null;
  /** The one open in flight, and the view ids a notice named meanwhile. */
  let opening: { readonly window: Win; readonly named: Set<string> } | null = null;
  let mine: Mine | null = null;
  let ended: Ended | null = null;
  let note: string | null = null;
  let acting = false;
  let listRun = 0;
  let timer: { cancel(): void } | null = null;
  /** The automatic restart is available. */
  let allowance = true;
  let connectedAt: number | null = null;
  /** The agent's last live lease: a pause names only its id. */
  let agentLease: { readonly id: string; readonly windowId: string } | null = null;

  const words = () => desktopViewWords(deps.locale());
  const stateOfMine = () => {
    const view = notice?.state.phoneView?.view;
    return mine !== null && view?.viewId === mine.viewId ? view : undefined;
  };

  const attempt = createLiveAttempt({
    schedule,
    onChange() {
      trackConnected();
      deps.onChange();
    },
    ...(deps.quality === undefined ? {} : { quality: deps.quality }),
    target() {
      if (disposed || session === null || mine === null || ended !== null) return null;
      if (phase.kind !== "live" || link === "down" || !active || !shown) return null;
      const live = stateOfMine()?.live;
      return {
        session,
        id: mine.viewId,
        hidden: live?.state === "hidden",
        ...(live?.quality === undefined ? {} : { quality: live.quality }),
      };
    },
    onFailed(failure) {
      if (connectedAt !== null && deps.now() - connectedAt >= VIEW_RESTART_AFTER_MS) {
        allowance = true;
      }
      connectedAt = null;
      if (!allowance || !restartable(failure)) return;
      allowance = false;
      attempt.restart();
    },
  });

  function restartable(failure: LiveFailure): boolean {
    return failure.code === "no-path" || failure.code === "lost" || failure.code === "webview";
  }
  function trackConnected(): void {
    if (attempt.mode() !== "connected") connectedAt = null;
    else connectedAt ??= deps.now();
  }
  function reconcile(): void {
    attempt.sync();
    trackConnected();
    arm();
  }
  /** The countdown runs only while someone can read it. */
  function arm(): void {
    const wants =
      !disposed && phase.kind === "live" && mine !== null && ended === null && shown && active;
    if (!wants) {
      timer?.cancel();
      timer = null;
      return;
    }
    if (timer !== null) return;
    timer = schedule(() => {
      timer = null;
      deps.onChange();
      arm();
    }, TICK_MS);
  }
  function changed(): void {
    reconcile();
    deps.onChange();
  }
  function stopView(from: DesktopViewSession, viewId: string): void {
    try {
      void from.desktopLeaseStop(viewId).catch(() => {});
    } catch {
      // Best effort: the computer ends it with the link, or after its idle bound.
    }
  }
  function endMine(why: Ended): void {
    if (mine === null || ended !== null) return;
    ended = why;
    note = null;
  }
  /** Read my view's fate in the newest notice (the caller knows that it counts). */
  function readMine(): void {
    if (mine === null || ended !== null || notice === null) return;
    const phoneView = notice.state.phoneView;
    const view = phoneView?.view;
    if (view?.viewId === mine.viewId) {
      mine.named = true;
      mine.expiresAt = notice.receivedAt + view.expiresInMs;
      if (view.extensions !== mine.extensions) note = null;
      mine.extensions = view.extensions;
      return;
    }
    if (view !== undefined) {
      const device = view.device === undefined ? "" : clean(view.device);
      endMine({ code: "superseded", ...(device === "" ? {} : { device }) });
      return;
    }
    endMine({ code: phoneView?.ended ?? "" });
  }

  async function list(keepLine: boolean): Promise<void> {
    const from = session;
    listRun += 1;
    const run = listRun;
    phase = { kind: "listing" };
    if (!keepLine) line = null;
    changed();
    let result: DesktopWindowsResult | Refusal;
    try {
      result =
        from === null || link === "down"
          ? { ok: false, reason: "failed" }
          : await from.desktopWindows();
    } catch {
      result = { ok: false, reason: "failed" };
    }
    if (run !== listRun || phase.kind !== "listing") return;
    if (!result.ok) {
      phase = { kind: "refused", reason: result.reason ?? "failed", during: "list" };
      changed();
      return;
    }
    const read = result as DesktopWindowsResult;
    windows = (read.windows ?? []).map((w) => ({
      id: w.id,
      rawApp: w.app,
      app: clean(w.app),
      title: clean(w.title),
      focused: w.focused,
    }));
    hiddenCount = read.hiddenCount ?? 0;
    notShownCount = read.notShownCount ?? 0;
    phase = { kind: "list" };
    changed();
  }

  async function openWindow(window: Win): Promise<void> {
    if (opening !== null) return;
    const from = session;
    const run = { window, named: new Set<string>() };
    opening = run;
    line = null;
    changed();
    let result: DesktopViewOpenResult | Refusal;
    try {
      result =
        from === null || link === "down"
          ? { ok: false, reason: "failed" }
          : await from.desktopViewOpen(window.id, window.rawApp);
    } catch {
      result = { ok: false, reason: "failed" };
    }
    const viewId = result.ok ? (result as DesktopViewOpenResult).viewId : undefined;
    if (opening !== run) {
      // Closed (or left) while the computer was opening it: nothing stays armed.
      if (viewId !== undefined && from !== null) stopView(from, viewId);
      return;
    }
    opening = null;
    if (viewId === undefined) {
      const reason = result.reason ?? "failed";
      mine = null;
      ended = null;
      if (reason === "gone" || reason === "not-shown") {
        line = "gone";
        void list(true);
        return;
      }
      phase = { kind: "refused", reason, during: "open" };
      changed();
      return;
    }
    const expiresInMs = (result as DesktopViewOpenResult).expiresInMs ?? 0;
    mine = {
      viewId,
      window,
      named: run.named.has(viewId),
      expiresAt: deps.now() + expiresInMs,
      extensions: 0,
    };
    ended = null;
    note = null;
    allowance = true;
    connectedAt = null;
    phase = { kind: "live" };
    // The state may have arrived first: named there, or named and already gone.
    if (mine.named) readMine();
    if (link === "down") endMine({ code: "detached" });
    changed();
  }

  function shut(): void {
    const view = mine;
    const open = view !== null && ended === null;
    listRun += 1;
    opening = null;
    phase = { kind: "closed" };
    // The attempt leaves first: its stop carries the stream's last numbers.
    attempt.sync();
    if (open && session !== null) stopView(session, view.viewId);
    mine = null;
    ended = null;
    note = null;
    line = null;
    windows = [];
    connectedAt = null;
    arm();
  }

  function agentHere(): string | null {
    const id = mine?.window.id;
    if (id === undefined || notice === null) return null;
    const { lease, paused } = notice.state;
    if (lease !== undefined) return lease.windowId === id ? lease.leaseId : null;
    if (paused?.leaseId === undefined || agentLease === null) return null;
    return paused.leaseId === agentLease.id && agentLease.windowId === id ? agentLease.id : null;
  }

  function overOf(w: DesktopViewWords): WatchOver | null {
    const connecting: WatchOver = { title: w.connecting, detail: null, actions: [] };
    if (opening !== null) return connecting;
    if (ended !== null) return endedOver(ended, w);
    const failure = attempt.failure();
    if (failure !== null) {
      return {
        title: w.cantSee,
        detail: failure.relayLimit ? w.relayLimit : null,
        actions: [{ id: "retry", label: w.retry }],
      };
    }
    const live = stateOfMine()?.live;
    if (live?.state === "hidden") {
      return live.reason === "screen-locked"
        ? { title: w.lockedLive, detail: null, actions: [] }
        : { title: w.hidden, detail: null, actions: [{ id: "windows", label: w.windows }] };
    }
    return attempt.mode() === "connected" ? null : connecting;
  }

  function liveView(of: Mine, w: DesktopViewWords): DesktopWatchView {
    const { app, title } = of.window;
    const leftMs = of.expiresAt - deps.now();
    const atMax = leftMs >= VIEW_MAX_AHEAD_MS - NEAR_MAX_MS;
    const agent = agentHere();
    return {
      kind: "live",
      title: title === "" ? app : `${app} — ${title}`,
      sub: ended === null ? w.left(leftText(leftMs)) : w.viewOnly,
      closeLabel: w.close,
      extend:
        ended !== null
          ? null
          : {
              label: atMax ? w.extendMax : w.extend,
              enabled: !atMax && !acting && leftMs > 0,
            },
      quality:
        ended === null
          ? liveQualityControl(deps.quality?.current() ?? "auto", chartLang(deps.locale()))
          : null,
      agent: agent === null ? null : { text: w.agentHere, stopLabel: w.agentStop, leaseId: agent },
      note,
      over: overOf(w),
      dim: ended === null && stateOfMine()?.live?.state === "hidden",
      video: attempt.view(),
      pictureLabel: w.picture(app),
    };
  }

  function pickerBody(w: DesktopViewWords): (DesktopWatchView & { kind: "picker" })["body"] {
    if (phase.kind === "refused") {
      return {
        kind: "refused",
        message: refusalMessage(phase.reason, phase.during, w),
        retryLabel: w.retry,
      };
    }
    if (phase.kind !== "list") return { kind: "loading", text: w.reading };
    const footer = watchFooter(hiddenCount, notShownCount, w);
    if (windows.length === 0) {
      return { kind: "empty", message: { title: w.emptyTitle, detail: w.emptyDetail }, footer };
    }
    return { kind: "list", groups: watchGroups(windows, opening?.window.id ?? null, w), footer };
  }

  /** One person's action on a running view or lease; its refusal is the caller's. */
  async function once(call: () => Promise<Answer>): Promise<Answer | null> {
    if (acting) return null;
    acting = true;
    note = null;
    deps.onChange();
    try {
      return await call();
    } catch {
      return { ok: false, reason: "failed" };
    } finally {
      acting = false;
    }
  }

  /** Nothing of a running view survives a way back to the list. */
  function backToList(): void {
    shut();
    void list(false);
  }

  return {
    attach(from) {
      session = from;
      changed();
    },
    feed(from, next) {
      session = from;
      const before = notice;
      notice = next;
      const { lease, phoneView } = next.state;
      // Owner 2026-12-19: the lease this phone was watching ended with nobody's answer
      // and the Mac kept its picture as a person's view. It is the same window, so it is
      // this phone's view now: the live attempt restarts on the view's id.
      const kept = phoneView?.view;
      const watched = before?.state.lease;
      if (
        mine === null &&
        lease === undefined &&
        kept !== undefined &&
        watched?.live !== undefined &&
        opening === null
      ) {
        mine = {
          viewId: kept.viewId,
          window: {
            id: watched.windowId,
            rawApp: kept.app,
            app: clean(kept.app),
            title: "",
            focused: false,
          },
          named: true,
          expiresAt: next.receivedAt + kept.expiresInMs,
          extensions: kept.extensions,
        };
        ended = null;
        note = null;
        allowance = true;
        connectedAt = null;
        phase = { kind: "live" };
      }
      if (lease !== undefined) agentLease = { id: lease.leaseId, windowId: lease.windowId };
      const named = phoneView?.view?.viewId;
      if (named !== undefined) opening?.named.add(named);
      readMine();
      changed();
    },
    setLink(next) {
      if (link === next) return;
      link = next;
      // The computer ends the view with this socket; the screen stays and says so.
      if (next === "down") endMine({ code: "detached" });
      changed();
    },
    setActive(next) {
      if (active === next) return;
      active = next;
      changed();
    },
    setShown(next) {
      if (shown === next) return;
      shown = next;
      changed();
    },
    entry: () =>
      watchEntry(
        {
          link: session === null ? "down" : link,
          phoneView: notice?.state.phoneView,
          mine: mine !== null && ended === null,
        },
        words(),
      ),
    view() {
      if (phase.kind === "closed") return null;
      const w = words();
      if (phase.kind === "live" && mine !== null) return liveView(mine, w);
      return {
        kind: "picker",
        title: w.pickerTitle,
        closeLabel: w.close,
        refreshLabel: w.refresh,
        body: pickerBody(w),
        line: line === "gone" ? w.windowGone : null,
      };
    },
    open() {
      if (disposed || phase.kind !== "closed") return;
      void list(false);
    },
    refresh() {
      if (phase.kind === "closed" || phase.kind === "live" || opening !== null) return;
      void list(false);
    },
    pick(windowId) {
      if (phase.kind !== "list") return;
      const window = windows.find((w) => w.id === windowId);
      if (window !== undefined) void openWindow(window);
    },
    act(action) {
      if (phase.kind !== "live" || mine === null) return;
      if (action === "windows") backToList();
      else if (action === "reopen") {
        if (ended !== null) void openWindow(mine.window);
      } else if (attempt.mode() === "failed") {
        attempt.restart();
        changed();
      }
    },
    async extend() {
      const of = mine;
      const from = session;
      if (of === null || from === null || ended !== null) return;
      const result = await once(() => from.desktopLeaseExtend(of.viewId, of.extensions));
      // `stale`: the new time is already on screen. `no-lease`: the state says why it ended.
      if (
        result !== null &&
        !result.ok &&
        result.reason !== "stale" &&
        result.reason !== "no-lease" &&
        mine === of &&
        ended === null
      ) {
        note = words().extendFailed;
      }
      deps.onChange();
    },
    close() {
      if (phase.kind === "closed") return;
      shut();
      deps.onChange();
    },
    async stopAgent(leaseId) {
      const from = session;
      if (from === null) return;
      await once(() => from.desktopLeaseStop(leaseId));
      deps.onChange();
    },
    async setQuality(quality) {
      const holder = deps.quality;
      if (holder === undefined || disposed) return;
      const other = holder.current() !== quality;
      // Adopted before it is written: a store error keeps the choice for this run.
      const saved = holder.set(quality).catch(() => {});
      if (other && attempt.mode() !== "off") attempt.restart();
      changed();
      await saved;
    },
    liveOffer: attempt.offer,
    liveEvent: attempt.event,
    detach() {
      const open = mine !== null && ended === null ? mine.viewId : null;
      endMine({ code: "detached" });
      attempt.sync();
      if (open !== null && session !== null) stopView(session, open);
      session = null;
      notice = null;
      agentLease = null;
      changed();
    },
    dispose() {
      shut();
      disposed = true;
      arm();
    },
  };
}

/** `m:ss`, or `h:mm:ss` from one hour up. */
export function leftText(ms: number): string {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours > 0
    ? `${hours}:${two(minutes)}:${two(seconds % 60)}`
    : `${minutes}:${two(seconds % 60)}`;
}
