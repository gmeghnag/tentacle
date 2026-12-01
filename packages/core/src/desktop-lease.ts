/**
 * The desktop control lease (docs/feat/desktop-control.md §3, slice D0).
 *
 * The feature drives the person's OWN desktop, so every action is asked through
 * the one broker (`kind: "desktop_action"`, once-only, owner-only) and the only
 * convenience the owner approved is a LEASE: one ask grants ONE window for at
 * most ten minutes, inside the current turn. This module is the whole decision
 * — PURE: no I/O, no React, no clock of its own (`now` is injected by the
 * caller, a monotonic ms clock at the D3 call site). The OS helper (D2/D5) only
 * reports facts about windows; nothing here touches a desktop.
 *
 * Load-bearing properties, each table-tested in
 * `packages/core/test/desktop-lease.test.ts`:
 * - a window in `neverCapture` is refused, never merely asked;
 * - hard ops (launch, close, clipboard, whole-display capture, another window, a
 *   browser window, typing into a password field) ALWAYS ask, even inside a
 *   live lease, and never grant one;
 * - a lease cannot outlive its turn or its window, and a clock going backwards
 *   never lengthens it;
 * - only a PERSON extends it (`extendLease` validates the origin at runtime; no
 *   tool path reaches it, which is what makes "never by the model" structural).
 */
import { DESKTOP_ACTION_TOOL, type PermissionRequest } from "./permission.ts";

/** The default a person gets when they do not choose a duration (the owner's "≤ 10 min"). */
export const LEASE_DEFAULT_MINUTES = 10;
export const LEASE_DEFAULT_MS = LEASE_DEFAULT_MINUTES * 60_000;
/**
 * The hard cap on ONE person's step (owner decision, docs/feat/desktop-control-d4c.md):
 * free minutes, 1..240 (4 h). It bounds the time AHEAD, not a lease's life
 * (OD3): a grant is `now + minutes`, an extend `min(expiresAt + minutes, now + 240 min)`,
 * so every extra hour is a fresh person's act.
 */
export const LEASE_CAP_MINUTES = 240;
export const LEASE_CAP_MS = LEASE_CAP_MINUTES * 60_000;

/**
 * A window the desktop helper reports. `browser`: a browser window (never
 * leased); `terminal`: a terminal emulator or an IDE (D3, never leased: one can
 * answer tentacle's own permission prompt).
 */
export interface DesktopWindow {
  readonly app: string;
  readonly id: string;
  readonly title: string;
  readonly browser?: true;
  readonly terminal?: true;
  /** The app a service-owned panel works for: what the person reads. */
  readonly host?: string;
  /**
   * Every OTHER name this window carries (its host, a «(Host)» suffix).
   * Never-capture matches any of them: they only ever make a window stricter.
   */
  readonly aliases?: readonly string[];
}

/**
 * What the model may ask to do. The first five are window-scoped and a lease can
 * cover them; the rest are never covered, whatever the lease
 * (docs/feat/desktop-control.md §3). `list_windows` (D1) is not window-scoped at
 * all: it discloses every title on the screen, so it is a hard ask (`HARD_REASONS`).
 */
export type DesktopOp =
  | "observe"
  | "type"
  | "keys"
  | "mouse"
  | "focus"
  | "list_windows"
  | "launch"
  | "close"
  | "clipboard_read"
  | "clipboard_write"
  | "display_capture";

/** One action the model proposed. `passwordField`: the helper says it is one. */
export interface DesktopAction {
  readonly op: DesktopOp;
  readonly window?: DesktopWindow;
  readonly passwordField?: true;
  /**
   * D3 O10: this very action is never lease-covered (a key chord outside the
   * allowlist), whatever the op. It is asked every time and its approval opens
   * no lease — the op itself stays lease-covered for ordinary keystrokes.
   */
  readonly hard?: true;
}

/** Why a lease is over. The first reason recorded wins. */
export type LeaseEndReason =
  | "expiry"
  | "stop"
  | "user-input"
  | "window-closed"
  | "focus-lost"
  | "turn-end"
  | "detach";

/** Who extended a lease: a person at the machine, or one of their paired devices. */
export type PersonOrigin =
  | { readonly kind: "indicator" }
  | { readonly kind: "device"; readonly deviceId: string };

export interface DesktopLease {
  readonly sessionId: string;
  readonly turnId: string;
  readonly window: DesktopWindow;
  readonly grantedAt: number;
  readonly expiresAt: number;
  readonly extensions: readonly { readonly by: PersonOrigin; readonly at: number }[];
  readonly ended?: { readonly reason: LeaseEndReason; readonly at: number };
}

/** What a decision is made in: the turn, the clock, and the person's never-capture list. */
export interface DesktopContext {
  readonly sessionId: string;
  readonly turnId: string;
  readonly now: number;
  readonly neverCapture: readonly string[];
}

/** `ask`: the broker asks a person. `grants`: an approval opens a lease (D3). */
export type DesktopDecision =
  | { readonly verdict: "run" }
  | {
      readonly verdict: "ask";
      readonly hard: boolean;
      readonly reason: string;
      readonly grants: boolean;
    }
  | { readonly verdict: "refuse"; readonly reason: string };

/** The `ask` arm of `DesktopDecision` (what `desktopAskRequest` takes). */
export type DesktopAsk = Extract<DesktopDecision, { readonly verdict: "ask" }>;

/** The ops a lease NEVER covers: a side effect beyond the leased window. */
const HARD_REASONS: Partial<Record<DesktopOp, string>> = {
  launch: "launching an app",
  close: "closing a window",
  clipboard_read: "reading the clipboard",
  clipboard_write: "writing the clipboard",
  // D1: titles disclose (mail subjects, document names) and a one-window lease
  // never covers a whole-desktop listing.
  list_windows: "listing every open window",
};

/** Human labels for the ask's title. */
const OP_LABEL: Record<DesktopOp, string> = {
  observe: "Look at",
  type: "Type into",
  keys: "Press keys in",
  mouse: "Click in",
  focus: "Focus",
  list_windows: "List the open windows",
  launch: "Launch an app",
  close: "Close",
  clipboard_read: "Read the clipboard",
  clipboard_write: "Write the clipboard",
  display_capture: "Capture the whole screen",
};

/** Is `lease` still usable in `ctx`? Fail-closed: unknown is not live. */
export function leaseStatus(
  lease: DesktopLease,
  ctx: DesktopContext,
):
  | { readonly live: true; readonly remainingMs: number }
  | { readonly live: false; readonly reason: LeaseEndReason } {
  if (lease.ended !== undefined) {
    return { live: false, reason: lease.ended.reason };
  }
  // A missed turn-end event must not leave a lease alive: compare the turn itself.
  if (lease.sessionId !== ctx.sessionId || lease.turnId !== ctx.turnId) {
    return { live: false, reason: "turn-end" };
  }
  // `>=`: a lease is over AT its expiry. `now < grantedAt`: a clock that went
  // backwards never lengthens one.
  if (ctx.now >= lease.expiresAt || ctx.now < lease.grantedAt) {
    return { live: false, reason: "expiry" };
  }
  return { live: true, remainingMs: lease.expiresAt - ctx.now };
}

/** The first matching rule wins — order is the safety property (rules 1–9, D0). */
export function decideDesktopAction(
  lease: DesktopLease | null,
  action: DesktopAction,
  ctx: DesktopContext,
): DesktopDecision {
  const window = action.window;
  // 1. The person said this window is never captured or controlled.
  if (
    window !== undefined &&
    [window.app, ...(window.aliases ?? [])].some((name) => isNeverCaptured(name, ctx.neverCapture))
  ) {
    return { verdict: "refuse", reason: "this window is never captured or controlled" };
  }
  // 2. The whole display is never covered.
  if (action.op === "display_capture") {
    return { verdict: "ask", hard: true, reason: "the whole screen", grants: false };
  }
  // 3. Side effects beyond a window are never covered.
  const hardReason = HARD_REASONS[action.op];
  if (hardReason !== undefined) {
    return { verdict: "ask", hard: true, reason: hardReason, grants: false };
  }
  // 4. A window-scoped op with no window is malformed: never guess a target
  //    (rules 2–3 took every op that is not window-scoped).
  if (window === undefined) {
    return { verdict: "refuse", reason: "the action names no window" };
  }
  // 5. A browser window has its own tools, with their own rules.
  if (window.browser === true) {
    return { verdict: "ask", hard: true, reason: "use the browser tools", grants: false };
  }
  // 5b. A terminal or an IDE can answer tentacle's own prompt, so a lease there
  //     would let the model type "y" to its own ask (D3 O6): always hard.
  if (window.terminal === true) {
    return {
      verdict: "ask",
      hard: true,
      reason: "a terminal or an editor can answer tentacle's own prompts",
      grants: false,
    };
  }
  // 6. Typing into a password field is asked every time, lease or not.
  if (action.op === "type" && action.passwordField === true) {
    return { verdict: "ask", hard: true, reason: "a password field", grants: false };
  }
  // 6b. D3 O10: a chord outside the lease's allowlist acts beyond the window
  //     (paste/copy touch the clipboard, ⌥⌘W closes every window of the app), so
  //     it is asked EVERY time and its approval grants no lease.
  if (action.hard === true) {
    return { verdict: "ask", hard: true, reason: "that key chord", grants: false };
  }
  const status = lease === null ? null : leaseStatus(lease, ctx);
  // 7. The lease's own window, an op it covers: run unasked.
  if (
    status?.live === true &&
    lease !== null &&
    lease.window.app === window.app &&
    lease.window.id === window.id
  ) {
    return { verdict: "run" };
  }
  // 8. Another window inside a live lease: asked every time; the lease stays put.
  if (status?.live === true) {
    return { verdict: "ask", hard: true, reason: "another window", grants: false };
  }
  // 9. The ordinary ask — an approval of this one opens the lease (D3).
  return { verdict: "ask", hard: false, reason: "no control lease on this window", grants: true };
}

/**
 * How long a step of `minutes` is: the person's own choice, clamped to
 * [1, 240] minutes. Absent or not a finite number → the default (10). Clamped
 * AGAIN here, whatever the schema allowed: a lease length is never taken on
 * trust from a caller, let alone from a frame (defence in depth, AGENTS §7).
 */
export function leaseDurationMs(minutes?: number): number {
  if (minutes === undefined || !Number.isFinite(minutes)) {
    return LEASE_DEFAULT_MS;
  }
  const wanted = Math.trunc(minutes);
  const bounded = Math.min(LEASE_CAP_MINUTES, Math.max(1, wanted));
  return bounded * 60_000;
}

/**
 * The minutes field's text → its number, or `null` (invalid). ONE pure function
 * for both surfaces (the TUI's field, the phone's), so "what a person may type"
 * is decided in one place (docs/feat/desktop-control-d4c.md OD5).
 */
export function parseLeaseMinutes(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed)) {
    return null;
  }
  const minutes = Number(trimmed);
  return minutes >= 1 && minutes <= LEASE_CAP_MINUTES ? minutes : null;
}

/** The lease a `grants: true` decision opens — D3 calls it only AFTER an approval. */
export function grantLease(
  decision: DesktopDecision,
  action: DesktopAction,
  ctx: DesktopContext,
  minutes?: number,
): DesktopLease | null {
  if (decision.verdict !== "ask" || !decision.grants || action.window === undefined) {
    return null;
  }
  return {
    sessionId: ctx.sessionId,
    turnId: ctx.turnId,
    window: action.window,
    grantedAt: ctx.now,
    expiresAt: ctx.now + leaseDurationMs(minutes),
    extensions: [],
  };
}

/** End a lease. Idempotent: the FIRST reason wins (a stop then a close reports "stop"). */
export function endLease(lease: DesktopLease, reason: LeaseEndReason, now: number): DesktopLease {
  return lease.ended !== undefined ? lease : { ...lease, ended: { reason, at: now } };
}

/** A runtime check, because D4 feeds `by` from the wire: validated, never trusted by type. */
export function isPersonOrigin(by: unknown): by is PersonOrigin {
  if (typeof by !== "object" || by === null) {
    return false;
  }
  const kind = (by as { kind?: unknown }).kind;
  if (kind === "indicator") {
    return !("deviceId" in by);
  }
  if (kind !== "device") {
    return false;
  }
  const deviceId = (by as { deviceId?: unknown }).deviceId;
  return typeof deviceId === "string" && deviceId.length > 0;
}

/**
 * Extend a live lease by one person's click: `expiresAt + leaseDurationMs(minutes)`
 * (the minutes that person chose — never reset to `now + n`), capped at
 * `now + LEASE_CAP_MS` so no single step reaches more than 4 h ahead (OD3). Only
 * a person's two channels reach this (D3's indicator, D4's device RPC); no tool
 * path does, which is what makes "never by the model" structural.
 */
export function extendLease(
  lease: DesktopLease,
  by: PersonOrigin,
  ctx: DesktopContext,
  minutes?: number,
):
  | { readonly ok: true; readonly lease: DesktopLease }
  | { readonly ok: false; readonly reason: "not-live" | "not-a-person" } {
  if (!leaseStatus(lease, ctx).live) {
    return { ok: false, reason: "not-live" };
  }
  if (!isPersonOrigin(by)) {
    return { ok: false, reason: "not-a-person" };
  }
  return {
    ok: true,
    lease: {
      ...lease,
      expiresAt: Math.min(lease.expiresAt + leaseDurationMs(minutes), ctx.now + LEASE_CAP_MS),
      extensions: [...lease.extensions, { by, at: ctx.now }],
    },
  };
}

/**
 * The ask D3 raises on the one broker: `desktop_action` (once-only, owner-only),
 * naming the op and the window, and — for a grant ask — that this approval MAY
 * open the scope it offers (`desktopLease`). A hard ask says it is asked every
 * time, so nobody thinks one approval covered the rest of the turn. `payload`
 * is WHAT will be sent for an input op (the text, capped and redacted by the
 * caller, or the chords): a person approving "type into Notes" must see the
 * text (O6).
 *
 * The grant title does NOT promise ten minutes: an approval now has two forms
 * (this action only, or the lease), so the promise belongs to the answer the
 * surface offers, not to the question (docs/feat/desktop-control-d4b.md).
 */
export function desktopAskRequest(
  decision: DesktopAsk,
  action: DesktopAction,
  payload?: string,
): PermissionRequest {
  const base =
    action.window !== undefined
      ? `${OP_LABEL[action.op]} “${action.window.title}”`
      : OP_LABEL[action.op];
  const title = decision.grants ? base : `${base} — asked every time: ${decision.reason}`;
  const detail = [
    action.window !== undefined ? `${appLabel(action.window)} · ${action.window.id}` : "",
    payload?.trim() ?? "",
  ].filter((part) => part !== "");
  return {
    kind: "desktop_action",
    tool: DESKTOP_ACTION_TOOL,
    level: "ask",
    title,
    // Only a grant ask may open the lease; a surface shows the second approval
    // (and the daemon offers its option) exactly when this is set.
    ...(decision.grants ? { desktopLease: true as const } : {}),
    detail: detail.length > 0 ? detail.join(" · ") : undefined,
    input: action,
  };
}

/** A panel shows BOTH names: whose it is, and the process that draws it. */
function appLabel(window: DesktopWindow): string {
  return window.host !== undefined ? `${window.host} (panel: ${window.app})` : window.app;
}

/** Case-insensitive: the person typed an app name, the helper reports its own spelling. */
function isNeverCaptured(app: string, neverCapture: readonly string[]): boolean {
  const name = app.trim().toLowerCase();
  return neverCapture.some((entry) => entry.trim().toLowerCase() === name);
}
