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
import { LEASE_DEFAULT_MINUTES, parseLeaseMinutes } from "@tentacle/core";
import type { DesktopThumbnailResult } from "@tentacle/protocol";
import { sanitizeDisplay } from "./display-text.ts";

/** How often the live thumbnail is pulled while someone looks. */
export const DESKTOP_POLL_MS = 3_000;
const TICK_MS = 1_000;
/** How long "control already ended" stays after the lease is gone. */
export const DESKTOP_ENDED_NOTE_MS = 5_000;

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

export function formatLeft(ms: number): string {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Poll (and capture on the computer) only while someone can see the picture. */
export function pollPlan(facts: { live: boolean; visible: boolean; active: boolean }): boolean {
  return facts.live && facts.visible && facts.active;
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
}

export interface DesktopBanner {
  /** The session's newest lease state. */
  feed(session: DesktopBannerSession, notice: SessionDesktopLeaseNotice): void;
  /** The app is in the foreground. */
  setActive(active: boolean): void;
  view(): DesktopBannerView | null;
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
  // The picture is on screen only in the expanded banner.
  const polls = (): boolean =>
    !disposed && pollPlan({ live: lease() !== undefined, visible: expanded, active });
  /** The clock runs for the countdown, or while a closing note is up. */
  const wantsTick = (): boolean =>
    !disposed && active && (lease() !== undefined || endedUntil > deps.now());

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
      arm();
      void pull();
      deps.onChange();
    },
    setActive(next) {
      if (active === next) return;
      active = next;
      arm();
      if (next) {
        pulledAt = Number.NEGATIVE_INFINITY;
        void pull();
        deps.onChange();
      }
    },
    view() {
      const current = lease();
      if (current === undefined || notice === null) {
        return note !== null && endedUntil > deps.now() ? { kind: "ended", note } : null;
      }
      const leftMs = notice.receivedAt + current.expiresInMs - deps.now();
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
      };
    },
    toggle() {
      if (lease() === undefined) return;
      expanded = !expanded;
      if (expanded) pulledAt = Number.NEGATIVE_INFINITY;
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
    clear() {
      extendText = String(LEASE_DEFAULT_MINUTES);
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
      picture = null;
      arm();
    },
  };
}
