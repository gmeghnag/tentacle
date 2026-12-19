import type { DesktopBannerView } from "./desktop-lease-view.ts";
/**
 * What the control banner SAYS in its three moments, and which buttons it offers
 * (docs/fix/live-video-encoder.md, the owner's choice A of the mockup
 * `live-picture-after-pause`): the picture stays where it is, the same size, through
 *
 * 1. the model works (the lease's own banner, drawn by the component as before),
 * 2. paused: the person touched the Mac and the model waits (Resume / Stop),
 * 3. kept: the model gave up and the picture stays up to 30 minutes (Close only).
 *
 * Only the lines and the buttons change between them; the picture is not here at all.
 * Pure and React-free (AGENTS §7): the component maps a plan to elements and owns
 * only the look. Every word comes from `desktop-view-copy.ts`; no text is read back.
 * Meaning is in the glyph and the words, never in a colour.
 */
import type { DesktopLiveStatus, DesktopLiveStatusCode } from "./desktop-live-attempt.ts";
import type { DesktopViewWords } from "./desktop-view-copy.ts";

/** The banner kinds that have a plan here. */
type PlannedView = Extract<DesktopBannerView, { kind: "paused" | "kept" }>;

export type BannerButtonId = "resume" | "stop" | "close";

export interface BannerButton {
  readonly id: BannerButtonId;
  readonly testID: string;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly enabled: boolean;
  /** `primary`: the answer that goes on; `stop`: the one that ends. A word is always shown. */
  readonly tone: "primary" | "stop";
}

/** One line of the head: `strong` for the headline, `quiet` for the rest, `note` for what just happened. */
export interface BannerLine {
  readonly text: string;
  readonly tone: "strong" | "quiet" | "note";
}

/** The line under the picture: a glyph and words, then what is left, on the right. */
export interface BannerStatus {
  readonly glyph: string;
  readonly label: string;
  readonly detail: string | null;
}

export interface BannerPlan {
  readonly head: readonly BannerLine[];
  readonly status: BannerStatus | null;
  readonly buttons: readonly BannerButton[];
}

/** The words of a live status line, by its code. */
export function liveStatusLabel(code: DesktopLiveStatusCode, words: DesktopViewWords): string {
  switch (code) {
    case "connecting":
      return words.statusConnecting;
    case "live":
      return words.statusLive;
    case "hidden":
      return words.statusHidden;
    case "no-path":
      return words.statusNoPath;
    case "relay-limit":
      return words.statusRelayLimit;
    case "failed":
      return words.statusFailed;
    case "lost":
      return words.statusLost;
    case "busy":
      return words.statusBusy;
  }
}

/** What the person did, in words (`inputCode` is the daemon's word, or empty). */
export function pauseInputWords(inputCode: string, words: DesktopViewWords): string {
  switch (inputCode) {
    case "key":
      return words.pauseKey;
    case "pointer":
      return words.pausePointer;
    case "click":
      return words.pauseClick;
    case "scroll":
      return words.pauseScroll;
    case "gesture":
      return words.pauseGesture;
    default:
      return words.pauseOther;
  }
}

/** Why the picture ended by itself, in words. */
export function siteEndedWords(site: "never-page" | "page-unknown", words: DesktopViewWords) {
  return site === "never-page" ? words.siteNever : words.siteUnknown;
}

/**
 * The status line is the SAME in every moment: the live attempt's own state (connected,
 * connecting, failed…), with what is left of the moment on the right. A picture that has
 * no state yet says nothing but the time left.
 */
function statusOf(
  live: { readonly status: DesktopLiveStatus | null } | undefined,
  detail: string,
  words: DesktopViewWords,
): BannerStatus {
  const status = live?.status ?? null;
  return status === null
    ? { glyph: "", label: "", detail }
    : { glyph: status.glyph, label: liveStatusLabel(status.code, words), detail };
}

export function planBanner(view: PlannedView, words: DesktopViewWords): BannerPlan {
  if (view.kind === "paused") {
    const note = view.note ?? (view.site === undefined ? null : siteEndedWords(view.site, words));
    return {
      head: [
        {
          text: `⏸\uFE0E ${words.bannerPaused(pauseInputWords(view.inputCode, words))}`,
          tone: "strong",
        },
        { text: `${view.app} · ${view.title}`, tone: "quiet" },
        ...(view.wholePc === undefined ? [] : [{ text: view.wholePc, tone: "note" as const }]),
        ...(note === null ? [] : [{ text: note, tone: "note" as const }]),
      ],
      status: statusOf(view.live, words.pauseEnds(view.left), words),
      buttons: [
        {
          id: "resume",
          testID: "desktop-banner-resume",
          label: words.resume,
          accessibilityLabel: words.resumeLabel,
          enabled: view.canResume,
          tone: "primary",
        },
        {
          id: "stop",
          testID: "desktop-banner-pause-stop",
          label: words.stop,
          accessibilityLabel: words.stopLabel,
          enabled: view.canStop,
          tone: "stop",
        },
      ],
    };
  }
  return {
    head: [
      {
        text:
          view.why === "no-answer"
            ? words.keptNoAnswer
            : view.why === "finished"
              ? words.keptFinished
              : words.keptStopped,
        tone: "strong",
      },
      // Under the whole-computer consent the next action may NOT ask: its own row says what does.
      ...(view.wholePc === undefined ? [{ text: words.keptNext, tone: "quiet" as const }] : []),
      ...(view.note === null ? [] : [{ text: view.note, tone: "note" as const }]),
    ],
    status: statusOf(view.live, words.keptStays(view.left), words),
    // The model is out: nothing to resume, nothing to extend. Only the way out.
    buttons: [
      {
        id: "close",
        testID: "desktop-banner-stop",
        label: words.closePicture,
        accessibilityLabel: words.closeLabel,
        enabled: view.canStop,
        tone: "stop",
      },
    ],
  };
}
