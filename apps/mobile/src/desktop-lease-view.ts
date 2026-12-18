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
import { LEASE_DEFAULT_MINUTES, parseLeaseMinutes, wholePcMinutesLeft } from "@tentacle/core";
import type { DesktopLiveReport, DesktopLiveStopReason } from "@tentacle/protocol";
import {
  DESKTOP_LIVE_SDP_MAX,
  type DesktopLiveStartResult,
  type DesktopThumbnailResult,
} from "@tentacle/protocol";
import type { LiveIceServer } from "./desktop-live-page.ts";
import { sanitizeDisplay } from "./display-text.ts";
import type { LiveQuality, LiveQualityHolder } from "./live-quality-store.ts";

/** How often the live thumbnail is pulled while someone looks. */
export const DESKTOP_POLL_MS = 3_000;
const TICK_MS = 1_000;
/** From the Mac's answer to ICE `connected`, and the grace for a `disconnected` blip (OD-D7). */
export const LIVE_ICE_MS = 5_000;
/** The same bound WITH our relay's servers (docs/feat/live-lv4.md): a relayed pair takes longer. */
export const LIVE_ICE_TURN_MS = 8_000;
/** How long the ICE-server ask may take before the attempt goes on host-only (LV1). */
export const LIVE_ICE_FETCH_MS = 3_000;

const ICE_URL_RE = /^(stun|turn|turns):[^\s]+$/;

/**
 * The ICE servers in a `desktop_live_ice` answer, validated (docs/feat/live-lv4.md):
 * only `stun:`/`turn:`/`turns:` URLs, ≤ 4 per server, ≤ 4 servers, bounded
 * strings. Anything else — an error, `ok:false`, a garbled list — is `[]`, i.e.
 * LV1's host-only page. Never a default server.
 */
export function iceServersOf(result: unknown): LiveIceServer[] {
  if (typeof result !== "object" || result === null) return [];
  const r = result as { ok?: unknown; servers?: unknown };
  if (r.ok !== true || !Array.isArray(r.servers)) return [];
  const out: LiveIceServer[] = [];
  for (const raw of r.servers.slice(0, 4)) {
    if (typeof raw !== "object" || raw === null) continue;
    const s = raw as { urls?: unknown; username?: unknown; credential?: unknown };
    const urls = Array.isArray(s.urls)
      ? s.urls
          .filter(
            (url): url is string =>
              typeof url === "string" && url.length <= 512 && ICE_URL_RE.test(url),
          )
          .slice(0, 4)
      : [];
    if (urls.length === 0) continue;
    const text = (v: unknown) => (typeof v === "string" && v.length <= 512 ? v : undefined);
    const username = text(s.username);
    const credential = text(s.credential);
    out.push({
      urls,
      ...(username === undefined ? {} : { username }),
      ...(credential === undefined ? {} : { credential }),
    });
  }
  return out;
}
/** How long "control already ended" stays after the lease is gone. */
export const DESKTOP_ENDED_NOTE_MS = 5_000;

/** feat/desktop-person-pause: a pause nobody answered within the cap. */
export const PAUSE_TIMEOUT_NOTE = "Desktop control ended: no answer · the next action asks again";

/** The `RemoteSession` members the banner uses. */
export interface DesktopBannerSession {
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
  /** Live video of the leased window (docs/feat/live-lv1d.md): names the lease only. */
  desktopLiveStart(
    leaseId: string,
    offer: string,
    quality?: LiveQuality,
  ): Promise<DesktopLiveStartResult | { ok: false; reason: string }>;
  desktopLiveStop(
    leaseId: string,
    reason?: DesktopLiveStopReason,
    report?: DesktopLiveReport,
  ): Promise<{ ok: boolean; reason?: string }>;
  /** The player's report on this attempt's stream, for the computer's log. */
  desktopLiveReport?(
    leaseId: string,
    report: DesktopLiveReport,
  ): Promise<{ ok: boolean; reason?: string }>;
  /** The live view's ICE servers (docs/feat/live-lv4.md), asked BEFORE the page mounts. */
  desktopLiveIce?(leaseId: string): Promise<unknown>;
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

/** One line under the picture: a glyph AND words, never colour alone. */
export interface DesktopLiveStatus {
  readonly glyph: string;
  readonly text: string;
}

/** What the live part of the banner shows; present only when the lease says `live.available`. */
export interface DesktopLiveView {
  /** `live`: the WebView takes the picture's place; `thumbnail`: today's poll. */
  readonly mode: "thumbnail" | "live";
  readonly mount: boolean;
  /** The attempt the page's messages must carry back. */
  readonly attempt: number;
  readonly status: DesktopLiveStatus | null;
  /** The Mac's answer for this attempt, once it came. */
  readonly answer: { readonly attempt: number; readonly sdp: string } | null;
  /** The video's size as the page reported it. */
  readonly size: { readonly w: number; readonly h: number } | null;
  /** Our relay's ICE servers for this attempt (`[]` = host only); fixed once `mount`. */
  readonly iceServers: readonly LiveIceServer[];
  /** The person's «Qualità» choice (docs/feat/live-video-hd.md). */
  readonly quality: LiveQuality;
  /**
   * What the Mac APPLIED for this attempt (the start's result; a reply without
   * the member is `auto`); `null` until it answered.
   */
  readonly appliedQuality: LiveQuality | null;
}

/** What the page (or the WebView around it) reports to the banner. */
export type DesktopLiveEvent =
  | { readonly t: "ice"; readonly state: string }
  | { readonly t: "size"; readonly w: number; readonly h: number }
  | { readonly t: "error"; readonly code?: string }
  | { readonly t: "diag"; readonly report: DesktopLiveReport };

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
  | {
      readonly kind: "wholePc";
      /** What Stop names. */
      readonly consentId: string;
      readonly glyph: string;
      readonly line: string;
      readonly detail: string;
      readonly canStop: boolean;
      readonly note: string | null;
    }
  /**
   * feat/desktop-person-pause: the person's input PAUSED control on the computer
   * and the turn waits. It opens by itself; Resume / Stop answer the pause.
   */
  | {
      readonly kind: "paused";
      readonly pauseId: string;
      readonly holder: string;
      readonly app: string;
      readonly title: string;
      /** «you moved the mouse» … */
      readonly input: string;
      /** `m:ss` until the pause ends by itself (no answer). */
      readonly left: string;
      readonly canResume: boolean;
      readonly canStop: boolean;
      readonly note: string | null;
    }
  | { readonly kind: "ended"; readonly note: string };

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
  /** Beside a lease's own banner: one line that names the consent. */
  readonly beside: string;
} {
  if (suspended === undefined) {
    return {
      glyph: "▣",
      line: `Whole computer · ${minutes} min`,
      detail: "Browsers and terminals ask",
      beside: `▣ Whole computer · ${minutes} min`,
    };
  }
  return {
    // U+FE0E: text, not the blue emoji square.
    glyph: "⏸\uFE0E",
    line: `Paused · ${minutes} min`,
    detail:
      suspended === "idle"
        ? "Nobody at the PC: every app asks"
        : "Started elsewhere: every app asks",
    beside: `⏸\uFE0E Whole computer paused · ${minutes} min`,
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
  if (reason === "not-live" || reason === "no-lease") return "Control already ended";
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
  stop(leaseId: string): Promise<void>;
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
  /** The session detached: nothing it said stays on screen. */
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
  type LiveMode = "off" | "starting" | "connected" | "failed";
  let liveMode: LiveMode = "off";
  /** Monotonic: only the newest attempt may start, answer or report. */
  let attemptNo = 0;
  let attemptLease = "";
  let attemptSession: DesktopBannerSession | null = null;
  /** `inflight`: the start RPC is out; `done`: the Mac answered (a stop is owed on exit). */
  let startState: "none" | "inflight" | "done" = "none";
  let liveAnswer: { attempt: number; sdp: string } | null = null;
  let liveSize: { w: number; h: number } | null = null;
  /** The quality this attempt asked for, and what the Mac said it applied. */
  let attemptQuality: LiveQuality = "auto";
  let appliedQuality: LiveQuality | null = null;
  /** The Mac's diagnostics switch for this attempt (owner 2026-12-17): reports only when on. */
  let diagnosticsOn = false;
  /** This attempt's latest playback numbers: sent with the stop, so the end summary is complete. */
  let lastReport: DesktopLiveReport | null = null;
  let failStatus: DesktopLiveStatus | null = null;
  let iceTimer: { cancel(): void } | null = null;
  let graceTimer: { cancel(): void } | null = null;
  /** LV4: the ICE-server ask precedes the mount (the page gathers with them). */
  let iceState: "fetching" | "ready" = "ready";
  let iceServers: LiveIceServer[] = [];
  /** The relay's word on TURN for this attempt (`budget` is shown, never silent). */
  let iceTurn: string | undefined;
  let iceFetchTimer: { cancel(): void } | null = null;

  const wantsLive = (): boolean =>
    !disposed &&
    session !== null &&
    livePlan({
      available: lease()?.live?.available === true,
      expanded,
      active,
      hasLease: lease() !== undefined,
    });
  // The picture is on screen only in the expanded banner, and not while live video is it.
  const polls = (): boolean =>
    !disposed &&
    pollPlan({
      live: lease() !== undefined,
      visible: expanded,
      active,
      liveBusy: wantsLive() && liveMode !== "failed",
    });

  const NO_PATH: DesktopLiveStatus = { glyph: "⚠", text: "No direct path" };
  const FAILED: DesktopLiveStatus = { glyph: "⚠", text: "Live view failed" };
  const LOST: DesktopLiveStatus = { glyph: "⚠", text: "Connection lost" };
  const BUSY: DesktopLiveStatus = { glyph: "⚠", text: "Live view busy" };

  function stopQuietly(
    from: DesktopBannerSession,
    leaseId: string,
    reason: DesktopLiveStopReason = "cancelled",
    report?: DesktopLiveReport,
  ): void {
    try {
      void from.desktopLiveStop(leaseId, reason, report).catch(() => {});
    } catch {
      // Best effort: the Mac's per-frame lease check ends the stream anyway.
    }
  }
  /** «No direct path», saying so when our relay refused for its byte budget. */
  const noPath = (): DesktopLiveStatus =>
    iceTurn === "budget" ? { glyph: "⚠", text: "No direct path · relay limit reached" } : NO_PATH;
  /** Ask for this attempt's ICE servers; error, refusal or the 3 s bound ⇒ `[]` (LV1). */
  function fetchIce(attempt: number): void {
    const from = attemptSession;
    iceServers = [];
    iceTurn = undefined;
    if (from === null || from.desktopLiveIce === undefined) {
      iceState = "ready";
      return;
    }
    iceState = "fetching";
    const settle = (result: unknown): void => {
      if (!isCurrent(attempt) || iceState !== "fetching") return;
      iceFetchTimer?.cancel();
      iceFetchTimer = null;
      iceServers = iceServersOf(result);
      const turn = (result as { turn?: unknown } | null)?.turn;
      iceTurn = typeof turn === "string" ? turn : undefined;
      iceState = "ready";
      deps.onChange();
    };
    iceFetchTimer = schedule(() => {
      iceFetchTimer = null;
      settle(null);
    }, LIVE_ICE_FETCH_MS);
    let asked: Promise<unknown>;
    try {
      asked = from.desktopLiveIce(attemptLease);
    } catch {
      asked = Promise.resolve(null);
    }
    asked.then(settle, () => settle(null));
  }
  function cancelLiveTimers(): void {
    iceFetchTimer?.cancel();
    iceFetchTimer = null;
    iceTimer?.cancel();
    iceTimer = null;
    graceTimer?.cancel();
    graceTimer = null;
  }
  /** Leave the live view: one stop if the Mac holds a stream (an in-flight start stops on arrival). */
  function endLive(reason: DesktopLiveStopReason = "cancelled"): void {
    cancelLiveTimers();
    if (startState === "done" && attemptSession !== null) {
      // The last numbers ride the stop: ONE summary at the end, diagnostics or not.
      stopQuietly(attemptSession, attemptLease, reason, lastReport ?? undefined);
    }
    startState = "none";
    liveMode = "off";
    liveAnswer = null;
    liveSize = null;
    appliedQuality = null;
    failStatus = null;
    iceState = "ready";
    iceServers = [];
    diagnosticsOn = false;
    lastReport = null;
  }
  function failLive(status: DesktopLiveStatus | null, reason?: DesktopLiveStopReason): void {
    if (liveMode !== "starting" && liveMode !== "connected") return;
    endLive(reason);
    // Latched for this expand cycle (no retry loop); the thumbnail poll resumes.
    liveMode = "failed";
    failStatus = status;
    pulledAt = Number.NEGATIVE_INFINITY;
    arm();
    void pull();
    deps.onChange();
  }
  /** Reconcile the live state with the plan: start, or leave, as the facts say. */
  function syncLive(): void {
    if (liveMode !== "off" && (!wantsLive() || lease()?.leaseId !== attemptLease)) {
      endLive();
    }
    if (liveMode === "off" && wantsLive()) {
      attemptNo += 1;
      attemptLease = lease()?.leaseId ?? "";
      attemptSession = session;
      attemptQuality = deps.liveQuality?.current() ?? "auto";
      startState = "none";
      diagnosticsOn = false;
      lastReport = null;
      liveMode = "starting";
      fetchIce(attemptNo);
    }
  }
  function reasonStatus(reason: string | undefined): DesktopLiveStatus | null {
    if (reason === "busy") return BUSY;
    // Nothing the person can act on: the thumbnail takes over without a word.
    if (reason === "disabled" || reason === "gone" || reason === "unsupported") return null;
    return FAILED;
  }
  function liveStatus(): DesktopLiveStatus | null {
    if (liveMode === "starting") return { glyph: "◌", text: "Connecting…" };
    if (liveMode === "failed") return failStatus;
    if (liveMode === "connected") {
      return lease()?.live?.state === "hidden"
        ? { glyph: "⏸", text: "Window hidden" }
        : { glyph: "●", text: "Live" };
    }
    return null;
  }
  function liveView(): DesktopLiveView | undefined {
    if (lease()?.live?.available !== true) return undefined;
    const mounted = liveMode === "starting" || liveMode === "connected";
    return {
      mode: mounted ? "live" : "thumbnail",
      // The page mounts only once its ICE servers are known (it gathers at once).
      mount: mounted && iceState === "ready",
      attempt: attemptNo,
      status: liveStatus(),
      answer: mounted ? liveAnswer : null,
      size: mounted ? liveSize : null,
      iceServers: mounted && iceState === "ready" ? iceServers : [],
      quality: deps.liveQuality?.current() ?? "auto",
      // The encoder's REAL profile (a step-down to auto is reported) wins over
      // the start reply's, which names the profile the Mac began with.
      appliedQuality: mounted ? (lease()?.live?.quality ?? appliedQuality) : null,
    };
  }
  const isCurrent = (attempt: number): boolean =>
    attempt === attemptNo && (liveMode === "starting" || liveMode === "connected");

  /** A stop names only the lease: a newer attempt on it that has sent its start owns the stream. */
  const newerHolds = (attempt: number, leaseId: string): boolean =>
    attempt !== attemptNo &&
    attemptLease === leaseId &&
    (liveMode === "starting" || liveMode === "connected") &&
    startState !== "none";

  function liveOffer(attempt: number, sdp: string): void {
    if (!isCurrent(attempt) || liveMode !== "starting" || startState !== "none") return;
    const from = attemptSession;
    if (from === null) return;
    if (sdp.length === 0 || sdp.length > DESKTOP_LIVE_SDP_MAX) {
      failLive(FAILED);
      return;
    }
    const leaseId = attemptLease;
    startState = "inflight";
    // Only HD is named: an auto start is the call an older daemon already knows.
    const asked = attemptQuality === "hd" ? "hd" : undefined;
    const started =
      asked === undefined
        ? from.desktopLiveStart(leaseId, sdp)
        : from.desktopLiveStart(leaseId, sdp, asked);
    started.then(
      (result) => {
        if (!isCurrent(attempt) || startState !== "inflight") {
          // Cancelled while the request was out: the stream it opened is stopped, its answer dropped.
          if (result.ok && !newerHolds(attempt, leaseId)) stopQuietly(from, leaseId);
          return;
        }
        if (result.ok && typeof result.answer === "string" && result.answer.length > 0) {
          startState = "done";
          liveAnswer = { attempt, sdp: result.answer };
          // The Mac's word, not our ask: a reply without it is `auto`.
          appliedQuality = result.quality === "hd" ? "hd" : "auto";
          // Announced once at start (owner 2026-12-17): absent = diagnostics off.
          diagnosticsOn = result.diagnostics === true;
          iceTimer = schedule(
            () => {
              iceTimer = null;
              if (isCurrent(attempt) && liveMode === "starting") failLive(noPath(), "ice-failed");
            },
            iceServers.length > 0 ? LIVE_ICE_TURN_MS : LIVE_ICE_MS,
          );
          deps.onChange();
          return;
        }
        // An ok without an answer holds a stream nobody can finish: stop it.
        startState = result.ok ? "done" : "none";
        failLive(result.ok ? FAILED : reasonStatus(result.reason));
      },
      () => {
        if (!isCurrent(attempt) || startState !== "inflight") {
          if (!newerHolds(attempt, leaseId)) stopQuietly(from, leaseId);
          return;
        }
        // The Mac may have started it before the link broke.
        stopQuietly(from, leaseId);
        startState = "none";
        failLive(FAILED);
      },
    );
  }

  /** The attempt whose reports the computer refused (an older daemon, a lost link). */
  let reportOffAttempt = -1;
  /** Fire and forget: diagnostics for the computer's log, never shown to the person. */
  function report(attempt: number, fields: DesktopLiveReport): void {
    // The daemon's switch (owner 2026-12-17): no every-2-s report unless it said so.
    if (!diagnosticsOn) return;
    const from = attemptSession;
    if (startState !== "done" || from === null || reportOffAttempt === attempt) return;
    const off = (): void => {
      reportOffAttempt = attempt;
    };
    try {
      void from.desktopLiveReport?.(attemptLease, fields).then((result) => {
        // A bare `ok: false` is the computer's one-a-second bound; a reason is a refusal.
        if (!result.ok && result.reason !== undefined) off();
      }, off);
    } catch {
      off();
    }
  }

  function liveEvent(attempt: number, event: DesktopLiveEvent): void {
    if (!isCurrent(attempt)) return;
    if (event.t === "size") {
      liveSize = { w: event.w, h: event.h };
      deps.onChange();
      return;
    }
    if (event.t === "error") {
      failLive(FAILED, "page-error");
      return;
    }
    if (event.t === "diag") {
      // Kept even with diagnostics off: the stop carries it as the stream's summary.
      lastReport = event.report;
      report(attempt, event.report);
      return;
    }
    const state = event.state;
    if (state === "connected" || state === "completed") {
      graceTimer?.cancel();
      graceTimer = null;
      if (liveMode === "starting" && startState === "done") {
        iceTimer?.cancel();
        iceTimer = null;
        liveMode = "connected";
        deps.onChange();
      }
    } else if (state === "disconnected") {
      // A blip: five seconds' grace before it counts (OD-D7).
      if (liveMode === "connected" && graceTimer === null) {
        graceTimer = schedule(() => {
          graceTimer = null;
          if (isCurrent(attempt)) failLive(LOST, "lost");
        }, LIVE_ICE_MS);
      }
    } else if (state === "failed" || state === "closed") {
      if (liveMode === "connected") failLive(LOST, "lost");
      else failLive(noPath(), "ice-failed");
    }
  }
  /** The clock runs for the countdown, or while a closing note is up. */
  const wantsTick = (): boolean =>
    !disposed &&
    active &&
    (lease() !== undefined ||
      paused() !== undefined ||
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
      notice = next;
      const now = next.state.lease;
      if (now?.leaseId !== before?.leaseId) {
        // Another lease (or none): nothing of the old window stays.
        picture = null;
        pulledAt = Number.NEGATIVE_INFINITY;
        expanded = false;
        if (now !== undefined) {
          note = null;
          endedUntil = 0;
        }
      } else if (now?.extensions !== before?.extensions) {
        note = null;
      }
      if (next.state.paused !== undefined) {
        // Paused: the pause banner is the view; no live video, no picture pull.
        expanded = false;
      } else if (pausedBefore && next.state.ended === "pause-timeout") {
        // The mockup's «terminata: nessuna risposta», for a few seconds.
        note = PAUSE_TIMEOUT_NOTE;
        endedUntil = deps.now() + DESKTOP_ENDED_NOTE_MS;
      }
      syncLive();
      arm();
      void pull();
      deps.onChange();
    },
    setActive(next) {
      if (active === next) return;
      active = next;
      syncLive();
      arm();
      if (next) {
        pulledAt = Number.NEGATIVE_INFINITY;
        void pull();
        deps.onChange();
      }
    },
    view() {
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
          left: formatLeft(notice.receivedAt + pause.endsInMs - deps.now()),
          canResume: !acting && session?.desktopPauseAnswer !== undefined,
          canStop: !acting,
          note,
        };
      }
      const current = lease();
      const whole = wholePc();
      if (current === undefined && whole !== null) {
        return {
          kind: "wholePc",
          consentId: whole.consentId,
          glyph: whole.glyph,
          line: whole.line,
          detail: whole.detail,
          canStop: !acting,
          note: endedUntil > deps.now() ? note : null,
        };
      }
      if (current === undefined || notice === null) {
        return note !== null && endedUntil > deps.now() ? { kind: "ended", note } : null;
      }
      const leftMs = notice.receivedAt + current.expiresInMs - deps.now();
      const live = liveView();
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
        ...(live === undefined ? {} : { live }),
        ...(whole === null ? {} : { wholePc: whole.beside }),
      };
    },
    liveOffer,
    liveEvent,
    async setLiveQuality(quality) {
      const holder = deps.liveQuality;
      if (holder === undefined || disposed) return;
      const changed = holder.current() !== quality;
      // The holder adopts the choice before it writes, so a store error still
      // leaves this run on the person's pick (the rejection is swallowed here).
      const saved = holder.set(quality).catch(() => {});
      if (changed && liveMode !== "off") {
        // A new start with the new quality: the latest start wins on the Mac, and
        // `endLive` stops the old stream (one stop if it holds one).
        endLive();
        syncLive();
      }
      deps.onChange();
      await saved;
    },
    toggle() {
      if (lease() === undefined) return;
      expanded = !expanded;
      if (expanded) pulledAt = Number.NEGATIVE_INFINITY;
      syncLive();
      arm();
      void pull();
      deps.onChange();
    },
    stop(leaseId) {
      return act((from) => from.desktopLeaseStop(leaseId));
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
      extendText = String(LEASE_DEFAULT_MINUTES);
      endLive();
      session = null;
      notice = null;
      picture = null;
      note = null;
      endedUntil = 0;
      expanded = false;
      arm();
    },
    dispose() {
      disposed = true;
      endLive();
      picture = null;
      arm();
    },
  };
}
