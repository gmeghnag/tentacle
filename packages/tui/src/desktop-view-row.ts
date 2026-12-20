/**
 * «◉ iPhone is watching Mail · 24:10 left» (docs/feat/desktop-live-view-phone.md,
 * step C): a paired phone watches a window of this computer, view only, and the
 * terminal on the same session says so. Pure: `DesktopViewRow.tsx` only paints.
 *
 * feat/desktop-whole-pc P1: the same row says when the person's input PAUSED
 * desktop control, and how to resume; and, for a minute, which real end ended it
 * (⌃⌥⎋, a Stop, the input watch the system took, the locked screen, a pause nobody answered). Paused goes
 * before ended, ended before a phone watching.
 *
 * NEVER a window title: the state carries none, and this row adds none. The time
 * left is this client's receipt time plus the daemon's `expiresInMs`.
 */
import { cellWidth } from "./cells.ts";
import { oneLine } from "./commands.ts";
import { glyphs } from "./glyphs.ts";

export const DESKTOP_VIEW_ROWS = 1;
/** How long the row names a real end after it happened. */
export const DESKTOP_ENDED_SHOWN_MS = 60_000;
/** A name longer than this is cut, so the app and the time stay on the row. */
const NAME_MAX = 32;

/** What `onDesktopLease` reports, as far as this row and the status bar's consent read it. */
export interface DesktopWatchNotice {
  readonly receivedAt: number;
  readonly state: {
    readonly wholePc?:
      | { readonly expiresInMs: number; readonly suspended?: "idle" | "remote" | undefined }
      | undefined;
    readonly phoneView?:
      | {
          readonly view?:
            | {
                readonly device?: string | undefined;
                readonly app: string;
                readonly expiresInMs: number;
              }
            | undefined;
        }
      | undefined;
    /** A picture the model's lease left on: a phone watches that window too. */
    readonly kept?: { readonly app: string; readonly expiresInMs: number } | undefined;
    /** The person's input paused control (feat/desktop-person-pause). */
    readonly paused?: { readonly input: string; readonly endsInMs: number } | undefined;
    /** The last real end of control, and how long ago (feat/desktop-whole-pc P1). */
    readonly stopped?: { readonly by: string; readonly agoMs: number } | undefined;
    /** Under auto-accept no app is asked about (feat/desktop-whole-pc P4 c). */
    readonly unasked?: true | undefined;
  };
}

/** What the row says; every time is on this client's clock. */
export type DesktopWatch =
  | {
      readonly kind?: "watch";
      readonly device: string;
      readonly app: string;
      readonly endsAt: number;
    }
  | { readonly kind: "paused"; readonly input: string; readonly endsAt: number }
  /** `until`: when the row stops naming it (the caller looks again then). */
  | { readonly kind: "ended"; readonly by: string; readonly until: number };

const cut = (text: string): string => {
  const line = oneLine(text);
  return line.length <= NAME_MAX ? line : `${line.slice(0, NAME_MAX - 1)}…`;
};

/**
 * The row, or `null` when it has nothing to say (or nobody here can know). `now`
 * (this client's clock) decides only whether a real end is still named.
 */
export function desktopWatch(
  notice: DesktopWatchNotice | undefined,
  now = notice?.receivedAt ?? 0,
): DesktopWatch | null {
  if (notice === undefined) return null;
  const { paused, stopped } = notice.state;
  if (paused !== undefined) {
    return { kind: "paused", input: paused.input, endsAt: notice.receivedAt + paused.endsInMs };
  }
  if (stopped !== undefined) {
    const until = notice.receivedAt - stopped.agoMs + DESKTOP_ENDED_SHOWN_MS;
    if (now < until) return { kind: "ended", by: stopped.by, until };
  }
  const opened = notice.state.phoneView?.view;
  const view = opened ?? notice.state.kept;
  if (view === undefined) return null;
  return {
    device: cut(opened?.device ?? "") || "A phone",
    app: cut(view.app) || "a window",
    endsAt: notice.receivedAt + view.expiresInMs,
  };
}

/** When the row must be computed again by itself (a real end stops being named). */
export function desktopWatchUntil(watch: DesktopWatch | null): number | undefined {
  return watch?.kind === "ended" ? watch.until : undefined;
}

/** The person's input, as the helper named it (an unknown word: «your input»). */
const INPUT_WORDS: Readonly<Record<string, string>> = {
  key: "you pressed a key",
  click: "you clicked",
  pointer: "you moved the pointer",
  scroll: "you scrolled",
  gesture: "you used the trackpad",
};

/** The real ends, named (an unknown word: just «ended»). */
const END_WORDS = (killKeys: string): Readonly<Record<string, string>> => ({
  "kill-switch": `${killKeys} was pressed`,
  stop: "Stop was pressed",
  "controls-lost": "the system turned off the input watch",
  locked: "the screen locked",
  "pause-timeout": "nobody answered the pause",
  "helper-exited": "the desktop helper stopped",
});

const clock = (ms: number): string => {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours > 0
    ? `${hours}:${two(minutes)}:${two(seconds % 60)}`
    : `${minutes}:${two(seconds % 60)}`;
};

/**
 * The paused row, the fullest first: how to resume outlives everything but «paused»
 * itself, then which input it was, then the kill keys, then the time.
 */
function pausedTexts(input: string, left: string): readonly [string, ...string[]] {
  const g = glyphs();
  const why = INPUT_WORDS[input] ?? "your input";
  const paused = `${g.paused} Desktop control paused`;
  const full = `${paused}: ${why} · Resume: ${g.resumeKeys} or the menu-bar icon`;
  return [
    `${full} · ${g.killKeys} stops · ${left} left`,
    `${full} · ${g.killKeys} stops`,
    full,
    `${paused}: ${why} · Resume: ${g.resumeKeys}`,
    `${paused} · Resume: ${g.resumeKeys}`,
    `${g.paused} Paused · ${g.resumeKeys}`,
  ];
}

/**
 * The row's text in `columns` cells. The app and the time come after the name, which
 * is cut; a pause drops words from its end until it fits.
 */
export function desktopWatchText(
  watch: DesktopWatch,
  now: number,
  columns = Number.POSITIVE_INFINITY,
): string {
  const g = glyphs();
  if (watch.kind === "paused") {
    const texts = pausedTexts(watch.input, clock(watch.endsAt - now));
    return texts.find((text) => cellWidth(text) <= columns) ?? texts[texts.length - 1] ?? "";
  }
  if (watch.kind === "ended") {
    const how = END_WORDS(g.killKeys)[watch.by];
    return how === undefined ? "Desktop control ended" : `Desktop control ended: ${how}`;
  }
  return `${g.watching} ${watch.device} is watching ${watch.app} · ${clock(watch.endsAt - now)} left`;
}
