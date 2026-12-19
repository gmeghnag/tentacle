/**
 * The session's whole-computer consent for the status bar (feat/desktop-whole-pc
 * D7): followed from the daemon's `desktop_lease` state. The minutes count down
 * on THIS client's clock, so the bar is painted again while a consent stands.
 */
import { wholePcMinutesLeft } from "@tentacle/core";
import { useEffect, useState } from "react";
import type { WholePcHint } from "./auto-accept-hint.ts";
import type { DesktopWatchNotice } from "./desktop-view-row.ts";

const TICK_MS = 10_000;

export function wholePcHintOf(notice: DesktopWatchNotice | null, now: number): WholePcHint | null {
  const view = notice?.state.wholePc;
  if (notice === null || view === undefined) return null;
  const minutes = wholePcMinutesLeft(view.expiresInMs, notice.receivedAt, now);
  return minutes === 0 ? null : { minutes, paused: view.suspended !== undefined };
}

/** `notice`: the last one that carried a consent, `null` with none. */
export function useWholePc(notice: DesktopWatchNotice | null): WholePcHint | null {
  const [, tick] = useState(0);
  const hint = wholePcHintOf(notice, Date.now());
  const standing = hint !== null;
  useEffect(() => {
    if (!standing) return;
    const timer = setInterval(() => tick((n) => n + 1), TICK_MS);
    return () => clearInterval(timer);
  }, [standing]);
  return hint;
}
