/**
 * The session's whole-computer consent for the status bar (feat/desktop-whole-pc
 * D7): followed from the daemon's `desktop_lease` state. The minutes count down
 * on THIS client's clock, so the bar is painted again while a consent stands.
 */
import { wholePcMinutesLeft } from "@tentacle/core";
import { useEffect, useState } from "react";
import type { WholePcHint } from "./auto-accept-hint.ts";
import type { DesktopWatchNotice } from "./desktop-view-row.ts";

/** At most this long between two paints: a computer that slept wakes to a true bar. */
const TICK_MS = 10_000;

export function wholePcHintOf(notice: DesktopWatchNotice | null, now: number): WholePcHint | null {
  const view = notice?.state.wholePc;
  if (notice === null || view === undefined) return null;
  const minutes = wholePcMinutesLeft(view.expiresInMs, notice.receivedAt, now);
  return minutes === 0 ? null : { minutes, paused: view.suspended };
}

/** Until the minutes shown change, or the consent is over; `null` with none. */
export function msToNextMinute(notice: DesktopWatchNotice | null, now: number): number | null {
  const view = notice?.state.wholePc;
  if (notice === null || view === undefined) return null;
  const left = notice.receivedAt + view.expiresInMs - now;
  return left <= 0 ? null : left % 60_000 || 60_000;
}

/** `notice`: the last one that carried a consent, `null` with none. */
export function useWholePc(notice: DesktopWatchNotice | null): WholePcHint | null {
  const [ticks, tick] = useState(0);
  const hint = wholePcHintOf(notice, Date.now());
  // biome-ignore lint/correctness/useExhaustiveDependencies: each tick sets the next one
  useEffect(() => {
    const wait = msToNextMinute(notice, Date.now());
    if (wait === null) return;
    const timer = setTimeout(() => tick((n) => n + 1), Math.min(wait, TICK_MS));
    return () => clearTimeout(timer);
  }, [notice, ticks]);
  return hint;
}
