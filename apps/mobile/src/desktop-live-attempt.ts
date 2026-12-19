/**
 * One live-video attempt (docs/feat/live-lv1d.md, live-lv4.md, live-video-hd.md),
 * React-free: the ICE-server ask, the offer, the Mac's answer, the bounds, the
 * stop that is owed, the player's reports. It knows an id, never what the id
 * names: the lease banner gives it a lease, the person's own view a view
 * (docs/feat/desktop-live-view-phone.md step A).
 */
import type { DesktopLiveReport, DesktopLiveStopReason } from "@tentacle/protocol";
import { DESKTOP_LIVE_SDP_MAX, type DesktopLiveStartResult } from "@tentacle/protocol";
import type { LiveIceServer } from "./desktop-live-page.ts";
import type { LiveQuality, LiveQualityHolder } from "./live-quality-store.ts";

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

/** The `RemoteSession` members an attempt uses; `id` is a lease's or a view's. */
export interface LiveAttemptSession {
  /** Live video of the window (docs/feat/live-lv1d.md): names the id only. */
  desktopLiveStart(
    id: string,
    offer: string,
    quality?: LiveQuality,
  ): Promise<DesktopLiveStartResult | { ok: false; reason: string }>;
  desktopLiveStop(
    id: string,
    reason?: DesktopLiveStopReason,
    report?: DesktopLiveReport,
  ): Promise<{ ok: boolean; reason?: string }>;
  /** The player's report on this attempt's stream, for the computer's log. */
  desktopLiveReport?(
    id: string,
    report: DesktopLiveReport,
  ): Promise<{ ok: boolean; reason?: string }>;
  /** The live view's ICE servers (docs/feat/live-lv4.md), asked BEFORE the page mounts. */
  desktopLiveIce?(id: string): Promise<unknown>;
}

/** Which line it is: the words for it come from `desktop-view-copy.ts`, by this code. */
export type DesktopLiveStatusCode =
  | "connecting"
  | "live"
  | "hidden"
  | "no-path"
  | "relay-limit"
  | "failed"
  | "lost"
  | "busy";

/** One line under the picture: a glyph AND words, never colour alone. */
export interface DesktopLiveStatus {
  readonly code: DesktopLiveStatusCode;
  readonly glyph: string;
  /** The English words (the default); a screen in another language reads `code`. */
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

/** Why an attempt failed, as a fact (the words are each owner's own). */
export type LiveFailureCode = "no-path" | "lost" | "webview" | "busy" | "refused" | "failed";
export interface LiveFailure {
  readonly code: LiveFailureCode;
  /** Our relay refused this attempt for its byte budget. */
  readonly relayLimit: boolean;
}

/** What should be streaming now. */
export interface LiveTarget {
  readonly session: LiveAttemptSession;
  readonly id: string;
  /**
   * The id the SAME stream had until now (docs/fix/live-video-encoder.md): an
   * attempt running under it goes on under `id`, with no stop and no new start.
   */
  readonly was?: string;
  /** The window is off the computer's screen. */
  readonly hidden: boolean;
  /** The encoder's real profile, when the computer reported one. */
  readonly quality?: LiveQuality;
}

export interface LiveAttemptDeps {
  readonly schedule: (fn: () => void, ms: number) => { cancel(): void };
  readonly onChange: () => void;
  /** The person's quality choice; absent = always `auto`. */
  readonly quality?: LiveQualityHolder;
  /** `null` when nothing should stream. */
  readonly target: () => LiveTarget | null;
  /** Called once when an attempt fails, before `onChange`. */
  readonly onFailed?: (failure: LiveFailure) => void;
}

export type LiveMode = "off" | "starting" | "connected" | "failed";

export interface LiveAttempt {
  /** Reconcile with `target()`: start, or leave, as the facts say. */
  sync(): void;
  /** Leave the attempt (one stop if the Mac holds a stream) and reconcile again. */
  restart(): void;
  end(reason?: DesktopLiveStopReason): void;
  mode(): LiveMode;
  /** The id whose stream this attempt asked the computer for and still runs; else `null`. */
  streaming(): string | null;
  failure(): LiveFailure | null;
  view(): DesktopLiveView;
  /** The page's offer for this attempt: sent once to the Mac. */
  offer(attempt: number, sdp: string): void;
  /** The page's (or the WebView's) report for this attempt. */
  event(attempt: number, event: DesktopLiveEvent): void;
}

export function createLiveAttempt(deps: LiveAttemptDeps): LiveAttempt {
  const schedule = deps.schedule;
  let liveMode: LiveMode = "off";
  /** Monotonic: only the newest attempt may start, answer or report. */
  let attemptNo = 0;
  let attemptId = "";
  let attemptSession: LiveAttemptSession | null = null;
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
  let failure: LiveFailure | null = null;
  let iceTimer: { cancel(): void } | null = null;
  let graceTimer: { cancel(): void } | null = null;
  /** LV4: the ICE-server ask precedes the mount (the page gathers with them). */
  let iceState: "fetching" | "ready" = "ready";
  let iceServers: LiveIceServer[] = [];
  /** The relay's word on TURN for this attempt (`budget` is shown, never silent). */
  let iceTurn: string | undefined;
  let iceFetchTimer: { cancel(): void } | null = null;

  const NO_PATH: DesktopLiveStatus = { code: "no-path", glyph: "⚠", text: "No direct path" };
  const FAILED: DesktopLiveStatus = { code: "failed", glyph: "⚠", text: "Live view failed" };
  const LOST: DesktopLiveStatus = { code: "lost", glyph: "⚠", text: "Connection lost" };
  const BUSY: DesktopLiveStatus = { code: "busy", glyph: "⚠", text: "Live view busy" };

  function stopQuietly(
    from: LiveAttemptSession,
    id: string,
    reason: DesktopLiveStopReason = "cancelled",
    report?: DesktopLiveReport,
  ): void {
    try {
      void from.desktopLiveStop(id, reason, report).catch(() => {});
    } catch {
      // Best effort: the Mac's per-frame lease check ends the stream anyway.
    }
  }
  /** «No direct path», saying so when our relay refused for its byte budget. */
  const noPath = (): DesktopLiveStatus =>
    iceTurn === "budget"
      ? { code: "relay-limit", glyph: "⚠", text: "No direct path · relay limit reached" }
      : NO_PATH;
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
      asked = from.desktopLiveIce(attemptId);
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
  function end(reason: DesktopLiveStopReason = "cancelled"): void {
    cancelLiveTimers();
    if (startState === "done" && attemptSession !== null) {
      // The last numbers ride the stop: ONE summary at the end, diagnostics or not.
      stopQuietly(attemptSession, attemptId, reason, lastReport ?? undefined);
    }
    startState = "none";
    liveMode = "off";
    liveAnswer = null;
    liveSize = null;
    appliedQuality = null;
    failStatus = null;
    failure = null;
    iceState = "ready";
    iceServers = [];
    diagnosticsOn = false;
    lastReport = null;
  }
  function fail(
    code: LiveFailureCode,
    status: DesktopLiveStatus | null,
    reason?: DesktopLiveStopReason,
  ): void {
    if (liveMode !== "starting" && liveMode !== "connected") return;
    const relayLimit = iceTurn === "budget";
    end(reason);
    // Latched (no retry loop) until the target changes or the owner restarts it.
    liveMode = "failed";
    failStatus = status;
    failure = { code, relayLimit };
    deps.onFailed?.(failure);
    deps.onChange();
  }
  /** Reconcile the live state with the plan: start, or leave, as the facts say. */
  function sync(): void {
    const target = deps.target();
    if (streaming() !== null && target?.was === attemptId) attemptId = target.id;
    if (liveMode !== "off" && target?.id !== attemptId) end();
    if (liveMode === "off" && target !== null) {
      attemptNo += 1;
      attemptId = target.id;
      attemptSession = target.session;
      attemptQuality = deps.quality?.current() ?? "auto";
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
  function reasonCode(reason: string | undefined): LiveFailureCode {
    if (reason === "busy") return "busy";
    if (reason === "disabled" || reason === "gone" || reason === "unsupported") return "refused";
    return "failed";
  }
  function status(): DesktopLiveStatus | null {
    if (liveMode === "starting") return { code: "connecting", glyph: "◌", text: "Connecting…" };
    if (liveMode === "failed") return failStatus;
    if (liveMode === "connected") {
      return deps.target()?.hidden === true
        ? { code: "hidden", glyph: "⏸\uFE0E", text: "Window hidden" }
        : { code: "live", glyph: "●", text: "Live" };
    }
    return null;
  }
  function view(): DesktopLiveView {
    const mounted = liveMode === "starting" || liveMode === "connected";
    return {
      mode: mounted ? "live" : "thumbnail",
      // The page mounts only once its ICE servers are known (it gathers at once).
      mount: mounted && iceState === "ready",
      attempt: attemptNo,
      status: status(),
      answer: mounted ? liveAnswer : null,
      size: mounted ? liveSize : null,
      iceServers: mounted && iceState === "ready" ? iceServers : [],
      quality: deps.quality?.current() ?? "auto",
      // The encoder's REAL profile (a step-down to auto is reported) wins over
      // the start reply's, which names the profile the Mac began with.
      appliedQuality: mounted ? (deps.target()?.quality ?? appliedQuality) : null,
    };
  }
  const streaming = (): string | null =>
    (liveMode === "starting" || liveMode === "connected") && startState !== "none"
      ? attemptId
      : null;
  const isCurrent = (attempt: number): boolean =>
    attempt === attemptNo && (liveMode === "starting" || liveMode === "connected");

  /** A stop names only the lease: a newer attempt on it that has sent its start owns the stream. */
  const newerHolds = (attempt: number, id: string): boolean =>
    attempt !== attemptNo &&
    attemptId === id &&
    (liveMode === "starting" || liveMode === "connected") &&
    startState !== "none";

  function liveOffer(attempt: number, sdp: string): void {
    if (!isCurrent(attempt) || liveMode !== "starting" || startState !== "none") return;
    const from = attemptSession;
    if (from === null) return;
    if (sdp.length === 0 || sdp.length > DESKTOP_LIVE_SDP_MAX) {
      fail("failed", FAILED);
      return;
    }
    const id = attemptId;
    startState = "inflight";
    // Only HD is named: an auto start is the call an older daemon already knows.
    const asked = attemptQuality === "hd" ? "hd" : undefined;
    const started =
      asked === undefined ? from.desktopLiveStart(id, sdp) : from.desktopLiveStart(id, sdp, asked);
    started.then(
      (result) => {
        if (!isCurrent(attempt) || startState !== "inflight") {
          // Cancelled while the request was out: the stream it opened is stopped, its answer dropped.
          if (result.ok && !newerHolds(attempt, id)) stopQuietly(from, id);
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
              if (isCurrent(attempt) && liveMode === "starting")
                fail("no-path", noPath(), "ice-failed");
            },
            iceServers.length > 0 ? LIVE_ICE_TURN_MS : LIVE_ICE_MS,
          );
          deps.onChange();
          return;
        }
        // An ok without an answer holds a stream nobody can finish: stop it.
        startState = result.ok ? "done" : "none";
        fail(
          result.ok ? "failed" : reasonCode(result.reason),
          result.ok ? FAILED : reasonStatus(result.reason),
        );
      },
      () => {
        if (!isCurrent(attempt) || startState !== "inflight") {
          if (!newerHolds(attempt, id)) stopQuietly(from, id);
          return;
        }
        // The Mac may have started it before the link broke.
        stopQuietly(from, id);
        startState = "none";
        fail("failed", FAILED);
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
      void from.desktopLiveReport?.(attemptId, fields).then((result) => {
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
      fail(event.code === "webview" ? "webview" : "failed", FAILED, "page-error");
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
          if (isCurrent(attempt)) fail("lost", LOST, "lost");
        }, LIVE_ICE_MS);
      }
    } else if (state === "failed" || state === "closed") {
      if (liveMode === "connected") fail("lost", LOST, "lost");
      else fail("no-path", noPath(), "ice-failed");
    }
  }

  return {
    sync,
    restart() {
      end();
      sync();
    },
    end,
    mode: () => liveMode,
    streaming,
    failure: () => failure,
    view,
    offer: liveOffer,
    event: liveEvent,
  };
}
