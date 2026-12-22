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
 *   live lease, and never grant one; an ACT on a browser window is refused
 *   outright while the browser tools are linked (rule 1b, Q1);
 * - a lease cannot outlive its turn or its window, and a clock going backwards
 *   never lengthens it;
 * - only a PERSON extends it (`extendLease` validates the origin at runtime; no
 *   tool path reaches it, which is what makes "never by the model" structural);
 * - under the session's auto-accept (`ctx.auto`, docs/feat/desktop-auto-accept.md
 *   D1) the session LENDS a window it was already allowed for — but only the app
 *   the person allowed for this session, and never a terminal, a password field,
 *   the whole screen or a clipboard read: those stay a human's, every time.
 */
import { LEASE_MINUTES_FIELD, parseFieldValue } from "./ask-choices.ts";
import { type DesktopDialogChoice, asksBeforePressing, buttonAsks } from "./desktop-dialog.ts";
import { INTERNAL_PAGE_MESSAGE, NEVER_WINDOW_MESSAGE } from "./never-capture-origins.ts";
import { DESKTOP_ACTION_TOOL, type PermissionRequest } from "./permission.ts";
import { type RiskClass, type TurnTaint, escalatesAfterWeb, taintNote } from "./turn-taint.ts";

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
  /**
   * A site installed as an app (the TOOL's check, by the bundle's declaration): asks at
   * its first contact under the whole-PC consent, which never lends it (owner 2026-12-19).
   */
  readonly site?: true;
  /** The app a service-owned panel works for: what the person reads. */
  readonly host?: string;
  /**
   * Every OTHER name this window carries (its host, a «(Host)» suffix, the
   * app's id and file name, which no system language changes). Never-capture
   * matches any of them: they only ever make a window stricter.
   */
  readonly aliases?: readonly string[];
  /**
   * The page this browser window shows is never captured (feat/never-capture-
   * origins D2: a vault tab). TS sets it from the helper's `page` op; rule 1
   * then refuses every op, exactly like a neverCapture app.
   */
  readonly neverPage?: "site" | "browser-page";
  /**
   * What a per-session grant of this app is kept under (opaque; the tool builds
   * it from the app's identity AND its name, docs/fix/desktop-app-identity.md).
   * Absent: the name alone, as for a panel one system service draws for every app.
   */
  readonly grantKey?: string;
  /** The helper could not tell which app owns this window: refused (rule 1). */
  readonly unidentified?: true;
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
  /**
   * `launch` names an app, not a window (feat/desktop-auto-accept, amend. 1):
   * the app whose per-session grant decides whether it is the first contact.
   */
  readonly app?: string;
  /** `launch`: that app's grant key, as the helper resolved it (a window has its own). */
  readonly grantKey?: string;
  /** `launch`: the helper found the app and could not tell what it is: refused. */
  readonly unidentified?: true;
  /**
   * `true`: the browser tools can act on this window's browser right now, so the
   * desktop may only LOOK at it (owner Q1, fix/desktop-browser-routing). The
   * tool computes it (`browserLinked`); absent or false = the browser tools are
   * not reachable, so every act is asked EVERY time.
   */
  readonly browserTools?: true;
  /**
   * The app `launch` names is a terminal emulator or an IDE, the classifier
   * being the TOOL's (`isTerminalApp`, like a window's `terminal`). Amend. 2
   * keeps that class asked EVERY time: launching one with argv runs commands
   * outside tentacle's own shell gate, so no per-session grant may lend it.
   */
  readonly terminal?: true;
  /**
   * The app `launch` would start is a browser (the TOOL's check, like
   * `terminal`): the whole-PC consent never lends it (feat/desktop-whole-pc D3).
   */
  readonly browserApp?: true;
  /** The app `launch` would start is a site installed as an app: as `window.site`. */
  readonly siteApp?: true;
  /**
   * The app `launch` would start is in `neverCapture` (the TOOL's check, as for a window):
   * opening it needs the person's own OK, never the whole-PC consent.
   */
  readonly neverCaptureApp?: true;
  /**
   * fix/desktop-sheet-dialog D6: the dialog button(s) this input would press, as
   * the helper read them. Set only on the second ask, the one about the choice.
   */
  readonly choice?: DesktopDialogChoice;
}

/** Why a lease is over. The first reason recorded wins. */
export type LeaseEndReason =
  | "expiry"
  | "stop"
  | "user-input"
  | "window-closed"
  | "focus-lost"
  | "turn-end"
  | "detach"
  /** Auto-accept's implicit lease replaced by another window's (feat/desktop-auto-accept D1). */
  | "moved"
  /** Auto-accept was switched off, so the lent lease is over (OD5). */
  | "auto-off"
  /** The whole-PC consent that lent it ended or paused (feat/desktop-whole-pc D5). */
  | "consent-ended"
  /**
   * A person's input paused control and no one answered within the cap
   * (feat/desktop-person-pause D1): a person stop — the next action asks.
   */
  | "pause-timeout";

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
  /**
   * Opened by the session's auto-accept with NO ask (feat/desktop-auto-accept
   * D1): the session lent a window its person had already allowed the app for.
   * A person-granted lease never carries it, and only an implicit one is ended
   * when auto-accept is switched off (`auto-off`).
   */
  readonly implicit?: true;
}

/**
 * What the person already allowed THIS session, under auto-accept (D1): one
 * grant per app, plus the two disclosures that ask once per session (amend. 2).
 * Held in memory by the lease store, never on the wire, never persisted.
 */
export interface DesktopGrants {
  /** App names (case-insensitive) the person allowed for this session: apps with no key. */
  readonly apps?: readonly string[];
  /** The `grantKey`s of the apps the person allowed. */
  readonly appKeys?: readonly string[];
  /** The whole screen was allowed once for this session. */
  readonly display?: true;
  /** Reading the clipboard was allowed once for this session. */
  readonly clipboardRead?: true;
}

/** What an approval of this ask should remember for the rest of the session. */
export type DesktopRemember = "app" | "display" | "clipboard_read";

/** What a decision is made in: the turn, the clock, and the person's never-capture list. */
export interface DesktopContext {
  readonly sessionId: string;
  readonly turnId: string;
  readonly now: number;
  readonly neverCapture: readonly string[];
  /**
   * This action may be LENT without asking (feat/desktop-auto-accept D1): the
   * session's auto-accept is on AND this turn is positively the person's own
   * (the daemon decides that, `HostedSession.desktopAuto`). Absent = today.
   */
  readonly auto?: true;
  /**
   * This turn is the person's own and no stop of theirs landed in it (the daemon
   * decides, `HostedSession.desktopOwn`), auto-accept on or off: an ordinary app may be
   * allowed for the session (feat/desktop-whole-pc P4 b). `auto` implies it.
   */
  readonly own?: true;
  /**
   * Under `auto`: the person's own config says no app is asked about
   * (`desktop.autoAllowApps`, feat/desktop-whole-pc P4 c), and no stop of theirs took
   * it back for this session. Ordinary apps, the screen and the clipboard go alone.
   */
  readonly allApps?: true;
  /** What this session's person already allowed. */
  readonly grants?: DesktopGrants;
  /**
   * Under `auto`: the person's whole-PC consent is live AND they are at this
   * computer right now (feat/desktop-whole-pc D2/D4; the tool decides both, per
   * action). It stands for «every app granted», minus what `ordinaryApp` leaves out.
   */
  readonly wholePc?: true;
  /**
   * This turn has read web content (docs/feat/turn-taint.md D3): each risky
   * class in `ESCALATE_AFTER_WEB` asks a person — hard, no lease, no session
   * `remember` — naming the source. Absent or empty = a clean turn (today).
   */
  readonly taint?: TurnTaint;
}

/**
 * `run`: the lease in hand covers it. `grant`: open an IMPLICIT lease, no ask
 * (auto-accept, D1). `ask`: the broker asks a person — `grants`: an approval
 * opens a lease (D3); `remember`: the grant that approval records for the
 * session (auto-accept only).
 */
export type DesktopDecision =
  | { readonly verdict: "run"; readonly once?: true }
  | { readonly verdict: "grant" }
  | {
      readonly verdict: "ask";
      readonly hard: boolean;
      readonly reason: string;
      readonly grants: boolean;
      readonly remember?: DesktopRemember;
      /**
       * `remember`s an app with auto-accept OFF: the window's minutes stay on offer
       * beside the session (where `grants`), nothing is preselected, and the whole
       * computer, which is auto-accept's, is not offered.
       */
      readonly autoOff?: true;
    }
  | { readonly verdict: "refuse"; readonly reason: string };

/** The `ask` arm of `DesktopDecision` (what `desktopAskRequest` takes). */
export type DesktopAsk = Extract<DesktopDecision, { readonly verdict: "ask" }>;

/** The window ops on a browser window that belong to the browser tools (Q1). */
export const BROWSER_ACT_OPS: ReadonlySet<DesktopOp> = new Set([
  "type",
  "keys",
  "mouse",
  "focus",
  "close",
]);

/** Why an act on a browser window is refused while the browser tools are linked. */
const BROWSER_REFUSAL =
  "use the browser tools (browser_*): the desktop may only look at a browser window";

/** Why an act on a browser window asks when the browser tools cannot reach it. */
function pageAsk(app: string): string {
  const name = app.trim();
  return name === ""
    ? "a page in a browser — the browser tools cannot reach it"
    : `a page in ${name} — the browser tools cannot reach it`;
}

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

/**
 * What a window of an app nobody could identify is told (rule 1), with what to do. It is the same
 * on every OS and names no app: a Windows Store app is not told apart while another app's panel
 * is inside its window.
 */
export const UNIDENTIFIED_MESSAGE =
  "the app could not be identified, so it is treated as never captured or controlled, and nothing can be allowed for it. If its window shows another app's panel, close that panel and look again; otherwise tell the person, who can reopen the app";

/** The first matching rule wins — order is the safety property (rules 1–9, D0). */
export function decideDesktopAction(
  lease: DesktopLease | null,
  action: DesktopAction,
  ctx: DesktopContext,
): DesktopDecision {
  const window = action.window;
  // 1. The person said this window is never captured or controlled — by app
  //    name, or (feat/never-capture-origins) by the page a browser shows.
  if (
    window !== undefined &&
    (window.neverPage !== undefined ||
      [window.app, ...(window.aliases ?? [])].some((name) =>
        isNeverCaptured(name, ctx.neverCapture),
      ))
  ) {
    return {
      verdict: "refuse",
      reason:
        window.neverPage === "site"
          ? NEVER_WINDOW_MESSAGE
          : window.neverPage === "browser-page"
            ? INTERNAL_PAGE_MESSAGE
            : "this window is never captured or controlled",
    };
  }
  if (window?.unidentified === true || action.unidentified === true) {
    return {
      verdict: "refuse",
      reason: UNIDENTIFIED_MESSAGE,
    };
  }
  // 1b. A browser window is for the browser tools: the desktop may only LOOK at
  //     it (owner Q1, fix/desktop-browser-routing). An act is refused while the
  //     browser tools are linked, and otherwise asked EVERY time — no lease, no
  //     per-session grant, no `remember`, auto or not (`lent` is never consulted).
  if (window !== undefined && window.browser === true && BROWSER_ACT_OPS.has(action.op)) {
    return action.browserTools === true
      ? { verdict: "refuse", reason: BROWSER_REFUSAL }
      : {
          verdict: "ask",
          hard: true,
          reason: pageAsk(window.app),
          grants: false,
        };
  }
  // Auto-accept (D1, docs/feat/desktop-auto-accept.md): the session may LEND what
  // its person already allowed. `app` is the identifier the per-session grant is
  // keyed by — a window's app, or the app `launch` names.
  const auto = ctx.auto === true;
  const app = window !== undefined ? window.app : (action.app ?? "");
  const grantKey = window !== undefined ? window.grantKey : action.grantKey;
  const ordinary = ordinaryApp(action);
  // With the switch off only an ordinary app can be allowed, so only one is lent.
  const allowable = auto || (ctx.own === true && ordinary);
  const lent =
    (allowable && isGrantedApp(app, grantKey, ctx.grants)) ||
    (auto && ordinary && (ctx.wholePc === true || ctx.allApps === true));
  const alone = auto && ctx.allApps === true;
  const rememberApp = {
    remember: "app" as const,
    ...(auto ? {} : { autoOff: true as const }),
  };
  // 2. The whole display is never covered — and, under auto, asks ONCE per
  //    session: it discloses every window, not the one that was lent.
  if (action.op === "display_capture") {
    if (alone || (auto && ctx.grants?.display === true)) {
      return { verdict: "run", once: true };
    }
    return {
      verdict: "ask",
      hard: true,
      reason: "the whole screen",
      grants: false,
      ...(auto ? { remember: "display" as const } : {}),
    };
  }
  // 3. Side effects beyond a window are never covered by a lease.
  const hardReason = HARD_REASONS[action.op];
  if (hardReason !== undefined) {
    const risk = hardRisk(action);
    const ofAnApp = action.op === "launch" || action.op === "close";
    if (!auto && !(allowable && ofAnApp)) {
      return (
        afterWeb(risk, hardReason, ctx) ?? {
          verdict: "ask",
          hard: true,
          reason: hardReason,
          grants: false,
        }
      );
    }
    // A terminal or an IDE, `launch` included, is asked EVERY time (amend. 2,
    // rule 5b's class): no grant ever lends it, and its approval never grants
    // one — arbitrary `args` there are a command outside the shell gate.
    if (action.terminal === true) {
      const reason = firstContact("a terminal or an editor can answer tentacle's own prompts", app);
      return (
        afterWeb("terminal", reason, ctx) ?? { verdict: "ask", hard: true, reason, grants: false }
      );
    }
    // A listing only names windows, and a clipboard WRITE changes nothing the
    // person has not already approved (OD3): one one-shot, no ask — unless this
    // turn read the web (a staged paste, turn-taint D3).
    if (action.op === "list_windows" || action.op === "clipboard_write") {
      return afterWeb(risk, hardReason, ctx) ?? { verdict: "run", once: true };
    }
    // Reading the clipboard discloses what the person copied (a password): once
    // per session (amend. 2).
    if (action.op === "clipboard_read") {
      return alone || ctx.grants?.clipboardRead === true
        ? { verdict: "run", once: true }
        : {
            verdict: "ask",
            hard: true,
            reason: hardReason,
            grants: false,
            remember: "clipboard_read",
          };
    }
    // `launch` / `close`: an app's FIRST contact asks once for that app, then it
    // is lent like any other (amend. 1). After a web read, neither lends nor
    // remembers (turn-taint O2).
    const escalated = afterWeb(risk, firstContact(hardReason, app), ctx);
    if (escalated !== null) {
      return escalated;
    }
    return lent
      ? { verdict: "run", once: true }
      : {
          verdict: "ask",
          hard: true,
          reason: firstContact(hardReason, app),
          grants: false,
          ...rememberApp,
        };
  }
  // 4. A window-scoped op with no window is malformed: never guess a target
  //    (rules 2–3 took every op that is not window-scoped).
  if (window === undefined) {
    return { verdict: "refuse", reason: "the action names no window" };
  }
  // 5. LOOKING at a browser window has its own tools, with their own rules
  //    (rule 1b took every ACT). Under auto it is a first contact like any
  //    app's (amend. 2), then lent.
  if (window.browser === true && !lent) {
    return auto
      ? {
          verdict: "ask",
          hard: true,
          reason: firstContact("use the browser tools", window.app),
          grants: false,
          remember: "app",
        }
      : { verdict: "ask", hard: true, reason: "use the browser tools", grants: false };
  }
  // 5b. A terminal or an IDE can answer tentacle's own prompt, so a lease there
  //     would let the model type "y" to its own ask (D3 O6): always hard, and
  //     auto-accept never lends one (amend. 2).
  if (window.terminal === true) {
    const reason = "a terminal or an editor can answer tentacle's own prompts";
    return (
      afterWeb("terminal", reason, ctx) ?? { verdict: "ask", hard: true, reason, grants: false }
    );
  }
  // 6. Typing into a password field is asked every time, lease or not.
  if (action.op === "type" && action.passwordField === true) {
    return { verdict: "ask", hard: true, reason: "a password field", grants: false };
  }
  // 6b. D3 O10: a chord outside the lease's allowlist acts beyond the window
  //     (paste/copy touch the clipboard, ⌥⌘W closes every window of the app), so
  //     it is asked EVERY time and its approval grants no lease. Under auto it
  //     runs on a one-shot (OD1) — but only on an app the person lent.
  if (action.hard === true) {
    if (!allowable) {
      return (
        afterWeb("chord", "that key chord", ctx) ?? {
          verdict: "ask",
          hard: true,
          reason: "that key chord",
          grants: false,
        }
      );
    }
    const escalated = afterWeb("chord", firstContact("that key chord", window.app), ctx);
    if (escalated !== null) {
      return escalated;
    }
    return lent
      ? { verdict: "run", once: true }
      : {
          verdict: "ask",
          hard: true,
          reason: firstContact("that key chord", window.app),
          grants: false,
          ...rememberApp,
        };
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
  //    Under auto a lent app replaces it with a fresh implicit lease (`moved`).
  if (status?.live === true) {
    if (lent) {
      return { verdict: "grant" };
    }
    return allowable
      ? {
          verdict: "ask",
          hard: true,
          reason: firstContact("another window", window.app),
          grants: false,
          ...rememberApp,
        }
      : { verdict: "ask", hard: true, reason: "another window", grants: false };
  }
  // 9. The ordinary ask — an approval of this one opens the lease (D3). Under
  //    auto, a lent app gets its implicit lease; an app not lent yet is the
  //    session's first contact with it, and that approval is what lends it.
  if (lent) {
    return { verdict: "grant" };
  }
  return {
    verdict: "ask",
    hard: false,
    reason: "no control lease on this window",
    grants: true,
    ...(allowable ? rememberApp : {}),
  };
}

/** Why a dialog's button is asked (`decideDialogChoice`). */
const DIALOG_REASON = "a choice in a dialog";

/**
 * The SECOND decision of an input that presses a button of a dialog
 * (fix/desktop-sheet-dialog D5). `decideDesktopAction` has already passed for it
 * (never-capture, browser, terminal, first contact), so this is a function of its
 * own: its `run` can never stand in for that first one.
 *
 * What `asksBeforePressing` names is asked every time, lease or session grant or not;
 * under auto-accept it runs by itself, in a turn that read the web too (owner, 18/12,
 * OD2 = B: this path only, `ESCALATE_AFTER_WEB` still holds for every other act).
 */
export function decideDialogChoice(
  choice: DesktopDialogChoice,
  ctx: DesktopContext,
): { readonly verdict: "run" } | DesktopAsk {
  if (!asksBeforePressing(choice)) {
    return { verdict: "run" };
  }
  if (ctx.auto === true) {
    return { verdict: "run" };
  }
  return (
    afterWeb("delete", DIALOG_REASON, ctx) ?? {
      verdict: "ask",
      hard: true,
      reason: DIALOG_REASON,
      grants: false,
    }
  );
}

/** At most this many buttons are named in an ask; the ones that need the ask come first. */
const CHOICE_NAMES_MAX = 4;

/** «“Delete”», «“Delete”, “Cancel” or “Save”»: the buttons, app-written, bounded. */
export function dialogButtons(choice: DesktopDialogChoice): string {
  const { presses } = choice;
  const ordered =
    presses.length > CHOICE_NAMES_MAX
      ? [
          ...presses.filter((b) => buttonAsks(b, choice)),
          ...presses.filter((b) => !buttonAsks(b, choice)),
        ]
      : presses;
  const names = ordered
    .slice(0, CHOICE_NAMES_MAX)
    .map(({ label }) =>
      label.trim() === "" ? "an unreadable button" : `“${displayName(label, DETAIL_TITLE_MAX)}”`,
    );
  const more = presses.length - names.length;
  if (more > 0) {
    names.push(`${more} more`);
  }
  const last = names.pop();
  if (last === undefined) {
    return "an unreadable button";
  }
  return names.length === 0 ? last : `${names.join(", ")} or ${last}`;
}

/** The turn-taint class of a rule-3 op (`undefined`: never escalated). */
function hardRisk(action: DesktopAction): RiskClass | undefined {
  switch (action.op) {
    case "launch":
      return action.terminal === true ? "terminal" : "launch";
    case "clipboard_write":
      return "clipboard_write";
    case "close":
      return "close";
    default:
      return undefined;
  }
}

/**
 * The full confirm a risky class gets in a turn that read web content
 * (turn-taint D3): hard, no lease, NO `remember` (an approval inside a tainted
 * turn never lends for the session, O2), the reason naming the source.
 * `null`: a clean turn, or a class not in `ESCALATE_AFTER_WEB` — today's rule.
 */
function afterWeb(
  risk: RiskClass | undefined,
  reason: string,
  ctx: DesktopContext,
): DesktopAsk | null {
  if (risk === undefined || ctx.taint === undefined || !escalatesAfterWeb(risk, ctx.taint)) {
    return null;
  }
  return {
    verdict: "ask",
    hard: true,
    reason: `${reason} — ${taintNote(ctx.taint)}`,
    grants: false,
  };
}

/**
 * Is this app one the person already allowed for this session? An app with a key
 * only by that key, never by its name too: a grant is the same program under the
 * same name, or it is not a grant. Without one, by name, case-insensitive.
 */
function isGrantedApp(
  app: string,
  grantKey: string | undefined,
  grants: DesktopGrants | undefined,
): boolean {
  if (grantKey !== undefined) {
    return (grants?.appKeys ?? []).includes(grantKey);
  }
  const key = appKey(app);
  if (key === "") {
    return false;
  }
  return (grants?.apps ?? []).some((entry) => appKey(entry) === key);
}

/**
 * Does this action touch an ORDINARY app: one the whole-PC consent covers
 * (feat/desktop-whole-pc D3), that `desktop.autoAllowApps` lets through, and that may be
 * allowed for the session with auto-accept off (P4)? Never a browser (it has its own tools) and never a terminal or an IDE (it can answer
 * tentacle's own prompts). Never-captured windows were refused before (rule 1);
 * opening such an app is not covered either.
 * It only ever feeds `lent`, so every later rule treats it as a granted app — and
 * the ask OFFERS the consent only on an action the consent would cover.
 */
function ordinaryApp(action: DesktopAction): boolean {
  const window = action.window;
  return (
    appKey(window?.app ?? action.app ?? "") !== "" &&
    window?.browser !== true &&
    window?.terminal !== true &&
    window?.site !== true &&
    action.browserApp !== true &&
    action.siteApp !== true &&
    action.neverCaptureApp !== true &&
    action.terminal !== true
  );
}

/** The key a per-session app grant is stored under (the helper's own spelling, folded). */
export function appKey(app: string): string {
  return app.trim().toLowerCase();
}

/** An auto-accept ask on an app not lent yet: WHY, and that one OK lends it. */
function firstContact(reason: string, app: string): string {
  const name = app.trim();
  return name === "" ? reason : `${reason} (${name})`;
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
  return parseFieldValue(LEASE_MINUTES_FIELD, text);
}

/** The lease an `ask`-approved or `grant`ed decision opens — D3/D1 call it after the fact. */
export function grantLease(
  decision: DesktopDecision,
  action: DesktopAction,
  ctx: DesktopContext,
  minutes?: number,
): DesktopLease | null {
  const implicit = decision.verdict === "grant";
  const granted = decision.verdict === "ask" && decision.grants;
  if ((!implicit && !granted) || action.window === undefined) {
    return null;
  }
  return {
    sessionId: ctx.sessionId,
    turnId: ctx.turnId,
    window: action.window,
    grantedAt: ctx.now,
    expiresAt: ctx.now + leaseDurationMs(minutes),
    extensions: [],
    ...(implicit ? { implicit: true as const } : {}),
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
 * What an ask's reason says beyond naming the op again: "" when it only
 * restates the op's own constant (bare or in its `firstContact` form), the
 * rest after ` — ` (the web source), else the whole reason.
 */
function reasonAdds(op: DesktopOp, reason: string, app: string): string {
  const own = op === "display_capture" ? "the whole screen" : HARD_REASONS[op];
  if (own === undefined) {
    return reason;
  }
  for (const form of [firstContact(own, app), own]) {
    if (reason === form) {
      return "";
    }
    if (reason.startsWith(`${form} — `)) {
      return reason.slice(form.length + 3);
    }
  }
  return reason;
}

/**
 * A name tentacle did not write (the model's app name, a window's title), for
 * display: one line, at most `max` characters.
 */
function displayName(name: string, max = 80): string {
  const line = name.replace(/[\p{Cc}\s]+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * A window title inside the detail: short, because the lock screen shows only
 * the detail, cut at 160 characters, and what follows the title must be seen.
 */
const DETAIL_TITLE_MAX = 40;

/**
 * The ask D3 raises on the one broker: `desktop_action` (once-only, owner-only),
 * naming the op and the window, and which wider answer it offers: the lease
 * (`desktopLease`) or the session grant (`desktopSession`), never both. A hard
 * ask says it is asked every time, so nobody thinks one approval covered the
 * rest of the turn. `payload` is WHAT will be sent for an input op (the text,
 * capped and redacted by the caller, or the chords): a person approving "type
 * into Notes" must see the text (O6).
 *
 * No title promises a scope (ten minutes, the session): an approval has two
 * forms, so the promise belongs to the answer the surface offers, not to the
 * question (docs/feat/desktop-control-d4b.md, docs/fix/desktop-ask-buttons.md).
 */
export function desktopAskRequest(
  decision: DesktopAsk,
  action: DesktopAction,
  payload?: string,
  offerWholePc?: boolean,
): PermissionRequest {
  if (action.choice !== undefined && action.window !== undefined) {
    return dialogAskRequest(decision, action, action.window, action.choice);
  }
  const named = displayName(action.app ?? "");
  const base =
    action.window !== undefined
      ? `${OP_LABEL[action.op]} “${action.window.title}”`
      : action.op === "launch" && named !== ""
        ? `Launch “${named}”`
        : OP_LABEL[action.op];
  // Under auto-accept an ask is either an APP's first contact («let tentacle
  // control <App>?», amend. 1) or a disclosure the person may allow for the
  // session (amend. 2) — never "asked every time".
  const appName = action.window !== undefined ? appLabel(action.window) : named;
  const added = reasonAdds(action.op, decision.reason, action.window?.app ?? action.app ?? "");
  const title =
    decision.remember === "app" && appName !== ""
      ? `Let tentacle control “${appName}”?`
      : decision.remember !== undefined || decision.grants
        ? base
        : `${base} · asked every time${added === "" ? "" : `: ${added}`}`;
  const detail = [
    // «Allow once» approves ONE action: an app's first contact names it.
    decision.remember === "app" && action.window !== undefined
      ? `${OP_LABEL[action.op]} “${displayName(action.window.title, DETAIL_TITLE_MAX)}”`
      : "",
    action.window !== undefined ? `${appLabel(action.window)} · ${action.window.id}` : "",
    payload?.trim() ?? "",
  ].filter((part) => part !== "");
  const lease = decision.grants && (decision.remember === undefined || decision.autoOff === true);
  const firstApp = decision.remember === "app" && decision.autoOff !== true && ordinaryApp(action);
  return {
    kind: "desktop_action",
    tool: DESKTOP_ACTION_TOOL,
    level: "ask",
    title,
    // Only a grant ask may open the lease; a surface shows the second approval
    // (and the daemon offers its option) exactly when this is set.
    ...(lease ? { desktopLease: true as const } : {}),
    // An ask whose decision REMEMBERS offers the session as its own lasting
    // option (docs/fix/desktop-ask-buttons.md D1).
    ...(decision.remember !== undefined ? { desktopSession: true as const } : {}),
    // Auto-accept's one question per ordinary app: the session is preselected (P4 a).
    ...(firstApp ? { desktopSessionFirst: true as const } : {}),
    // Only the first contact with an app the consent would COVER may widen to the
    // whole PC (never a browser or a terminal: D3), and only when the caller saw
    // the person at this computer (feat/desktop-whole-pc D6).
    ...(offerWholePc === true && firstApp ? { desktopWholePc: true as const } : {}),
    detail: detail.length > 0 ? detail.join(" · ") : undefined,
    input: action,
  };
}

/** The dialog's words in the detail: enough to recognise it on the lock screen. */
const DIALOG_TEXT_MAX = 120;

/**
 * The ask about a dialog's button (fix/desktop-sheet-dialog D7): the button, the
 * app, and the dialog's own words. Never a lease, never the session.
 */
function dialogAskRequest(
  decision: DesktopAsk,
  action: DesktopAction,
  window: DesktopWindow,
  choice: DesktopDialogChoice,
): PermissionRequest {
  const source = decision.reason.startsWith(`${DIALOG_REASON} — `)
    ? `: ${decision.reason.slice(DIALOG_REASON.length + 3)}`
    : "";
  return {
    kind: "desktop_action",
    tool: DESKTOP_ACTION_TOOL,
    level: "ask",
    title: `Choose ${dialogButtons(choice)} in “${displayName(appLabel(window))}” · asked every time${source}`,
    detail: [
      displayName(choice.text, DIALOG_TEXT_MAX),
      `${displayName(appLabel(window))} · ${window.id}`,
    ]
      .filter((part) => part !== "")
      .join(" · "),
    input: action,
  };
}

/** A panel shows BOTH names: whose it is, and the process that draws it. */
function appLabel(window: DesktopWindow): string {
  return window.host !== undefined ? `${window.host} (panel: ${window.app})` : window.app;
}

/**
 * Case-insensitive, and without a trailing `.exe`: the person typed an app name (or the file as
 * Task Manager shows it), the helper reports its own spelling. The same match as the list's.
 */
function isNeverCaptured(app: string, neverCapture: readonly string[]): boolean {
  const key = (text: string): string =>
    text
      .trim()
      .toLowerCase()
      .replace(/\.exe$/, "");
  const name = key(app);
  return neverCapture.some((entry) => key(entry) === name);
}
