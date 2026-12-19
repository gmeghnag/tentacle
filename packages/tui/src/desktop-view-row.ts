/**
 * «◉ iPhone is watching Mail · 24:10 left» (docs/feat/desktop-live-view-phone.md,
 * step C): a paired phone watches a window of this computer, view only, and the
 * terminal on the same session says so. Pure: `DesktopViewRow.tsx` only paints.
 *
 * NEVER a window title: the state carries none, and this row adds none. The time
 * left is this client's receipt time plus the daemon's `expiresInMs`.
 */
import { oneLine } from "./commands.ts";
import { glyphs } from "./glyphs.ts";

export const DESKTOP_VIEW_ROWS = 1;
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
  };
}

export interface DesktopWatch {
  readonly device: string;
  readonly app: string;
  /** This client's clock. */
  readonly endsAt: number;
}

const cut = (text: string): string => {
  const line = oneLine(text);
  return line.length <= NAME_MAX ? line : `${line.slice(0, NAME_MAX - 1)}…`;
};

/** Who watches what, or `null` when nobody does (or nobody here can know). */
export function desktopWatch(notice: DesktopWatchNotice | undefined): DesktopWatch | null {
  const opened = notice?.state.phoneView?.view;
  const view = opened ?? notice?.state.kept;
  if (notice === undefined || view === undefined) return null;
  return {
    device: cut(opened?.device ?? "") || "A phone",
    app: cut(view.app) || "a window",
    endsAt: notice.receivedAt + view.expiresInMs,
  };
}

/** The row's text. The app and the time come after the name, which is cut. */
export function desktopWatchText(watch: DesktopWatch, now: number): string {
  const seconds = Math.ceil(Math.max(0, watch.endsAt - now) / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const left =
    hours > 0 ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
  return `${glyphs().watching} ${watch.device} is watching ${watch.app} · ${left} left`;
}
