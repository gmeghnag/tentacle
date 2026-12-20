/**
 * The desktop control banner (docs/feat/desktop-control-d4.md S4), React-free:
 * the daemon's lease state → what the banner shows, when its thumbnail is
 * pulled, and the Stop / +10 min calls.
 *
 * Two rules are pinned here: the time left is THIS phone's receipt time plus
 * `expiresInMs` (never the computer's clock, O5), and `extend` is called only
 * by `extend()` — the button's `onPress` — with the `seen` the person was shown,
 * once, never retried (O4).
 */
import type { SessionDesktopLeaseNotice } from "@tentacle/client";
import {
  LEASE_DEFAULT_MINUTES,
  WHOLE_PC_PAUSED_WHY,
  parseLeaseMinutes,
  wholePcMinutesLeft,
} from "@tentacle/core";
import type { DesktopThumbnailResult } from "@tentacle/protocol";
import {
  type DesktopLiveEvent,
  type DesktopLiveView,
  type LiveAttemptSession,
  createLiveAttempt,
} from "./desktop-live-attempt.ts";
import { sanitizeDisplay } from "./display-text.ts";
import type { LiveQuality, LiveQualityHolder } from "./live-quality-store.ts";

export {
  LIVE_ICE_FETCH_MS,
  LIVE_ICE_MS,
  LIVE_ICE_TURN_MS,
  iceServersOf,
} from "./desktop-live-attempt.ts";
export type {
  DesktopLiveEvent,
  DesktopLiveStatus,
  DesktopLiveView,
} from "./desktop-live-attempt.ts";

/** How often the live thumbnail is pulled while someone looks. */
export const DESKTOP_POLL_MS = 3_000;
const TICK_MS = 1_000;
/** How long "control already ended" stays after the lease is gone. */
export const DESKTOP_ENDED_NOTE_MS = 5_000;

/** feat/desktop-person-pause: a pause nobody answered within the cap. */
export const PAUSE_TIMEOUT_NOTE = "Desktop control ended: no answer · the next action asks again";

/** The `RemoteSession` members the banner uses. */
export interface DesktopBannerSession extends LiveAttemptSession {
  desktopLeaseStop(leaseId: string): Promise<{ ok: boolean; reason?: string }>;
  desktopLeaseExtend(
    leaseId: string,
    seen: number,
    minutes?: number,
  ): Promise<{ ok: boolean; reason?: string }>;
  desktopThumbnail(
    of: { kind: "lease"; id: string },
    have?: string,
  ): Promise<DesktopThumbnailResult>;
  /** feat/desktop-person-pause: the person's Resume / Stop on the pause shown. */
  desktopPauseAnswer?(
    pauseId: string,
    answer: "resume" | "stop",
  ): Promise<{ ok: boolean; reason?: string }>;
}

/** The pause banner's line (feat/desktop-person-pause): what the person did, in words. */
export function pauseInputPhrase(input: string): string {
  switch (input) {
    case "pointer":
      return "you moved the mouse";
    case "key":
      return "you pressed a key";
    case "click":
      return "you clicked";
    case "scroll":
      return "you scrolled";
    case "gesture":
      return "you used a gesture";
    default:
      return "you used the computer";
  }
}

/** The picture a lease left on, when the cap is not what ended the model's control. */
export const CONTROL_ENDED_NOTE = "Control already ended";

/** The live view starts only for a lease that offers it, expanded, in the foreground. */
export function livePlan(facts: {
  available: boolean;
  expanded: boolean;
  active: boolean;
  hasLease: boolean;
}): boolean {
  return facts.available && facts.expanded && facts.active && facts.hasLease;
}

export interface DesktopPicture {
  /** A `data:` URI. */
  readonly uri: string;
  readonly width: number;
  readonly height: number;
}

/** The whole-computer consent with its own Stop (feat/desktop-whole-pc D7/D9). */
export interface WholePcRow {
  /** What Stop names. */
  readonly consentId: string;
  readonly glyph: string;
  readonly line: string;
  readonly detail: string;
  readonly canStop: boolean;
}

export type DesktopBannerView =
  | {
      readonly kind: "live";
      readonly leaseId: string;
      /** The extension count shown: what a tap on +10 min sends back. */
      readonly seen: number;
      /** Compact (2A) by default; expanded (2B) draws the picture and buttons. */
      readonly expanded: boolean;
      readonly holder: string;
      readonly app: string;
      readonly title: string;
      /** `m:ss`. */
      readonly left: string;
      /** The extend's minutes field text (d4c), prefilled "10". */
      readonly extendMinutes: string;
      /** «Add n min», or what to type when the field is not 1..240 (text, not colour). */
      readonly extendLabel: string;
      readonly canExtend: boolean;
      readonly canStop: boolean;
      readonly thumbnail: DesktopPicture | null;
      readonly note: string | null;
      /** Absent unless the lease offers live video (flag off ⇒ today's view exactly). */
      readonly live?: DesktopLiveView;
      /** The whole-computer consent's line, while it stands beside this lease. */
      readonly wholePc?: string;
    }
  /** feat/desktop-whole-pc D7: the consent stands and no window is leased now. */
  | ({
      readonly kind: "wholePc";
      readonly note: string | null;
      /** A site just ended this phone's kept picture: said here, as no `ended` banner shows. */
      readonly site?: SiteEnd;
    } & WholePcRow)
  /**
   * feat/desktop-person-pause: the person's input PAUSED control on the computer
   * and the turn waits. It opens by itself; Resume / Stop answer the pause.
   * Stop (`answerPause(pauseId, "stop")`) ends the model AND the picture.
   */
  | {
      readonly kind: "paused";
      readonly pauseId: string;
      readonly holder: string;
      readonly app: string;
      readonly title: string;
      /** «you moved the mouse» … */
      readonly input: string;
      /** The daemon's word for it (`key`, `pointer`, …), for a screen in another language. */
      readonly inputCode: string;
      /** The picture the model left on was ended by its site: `never-page`, `page-unknown`. */
      readonly site?: SiteEnd;
      /** `m:ss` until the pause ends by itself (no answer). */
      readonly left: string;
      readonly canResume: boolean;
      readonly canStop: boolean;
      readonly note: string | null;
      /** The picture this phone was streaming goes on; absent: it was streaming none. */
      readonly live?: DesktopLiveView;
      /** The whole-computer consent's line, as beside a live lease. This Stop ends it too. */
      readonly wholePc?: string;
    }
  /**
   * docs/fix/live-video-encoder.md: the model gave up and the picture this phone was
   * streaming goes on, the same stream. Stop is `stop(viewId)`.
   */
  | {
      readonly kind: "kept";
      readonly viewId: string;
      readonly holder: string;
      readonly app: string;
      readonly title: string;
      /** Why the model no longer acts. */
      readonly reason: string;
      /** `no-answer`: nobody answered the pause; `stopped`: the person's input ended it. */
      readonly why: "no-answer" | "finished" | "stopped";
      /** `m:ss` until the picture ends by itself (30 minutes from the pause). */
      readonly left: string;
      readonly canStop: boolean;
      readonly note: string | null;
      readonly live: DesktopLiveView;
      /**
       * The whole-computer consent still stands (a turn that ended in a pause leaves it):
       * its own line and its own Stop, as Close ends the picture alone.
       */
      readonly wholePc?: WholePcRow;
    }
  | { readonly kind: "ended"; readonly note: string; readonly site?: SiteEnd };

/** The words of `pictureEnded`: a site ended the picture the model left on. */
export type SiteEnd = "never-page" | "page-unknown";
const siteEndOf = (word: string | undefined): SiteEnd | undefined =>
  word === "never-page" || word === "page-unknown" ? word : undefined;

/** What the English `note` of an ended banner says for a site (a screen reads `site`). */
export const SITE_ENDED_NOTE = "The picture ended: its page is not shown";

/** A frame reply as a picture, or `null` when it carries none. */
export function pictureOf(result: DesktopThumbnailResult): DesktopPicture | null {
  const { mimeType, data, width, height } = result;
  if (!result.ok || data === undefined || width === undefined || height === undefined) {
    return null;
  }
  // The type goes into a URI: only the two the helper produces.
  if (mimeType !== "image/png" && mimeType !== "image/jpeg") return null;
  return { uri: `data:${mimeType};base64,${data}`, width, height };
}

/**
 * The height of a window picture drawn in a box `boxWidth` wide: the picture's
 * own shape, capped at `max`. The box keeps the full width and the picture is
 * contained in it (a style cap over an aspect ratio would narrow it instead).
 */
export function pictureHeight(
  boxWidth: number,
  picture: { readonly width: number; readonly height: number },
  max: number,
): number {
  const shaped = (boxWidth * picture.height) / picture.width;
  return Number.isFinite(shaped) && shaped > 0 ? Math.min(Math.round(shaped), max) : max;
}

/**
 * The consent in words (D7/D9, the owner's phone banner A): one line and why; a
 * glyph AND text say it is paused, never colour alone.
 */
export function wholePcText(
  minutes: number,
  suspended: "idle" | "remote" | undefined,
): {
  readonly glyph: string;
  readonly line: string;
  readonly detail: string;
  /** The line where something else is on the banner too: «Paused» alone would read as that. */
  readonly named: string;
} {
  if (suspended === undefined) {
    return {
      glyph: "▣",
      line: `Whole computer · ${minutes} min`,
      detail: "Browsers and terminals ask",
      named: `Whole computer · ${minutes} min`,
    };
  }
  return {
    // U+FE0E: text, not the blue emoji square.
    glyph: "⏸\uFE0E",
    line: `Paused · ${minutes} min`,
    detail: `${WHOLE_PC_PAUSED_WHY[suspended]}: every app asks`,
    named: `Whole computer paused · ${minutes} min`,
  };
}

export function formatLeft(ms: number): string {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Poll (and capture on the computer) only while someone can see the picture. */
export function pollPlan(facts: {
  live: boolean;
  visible: boolean;
  active: boolean;
  /** The live video is the picture now: no thumbnail is captured meanwhile. */
  liveBusy?: boolean;
}): boolean {
  return facts.live && facts.visible && facts.active && facts.liveBusy !== true;
}

/** A window title is any text an app chose: shown as inert text. */
const clean = (text: string): string =>
  sanitizeDisplay(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
    text.replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g, " "),
  );

function refusalNote(reason: string | undefined): string {
  if (reason === "stale") return "Already extended";
  if (reason === "not-live" || reason === "no-lease") return CONTROL_ENDED_NOTE;
  return clean(reason ?? "The computer refused");
}

export interface DesktopBannerDeps {
  readonly now: () => number;
  readonly onChange: () => void;
  readonly schedule?: (fn: () => void, ms: number) => { cancel(): void };
  /** The live view's quality choice; absent = always `auto`, nothing to switch. */
  readonly liveQuality?: LiveQualityHolder;
}

export interface DesktopBanner {
  /** The session's newest lease state. */
  feed(session: DesktopBannerSession, notice: SessionDesktopLeaseNotice): void;
  /** The app is in the foreground. */
  setActive(active: boolean): void;
  /** The connection went or came back: a held picture starts again once the daemon has said it is still there. */
  setLink(link: "up" | "down"): void;
  view(): DesktopBannerView | null;
  /** The page's offer for this attempt: sent once to the Mac. */
  liveOffer(attempt: number, sdp: string): void;
  /** The page's (or the WebView's) report for this attempt. */
  liveEvent(attempt: number, event: DesktopLiveEvent): void;
  /**
   * «Qualità» (docs/feat/live-video-hd.md): adopt the choice and, while a live
   * view runs, restart it with a new offer (the latest start wins on the Mac).
   * A store write that fails keeps the choice for this run.
   */
  setLiveQuality(quality: LiveQuality): Promise<void>;
  /** The banner's tap / chevron. View state only; a new lease starts compact. */
  toggle(): void;
  /** The lease's Stop, or a kept picture's (`viewId`). */
  stop(id: string): Promise<void>;
  /** The extend's minutes field (d4c): digits kept, at most three. */
  setExtendMinutes(text: string): void;
  /**
   * The «Add n min» button's `onPress`, and nothing else: sends the field's
   * minutes (docs/feat/desktop-control-d4c.md); an invalid field sends nothing.
   */
  extend(shown: { readonly leaseId: string; readonly seen: number }): Promise<void>;
  /**
   * feat/desktop-person-pause: the pause banner's Resume / Stop — one call, the
   * pause id the person saw (a replay or a second phone is `stale`).
   */
  answerPause(pauseId: string, answer: "resume" | "stop"): Promise<void>;
  /**
   * The session detached: nothing it said stays on screen. A re-attach feeds the new
   * handle's state next: a picture the computer still holds for this phone comes back.
   */
  clear(): void;
  dispose(): void;
}

export function createDesktopBanner(deps: DesktopBannerDeps): DesktopBanner {
  const schedule =
    deps.schedule ??
    ((fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      return { cancel: () => clearTimeout(timer) };
    });
  let session: DesktopBannerSession | null = null;
  let notice: SessionDesktopLeaseNotice | null = null;
  let active = true;
  /** The socket went away and the daemon has not spoken since: the notice may be over. */
  let stale = false;
  let disposed = false;
  let timer: { cancel(): void } | null = null;
  let picture: (DesktopPicture & { readonly leaseId: string; readonly hash?: string }) | null =
    null;
  let pulledAt = Number.NEGATIVE_INFINITY;
  let pulling = false;
  let acting = false;
  let note: string | null = null;
  let endedUntil = 0;
  let expanded = false;
  /**
   * The kept picture that is THIS phone's: the daemon named it as the continuation of
   * the lease this phone was streaming at that moment. Any other is somebody else's
   * and is never shown, started or stopped here.
   */
  let mine: {
    readonly viewId: string;
    readonly leaseId: string;
    readonly holder: string;
    readonly title: string;
  } | null = null;
  /**
   * The lease whose picture this phone was streaming when its pause began. While paused
   * the computer holds it for this phone alone, 2 minutes at most: after a glance away
   * or a lost peer the phone may ask for it again.
   */
  let carried: string | null = null;
  /**
   * The picture on screen when the socket, or the session's handle, went away (a return
   * from the background replaces both). The next state says whether the computer still
   * holds it for this phone; only then is it shown again, where it was.
   */
  let had: { readonly leaseId: string; readonly holder: string; readonly title: string } | null =
    null;
  const onScreen = (): typeof had => {
    const leaseId = mine?.leaseId ?? carried ?? live.streaming();
    const words = mine ?? lease();
    if (!expanded || leaseId === null || words === undefined) return null;
    return { leaseId, holder: words.holder, title: words.title };
  };
  /** The site that just ended this phone's kept picture, for the closing note. */
  let siteEnded: SiteEnd | null = null;
  /** A picture with the model stopped has no thumbnail to fall back on: one automatic restart. */
  let heldRestart = true;
  /** The extend's MINUTES field text (d4c), prefilled 10. */
  let extendText = String(LEASE_DEFAULT_MINUTES);

  const lease = () => notice?.state.lease;
  /** feat/desktop-person-pause: the pause (absent from an older daemon: today's views). */
  const paused = () => notice?.state.paused;
  /** feat/desktop-whole-pc D7: the consent and its minutes, or `null` once it is over. */
  const wholePc = () => {
    const view = notice?.state.wholePc;
    if (notice === null || view === undefined) return null;
    const minutes = wholePcMinutesLeft(view.expiresInMs, notice.receivedAt, deps.now());
    return minutes === 0 ? null : { ...view, ...wholePcText(minutes, view.suspended) };
  };

  // --- the live video (docs/feat/live-lv1d.md) -------------------------------
  const wantsLive = (): boolean => {
    if (disposed || session === null || stale) return false;
    const current = lease();
    // While paused the computer streams only the picture that was on already.
    if (mine === null && paused() !== undefined && carried !== current?.leaseId) return false;
    return livePlan({
      available: mine !== null || current?.live?.available === true,
      expanded,
      active,
      hasLease: mine !== null || current !== undefined,
    });
  };
  const live = createLiveAttempt({
    schedule,
    onChange: deps.onChange,
    ...(deps.liveQuality === undefined ? {} : { quality: deps.liveQuality }),
    target() {
      if (!wantsLive() || session === null) return null;
      if (mine !== null) {
        const of = notice?.state.kept?.live;
        return {
          session,
          id: mine.viewId,
          was: mine.leaseId,
          hidden: of?.state === "hidden",
          ...(of?.quality === undefined ? {} : { quality: of.quality }),
        };
      }
      const current = lease();
      if (current === undefined) return null;
      const was = current.live?.continues;
      return {
        session,
        id: current.leaseId,
        ...(was === undefined ? {} : { was }),
        hidden: current.live?.state === "hidden",
        ...(current.live?.quality === undefined ? {} : { quality: current.live.quality }),
      };
    },
    onFailed(failure) {
      if (mine !== null || paused() !== undefined) {
        if (failure.code === "refused") {
          // The computer gives it to another phone, or it just ended: not this phone's.
          mine = null;
          carried = null;
          expanded = false;
        } else if (heldRestart) {
          heldRestart = false;
          live.restart();
        }
        return;
      }
      // The thumbnail poll resumes at once.
      pulledAt = Number.NEGATIVE_INFINITY;
      arm();
      void pull();
    },
  });
  // The picture is on screen only in the expanded banner, and not while live video is it.
  const polls = (): boolean =>
    !disposed &&
    pollPlan({
      live: lease() !== undefined && paused() === undefined,
      visible: expanded,
      active,
      liveBusy: wantsLive() && live.mode() !== "failed",
    });

  /** The clock runs for the countdown, or while a closing note is up. */
  const wantsTick = (): boolean =>
    !disposed &&
    active &&
    (lease() !== undefined ||
      paused() !== undefined ||
      mine !== null ||
      wholePc() !== null ||
      endedUntil > deps.now());

  function arm(): void {
    if (!wantsTick()) {
      timer?.cancel();
      timer = null;
      return;
    }
    if (timer !== null) return;
    timer = schedule(() => {
      timer = null;
      void pull();
      deps.onChange();
      arm();
    }, TICK_MS);
  }

  async function pull(): Promise<void> {
    const current = lease();
    const from = session;
    if (!polls() || current === undefined || from === null || pulling) return;
    if (deps.now() - pulledAt < DESKTOP_POLL_MS) return;
    pulledAt = deps.now();
    pulling = true;
    const { leaseId } = current;
    try {
      const have = picture?.leaseId === leaseId ? picture.hash : undefined;
      const result = await from.desktopThumbnail({ kind: "lease", id: leaseId }, have);
      if (disposed || lease()?.leaseId !== leaseId) return;
      const next = pictureOf(result);
      if (next !== null) {
        picture = {
          ...next,
          leaseId,
          ...(result.hash === undefined ? {} : { hash: result.hash }),
        };
      } else if (!result.ok && result.reason !== "busy") {
        picture = null;
      }
      deps.onChange();
    } catch {
      // A lost link: the last picture stays; the next tick asks again.
    } finally {
      pulling = false;
    }
  }

  /** One person's action: one call, its refusal said, never sent again. */
  async function act(
    call: (from: DesktopBannerSession) => Promise<{ ok: boolean; reason?: string }>,
  ): Promise<void> {
    if (acting || disposed || session === null) return;
    acting = true;
    note = null;
    deps.onChange();
    let refused: string | null = null;
    try {
      const result = await call(session);
      if (!result.ok) refused = refusalNote(result.reason);
    } catch {
      refused = "Couldn't reach the computer";
    } finally {
      acting = false;
    }
    note = refused;
    endedUntil = refused !== null && lease() === undefined ? deps.now() + DESKTOP_ENDED_NOTE_MS : 0;
    arm();
    deps.onChange();
  }

  return {
    feed(from, next) {
      session = from;
      const before = lease();
      const pausedBefore = paused() !== undefined;
      const hadKept = mine !== null;
      notice = next;
      const now = next.state.lease;
      const back = had;
      had = null;
      stale = false;
      const streamed = live.streaming() ?? back?.leaseId ?? null;
      const { kept } = next.state;
      if (kept === undefined) mine = null;
      else if (mine?.viewId !== kept.viewId) {
        const own = streamed === kept.leaseId || carried === kept.leaseId;
        const of = back?.leaseId === kept.leaseId ? back : null;
        const left = !own ? null : before?.leaseId === kept.leaseId ? before : of;
        mine =
          left === null
            ? null
            : {
                viewId: kept.viewId,
                leaseId: kept.leaseId,
                holder: left.holder,
                title: left.title,
              };
        heldRestart = true;
      }
      // The kept picture of this phone is gone and the daemon says a SITE ended it: say so.
      const site = siteEndOf(next.state.pictureEnded);
      if (hadKept && kept === undefined && site !== undefined) {
        siteEnded = site;
        endedUntil = deps.now() + DESKTOP_ENDED_NOTE_MS;
      } else if (kept !== undefined || now !== undefined) siteEnded = null;
      if (next.state.paused === undefined) carried = null;
      else if (!pausedBefore) {
        carried = streamed !== null && streamed === now?.leaseId ? streamed : null;
        heldRestart = true;
      }
      if (now?.leaseId !== before?.leaseId || (now === undefined && mine === null)) {
        // Another lease (or none): nothing of the old window stays — except a picture
        // this phone is streaming, which goes on where it is.
        picture = null;
        pulledAt = Number.NEGATIVE_INFINITY;
        const goesOn =
          mine !== null || (now?.live?.continues !== undefined && now.live.continues === streamed);
        if (!goesOn) expanded = false;
        if (now !== undefined) {
          note = null;
          endedUntil = 0;
        }
      } else if (now?.extensions !== before?.extensions) {
        note = null;
      }
      if (next.state.paused !== undefined) {
        // Paused: the pause banner is the view. The picture this phone is streaming goes
        // on in it; nothing else starts, and no picture is pulled.
        if (carried === null || carried !== now?.leaseId) expanded = false;
      } else if (pausedBefore && next.state.ended === "pause-timeout") {
        // The mockup's «terminata: nessuna risposta», for a few seconds.
        note = PAUSE_TIMEOUT_NOTE;
        endedUntil = deps.now() + DESKTOP_ENDED_NOTE_MS;
      }
      // `clear` collapsed it: the same picture opens in its place, and nothing else does.
      if (back !== null && (mine ?? { leaseId: carried }).leaseId === back.leaseId) expanded = true;
      live.sync();
      arm();
      void pull();
      deps.onChange();
    },
    setActive(next) {
      if (active === next) return;
      active = next;
      live.sync();
      arm();
      if (next) {
        pulledAt = Number.NEGATIVE_INFINITY;
        void pull();
        deps.onChange();
      }
    },
    setLink(next) {
      if (next === "up" || stale) return;
      stale = true;
      had = onScreen();
      // The computer stopped it with the socket. Back up, one more automatic try.
      heldRestart = true;
      live.sync();
      deps.onChange();
    },
    view() {
      const whole = wholePc();
      const beside = whole === null ? {} : { wholePc: `${whole.glyph} ${whole.named}` };
      const pause = paused();
      if (pause !== undefined && notice !== null) {
        // O5: the countdown runs from the frame's RECEIPT, as the lease's.
        return {
          kind: "paused",
          pauseId: pause.pauseId,
          holder: clean(pause.holder),
          app: clean(pause.app),
          title: clean(pause.title),
          input: pauseInputPhrase(pause.input),
          inputCode: pause.input,
          ...(siteEndOf(notice.state.pictureEnded) === undefined
            ? {}
            : { site: siteEndOf(notice.state.pictureEnded) as SiteEnd }),
          left: formatLeft(notice.receivedAt + pause.endsInMs - deps.now()),
          canResume: !acting && session?.desktopPauseAnswer !== undefined,
          canStop: !acting,
          note,
          ...(live.mode() === "off" ? {} : { live: live.view() }),
          ...beside,
        };
      }
      const kept = notice?.state.kept;
      if (mine !== null && kept !== undefined && notice !== null) {
        return {
          kind: "kept",
          viewId: mine.viewId,
          holder: clean(mine.holder),
          app: clean(kept.app),
          title: clean(mine.title),
          reason: notice.state.ended === "pause-timeout" ? PAUSE_TIMEOUT_NOTE : CONTROL_ENDED_NOTE,
          why:
            notice.state.ended === "pause-timeout"
              ? "no-answer"
              : notice.state.ended === "turn-end"
                ? "finished"
                : "stopped",
          left: formatLeft(notice.receivedAt + kept.expiresInMs - deps.now()),
          canStop: !acting,
          note: note === PAUSE_TIMEOUT_NOTE ? null : note,
          live: live.view(),
          ...(whole === null
            ? {}
            : {
                wholePc: {
                  consentId: whole.consentId,
                  glyph: whole.glyph,
                  line: whole.named,
                  detail: whole.detail,
                  canStop: !acting,
                },
              }),
        };
      }
      const current = lease();
      if (current === undefined && whole !== null) {
        return {
          kind: "wholePc",
          consentId: whole.consentId,
          glyph: whole.glyph,
          line: whole.line,
          detail: whole.detail,
          canStop: !acting,
          note: endedUntil > deps.now() ? note : null,
          ...(siteEnded !== null && endedUntil > deps.now() ? { site: siteEnded } : {}),
        };
      }
      if (current === undefined || notice === null) {
        if (siteEnded !== null && endedUntil > deps.now()) {
          return { kind: "ended", note: SITE_ENDED_NOTE, site: siteEnded };
        }
        return note !== null && endedUntil > deps.now() ? { kind: "ended", note } : null;
      }
      const leftMs = notice.receivedAt + current.expiresInMs - deps.now();
      const shown = current.live?.available === true ? live.view() : undefined;
      return {
        kind: "live",
        leaseId: current.leaseId,
        seen: current.extensions,
        expanded,
        holder: clean(current.holder),
        app: clean(current.app),
        title: clean(current.title),
        left: formatLeft(leftMs),
        extendMinutes: extendText,
        extendLabel:
          parseLeaseMinutes(extendText) === null ? "Type 1–240 min" : `Add ${extendText} min`,
        canExtend: !acting && leftMs > 0 && parseLeaseMinutes(extendText) !== null,
        canStop: !acting,
        thumbnail:
          picture?.leaseId === current.leaseId
            ? { uri: picture.uri, width: picture.width, height: picture.height }
            : null,
        note,
        ...(shown === undefined ? {} : { live: shown }),
        ...beside,
      };
    },
    liveOffer: live.offer,
    liveEvent: live.event,
    async setLiveQuality(quality) {
      const holder = deps.liveQuality;
      if (holder === undefined || disposed) return;
      const changed = holder.current() !== quality;
      // The holder adopts the choice before it writes, so a store error still
      // leaves this run on the person's pick (the rejection is swallowed here).
      const saved = holder.set(quality).catch(() => {});
      // Not while paused: the picture that goes on is left alone.
      if (changed && live.mode() !== "off" && paused() === undefined) {
        // A new start with the new quality: the latest start wins on the Mac, and
        // `restart` stops the old stream (one stop if it holds one).
        live.restart();
      }
      deps.onChange();
      await saved;
    },
    toggle() {
      if (lease() === undefined) return;
      expanded = !expanded;
      if (expanded) pulledAt = Number.NEGATIVE_INFINITY;
      live.sync();
      arm();
      void pull();
      deps.onChange();
    },
    stop(id) {
      return act((from) => from.desktopLeaseStop(id));
    },
    setExtendMinutes(text) {
      extendText = text.replace(/\D/g, "").slice(0, 3);
      deps.onChange();
    },
    extend(shown) {
      // An invalid field sends nothing (the button is disabled; a tap that slips
      // through is a no-op, never a silent default).
      const minutes = parseLeaseMinutes(extendText);
      if (minutes === null) return Promise.resolve();
      return act((from) => from.desktopLeaseExtend(shown.leaseId, shown.seen, minutes));
    },
    answerPause(pauseId, answer) {
      return act((from) => {
        if (from.desktopPauseAnswer !== undefined) return from.desktopPauseAnswer(pauseId, answer);
        // No pause method: a Stop on the paused lease still ends the pause.
        const leaseId = paused()?.leaseId;
        if (answer === "stop" && leaseId !== undefined) return from.desktopLeaseStop(leaseId);
        return Promise.resolve({ ok: false, reason: "The computer refused" });
      });
    },
    clear() {
      had = onScreen() ?? had;
      extendText = String(LEASE_DEFAULT_MINUTES);
      live.end();
      session = null;
      notice = null;
      mine = null;
      carried = null;
      stale = false;
      picture = null;
      note = null;
      endedUntil = 0;
      expanded = false;
      arm();
    },
    dispose() {
      disposed = true;
      live.end();
      picture = null;
      arm();
    },
  };
}
