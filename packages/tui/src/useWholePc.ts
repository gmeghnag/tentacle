/**
 * The session's whole-computer consent for the status bar (feat/desktop-whole-pc
 * D7): followed from the daemon's `desktop_lease` state. The minutes count down
 * on THIS client's clock, so the bar is painted again while a consent stands.
 */
import { wholePcMinutesLeft } from "@tentacle/core";
import { useEffect, useState } from "react";
import type { SessionController } from "./app-types.ts";
import type { WholePcHint } from "./auto-accept-hint.ts";

const TICK_MS = 10_000;

type LeaseNotice = Parameters<Parameters<NonNullable<SessionController["onDesktopLease"]>>[0]>[0];

export function wholePcHintOf(notice: LeaseNotice | null, now: number): WholePcHint | null {
  const view = notice?.state.wholePc;
  if (notice === null || view === undefined) return null;
  const minutes = wholePcMinutesLeft(view.expiresInMs, notice.receivedAt, now);
  return minutes === 0 ? null : { minutes, paused: view.suspended !== undefined };
}

export function useWholePc(session: SessionController | null): WholePcHint | null {
  const [notice, setNotice] = useState<LeaseNotice | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    setNotice(null);
    return session?.onDesktopLease?.(setNotice);
  }, [session]);
  const hint = wholePcHintOf(notice, Date.now());
  const standing = hint !== null;
  useEffect(() => {
    if (!standing) return;
    const timer = setInterval(() => tick((n) => n + 1), TICK_MS);
    return () => clearInterval(timer);
  }, [standing]);
  return hint;
}
