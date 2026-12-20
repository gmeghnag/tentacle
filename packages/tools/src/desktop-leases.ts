/**
 * The control-lease STORE (docs/feat/desktop-control-d3.md, O1/O3): at most one
 * lease per session, the helper token that carries it, and the end of both.
 *
 * Stateful by design, and the ONLY stateful part of D3's lease story: every
 * DECISION stays in the pure `core/src/desktop-lease.ts` (`decideDesktopAction`,
 * `leaseStatus`, `extendLease`). This file only remembers, arms and disarms,
 * with an injected clock, timers and transport, so a test owns time and sees
 * every op (no real input outside the opt-in contract test).
 *
 * Who ends a lease: its turn ending (O1), its expiry, the helper's `stopped`
 * event (the kill switch, the person's own input, the window closed — never a
 * mere focus change, fix/desktop-background-windows), the helper exiting, a paired device's Stop, or a detach. Who EXTENDS
 * it: one person — a click on the indicator (the helper's `extend` event) or a
 * tap on a paired device (D4's RPC, which names the device from the socket). No
 * tool path reaches extending code, which is what makes "never by the model"
 * structural.
 */
import { randomUUID } from "node:crypto";
import {
  type DesktopAction,
  type DesktopContext,
  type DesktopDecision,
  type DesktopGrants,
  type DesktopInputKind,
  type DesktopKeysOs,
  type DesktopLease,
  type DesktopRemember,
  type DesktopWindow,
  type LeaseEndReason,
  PAUSE_CAP_MS,
  type PauseAnswer,
  type PersonOrigin,
  type Presence,
  WHOLE_PC_DEFAULT_MINUTES,
  type WholePcConsent,
  answerAllowed,
  appKey,
  endLease,
  extendLease,
  grantLease,
  inputKindOf,
  leaseDurationMs,
  pauseEnd,
  stopDisposition,
  wholePcState,
} from "@tentacle/core";
import { DESKTOP_EVERYTHING, DesktopHelperError, type DesktopHelperEvent } from "./desktop-wire.ts";
import { type BrowserScope, killedText } from "./stopped-text.ts";

/**
 * No token was made, or the one just armed was dropped: the person took control
 * meanwhile. The caller sends nothing and waits for their answer (`awaitPause`).
 */
export class DesktopPausedError extends Error {
  constructor() {
    super("paused: the person has control");
    this.name = "DesktopPausedError";
  }
}

/** What one `arm` puts on the helper. Built here, never by a tool. */
export interface DesktopArm {
  readonly token: string;
  /** The window the token may act on; absent for `launch`/clipboard. */
  readonly window?: string;
  readonly app: string;
  readonly title: string;
  /** The indicator's label, and whose token it is (`busy` compares it). */
  readonly session: string;
  readonly kind: "lease" | "once";
  readonly expiresInMs: number;
  /** feat/desktop-person-pause D5: the person's input on it pauses (a capable helper only). */
  readonly pausable?: true;
}

/**
 * One `watch` window (feat/browser-person-pause D5): the person's input while it
 * lives → `stopped{token: watch}`. No token: it authorizes no injection.
 */
export interface DesktopWatch {
  readonly watch: string;
  /** The indicator's session label. */
  readonly session: string;
  readonly expiresInMs: number;
}

/**
 * The browser's view of the session's ONE pause (feat/browser-person-pause D2):
 * the store's own methods, nothing else — no resume, no answer.
 */
export interface BrowserPausePort {
  watch(
    sessionId: string,
    turnId: string,
    label: { readonly app: string; readonly title: string },
  ): Promise<string | null>;
  unwatch(id: string): void;
  awaitPause(sessionId: string, signal?: AbortSignal): Promise<DesktopPauseOutcome>;
  pauseView(sessionId: string): DesktopPauseView | null;
  /** How many pauses began: an act that saw it move since its call began is not sent. */
  pauses(sessionId: string): number;
  pauseResult(
    sessionId: string,
  ): { readonly outcome: DesktopPauseOutcome; readonly input?: DesktopInputKind } | undefined;
  isRevoked(sessionId: string, turnId: string): boolean;
  /** A browser call begins: from here to the session's end ⌃⌥⎋ reaches this session. */
  browse(sessionId: string, turnId: string): void;
  /** This session's running call hears that everything was closed. Returns the unsubscribe. */
  onKill(sessionId: string, listener: (by: DesktopKill) => void): () => void;
  /** What closed everything, while no person opened `scope` again in this session's browser. */
  stoppedBy(sessionId: string, scope: BrowserScope): DesktopKill | undefined;
  /** A person said yes to a browser question of this session: to act opens reading too. */
  answered(sessionId: string, scope: BrowserScope): void;
  /** What the model reads when `by` ended its call. */
  killedText(by: DesktopKill): string;
}

/** A helper that dies sooner than this after its start was no use to anybody. */
const SHORT_LIFE_MS = 30_000;
/** So many of those in a row, and the browser starts it only now and then. */
const SHORT_LIVES_MAX = 2;
/** How long the browser then waits before the next single try. */
const SHORT_LIFE_REST_MS = 5 * 60_000;

/** The helper's backstop for a lost `unwatch` (one browser act is far shorter). */
export const WATCH_TTL_MS = 60_000;

/** What the helper's pause chip shows (`pause_show`, feat/desktop-person-pause D5). */
export interface DesktopPauseShow {
  readonly pause: string;
  readonly app: string;
  readonly title: string;
  readonly session: string;
  readonly input: string;
  readonly endsInMs: number;
}

/** One session's pause, as a client sees it (D4's `paused`). */
export interface DesktopPauseView {
  readonly pauseId: string;
  readonly app: string;
  readonly title: string;
  readonly input?: DesktopInputKind;
  readonly endsInMs: number;
  /** The paused lease's id (absent: a lent one-shot was paused). */
  readonly leaseId?: string;
}

/** How a waiting tool call's pause ended (`awaitPause`). */
export type DesktopPauseOutcome = "none" | "resumed" | "stopped";

export type DesktopPauseAnswerResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "stale" | "not-a-person" | "expired" | "busy";
    };

/** One session's live lease and its armed token. */
export interface DesktopLeaseRecord {
  /** Minted per lease: what a client names. Never the helper token. */
  readonly id: string;
  readonly lease: DesktopLease;
  readonly token: string;
}

export type DesktopExtendResult =
  | { readonly ok: true; readonly record: DesktopLeaseRecord }
  | { readonly ok: false; readonly reason: "no-lease" | "stale" | "not-live" | "not-a-person" };

export interface DesktopLeaseStoreOptions {
  /** The clock the lease compares (injected: tests own time). */
  readonly now: () => number;
  /** Send `arm`. A grant AWAITS it: the action that follows needs the token. */
  readonly arm: (arm: DesktopArm) => Promise<unknown>;
  /** Send `disarm`. Never awaited: a lease also ends from a timer or an event. */
  readonly disarm: (token: string) => void;
  /** The indicator's session label ("project · the session's title"). */
  readonly labelOf?: (sessionId: string) => string;
  /** The token's source (injected so a test can name it). */
  readonly token?: () => string;
  readonly schedule?: (run: () => void, ms: number) => unknown;
  readonly unschedule?: (handle: unknown) => void;
  /** After every open, extension and end (D4's banner). Its throw is swallowed. */
  readonly onChange?: (sessionId: string) => void;
  /**
   * feat/desktop-person-pause: present ONLY for a helper whose probe said
   * `controls.pause` — the person's input then PAUSES instead of stopping.
   * Absent → today's stop, and no `pausable`/`pause_*` is ever sent.
   */
  readonly pause?: {
    readonly show: (show: DesktopPauseShow) => void;
    readonly clear: (pauseId: string) => void;
  };
  /**
   * feat/browser-person-pause D2: present ONLY for a helper whose probe said
   * `controls.pause && controls.watch` — a token-free watch window on the tap.
   * `on` is AWAITED (its refusal → no watch); `off` is fire-and-forget.
   */
  readonly watch?: {
    readonly on: (watch: DesktopWatch) => Promise<unknown>;
    readonly off: (id: string) => void;
  };
  /** Start the helper again: it went away, and the browser is in use. Never awaited. */
  readonly wake?: () => void;
  /** How long `stopCause` waits for the helper's `stopped` event (default 2 s, fail-closed). */
  readonly stopCauseMs?: number;
}

/** The helper's `extend` event: a click on the indicator, on the computer. */
const INDICATOR: PersonOrigin = { kind: "indicator" };

/** A helper stop reason → why the lease ended (the first reason recorded wins). */
const STOP_REASONS: Readonly<Record<string, LeaseEndReason>> = {
  hotkey: "stop",
  menu: "stop",
  // O13 (d3b): the OS disabled the event tap, so the helper cleared every token.
  "controls-lost": "stop",
  "user-input": "user-input",
  "focus-lost": "focus-lost",
  "window-closed": "window-closed",
  expired: "expiry",
};

/**
 * The reasons that are a PERSON stopping (feat/desktop-auto-accept D5): after
 * one, that turn is not lent again — the next action asks. `expiry`,
 * `window-closed`, `moved` and `auto-off` are not, and neither is `focus-lost`
 * (fix/desktop-background-windows D3): a window that is merely not in front is
 * no one's «no» — the helpers bring it forward themselves and no longer send it.
 */
const PERSON_STOPS: ReadonlySet<LeaseEndReason> = new Set([
  "stop",
  "user-input",
  // feat/desktop-person-pause: a pause nobody answered — «the next action asks again».
  "pause-timeout",
]);

/** How many stopped tokens `stopCause` remembers (an event may land before the op's reply). */
const STOPPED_MEMORY = 64;

/** How a real end is named to the person (feat/desktop-whole-pc P1). */
export type DesktopRealEndBy =
  | "kill-switch"
  | "stop"
  | "controls-lost"
  | "locked"
  | "pause-timeout"
  /** The helper's process went away, and with it the only ear for ⌃⌥⎋. */
  | "helper-exited";

/** The ends that close EVERYTHING, in every session (`DesktopLeases.kill`). */
export type DesktopKill = Extract<
  DesktopRealEndBy,
  "kill-switch" | "stop" | "controls-lost" | "helper-exited"
>;

export interface DesktopRealEnd {
  readonly by: DesktopRealEndBy;
  readonly at: number;
}

/** A helper stop reason that is a real end → its name; anything else is none. */
const REAL_ENDS: Readonly<Record<string, DesktopRealEndBy>> = {
  hotkey: "kill-switch",
  menu: "stop",
  "controls-lost": "controls-lost",
  locked: "locked",
};
/**
 * The helper's stops that close everything: ⌃⌥⎋, the menu's Stop (it is always there,
 * also with nothing armed) and the tap the OS took. On a token or on `*`: the same.
 */
const KILLS: Readonly<Record<string, DesktopKill>> = {
  hotkey: "kill-switch",
  menu: "stop",
  "controls-lost": "controls-lost",
};
const realEndOf = (reason: string | undefined): DesktopRealEndBy | undefined =>
  REAL_ENDS[reason ?? ""];

/** A helper stop reason → the lease end it stands for (unknown: a stop, fail-closed). */
const stopReasonOf = (reason: string | undefined): LeaseEndReason =>
  STOP_REASONS[reason ?? ""] ?? "stop";

interface Held {
  readonly id: string;
  lease: DesktopLease;
  readonly token: string;
  timer?: unknown;
}

/**
 * One session's pause (feat/desktop-person-pause D2). The helper already
 * dropped every token: a paused session holds NONE. `row` is the paused lease
 * (absent: a lent one-shot was paused — the lend stands).
 */
interface Pause {
  readonly id: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly app: string;
  readonly grantKey?: string;
  readonly title: string;
  row?: Held;
  readonly input?: DesktopInputKind;
  readonly endsAt: number;
  timer?: unknown;
  readonly waiters: Set<(outcome: DesktopPauseOutcome) => void>;
}

/** Where the model gave up: the lease the person's input interrupted, and when it did. */
export interface GaveUpPause {
  /** Absent: this helper cannot pause, so the input itself was the giving up. */
  readonly pauseId?: string;
  readonly leaseId: string;
  readonly at: number;
}

/** An app as a grant names it: its display name, and its id when it has one. */
type AppRef = Pick<DesktopWindow, "app" | "grantKey">;

/** What one session's person allowed under auto-accept (feat/desktop-auto-accept). */
interface SessionGrants {
  readonly apps: Set<string>;
  /** Apps with a grant key are held by it alone, never by name too. */
  readonly appKeys: Set<string>;
  display: boolean;
  clipboardRead: boolean;
}

/** One session's whole-PC consent (feat/desktop-whole-pc). `id` is what a client's Stop names. */
interface WholePcRow {
  readonly id: string;
  readonly consent: WholePcConsent;
  suspended?: "idle" | "remote";
  timer?: unknown;
}

/** The consent as a client sees it (D7). */
export interface DesktopWholePcView {
  readonly consentId: string;
  readonly expiresInMs: number;
  readonly suspended?: "idle" | "remote";
}

const recordOf = (row: Held): DesktopLeaseRecord => ({
  id: row.id,
  lease: row.lease,
  token: row.token,
});

export class DesktopLeases {
  private readonly options: DesktopLeaseStoreOptions;
  private readonly held = new Map<string, Held>();
  /** Why each session's last lease ended (D4's banner reads it; tests assert it). */
  private readonly endedBy = new Map<
    string,
    { readonly reason: LeaseEndReason; readonly at: number }
  >();
  /**
   * Auto-accept's per-session lends (feat/desktop-auto-accept D1): the apps the
   * person allowed, and the two disclosures allowed once per session. Memory
   * only, never persisted, never on the wire — a restart asks again.
   */
  private readonly grants = new Map<string, SessionGrants>();
  /** feat/desktop-whole-pc D6: `sessionId` → the person's whole-PC consent (memory only). */
  private readonly wholePc = new Map<string, WholePcRow>();
  /** `sessionId` → the turn a person's stop revoked (D5): that turn asks, always. */
  private readonly revoked = new Map<string, string>();
  /**
   * `sessionId` → the auto-accept generation its grants were recorded under
   * (feat/desktop-auto-accept D4, amend. 1): the switch moving voids them.
   */
  private readonly epochs = new Map<string, number>();
  /**
   * feat/desktop-whole-pc P4: the sessions a person stopped, which ask about every app
   * again although `desktop.autoAllowApps` is on, until auto-accept goes off.
   */
  private readonly askingAgain = new Set<string>();
  /** A one-shot token → whose it is, so a stop on it revokes that turn (D5/T3b). */
  private readonly onceByToken = new Map<
    string,
    {
      readonly sessionId: string;
      readonly turnId: string;
      readonly app: string;
      readonly grantKey?: string;
      readonly title: string;
      readonly lent: boolean;
      /** A browser act's watch window: no token the helper acts on. */
      readonly watch?: true;
    }
  >();
  /**
   * The sessions that touched the desktop → the turn that did last, while it runs (`""`:
   * over). It is how a kill BETWEEN two steps, with nothing armed, knows whose turn it ends.
   */
  private readonly using = new Map<string, string>();
  /**
   * The sessions there are, whether or not they used anything: a person's stop is theirs
   * too. → the turn that used the browser last (`""`: none did).
   */
  private readonly known = new Map<string, string>();
  /**
   * The last time a PERSON closed everything (or the system took their keys). A session
   * this store hears of only later was there too, unless `opened` said it began after.
   */
  private lastStop: { readonly by: DesktopKill; readonly at: number } | undefined;
  /** `sessionId` → what closed everything, and what of its browser a person still has to open. */
  private readonly browserStops = new Map<string, { by: DesktopKill; closed: BrowserScope }>();
  /** The helper went away and none lives yet → the sessions whose browser was told so. */
  private unheard: Set<string> | undefined;
  /** The same sessions, kept while a helper lives: the next one's end may be no news to them. */
  private told = new Set<string>();
  /** When the last helper came back, and how many in a row died soon after. */
  private backAt: number | undefined;
  private shortLives = 0;
  /** After too many of those: no start by the browser before this moment. */
  private restUntil = 0;
  /** The calls running now (`onKill`) → whose they are. */
  private readonly killable = new Map<(by: DesktopKill) => void, string>();
  /** feat/desktop-person-pause: `sessionId` → its pause (memory only, like the grants). */
  private readonly paused = new Map<string, Pause>();
  /** A pause answered Resume whose lease the helper is arming: no token may be made yet. */
  private readonly resuming = new Map<string, Pause>();
  /** The lease tokens being armed: a stop can name one before its arm is answered. */
  private readonly arming = new Map<string, Held>();
  /** `sessionId` → how many pauses began, and how many of those and of a person's stops. */
  private readonly pauseCount = new Map<string, number>();
  private readonly cutCount = new Map<string, number>();
  /** `sessionId` → how its last pause ended, for a call that comes to it late. */
  private readonly lastPause = new Map<
    string,
    { readonly outcome: DesktopPauseOutcome; readonly input?: DesktopInputKind }
  >();
  /** `sessionId` → its last pause the model gave up on (`gaveUpPause`). */
  private readonly gaveUp = new Map<string, GaveUpPause>();
  /** A stopped token → what TS made of it (`stopCause`; bounded, oldest first out). */
  private readonly stoppedTokens = new Map<string, "pause" | "stop">();
  /**
   * feat/desktop-whole-pc P1: `sessionId` → the last REAL end of its control, and
   * when — the kill switch, a person's Stop, the tap the OS took, the locked
   * screen. Display only (the terminal names it); a pause is not one.
   */
  private readonly realEnds = new Map<string, DesktopRealEnd>();
  /** A token → the `stopCause` calls waiting for its `stopped` event. */
  private readonly causeWaiters = new Map<string, Set<(cause: "pause" | "stop") => void>>();

  constructor(options: DesktopLeaseStoreOptions) {
    this.options = options;
  }

  /** The session's lease, live or not — the toolset's `lease` seam. */
  lookup(sessionId: string): DesktopLease | null {
    return this.held.get(sessionId)?.lease ?? null;
  }

  /** The armed token that carries the session's lease (absent if it holds none). */
  tokenOf(sessionId: string): string | null {
    return this.held.get(sessionId)?.token ?? null;
  }

  /** The last real end of this session's control (`null`: none since the last grant). */
  realEnd(sessionId: string): { readonly by: DesktopRealEndBy; readonly agoMs: number } | null {
    const end = this.realEnds.get(sessionId) ?? this.missed(sessionId);
    return end === undefined ? null : { by: end.by, agoMs: Math.max(0, this.now() - end.at) };
  }

  private noteRealEnd(sessionId: string, by: DesktopRealEndBy | undefined): void {
    if (by === undefined) return;
    this.realEnds.set(sessionId, { by, at: this.now() });
  }

  /** Why the session's last lease ended (`null` if none ever has). */
  lastEnd(sessionId: string): { readonly reason: LeaseEndReason; readonly at: number } | null {
    return this.endedBy.get(sessionId) ?? null;
  }

  /** Every live lease (the indicator's view; D4's phone banner reads it too). */
  active(): readonly DesktopLeaseRecord[] {
    return [...this.held.values()].map(recordOf);
  }

  /**
   * Does no session hold anything that dies with the helper (a lease, a pause, a one-shot
   * of a running turn, a watch, a whole-PC consent: `helperExited`), is no turn in the
   * middle of using the desktop, and does no browser call run? Errs on the side of «something is». The grants of a
   * session at rest do not count: they end with the helper, so the next request asks.
   */
  get idle(): boolean {
    return (
      this.held.size === 0 &&
      this.paused.size === 0 &&
      this.resuming.size === 0 &&
      this.arming.size === 0 &&
      this.onceByToken.size === 0 &&
      this.wholePc.size === 0 &&
      this.killable.size === 0 &&
      [...this.using.values()].every((turnId) => turnId === "")
    );
  }

  /** The session's held lease with its id (`null`: none). */
  record(sessionId: string): DesktopLeaseRecord | null {
    const row = this.held.get(sessionId);
    return row === undefined ? null : recordOf(row);
  }

  /** The label the indicator shows for this session. */
  holderOf(sessionId: string): string {
    return this.labelOf(sessionId);
  }

  /** What this session's person already allowed under auto-accept (D1). */
  grantView(sessionId: string): DesktopGrants | undefined {
    const held = this.grants.get(sessionId);
    if (held === undefined) return undefined;
    return {
      ...(held.apps.size > 0 ? { apps: [...held.apps] } : {}),
      ...(held.appKeys.size > 0 ? { appKeys: [...held.appKeys] } : {}),
      ...(held.display ? { display: true as const } : {}),
      ...(held.clipboardRead ? { clipboardRead: true as const } : {}),
    };
  }

  /**
   * An approval under auto-accept remembers what it allowed — the app (amend. 1)
   * or the once-per-session disclosure (amend. 2) — for the rest of the session.
   * An app with a grant key is remembered by it alone.
   */
  remember(sessionId: string, what: DesktopRemember, app?: string, grantKey?: string): void {
    const held = this.grants.get(sessionId) ?? {
      apps: new Set<string>(),
      appKeys: new Set<string>(),
      display: false,
      clipboardRead: false,
    };
    if (what === "app") {
      const key = appKey(app ?? "");
      if (grantKey !== undefined) held.appKeys.add(grantKey);
      else if (key !== "") held.apps.add(key);
    } else if (what === "display") {
      held.display = true;
    } else {
      held.clipboardRead = true;
    }
    this.grants.set(sessionId, held);
  }

  /**
   * fix/desktop-background-windows D6: a launch by one spelling (a bundle id, a
   * path) started an app whose windows are listed under another (its running
   * name). The person's grant of `from` also covers `to` — but ONLY when `from`
   * is already a grant of this session: this never creates one from nothing.
   * The caller keeps never-capture and terminal names out. `true`: aliased.
   */
  aliasApp(sessionId: string, from: AppRef, to: AppRef): boolean {
    const held = this.grants.get(sessionId);
    if (held === undefined) return false;
    const granted =
      from.grantKey !== undefined
        ? held.appKeys.has(from.grantKey)
        : held.apps.has(appKey(from.app));
    if (!granted || appKey(to.app) === "") return false;
    this.remember(sessionId, "app", to.app, to.grantKey);
    return true;
  }

  /** Auto-accept off (OD5): every lend of this session is void — the next action asks. */
  forgetGrants(sessionId: string): void {
    this.grants.delete(sessionId);
  }

  // ---- the whole-PC consent (feat/desktop-whole-pc D5/D6) --------------------

  /** A person said «the whole computer» for `minutes` (absent = the default 30). */
  grantWholePc(sessionId: string, minutes?: number): void {
    this.forgetWholePc(sessionId);
    this.realEnds.delete(sessionId);
    const ms = leaseDurationMs(minutes ?? WHOLE_PC_DEFAULT_MINUTES);
    const grantedAt = this.now();
    const row: WholePcRow = {
      id: randomUUID(),
      consent: { grantedAt, expiresAt: grantedAt + ms },
    };
    row.timer = this.scheduleRun(() => {
      if (this.wholePc.get(sessionId) === row) this.endWholePc(sessionId);
    }, ms);
    this.wholePc.set(sessionId, row);
    this.changed(sessionId);
  }

  hasWholePc(sessionId: string): boolean {
    return this.wholePc.has(sessionId);
  }

  /** The sessions whose consent stands. */
  wholePcSessions(): readonly string[] {
    return [...this.wholePc.keys()];
  }

  /**
   * What the surfaces show between two actions (D7). It lends nothing and ends no
   * lease: the next action is judged by `useWholePc`. A locked screen ends the
   * consent here too (D5).
   */
  showWholePc(sessionId: string, at: Presence): void {
    const row = this.wholePc.get(sessionId);
    if (row === undefined) return;
    if (!at.present && at.why === "locked") {
      this.endWholePc(sessionId);
      return;
    }
    const suspended = at.present ? undefined : at.why === "remote" ? "remote" : "idle";
    if (row.suspended === suspended) return;
    row.suspended = suspended;
    this.changed(sessionId);
  }

  /** The store's timer, for the one who watches the presence. */
  later(run: () => void, ms: number): () => void {
    const timer = this.scheduleRun(run, ms);
    return () => this.unschedule(timer);
  }

  /**
   * Judge the consent for ONE action: `true` only while it is live. An end
   * (expiry, a locked screen) deletes it; a suspension keeps it. Whenever it is
   * not live, a lease opened on its strength alone is over too.
   */
  useWholePc(sessionId: string, at: Presence): boolean {
    const row = this.wholePc.get(sessionId);
    if (row === undefined) return false;
    const state = wholePcState(row.consent, at, this.now());
    if (state === "ended:expiry" || state === "ended:locked") {
      this.endWholePc(sessionId);
      return false;
    }
    const suspended = state === "live" ? undefined : state === "suspended:idle" ? "idle" : "remote";
    if (row.suspended !== suspended) {
      row.suspended = suspended;
      this.changed(sessionId);
    }
    if (suspended === undefined) return true;
    this.dropWholePcLease(sessionId);
    return false;
  }

  /** The consent for the banner (`null`: none, or past its time). */
  wholePcView(sessionId: string): DesktopWholePcView | null {
    const row = this.wholePc.get(sessionId);
    if (row === undefined) return null;
    const expiresInMs = row.consent.expiresAt - this.now();
    if (expiresInMs <= 0) return null;
    return {
      consentId: row.id,
      expiresInMs: Math.floor(expiresInMs),
      ...(row.suspended !== undefined ? { suspended: row.suspended } : {}),
    };
  }

  /** Every end of the consent (D5). The next whole-PC access needs a new one. */
  endWholePc(sessionId: string): void {
    if (!this.forgetWholePc(sessionId)) return;
    this.dropWholePcLease(sessionId);
    // A pause waits on a lease of the consent's: Resume would give it back with no ask.
    const pause = this.paused.get(sessionId);
    if (pause?.row !== undefined && this.onConsentAlone(pause.row.lease)) {
      this.endPauseWithConsent(pause, pause.row.lease);
    }
    this.changed(sessionId);
  }

  private forgetWholePc(sessionId: string): boolean {
    const row = this.wholePc.get(sessionId);
    if (row === undefined) return false;
    this.wholePc.delete(sessionId);
    if (row.timer !== undefined) this.unschedule(row.timer);
    return true;
  }

  /** A LENT lease on an app the person never allowed by itself dies with the consent. */
  private dropWholePcLease(sessionId: string): void {
    const lease = this.held.get(sessionId)?.lease;
    if (lease !== undefined && this.onConsentAlone(lease)) this.close(sessionId, "consent-ended");
  }

  /** No person allowed this lease or its app: only a whole-PC consent can have lent it. */
  private onConsentAlone(lease: DesktopLease): boolean {
    if (lease.implicit !== true) return false;
    // Judged as the decision judges a grant: by the app's identity when it has one,
    // by its name only when it has none.
    const held = this.grants.get(lease.sessionId);
    const { grantKey, app } = lease.window;
    const theirs =
      grantKey !== undefined ? held?.appKeys.has(grantKey) : held?.apps.has(appKey(app));
    return theirs !== true;
  }

  /**
   * The consent ended under a paused lease: so does the lease. No person said Stop, so the
   * turn is not revoked, and the picture may go on from the pause, as after the cap (the
   * lock and the kill switch end it on the computer).
   */
  private endPauseWithConsent(pause: Pause, lease: DesktopLease): void {
    this.forgetPause(pause);
    this.noteGaveUp(pause);
    this.endAsStop(pause.sessionId, pause.turnId, pause, lease, "consent-ended");
    this.settlePause(pause, "stopped");
  }

  /**
   * The session's auto-accept switch has a generation (D4/amend. 1), and grants
   * made under another one are void: «auto-accept switched off → the next action
   * asks again», even when it is switched back on before any desktop action
   * happens — the store never sees the switch, only this value, so it is read on
   * every decision. A generation seen for the first time keeps whatever was
   * granted under it.
   */
  noteEpoch(sessionId: string, epoch: number): void {
    const seen = this.epochs.get(sessionId);
    if (seen === epoch) return;
    if (seen !== undefined) {
      // The switch moved at least once since: a LENT lease is over (auto-off) and
      // the app/display/clipboard grants are void, so this action is a first
      // contact again. A person-granted lease is theirs and is untouched.
      this.endImplicit(sessionId);
      this.forgetGrants(sessionId);
      // The switch ENDS the whole-PC consent; a turn that is not the person's
      // only suspends it, so `forgetGrants` alone never does (D5).
      this.endWholePc(sessionId);
    }
    this.epochs.set(sessionId, epoch);
  }

  /** Did a person's stop take `desktop.autoAllowApps` back from this session (P4)? */
  asksAgain(sessionId: string): boolean {
    return this.askingAgain.has(sessionId) || this.missed(sessionId) !== undefined;
  }

  /** Auto-accept went off: the whole-PC consent ends, and the next switch-on starts clean. */
  autoOff(sessionId: string): void {
    this.endWholePc(sessionId);
    if (this.askingAgain.delete(sessionId)) this.changed(sessionId);
  }

  /** The session is gone: its consent, and the mark of a stop. */
  forgetSession(sessionId: string): void {
    this.known.delete(sessionId);
    this.using.delete(sessionId);
    this.browserStops.delete(sessionId);
    this.unheard?.delete(sessionId);
    this.told.delete(sessionId);
    this.realEnds.delete(sessionId);
    this.askingAgain.delete(sessionId);
    this.lastPause.delete(sessionId);
    this.endWholePc(sessionId);
  }

  /** Did a person's stop end this very turn (D5)? Then nothing is lent in it. */
  isRevoked(sessionId: string, turnId: string): boolean {
    return turnId !== "" && this.revoked.get(sessionId) === turnId;
  }

  /**
   * Auto-accept off mid-lease (OD5): a LEANT lease is over at once. A
   * person-granted one is untouched — it is theirs, not the switch's.
   */
  endImplicit(sessionId: string): void {
    if (this.held.get(sessionId)?.lease.implicit === true) this.close(sessionId, "auto-off");
  }

  /**
   * Open a lease with NO ask (feat/desktop-auto-accept D1): the session lends a
   * window whose app its person already allowed. A lease already held for
   * another window ends `moved` (never a person's stop, so the turn stays lent).
   */
  async openImplicit(
    action: DesktopAction,
    ctx: DesktopContext,
    minutes?: number,
  ): Promise<DesktopLeaseRecord | null> {
    const lease = grantLease({ verdict: "grant" }, action, ctx, minutes);
    if (lease === null) return null;
    return this.hold(lease, "moved");
  }

  /**
   * +10 min by ONE person (`by` is validated at runtime by `extendLease`), on
   * the lease named `leaseId`. `minutes` is the duration that person chose
   * (absent = the default 10, docs/feat/desktop-control-d4c.md); the pure
   * module caps it at 4 h ahead. `seen` is the extension count that person was
   * looking at: a replay, a double tap or a second phone is `stale`, so one tap
   * is one extend (D4 O4). Re-arms the helper with the new expiry.
   */
  extend(
    sessionId: string,
    leaseId: string,
    by: PersonOrigin,
    seen?: number,
    minutes?: number,
  ): DesktopExtendResult {
    const row = this.held.get(sessionId);
    if (row === undefined || row.id !== leaseId) return { ok: false, reason: "no-lease" };
    if (seen !== undefined && seen !== row.lease.extensions.length) {
      return { ok: false, reason: "stale" };
    }
    const extended = extendLease(row.lease, by, this.contextOf(row.lease), minutes);
    if (!extended.ok) {
      // Over (expired or already ended): nothing extends it. A caller that is
      // not a person ends nothing.
      if (extended.reason === "not-live") this.close(sessionId, "expiry");
      return { ok: false, reason: extended.reason };
    }
    row.lease = extended.lease;
    const remaining = Math.max(1, extended.lease.expiresAt - this.now());
    void this.options.arm(this.armOf(extended.lease, row.token, "lease")).then(
      () => {
        // It ended or paused meanwhile: this arm must not give the token back its life.
        if (this.held.get(sessionId) !== row) this.options.disarm(row.token);
      },
      () => {
        if (this.held.get(sessionId) === row) this.close(sessionId, "stop");
      },
    );
    this.clearTimer(row);
    this.scheduleExpiry(row, remaining);
    this.changed(sessionId);
    return { ok: true, record: recordOf(row) };
  }

  /** A person's Stop, naming the lease they saw. `false`: not that lease. */
  stop(sessionId: string, leaseId: string): boolean {
    // feat/desktop-whole-pc D7: the same Stop names the consent, with or without
    // a lease. It stops whatever it was lending too (a pause, the live lease).
    if (this.wholePc.get(sessionId)?.id === leaseId) {
      this.noteRealEnd(sessionId, "stop");
      // The pause first: a person's Stop ends it as one, and its picture too.
      const waiting = this.pauseOf(sessionId);
      if (waiting !== undefined) this.endPause(waiting, "stop");
      this.endWholePc(sessionId);
      this.close(sessionId, "stop");
      // Also with no lease of its own in hand: the rest of the turn is not lent.
      this.revoke(sessionId, this.using.get(sessionId) ?? "");
      this.changed(sessionId);
      return true;
    }
    // feat/desktop-person-pause D2: the phone's Stop on a PAUSED lease answers
    // the pause `stop` — so an older phone's Stop still ends a pause.
    const pause = this.pauseOf(sessionId);
    if (pause?.row !== undefined && pause.row.id === leaseId) {
      this.noteRealEnd(sessionId, "stop");
      this.endPause(pause, "stop");
      return true;
    }
    if (this.held.get(sessionId)?.id !== leaseId) return false;
    this.noteRealEnd(sessionId, "stop");
    this.close(sessionId, "stop");
    return true;
  }

  /**
   * An approved grant ask: remember the lease and ARM it on the helper. Returns
   * `null` when this decision opens no lease (`grants: false`, no window).
   * `minutes` is the duration the person chose (absent = the default 10,
   * docs/feat/desktop-control-d4c.md); `grantLease` clamps it again.
   *
   * The arm is awaited BEFORE the caller acts: a refusal (another session,
   * `busy`) propagates and NOTHING is stored, so nothing is ever acted on.
   */
  async open(
    decision: DesktopDecision,
    action: DesktopAction,
    ctx: DesktopContext,
    minutes?: number,
  ): Promise<DesktopLeaseRecord | null> {
    const lease = grantLease(decision, action, ctx, minutes);
    if (lease === null) return null;
    return this.hold(lease, "turn-end");
  }

  /**
   * Remember a lease and ARM it on the helper (the ONE place that does both, so
   * an ask-approved and a lent lease cannot diverge). `endedReason` is why a
   * lease already held for this session ends.
   *
   * The arm is awaited BEFORE the caller acts: a refusal (another session,
   * `busy`) propagates and NOTHING is stored, so nothing is ever acted on.
   */
  private async hold(
    lease: DesktopLease,
    endedReason: LeaseEndReason,
  ): Promise<DesktopLeaseRecord> {
    if (this.isPaused(lease.sessionId)) throw new DesktopPausedError();
    const token = this.mint();
    const row: Held = { id: randomUUID(), lease, token };
    this.arming.set(token, row);
    try {
      return await this.armUncut(
        lease.sessionId,
        this.armOf(lease, token, "lease"),
        () => {
          if (this.held.get(lease.sessionId) !== undefined) {
            // A dead lease an earlier turn left behind (its turn-end was missed), or
            // one another window's lend replaces (D1 row 8).
            this.close(lease.sessionId, endedReason);
          }
          this.held.set(lease.sessionId, row);
          this.realEnds.delete(lease.sessionId);
          this.scheduleExpiry(row);
          this.changed(lease.sessionId);
          return recordOf(row);
        },
        () => !this.arming.has(token),
      );
    } finally {
      this.arming.delete(token);
    }
  }

  /**
   * Arm a ONE-SHOT token for a hard op or a lent one under auto-accept: it is
   * armed for one op and disarmed right after it — it never becomes a lease and
   * is never remembered as one. `turnId` remembers WHOSE it is, so a stop on it
   * revokes that turn (D5/T3b). `lent` (feat/desktop-person-pause): auto-accept
   * lent it with no ask — only such a one-shot PAUSES on the person's input; a
   * hard ask's one-shot (the person approved that single op) stops as today.
   */
  async armOnce(
    sessionId: string,
    target: DesktopWindow | undefined,
    expiresInMs: number,
    turnId?: string,
    lent = false,
  ): Promise<string> {
    if (this.isPaused(sessionId)) throw new DesktopPausedError();
    const token = this.mint();
    const owned = turnId !== undefined && turnId !== "";
    if (owned) {
      // Before the arm: a touch can name the token before the arm is answered.
      this.onceByToken.set(token, {
        sessionId,
        turnId,
        app: target?.app ?? "",
        ...(target?.grantKey !== undefined ? { grantKey: target.grantKey } : {}),
        title: target?.title ?? "",
        lent,
      });
    }
    const arm: DesktopArm = {
      token,
      ...(target !== undefined ? { window: target.id } : {}),
      app: target?.app ?? "",
      title: target?.title ?? "",
      session: this.labelOf(sessionId),
      kind: "once",
      expiresInMs,
      // Every owned one-shot pauses (feat/desktop-whole-pc P1): a hard ask's too.
      ...(owned && this.options.pause !== undefined ? { pausable: true as const } : {}),
    };
    return this.armUncut(sessionId, arm, () => token);
  }

  /**
   * THE guard on every new token an action uses: its arm is awaited, and whatever the
   * person did meanwhile wins. A pause → `DesktopPausedError`, a stop → `stopped`, and
   * the token is dropped either way. `keep` remembers the token in the same instant as
   * that check, so nothing falls between the two. `gone`: the helper already stopped it.
   */
  private async armUncut<T>(
    sessionId: string,
    arm: DesktopArm,
    keep: () => T,
    gone: () => boolean = () => false,
  ): Promise<T> {
    const pauses = this.pauses(sessionId);
    const cuts = this.cuts(sessionId);
    try {
      await this.options.arm(arm);
    } catch (e) {
      // A half-open lease is worse than none: never remembered, never armed.
      this.options.disarm(arm.token);
      this.onceByToken.delete(arm.token);
      throw e;
    }
    const paused = this.isPaused(sessionId) || this.pauses(sessionId) !== pauses;
    if (!paused && !gone() && this.cuts(sessionId) === cuts) return keep();
    this.options.disarm(arm.token);
    this.onceByToken.delete(arm.token);
    if (paused) throw new DesktopPausedError();
    throw new DesktopHelperError("stopped", "");
  }

  /** Disarm a one-shot token (idempotent: the helper drops unknown tokens). */
  disarm(token: string): void {
    this.options.disarm(token);
  }

  /**
   * End the session's lease. Idempotent, and the FIRST reason wins
   * (`endLease`): a Stop then a window close still reports "stop". `keepsPicture`:
   * see `onHelperEvent` (the helper already dropped the acting token).
   */
  close(sessionId: string, reason: LeaseEndReason, keepsPicture = false): void {
    const row = this.held.get(sessionId);
    if (row === undefined) return;
    this.held.delete(sessionId);
    // Before the revoke: it ends the whole-PC consent, whose news already says why.
    this.recordEnd(row.lease, reason);
    // D5: a PERSON stopped it, so this turn is not lent again — and that app is
    // the one the person refused, so its per-session grant goes too (amend. 1).
    if (PERSON_STOPS.has(reason)) {
      this.revoke(row.lease.sessionId, row.lease.turnId);
      this.dropApp(row.lease.sessionId, row.lease.window);
    }
    if (keepsPicture) this.clearTimer(row);
    else this.release(row);
    this.changed(sessionId);
  }

  // ---- ⌃⌥⎋ closes everything (owner 2026-12-19) ------------------------------

  /**
   * A session begins. An earlier ⌃⌥⎋ was not about it: it starts as any other, with
   * `desktop.autoAllowApps` if that is on. From here on the keys reach it, used or not.
   */
  opened(sessionId: string): void {
    this.known.set(sessionId, "");
  }

  /** A desktop call begins: from here to the session's end a kill reaches this session. */
  use(sessionId: string, turnId: string): void {
    this.meet(sessionId);
    this.using.set(sessionId, turnId);
  }

  /**
   * A browser call begins: from here on a kill reaches this session. While no helper lives
   * nobody hears the keys, so a session its end did not reach asks too, and each call tries
   * to have a helper back: one that keeps dying at once, only every `SHORT_LIFE_REST_MS`.
   */
  browse(sessionId: string, turnId: string): void {
    this.meet(sessionId);
    this.known.set(sessionId, turnId);
    if (this.unheard === undefined) return;
    if (!this.unheard.has(sessionId)) {
      this.unheard.add(sessionId);
      this.closeBrowser(sessionId, "helper-exited");
    }
    if (this.shortLives >= SHORT_LIVES_MAX) {
      const now = this.options.now();
      if (now < this.restUntil) return;
      this.restUntil = now + SHORT_LIFE_REST_MS;
    }
    this.options.wake?.();
  }

  private closeBrowser(sessionId: string, by: DesktopKill): void {
    this.browserStops.set(sessionId, { by, closed: "read" });
  }

  /** A person's stop this session was not there to hear (`undefined`: none). */
  private missed(sessionId: string): { by: DesktopKill; at: number } | undefined {
    return this.known.has(sessionId) ? undefined : this.lastStop;
  }

  /** First heard of now, and never said to be new: what it missed is its own. */
  private meet(sessionId: string): void {
    const stop = this.missed(sessionId);
    if (!this.known.has(sessionId)) this.known.set(sessionId, "");
    if (stop === undefined) return;
    this.realEnds.set(sessionId, stop);
    this.askingAgain.add(sessionId);
    this.closeBrowser(sessionId, stop.by);
  }

  /** A running call of this session hears a kill; the answer stops listening. */
  onKill(sessionId: string, listener: (by: DesktopKill) => void): () => void {
    this.killable.set(listener, sessionId);
    return () => void this.killable.delete(listener);
  }

  /** What closed everything, while no person opened `scope` again in this session's browser. */
  browserStop(sessionId: string, scope: BrowserScope): DesktopKill | undefined {
    const stop = this.browserStops.get(sessionId);
    return scope === "read" && stop?.closed === "act" ? undefined : stop?.by;
  }

  /** A person's yes in THIS session: to an act ends its memory of the stop, to a read half. */
  answered(sessionId: string, scope: BrowserScope): void {
    const stop = this.browserStops.get(sessionId);
    if (scope === "act") this.browserStops.delete(sessionId);
    else if (stop !== undefined) this.browserStops.set(sessionId, { by: stop.by, closed: "act" });
  }

  /**
   * Everything ends, at whatever instant, armed or not: pauses, leases, tokens being
   * armed, one-shots, the whole-PC consent, every app's grant, the screen's and the
   * clipboard's, `desktop.autoAllowApps` (until auto-accept goes off), and the browser
   * (until a person answers for it). The turn is not lent again. Whose: a person's stop is
   * for EVERY session there is, also one that used nothing yet; the helper's own end is, for
   * the desktop, for those that used it, and for the browser for every one. The running calls
   * are told last, so what they read is already over. `told`: the sessions whose browser
   * knows already that no helper stays alive, for which its end is no news.
   */
  private kill(by: DesktopKill, told: ReadonlySet<string> = new Set()): void {
    /** Every session it ends → the turn that ends with it (`""`: none runs). */
    const sessions = new Map<string, string>(
      [...this.grants.keys(), ...this.wholePc.keys()].map((id) => [id, ""]),
    );
    if (by !== "helper-exited") {
      this.lastStop = { by, at: this.now() };
      for (const [sessionId, turnId] of this.known) sessions.set(sessionId, turnId);
    }
    for (const { sessionId, turnId } of [
      // A browser act's watch, and the pause it began: that session may never have
      // touched the desktop.
      ...this.everyPause(),
      // (A browser act's watch is the browser's: no news to a session in `told`.)
      ...[...this.onceByToken.values()].filter((o) => o.watch !== true || !told.has(o.sessionId)),
      ...[...this.held.values()].map((row) => row.lease),
    ]) {
      sessions.set(sessionId, turnId);
    }
    for (const [sessionId, turnId] of this.using) {
      if (turnId !== "" || !sessions.has(sessionId)) sessions.set(sessionId, turnId);
    }
    for (const [sessionId, turnId] of sessions) {
      this.noteRealEnd(sessionId, by);
      const pause = this.pauseOf(sessionId);
      if (pause !== undefined) this.endPause(pause, "kill");
      const held = this.held.get(sessionId);
      if (held !== undefined) {
        this.noteStopped(held.token, "stop");
        this.close(sessionId, "stop");
      }
      this.grants.delete(sessionId);
      this.closeBrowser(sessionId, by);
      this.revoke(sessionId, turnId);
      this.changed(sessionId);
    }
    // Every known session is in `sessions` but after the helper's end: the browser's part then.
    for (const sessionId of this.known.keys()) {
      if (!told.has(sessionId)) this.closeBrowser(sessionId, by);
    }
    for (const [listener, sessionId] of [...this.killable]) {
      if (sessions.has(sessionId) || !told.has(sessionId)) listener(by);
    }
  }

  /**
   * The turn is over (normal end, an error, an abort). A lease lives at most one
   * turn, so it dies here — and so does a lease an earlier turn left behind, so
   * that no token stays armed on the helper.
   */
  turnFinished(sessionId: string, turnId: string): void {
    // A pause lives at most its turn: it ends `turn-end` (no one's «no») and
    // releases whatever waited on it.
    const pause = this.pauseOf(sessionId);
    if (pause !== undefined) this.endPause(pause, "turn-end");
    this.close(sessionId, "turn-end");
    // The revocation and the one-shot owners die WITH the turn: a new turn is a
    // new loan (D5). The per-app grants are the SESSION's: they stay.
    if (this.revoked.get(sessionId) === turnId) {
      this.revoked.delete(sessionId);
    }
    if (this.using.get(sessionId) === turnId) this.using.set(sessionId, "");
    for (const [token, owner] of [...this.onceByToken]) {
      if (owner.sessionId === sessionId && owner.turnId === turnId) {
        this.onceByToken.delete(token);
      }
    }
  }

  /**
   * The helper exited (a crash, a replacement, or the daemon went away): every token is
   * over, and nobody hears ⌃⌥⎋ until another helper lives. So its end counts as one: no
   * grant outlives it, and the keys pressed meanwhile lose nothing. One that dies soon after
   * each start would end the browser again at every call: after `SHORT_LIVES_MAX` the browser
   * starts it once in a while, and a later short life changes nothing for a session told before.
   */
  helperExited(): void {
    const short = this.backAt !== undefined && this.options.now() - this.backAt < SHORT_LIFE_MS;
    const told = short && this.shortLives >= SHORT_LIVES_MAX ? this.told : new Set<string>();
    this.shortLives = short ? this.shortLives + 1 : 0;
    this.restUntil = this.options.now() + SHORT_LIFE_REST_MS;
    this.backAt = undefined;
    this.unheard = new Set(this.known.keys());
    this.told = this.unheard;
    this.kill("helper-exited", told);
    // Every token died with the child: nothing waits for an event that cannot come.
    for (const token of [...this.causeWaiters.keys()]) {
      this.settleCause(token, "stop");
    }
  }

  /** A helper lives again and hears the keys. It answers nothing for the person. */
  helperBack(): void {
    this.unheard = undefined;
    this.backAt = this.options.now();
  }

  // ---- the person's pause (feat/desktop-person-pause D2) ---------------------

  /** Does the person's input pause here (a helper that said `controls.pause`)? */
  get pausable(): boolean {
    return this.options.pause !== undefined;
  }

  /** The session's pause, also while its Resume is arming. */
  private pauseOf(sessionId: string): Pause | undefined {
    return this.paused.get(sessionId) ?? this.resuming.get(sessionId);
  }

  private everyPause(): readonly Pause[] {
    return [...this.paused.values(), ...this.resuming.values()];
  }

  /** Has the person control now? Then no token is made and no act is sent. */
  isPaused(sessionId: string): boolean {
    return this.pauseOf(sessionId) !== undefined;
  }

  /** How many pauses began in this session: a call that saw it move does not act. */
  pauses(sessionId: string): number {
    return this.pauseCount.get(sessionId) ?? 0;
  }

  /** How many times the person cut this session short: a pause, a Stop, ⌃⌥⎋. */
  cuts(sessionId: string): number {
    return this.cutCount.get(sessionId) ?? 0;
  }

  /** How the last pause ended, and the input that began it (`undefined`: none did yet). */
  pauseResult(
    sessionId: string,
  ): { readonly outcome: DesktopPauseOutcome; readonly input?: DesktopInputKind } | undefined {
    return this.lastPause.get(sessionId);
  }

  /** Does the helper take watch windows (feat/browser-person-pause D2)? */
  get watchable(): boolean {
    return this.options.pause !== undefined && this.options.watch !== undefined;
  }

  /**
   * The last time the model gave up with no person's Stop, and when the person's input
   * came: the phone's picture may go on from it. A pause that ended with the 2-minute
   * cap, the turn's end (owner 2026-12-19) or a Resume on a lease already over; or, on
   * a helper that cannot pause, the input itself, which ends the lease at once.
   */
  gaveUpPause(sessionId: string): GaveUpPause | null {
    return this.gaveUp.get(sessionId) ?? null;
  }

  /** When the pause of lease `leaseId` began (`undefined`: that lease is not paused). */
  pausedSince(sessionId: string, leaseId: string): number | undefined {
    const pause = this.paused.get(sessionId);
    return pause?.row?.id === leaseId ? pause.endsAt - PAUSE_CAP_MS : undefined;
  }

  /** The PAUSED lease with its id (`null`: not paused, or a one-shot was). */
  pausedRecord(sessionId: string): DesktopLeaseRecord | null {
    const row = this.paused.get(sessionId)?.row;
    return row === undefined ? null : recordOf(row);
  }

  /** The session's pause as a client sees it (`null`: not paused). */
  pauseView(sessionId: string): DesktopPauseView | null {
    const pause = this.paused.get(sessionId);
    if (pause === undefined) return null;
    return {
      pauseId: pause.id,
      app: pause.app,
      title: pause.title,
      ...(pause.input !== undefined ? { input: pause.input } : {}),
      endsInMs: Math.max(0, pause.endsAt - this.now()),
      ...(pause.row !== undefined ? { leaseId: pause.row.id } : {}),
    };
  }

  /**
   * A tool call waits here while its session is paused: `none` (not paused),
   * `resumed` (a person said Resume) or `stopped` (Stop, the cap, the turn's
   * end, the helper's death, or this call's own abort).
   */
  awaitPause(sessionId: string, signal?: AbortSignal): Promise<DesktopPauseOutcome> {
    const pause = this.pauseOf(sessionId);
    if (pause === undefined) return Promise.resolve("none");
    if (signal?.aborted === true) return Promise.resolve("stopped");
    return new Promise((resolve) => {
      const onAbort = (): void => {
        pause.waiters.delete(waiter);
        resolve("stopped");
      };
      const waiter = (outcome: DesktopPauseOutcome): void => {
        signal?.removeEventListener("abort", onAbort);
        resolve(outcome);
      };
      pause.waiters.add(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * feat/browser-person-pause D2: open a token-free watch window for one browser
   * act. The person's input during it lands on the lent one-shot path
   * (`onHelperEvent`), so it PAUSES the session exactly like desktop. `null`
   * (no op sent, or refused / silent within `stopCauseMs`): the act runs
   * unwatched, exactly as before — a watch never blocks the browser.
   */
  async watch(
    sessionId: string,
    turnId: string,
    label: { readonly app: string; readonly title: string },
  ): Promise<string | null> {
    const watch = this.options.watch;
    // Without `pause` a watched input would only STOP: never watch then.
    if (watch === undefined || !this.watchable || turnId === "" || this.isPaused(sessionId)) {
      return null;
    }
    // The op would start a helper: one that keeps dying is started by `browse` alone.
    if (this.unheard !== undefined && this.shortLives >= SHORT_LIVES_MAX) return null;
    const id = this.mint();
    this.onceByToken.set(id, {
      sessionId,
      turnId,
      app: label.app,
      title: label.title,
      lent: true,
      watch: true,
    });
    const deadline: { timer?: unknown } = {};
    const timedOut = new Promise<false>((resolve) => {
      deadline.timer = this.scheduleRun(() => resolve(false), this.options.stopCauseMs ?? 2_000);
    });
    let ok: boolean;
    try {
      ok = await Promise.race([
        watch
          .on({ watch: id, session: this.labelOf(sessionId), expiresInMs: WATCH_TTL_MS })
          .then(() => true),
        timedOut,
      ]);
    } catch {
      ok = false;
    } finally {
      if (deadline.timer !== undefined) this.unschedule(deadline.timer);
    }
    if (!ok) {
      this.onceByToken.delete(id);
      // A late success still lives on the helper: drop it (its TTL is the backstop).
      try {
        watch.off(id);
      } catch {
        // Best-effort.
      }
      return null;
    }
    return id;
  }

  /**
   * Close a watch window (fire-and-forget). Its record stays until the turn's
   * end, so a `stopped` that crosses this still pauses (Failure modes).
   */
  unwatch(id: string): void {
    try {
      this.options.watch?.off(id);
    } catch {
      // The helper's TTL drops it.
    }
  }

  /** The browser's view of this store (feat/browser-person-pause D2). */
  browserPort(os: DesktopKeysOs): BrowserPausePort {
    return {
      watch: (sessionId, turnId, label) => this.watch(sessionId, turnId, label),
      unwatch: (id) => this.unwatch(id),
      awaitPause: (sessionId, signal) => this.awaitPause(sessionId, signal),
      pauseView: (sessionId) => this.pauseView(sessionId),
      pauses: (sessionId) => this.pauses(sessionId),
      pauseResult: (sessionId) => this.pauseResult(sessionId),
      isRevoked: (sessionId, turnId) => this.isRevoked(sessionId, turnId),
      browse: (sessionId, turnId) => this.browse(sessionId, turnId),
      onKill: (sessionId, listener) => this.onKill(sessionId, listener),
      stoppedBy: (sessionId, scope) => this.browserStop(sessionId, scope),
      answered: (sessionId, scope) => this.answered(sessionId, scope),
      killedText: (by) => killedText(by, os, "browser"),
    };
  }

  /**
   * An op failed `stopped`: what did TS make of that token's `stopped` event?
   * The event may land before or after the op's reply (another thread in the
   * helper), so a remembered one answers at once; else this waits for it, the
   * helper's death, or `stopCauseMs` — then `stop` (fail-closed = today).
   */
  stopCause(token: string, signal?: AbortSignal): Promise<"pause" | "stop"> {
    const known = this.stoppedTokens.get(token);
    if (known !== undefined) return Promise.resolve(known);
    if (signal?.aborted === true) return Promise.resolve("stop");
    return new Promise((resolve) => {
      const deadline: { timer?: unknown } = {};
      const onAbort = (): void => done("stop");
      const done = (cause: "pause" | "stop"): void => {
        this.causeWaiters.get(token)?.delete(done);
        if (this.causeWaiters.get(token)?.size === 0) this.causeWaiters.delete(token);
        if (deadline.timer !== undefined) this.unschedule(deadline.timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(cause);
      };
      const set = this.causeWaiters.get(token) ?? new Set();
      set.add(done);
      this.causeWaiters.set(token, set);
      signal?.addEventListener("abort", onAbort, { once: true });
      deadline.timer = this.scheduleRun(() => done("stop"), this.options.stopCauseMs ?? 2_000);
    });
  }

  /**
   * A person answered the pause they saw (`pauseId`). Exactly two callers: the
   * helper's `pause_answer` event (the indicator) and the daemon's RPC (the
   * paired device, named from its socket). A resume needs a person; a stop is
   * anyone's. A stale id (a replay, a second phone, after the cap) is `stale`.
   */
  async answerPause(
    sessionId: string,
    pauseId: string,
    answer: "resume" | "stop" | "kill",
    by: unknown,
  ): Promise<DesktopPauseAnswerResult> {
    const pause = this.everyPause().find((p) => p.sessionId === sessionId && p.id === pauseId);
    if (pause === undefined) return { ok: false, reason: "stale" };
    if (answer !== "resume") {
      this.noteRealEnd(sessionId, answer === "kill" ? "kill-switch" : "stop");
      this.endPause(pause, answer);
      return { ok: true };
    }
    if (!answerAllowed("resume", by)) return { ok: false, reason: "not-a-person" };
    if (this.resuming.get(sessionId) === pause) return { ok: false, reason: "stale" };
    // Out of the map FIRST: a second answer while the re-arm is awaited is stale.
    this.forgetPause(pause);
    const row = pause.row;
    if (row === undefined) {
      // A lent one-shot: the lend stands, the next op arms its own one-shot.
      this.changed(sessionId);
      this.settlePause(pause, "resumed");
      return { ok: true };
    }
    if (row.lease.expiresAt <= this.now()) {
      this.noteGaveUp(pause);
      this.recordEnd(row.lease, "expiry");
      this.changed(sessionId);
      this.settlePause(pause, "stopped");
      return { ok: false, reason: "expired" };
    }
    const onConsent = this.wholePc.has(sessionId) && this.onConsentAlone(row.lease);
    // Decision 2: a NEW token, the same lease and expiry.
    const token = this.mint();
    const resumed: Held = { id: row.id, lease: row.lease, token };
    this.resuming.set(sessionId, pause);
    this.arming.set(token, resumed);
    let refused = false;
    try {
      await this.options.arm(this.armOf(row.lease, token, "lease"));
    } catch {
      refused = true;
    }
    this.arming.delete(token);
    // A Stop, ⌃⌥⎋, the turn's end or a new touch (`startPause`) came while the helper
    // armed, and it wins.
    if (this.resuming.get(sessionId) !== pause) {
      this.options.disarm(token);
      return { ok: false, reason: "stale" };
    }
    this.resuming.delete(sessionId);
    if (refused) {
      // Decision 11: refused (`busy`: another session took control) — a stop.
      this.options.disarm(token);
      this.endAsStop(sessionId, row.lease.turnId, row.lease.window, row.lease, "stop");
      this.settlePause(pause, "stopped");
      return { ok: false, reason: "busy" };
    }
    if (onConsent && !this.wholePc.has(sessionId)) {
      // The consent ended while the helper armed: the lease ended with it.
      this.options.disarm(token);
      this.noteGaveUp(pause);
      this.recordEnd(row.lease, "consent-ended");
      this.changed(sessionId);
      this.settlePause(pause, "stopped");
      return { ok: false, reason: "expired" };
    }
    if (this.held.get(sessionId) !== undefined) {
      // The turn moved on meanwhile (it cannot while waiting, but never stack two).
      this.options.disarm(token);
      this.settlePause(pause, "stopped");
      return { ok: false, reason: "stale" };
    }
    this.held.set(sessionId, resumed);
    this.scheduleExpiry(resumed);
    this.changed(sessionId);
    this.settlePause(pause, "resumed");
    return { ok: true };
  }

  /**
   * The helper's own news. `stopped`: that token is gone — end the lease it
   * belongs to (an unknown token is a one-shot's, and nothing is held for it).
   * `extend`: a person's click on the indicator, validated here (a stale token
   * is ignored and disarmed; the helper never extends by itself).
   *
   * `keepsPicture`: the stopped token carries a live picture the helper re-held
   * as a view. The person's input then sends NO `disarm`, pause or stop (it would
   * drop that hold and the picture with it); the toolset owns the hold and disarms it
   * at the picture's end.
   */
  onHelperEvent(event: DesktopHelperEvent, keepsPicture = false): void {
    // A ONE-SHOT token's stop (D5/T3b): nothing is held for it, but when a
    // PERSON stopped it the turn it belonged to must ask again — that is their
    // own "no" for this turn. A closed window or an expiry is no one's "no"
    // (fix/desktop-background-windows D3), exactly as `close` judges a lease.
    if (event.event === "pause_answer") {
      // feat/desktop-person-pause: the chip, the menu or the chord — the
      // indicator, a person on the computer. `token` is the PAUSE id.
      const pause = [...this.paused.values()].find((p) => p.id === event.token);
      if (pause === undefined) return;
      if (event.reason === "resume") {
        void this.answerPause(pause.sessionId, pause.id, "resume", INDICATOR);
      } else if (event.reason === "stop" || event.reason === "kill") {
        this.kill(event.reason === "kill" ? "kill-switch" : "stop");
      }
      return;
    }
    const kill = event.event === "stopped" ? KILLS[event.reason ?? ""] : undefined;
    if (kill !== undefined) {
      this.kill(kill);
      return;
    }
    if (event.token === DESKTOP_EVERYTHING) {
      // feat/desktop-whole-pc D5: a locked screen ends the whole-PC consents and nothing
      // else. A session's grants outlive it, and a pause on the person's own lease waits on.
      if (event.event === "stopped") {
        for (const sessionId of [...this.wholePc.keys()]) {
          this.noteRealEnd(sessionId, realEndOf(event.reason) ?? "stop");
          this.endWholePc(sessionId);
        }
      }
      return;
    }
    const capable = this.options.pause !== undefined;
    const input = inputKindOf(event.input);
    const once = this.onceByToken.get(event.token);
    if (once !== undefined && event.event === "stopped") {
      this.onceByToken.delete(event.token);
      const token = once.lent ? "lent" : "hard";
      if (stopDisposition(event.reason, { capable, token }) === "pause") {
        this.noteStopped(event.token, "pause");
        this.startPause({
          sessionId: once.sessionId,
          turnId: once.turnId,
          app: once.app,
          ...(once.grantKey !== undefined ? { grantKey: once.grantKey } : {}),
          title: once.title,
          ...(input !== undefined ? { input } : {}),
        });
        return;
      }
      this.noteStopped(event.token, "stop");
      this.noteRealEnd(once.sessionId, realEndOf(event.reason));
      if (PERSON_STOPS.has(stopReasonOf(event.reason))) {
        this.revoke(once.sessionId, once.turnId);
        this.dropApp(once.sessionId, once);
        this.changed(once.sessionId);
      }
      return;
    }
    const arming = this.arming.get(event.token);
    const row = arming ?? this.rowOfToken(event.token);
    if (row === undefined) {
      // A hard ask's one-shot (or a token already gone): today's stop.
      if (event.event === "stopped") this.noteStopped(event.token, "stop");
      return;
    }
    if (event.event === "stopped") {
      if (stopDisposition(event.reason, { capable, token: "lease" }) === "pause") {
        this.noteStopped(event.token, "pause");
        if (arming === undefined) this.held.delete(row.lease.sessionId);
        if (keepsPicture) this.clearTimer(row);
        else this.release(row);
        this.startPause({
          sessionId: row.lease.sessionId,
          turnId: row.lease.turnId,
          app: row.lease.window.app,
          ...(row.lease.window.grantKey !== undefined
            ? { grantKey: row.lease.window.grantKey }
            : {}),
          title: row.lease.window.title,
          row,
          ...(input !== undefined ? { input } : {}),
        });
        return;
      }
      this.noteStopped(event.token, "stop");
      this.noteRealEnd(row.lease.sessionId, realEndOf(event.reason));
      const reason = stopReasonOf(event.reason);
      if (arming !== undefined) {
        // Stopped before its arm was answered: whoever awaits it finds it gone.
        this.arming.delete(event.token);
        const { sessionId, turnId, window } = row.lease;
        const pause = this.resuming.get(sessionId);
        if (pause !== undefined) this.forgetPause(pause);
        this.endAsStop(sessionId, turnId, window, row.lease, reason);
        if (pause !== undefined) this.settlePause(pause, "stopped");
        return;
      }
      const byInput = reason === "user-input";
      // No pause on this helper: the person's input is the model giving up, now. The
      // kill switch, the menu and lost controls are other reasons, and real ends.
      if (byInput) {
        this.gaveUp.set(row.lease.sessionId, { leaseId: row.id, at: this.now() });
      }
      this.close(row.lease.sessionId, reason, byInput && keepsPicture);
      return;
    }
    // Only a person's indicator click extends; any other kind (a `stream`
    // event, docs/feat/live-lv1c.md OD-C1) is never a lease event.
    if (event.event === "extend") {
      this.extend(row.lease.sessionId, row.id, INDICATOR);
    }
  }

  // ---- private ---------------------------------------------------------------

  /**
   * Pause the session: NOT a revoke, NOT a drop — the turn waits for a person.
   * Already paused (a second token of the same session): the pause stands.
   */
  private startPause(input: {
    readonly sessionId: string;
    readonly turnId: string;
    readonly app: string;
    readonly grantKey?: string;
    readonly title: string;
    readonly row?: Held;
    readonly input?: DesktopInputKind;
  }): void {
    if (this.paused.has(input.sessionId)) return;
    const pause: Pause = {
      ...input,
      id: randomUUID(),
      endsAt: this.now() + PAUSE_CAP_MS,
      waiters: new Set(),
    };
    pause.timer = this.scheduleRun(() => {
      if (this.paused.get(pause.sessionId) === pause) this.endPause(pause, "timeout");
    }, PAUSE_CAP_MS);
    const arming = this.resuming.get(pause.sessionId);
    if (arming !== undefined) {
      // Touched again while its Resume was arming: the loan and whoever waits are this
      // pause's now, so a session never has two.
      this.resuming.delete(pause.sessionId);
      pause.row ??= arming.row;
      for (const waiter of arming.waiters) pause.waiters.add(waiter);
      arming.waiters.clear();
    }
    this.paused.set(pause.sessionId, pause);
    this.pauseCount.set(pause.sessionId, this.pauses(pause.sessionId) + 1);
    this.cut(pause.sessionId);
    try {
      this.options.pause?.show({
        pause: pause.id,
        app: pause.app,
        title: pause.title,
        session: this.labelOf(pause.sessionId),
        input: pause.input ?? "",
        endsInMs: PAUSE_CAP_MS,
      });
    } catch {
      // The chip is a view; the phone and the cap still end the pause.
    }
    this.changed(pause.sessionId);
  }

  /** Take a pause out of the store: its cap stops, the helper clears the chip. */
  private forgetPause(pause: Pause): void {
    for (const map of [this.paused, this.resuming]) {
      if (map.get(pause.sessionId) === pause) map.delete(pause.sessionId);
    }
    if (pause.timer !== undefined) this.unschedule(pause.timer);
    pause.timer = undefined;
    try {
      this.options.pause?.clear(pause.id);
    } catch {
      // A dead helper shows no chip.
    }
  }

  private settlePause(pause: Pause, outcome: DesktopPauseOutcome): void {
    this.lastPause.set(pause.sessionId, {
      outcome,
      ...(pause.input !== undefined ? { input: pause.input } : {}),
    });
    for (const waiter of [...pause.waiters]) waiter(outcome);
    pause.waiters.clear();
  }

  /** A pause that did NOT resume: it ends like today's stop (or the turn's end). */
  private endPause(pause: Pause, answer: Exclude<PauseAnswer, "resume">): void {
    if (!this.everyPause().includes(pause)) return;
    this.forgetPause(pause);
    // Nobody said Stop (owner 2026-12-19): a turn that ends is no person's end either.
    if (answer === "timeout" || answer === "turn-end") this.noteGaveUp(pause);
    if (answer === "timeout") this.noteRealEnd(pause.sessionId, "pause-timeout");
    this.endAsStop(pause.sessionId, pause.turnId, pause, pause.row?.lease, pauseEnd(answer));
    this.settlePause(pause, "stopped");
  }

  private noteGaveUp(pause: Pause): void {
    if (pause.row === undefined) return;
    this.gaveUp.set(pause.sessionId, {
      pauseId: pause.id,
      leaseId: pause.row.id,
      at: pause.endsAt - PAUSE_CAP_MS,
    });
  }

  /** Record a paused lease's (or one-shot's) end; a PERSON stop revokes the turn and the app. */
  private endAsStop(
    sessionId: string,
    turnId: string,
    app: AppRef,
    lease: DesktopLease | undefined,
    reason: LeaseEndReason,
  ): void {
    // Before the revoke, as in `close`.
    if (lease !== undefined) {
      this.recordEnd(lease, reason);
    } else {
      this.endedBy.set(sessionId, { reason, at: this.now() });
    }
    if (PERSON_STOPS.has(reason)) {
      this.revoke(sessionId, turnId);
      this.dropApp(sessionId, app);
    }
    this.changed(sessionId);
  }

  /** Remember what a stopped token meant, and answer whoever waits for it. */
  private noteStopped(token: string, cause: "pause" | "stop"): void {
    this.stoppedTokens.set(token, cause);
    while (this.stoppedTokens.size > STOPPED_MEMORY) {
      const oldest = this.stoppedTokens.keys().next().value;
      if (oldest === undefined) break;
      this.stoppedTokens.delete(oldest);
    }
    this.settleCause(token, cause);
  }

  private settleCause(token: string, cause: "pause" | "stop"): void {
    const waiters = this.causeWaiters.get(token);
    if (waiters === undefined) return;
    this.causeWaiters.delete(token);
    for (const done of [...waiters]) done(cause);
  }

  private scheduleRun(run: () => void, ms: number): unknown {
    const schedule = this.options.schedule ?? ((fn, at) => setTimeout(fn, at));
    return schedule(run, ms);
  }

  private unschedule(handle: unknown): void {
    const unschedule = this.options.unschedule ?? ((h) => clearTimeout(h as never));
    unschedule(handle);
  }

  /** A listener's failure is never the lease's: a stop must still stop. */
  private changed(sessionId: string): void {
    try {
      this.options.onChange?.(sessionId);
    } catch {
      // The banner misses one frame; the snapshot repairs it.
    }
  }

  private now(): number {
    return this.options.now();
  }

  /** D5: this turn is not lent again (an empty turn id is nothing to revoke). */
  private revoke(sessionId: string, turnId: string): void {
    // Every caller is a PERSON's stop, so the whole-PC consent ends with it (D5).
    this.endWholePc(sessionId);
    this.askingAgain.add(sessionId);
    this.cut(sessionId);
    if (turnId !== "") this.revoked.set(sessionId, turnId);
    // Stop means stop: a single act under way loses its token too, half a text included.
    for (const [token, owner] of [...this.onceByToken]) {
      if (owner.sessionId !== sessionId || owner.watch === true) continue;
      this.onceByToken.delete(token);
      this.noteStopped(token, "stop");
      this.options.disarm(token);
    }
  }

  /** The person took control, or said stop: a token being armed meanwhile is not used. */
  private cut(sessionId: string): void {
    this.cutCount.set(sessionId, (this.cutCount.get(sessionId) ?? 0) + 1);
  }

  /** Amend. 1: a stop on an app takes back that app's lend for the session. */
  private dropApp(sessionId: string, app: AppRef): void {
    const held = this.grants.get(sessionId);
    if (held === undefined) return;
    held.apps.delete(appKey(app.app));
    if (app.grantKey !== undefined) held.appKeys.delete(app.grantKey);
  }

  private labelOf(sessionId: string): string {
    return this.options.labelOf?.(sessionId) ?? sessionId;
  }

  private mint(): string {
    return (this.options.token ?? randomUUID)();
  }

  private armOf(lease: DesktopLease, token: string, kind: "lease" | "once"): DesktopArm {
    return {
      token,
      window: lease.window.id,
      app: lease.window.app,
      title: lease.window.title,
      session: this.labelOf(lease.sessionId),
      kind,
      expiresInMs: Math.max(1, lease.expiresAt - this.now()),
      ...(this.options.pause !== undefined ? { pausable: true as const } : {}),
    };
  }

  /** A lease's own context: judged by TIME here, so its turn is its own. */
  private contextOf(lease: DesktopLease): DesktopContext {
    return {
      sessionId: lease.sessionId,
      turnId: lease.turnId,
      now: this.now(),
      neverCapture: [],
    };
  }

  private rowOfToken(token: string): Held | undefined {
    for (const row of this.held.values()) {
      if (row.token === token) return row;
    }
    return undefined;
  }

  /** End a held row: its timer stops, the helper drops the token. */
  private release(row: Held): void {
    this.clearTimer(row);
    this.options.disarm(row.token);
  }

  /** The pure module owns the stamp: the FIRST reason recorded wins. */
  private recordEnd(lease: DesktopLease, reason: LeaseEndReason): void {
    const ended = endLease(lease, reason, this.now()).ended;
    if (ended !== undefined) this.endedBy.set(lease.sessionId, ended);
  }

  private scheduleExpiry(row: Held, ms?: number): void {
    const delay = ms ?? Math.max(1, row.lease.expiresAt - this.now());
    const schedule = this.options.schedule ?? ((run, at) => setTimeout(run, at));
    row.timer = schedule(() => {
      // The helper has its own monotonic backstop; this is the TS half of it.
      this.close(row.lease.sessionId, "expiry");
    }, delay);
  }

  private clearTimer(row: Held): void {
    if (row.timer === undefined) return;
    const unschedule = this.options.unschedule ?? ((handle) => clearTimeout(handle as never));
    unschedule(row.timer);
    row.timer = undefined;
  }
}
