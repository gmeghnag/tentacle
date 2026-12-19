/**
 * The PERSON's view store (docs/feat/desktop-live-view-manual.md): a paired phone
 * watching one Mac window, view only, with no model turn. Beside `DesktopLeases`,
 * never reachable from a tool: no tool reads, opens or extends a view.
 *
 * One view per Mac (newest wins: the old one ends `superseded`), and beside it,
 * at most one KEPT picture per session (`adopt`): a lease's own stream that goes
 * on after the model gave up (docs/fix/live-video-encoder.md). Neither kind ever
 * ends or replaces the other. A view ends by
 * its own deadline (30 min, +30 per extend, never more than 4 h ahead), by idling
 * (no stream for 2 min), by the helper (⌃⌥⎋, the menu, controls lost, its own
 * expiry), by its connection closing (`detached`) or by a Close/Stop (`closed`). A
 * kept picture survives its phone's connection for the idle 2 minutes: the same
 * paired device may start it again from a new one.
 * Memory only: a daemon or helper restart ends every view.
 */
import { randomUUID } from "node:crypto";

export const DESKTOP_VIEW_MS = 30 * 60_000;
export const DESKTOP_VIEW_EXTEND_MS = 30 * 60_000;
/** The lease ceiling: an extend never reaches more than 4 h ahead of now. */
export const DESKTOP_VIEW_MAX_AHEAD_MS = 4 * 60 * 60_000;
export const DESKTOP_VIEW_IDLE_MS = 2 * 60_000;
/** How often the store checks deadlines while a view is open. */
export const DESKTOP_VIEW_SWEEP_MS = 1_000;
/** View ids carry this prefix; lease ids are bare UUIDs, so the two never collide. */
export const DESKTOP_VIEW_ID_PREFIX = "view-";
/** A device name as it reaches the helper and the state: capped, no control characters. */
export const DESKTOP_VIEW_DEVICE_MAX = 40;

export const isViewId = (id: string): boolean => id.startsWith(DESKTOP_VIEW_ID_PREFIX);

/** The device name, capped and stripped of control characters; `undefined` when empty. */
export function cleanDeviceName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point.
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, "").trim();
  return clean === "" ? undefined : clean.slice(0, DESKTOP_VIEW_DEVICE_MAX);
}

/** The window a view shows. Never its title: this reaches the state and the log. */
export interface PersonViewWindow {
  readonly id: string;
  /** The app a person would say (a panel's host). */
  readonly app: string;
  /** The helper's own name for the window's process: what its `page` reply names. */
  readonly process: string;
  /** The window is a browser's: its page is checked while it is watched. */
  readonly browser: boolean;
}

export interface PersonView {
  readonly id: string;
  /** The helper's view token: never leaves the daemon. */
  readonly token: string;
  readonly sessionId: string;
  readonly window: PersonViewWindow;
  readonly deviceId: string;
  readonly deviceName?: string;
  /** The connection that opened it (`Connection.close` ends it `detached`, unless kept). */
  readonly owner: string;
  readonly openedAt: number;
  expiresAt: number;
  extensions: number;
  /** The last moment a stream of this view was seen running (or `openedAt`). */
  streamedAt: number;
  /** A KEPT picture: the lease whose stream this is. Absent: a view a person opened. */
  readonly continues?: string;
}

export interface DesktopViewsOptions {
  readonly now: () => number;
  /** One view ended, for ONE reason (called once per view, after it left the store). */
  readonly onEnd: (view: PersonView, reason: string, detail?: string) => void;
  /** Is a stream of this view running now? (the idle rule). */
  readonly streaming: (view: PersonView) => boolean;
  /** A repeating timer; returns its cancel. Injected by tests. */
  readonly every?: (fn: () => void, ms: number) => () => void;
}

/** The daemon's own repeating timer: it never keeps the process alive. */
export const unrefEvery = (fn: () => void, ms: number): (() => void) => {
  const handle = setInterval(fn, ms);
  (handle as { unref?: () => void }).unref?.();
  return () => clearInterval(handle);
};

export type ViewExtend =
  | { readonly ok: true; readonly view: PersonView }
  | { readonly ok: false; readonly reason: "no-lease" | "stale" | "not-a-person" };

export class DesktopViews {
  private readonly views = new Map<string, PersonView>();
  private readonly ended = new Map<string, string>();
  private cancel: (() => void) | undefined;

  constructor(private readonly options: DesktopViewsOptions) {}

  /** Open a view; the previous one (any session) ends `superseded` first. */
  open(input: {
    readonly sessionId: string;
    readonly window: PersonViewWindow;
    readonly deviceId: string;
    readonly deviceName?: string;
    readonly owner: string;
  }): PersonView {
    for (const old of [...this.views.values()]) {
      if (old.continues === undefined) this.end(old.id, "superseded");
    }
    const now = this.options.now();
    const deviceName = cleanDeviceName(input.deviceName);
    const view: PersonView = {
      id: `${DESKTOP_VIEW_ID_PREFIX}${randomUUID()}`,
      token: randomUUID(),
      sessionId: input.sessionId,
      window: {
        id: input.window.id,
        app: input.window.app,
        process: input.window.process,
        browser: input.window.browser,
      },
      deviceId: input.deviceId,
      ...(deviceName === undefined ? {} : { deviceName }),
      owner: input.owner,
      openedAt: now,
      expiresAt: now + DESKTOP_VIEW_MS,
      extensions: 0,
      streamedAt: now,
    };
    this.views.set(view.id, view);
    this.ended.delete(input.sessionId);
    this.cancel ??= (this.options.every ?? unrefEvery)(() => this.sweep(), DESKTOP_VIEW_SWEEP_MS);
    return view;
  }

  /**
   * A lease's picture that outlives the lease (owner 2026-12-19): the same stream and
   * helper hold, with its own deadline. It supersedes only this session's earlier
   * kept picture, never a view a person opened.
   */
  adopt(input: {
    readonly sessionId: string;
    readonly window: PersonViewWindow;
    readonly token: string;
    readonly owner: string;
    /** The paired device that was streaming it. */
    readonly deviceId: string;
    readonly expiresAt: number;
    /** The lease whose stream it is. */
    readonly continues: string;
    /** Its stream ended then (absent: it is running): the idle bound counts from it. */
    readonly streamedAt?: number;
  }): PersonView {
    for (const old of [...this.views.values()]) {
      if (old.continues !== undefined && old.sessionId === input.sessionId) {
        this.end(old.id, "superseded");
      }
    }
    const now = this.options.now();
    const view: PersonView = {
      id: `${DESKTOP_VIEW_ID_PREFIX}${randomUUID()}`,
      token: input.token,
      sessionId: input.sessionId,
      window: input.window,
      deviceId: input.deviceId,
      owner: input.owner,
      openedAt: now,
      expiresAt: input.expiresAt,
      extensions: 0,
      streamedAt: input.streamedAt ?? now,
      continues: input.continues,
    };
    this.views.set(view.id, view);
    this.cancel ??= (this.options.every ?? unrefEvery)(() => this.sweep(), DESKTOP_VIEW_SWEEP_MS);
    return view;
  }

  /** Forget a view WITHOUT ending anything: its stream moves on to a lease again. */
  release(id: string): void {
    this.views.delete(id);
    if (this.views.size === 0) {
      this.cancel?.();
      this.cancel = undefined;
    }
  }

  /** The live view of that id (and session, when given). */
  get(id: string, sessionId?: string): PersonView | undefined {
    const view = this.views.get(id);
    if (view === undefined) return undefined;
    if (sessionId !== undefined && view.sessionId !== sessionId) return undefined;
    return view.expiresAt > this.options.now() ? view : undefined;
  }

  /** The session's live view a person opened, if any (never a kept picture). */
  ofSession(sessionId: string): PersonView | undefined {
    return this.find(sessionId, false);
  }

  /** The session's kept picture, if any. */
  keptOf(sessionId: string): PersonView | undefined {
    return this.find(sessionId, true);
  }

  private find(sessionId: string, kept: boolean): PersonView | undefined {
    for (const view of this.views.values()) {
      if (view.sessionId !== sessionId || (view.continues !== undefined) !== kept) continue;
      if (view.expiresAt > this.options.now()) return view;
    }
    return undefined;
  }

  /** No view at all, live or just expired. */
  get empty(): boolean {
    return this.views.size === 0;
  }

  /** Every view still in the store. */
  all(): Iterable<PersonView> {
    return this.views.values();
  }

  byToken(token: string): PersonView | undefined {
    for (const view of this.views.values()) if (view.token === token) return view;
    return undefined;
  }

  /** Why the session's last view ended (until a new one opens). */
  lastEnd(sessionId: string): string | undefined {
    return this.ended.get(sessionId);
  }

  /** +30 min, capped at 4 h ahead of now. Only the device that opened it; `seen` guards a replay. */
  extend(id: string, sessionId: string, deviceId: string, seen: number): ViewExtend {
    const view = this.get(id, sessionId);
    if (view === undefined) return { ok: false, reason: "no-lease" };
    // A kept picture lasts 30 minutes from the pause, and nothing lengthens it.
    if (view.continues !== undefined || view.deviceId !== deviceId) {
      return { ok: false, reason: "not-a-person" };
    }
    if (view.extensions !== seen) return { ok: false, reason: "stale" };
    const now = this.options.now();
    view.expiresAt = Math.min(
      view.expiresAt + DESKTOP_VIEW_EXTEND_MS,
      now + DESKTOP_VIEW_MAX_AHEAD_MS,
    );
    view.extensions += 1;
    return { ok: true, view };
  }

  /** End one view for one reason. `false` when it was not open. */
  /** `detail`: which case `reason` was, a closed word for the log. */
  end(id: string, reason: string, detail?: string): boolean {
    const view = this.views.get(id);
    if (view === undefined) return false;
    this.views.delete(id);
    if (view.continues === undefined) this.ended.set(view.sessionId, reason);
    if (this.views.size === 0) {
      this.cancel?.();
      this.cancel = undefined;
    }
    this.options.onEnd(view, reason, detail);
    return true;
  }

  /** Every view this connection opened ends (`detached`); a kept picture waits (`sweep`). */
  endOwned(owner: string, reason: string): void {
    for (const view of [...this.views.values()])
      if (view.owner === owner && view.continues === undefined) this.end(view.id, reason);
  }

  /** The device is no longer paired: what it was watching ends. */
  endDevice(deviceId: string, reason: string): void {
    for (const view of [...this.views.values()])
      if (view.deviceId === deviceId) this.end(view.id, reason);
  }

  /** The session is over: its view and its kept picture end. */
  endSession(sessionId: string, reason: string): void {
    for (const view of [...this.views.values()])
      if (view.sessionId === sessionId) this.end(view.id, reason);
  }

  /** The helper went away: every view ends (nothing reopens by itself). */
  endAll(reason: string): void {
    for (const view of [...this.views.values()]) this.end(view.id, reason);
  }

  /** The deadline and idle rules. Called by the store's own timer. */
  sweep(): void {
    const now = this.options.now();
    for (const view of [...this.views.values()]) {
      if (view.expiresAt <= now) {
        this.end(view.id, "expired");
        continue;
      }
      if (this.options.streaming(view)) {
        view.streamedAt = now;
        continue;
      }
      if (now - view.streamedAt >= DESKTOP_VIEW_IDLE_MS) this.end(view.id, "idle");
    }
  }
}
