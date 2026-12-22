/**
 * docs/feat/desktop-control.md, slice D0 (`docs/feat/desktop-control-d0.md`):
 * the PURE desktop control-lease module. Every rule of `decideDesktopAction` is
 * table-tested here, because each one is a safety property: a wrong verdict
 * types into the machine the person is sitting at.
 *
 * Non-vacuity: this file cannot be red before the module exists (a missing
 * module is an import error, not a behaviour), so each rule below names the
 * mutation that makes it red (AGENTS §9); the executor ran them.
 */
import { describe, expect, test } from "bun:test";
import { DesktopLeaseExtendParamsSchema } from "@tentacle/protocol";
import { LEASE_MINUTES_FIELD } from "../src/ask-choices.ts";
import {
  type DesktopAction,
  type DesktopContext,
  type DesktopDecision,
  type DesktopLease,
  type DesktopWindow,
  LEASE_CAP_MINUTES,
  LEASE_CAP_MS,
  LEASE_DEFAULT_MS,
  type LeaseEndReason,
  decideDesktopAction,
  desktopAskRequest,
  endLease,
  extendLease,
  grantLease,
  isPersonOrigin,
  leaseDurationMs,
  leaseStatus,
  parseLeaseMinutes,
} from "../src/desktop-lease.ts";
import { INTERNAL_PAGE_MESSAGE, NEVER_WINDOW_MESSAGE } from "../src/never-capture-origins.ts";
import { DESKTOP_ACTION_TOOL } from "../src/permission.ts";
import type { TurnTaint } from "../src/turn-taint.ts";

describe("the lease's 240 is core's LEASE_CAP_MINUTES (d4c)", () => {
  // The answer's bound now rides the lease option's own `field` (the daemon
  // checks a `value` against it, generic-ask-wire); the extend method keeps its
  // own literal (protocol does not depend on core). This pins all three
  // together, so a cap moved on one side only is red here.
  test("the lease field and the extend schema stop exactly at the cap", () => {
    const extend = (minutes: number) =>
      DesktopLeaseExtendParamsSchema.safeParse({ sessionId: "s", leaseId: "l", seen: 0, minutes })
        .success;
    expect(LEASE_CAP_MINUTES).toBe(240);
    expect(LEASE_MINUTES_FIELD.max).toBe(LEASE_CAP_MINUTES);
    expect([extend(LEASE_CAP_MINUTES), extend(LEASE_CAP_MINUTES + 1)]).toEqual([true, false]);
  });
});

const T0 = 1_000_000;
const notes: DesktopWindow = { app: "Notes", id: "w-notes", title: "Notes — scratch" };
const other: DesktopWindow = { app: "Finder", id: "w-finder", title: "Finder" };
const chrome: DesktopWindow = {
  app: "Chrome",
  id: "w-chrome",
  title: "example.com",
  browser: true,
};
const budget: DesktopWindow = { app: "Numbers", id: "w-budget", title: "Budget" };

const ctx = (over: Partial<DesktopContext> = {}): DesktopContext => ({
  sessionId: "s1",
  turnId: "t1",
  now: T0,
  neverCapture: [],
  ...over,
});

const leaseOn = (window: DesktopWindow, over: Partial<DesktopLease> = {}): DesktopLease => ({
  sessionId: "s1",
  turnId: "t1",
  window,
  grantedAt: T0,
  expiresAt: T0 + LEASE_DEFAULT_MS,
  extensions: [],
  ...over,
});

const action = (
  op: DesktopAction["op"],
  over: Omit<Partial<DesktopAction>, "op"> = {},
): DesktopAction => ({ op, ...over });

describe("leaseStatus", () => {
  // Mutation: `>` for `>=` → red at the boundary.
  test("live up to, not at, expiresAt", () => {
    const lease = leaseOn(notes);
    expect(leaseStatus(lease, ctx({ now: T0 + 1 }))).toEqual({
      live: true,
      remainingMs: LEASE_DEFAULT_MS - 1,
    });
    expect(leaseStatus(lease, ctx({ now: lease.expiresAt - 1 }))).toEqual({
      live: true,
      remainingMs: 1,
    });
    expect(leaseStatus(lease, ctx({ now: lease.expiresAt }))).toEqual({
      live: false,
      reason: "expiry",
    });
  });

  // Mutation: drop the `now < grantedAt` test → a clock going back lengthens a lease → red.
  test("a clock that goes backwards never lengthens it", () => {
    expect(leaseStatus(leaseOn(notes), ctx({ now: T0 - 1 }))).toEqual({
      live: false,
      reason: "expiry",
    });
  });

  // Mutation: drop the sessionId/turnId comparison → a missed turn-end never ends it → red.
  test("another session or turn is not live (fail-closed even if the event was missed)", () => {
    expect(leaseStatus(leaseOn(notes), ctx({ sessionId: "s2" }))).toEqual({
      live: false,
      reason: "turn-end",
    });
    expect(leaseStatus(leaseOn(notes), ctx({ turnId: "t2" }))).toEqual({
      live: false,
      reason: "turn-end",
    });
  });

  // Mutation: read `ended` last → a stop reported as "turn-end" → red.
  test("an ended lease reports its own reason, whatever the clock", () => {
    for (const reason of [
      "expiry",
      "stop",
      "user-input",
      "window-closed",
      "focus-lost",
      "turn-end",
      "detach",
    ] satisfies LeaseEndReason[]) {
      expect(leaseStatus(endLease(leaseOn(notes), reason, T0 + 5), ctx())).toEqual({
        live: false,
        reason,
      });
    }
  });
});

describe("decideDesktopAction", () => {
  // Rule 1. Mutation: drop it → a never-captured window is controlled → red.
  // Rule 1 is WINDOW-scoped: a whole-display capture names no window, so it is
  // rule 2's hard ask (what it may include is the OS helper's report, D2/D5).
  test("a neverCapture window is refused, case-insensitively, whatever the op", () => {
    const never = ctx({ neverCapture: ["Notes"] });
    for (const act of [
      action("observe", { window: notes }),
      action("type", { window: notes }),
      action("mouse", { window: notes }),
      action("type", { window: notes, passwordField: true }),
      action("close", { window: notes }),
    ]) {
      expect(decideDesktopAction(leaseOn(notes), act, never)).toEqual({
        verdict: "refuse",
        reason: "this window is never captured or controlled",
      });
    }
    expect(decideDesktopAction(null, action("observe", { window: notes }), never).verdict).toBe(
      "refuse",
    );
  });

  // Rule 1 (never-capture ORIGINS, feat/never-capture-origins T2). Mutation:
  // never consult `window.neverPage` → a vault tab is looked at → red.
  test("a neverPage window is refused, whatever the op, auto and a lent app too", () => {
    const vault: DesktopWindow = {
      ...chrome,
      title: "Vaults | Bitwarden Web vault",
      neverPage: "site",
    };
    for (const act of [
      action("observe", { window: vault }),
      action("display_capture", { window: vault }),
      action("list_windows", { window: vault }),
      action("type", { window: vault }),
      action("mouse", { window: vault }),
      action("close", { window: vault }),
    ]) {
      expect(decideDesktopAction(leaseOn(vault), act, ctx())).toEqual({
        verdict: "refuse",
        reason: NEVER_WINDOW_MESSAGE,
      });
    }
    // Auto-accept with Chrome LENT: still refused, before rule 1b's ask.
    const lent = ctx({ auto: true, grants: { apps: ["Chrome"] } });
    expect(decideDesktopAction(null, action("observe", { window: vault }), lent)).toEqual({
      verdict: "refuse",
      reason: NEVER_WINDOW_MESSAGE,
    });
    expect(decideDesktopAction(null, action("type", { window: vault }), lent)).toEqual({
      verdict: "refuse",
      reason: NEVER_WINDOW_MESSAGE,
    });
  });

  // fix/never-list-refusal-message: the 2026-12-22 live session — Safari
  // reopened on a vault, and the model told the person Safari itself was
  // blocked and could be taken off the list. The refusal must say it is the
  // WINDOW's current page, that the app is not blocked, that the person is to
  // change page, and offer no way around it; it never names the site.
  test("a neverPage window's refusal names the window's page, not the app, and no way around", () => {
    const vault: DesktopWindow = {
      ...chrome,
      title: "Vaults | Bitwarden Web vault",
      neverPage: "site",
    };
    const decision = decideDesktopAction(null, action("type", { window: vault }), ctx());
    expect(decision.verdict).toBe("refuse");
    const reason = decision.verdict === "refuse" ? decision.reason : "";
    expect(reason).toMatch(/this window (currently )?shows a protected site/i);
    expect(reason).toMatch(/the app itself is not blocked/i);
    expect(reason).toMatch(/ask the person to (switch|change)/i);
    expect(reason).toMatch(/do not open another window or tab/i);
    // Nothing that reads as "edit your config" or names the site.
    expect(reason).not.toMatch(/neverCaptureOrigins|config|bitwarden|vault/i);
  });

  // Review round 5, finding 7. Mutation: one reason for both → the browser's
  // settings are called a password manager → red.
  test("a browser's own page is refused with its own reason", () => {
    const settings: DesktopWindow = { ...chrome, neverPage: "browser-page" };
    expect(decideDesktopAction(null, action("observe", { window: settings }), ctx())).toEqual({
      verdict: "refuse",
      reason: INTERNAL_PAGE_MESSAGE,
    });
  });

  // Rule order: rule 1 beats the browser and password rules. Mutation: reorder → red.
  test("neverCapture beats browser / password field", () => {
    const never = ctx({ neverCapture: ["chrome", "numbers"] });
    expect(decideDesktopAction(null, action("type", { window: chrome }), never)).toEqual({
      verdict: "refuse",
      reason: "this window is never captured or controlled",
    });
    expect(
      decideDesktopAction(
        leaseOn(budget),
        action("type", { window: budget, passwordField: true }),
        ctx({ neverCapture: ["NUMBERS"] }),
      ).verdict,
    ).toBe("refuse");
  });

  // Rule 2/3. Mutation: make any of them `run`-able by a lease → red.
  test("hard ops always ask, even inside a live lease on that very window", () => {
    const lease = leaseOn(notes);
    for (const op of ["launch", "close", "clipboard_read", "clipboard_write"] as const) {
      const decision = decideDesktopAction(lease, action(op, { window: notes }), ctx());
      expect(decision.verdict).toBe("ask");
      if (decision.verdict === "ask") {
        expect(decision.hard).toBe(true);
        expect(decision.grants).toBe(false);
      }
    }
    const capture = decideDesktopAction(lease, action("display_capture"), ctx());
    expect(capture.verdict === "ask" && capture.hard).toBe(true);
    expect(capture.verdict === "ask" && capture.grants).toBe(false);
    expect(capture.verdict === "ask" && capture.reason).toBe("the whole screen");
  });

  // Rule 6b (O10). Mutation: let a live lease run a `hard` action → ⌘V reads the
  // clipboard and ⌥⌘W closes every window of the app, unasked → red.
  test("a chord outside the lease's allowlist asks even inside a live lease, and grants nothing", () => {
    const decision = decideDesktopAction(
      leaseOn(notes),
      action("keys", { window: notes, hard: true }),
      ctx(),
    );
    expect(decision.verdict).toBe("ask");
    expect(decision.verdict === "ask" && decision.hard).toBe(true);
    expect(decision.verdict === "ask" && decision.grants).toBe(false);
    // The same op WITHOUT the flag is what a lease covers.
    expect(decideDesktopAction(leaseOn(notes), action("keys", { window: notes }), ctx())).toEqual({
      verdict: "run",
    });
  });

  // Rule 4. Mutation: guess a target → an action runs on an unnamed window → red.
  test("a window-scoped op with no window is refused, never guessed", () => {
    for (const op of ["observe", "type", "keys", "mouse", "focus"] as const) {
      expect(decideDesktopAction(leaseOn(notes), action(op), ctx())).toEqual({
        verdict: "refuse",
        reason: "the action names no window",
      });
    }
  });

  // Rule 5. Mutation: let the lease cover a browser window → red.
  test("observing a browser window is always asked, and points at the browser tools", () => {
    const decision = decideDesktopAction(
      leaseOn(chrome),
      action("observe", { window: chrome }),
      ctx(),
    );
    expect(decision).toEqual({
      verdict: "ask",
      hard: true,
      reason: "use the browser tools",
      grants: false,
    });
  });

  // Rule 6. Mutation: drop it → a lease types into a password field unasked → red.
  test("typing into a password field is always asked", () => {
    expect(
      decideDesktopAction(
        leaseOn(budget),
        action("type", { window: budget, passwordField: true }),
        ctx(),
      ),
    ).toEqual({ verdict: "ask", hard: true, reason: "a password field", grants: false });
    // The same window without the field is lease-covered (rule 7).
    expect(decideDesktopAction(leaseOn(budget), action("type", { window: budget }), ctx())).toEqual(
      { verdict: "run" },
    );
  });

  // Rule 7. Mutation: compare ids only (or apps only) → another window's action runs → red.
  test("a live lease runs the ops it covers on its own window", () => {
    for (const op of ["observe", "type", "keys", "mouse", "focus"] as const) {
      expect(decideDesktopAction(leaseOn(notes), action(op, { window: notes }), ctx())).toEqual({
        verdict: "run",
      });
    }
    expect(
      decideDesktopAction(
        leaseOn(notes),
        action("observe", { window: { ...notes, id: "w-notes-2" } }),
        ctx(),
      ).verdict,
    ).toBe("ask");
  });

  // Rule 8. Mutation: run it, or move the lease → red.
  test("another window inside a live lease always asks, and grants nothing", () => {
    expect(decideDesktopAction(leaseOn(notes), action("type", { window: other }), ctx())).toEqual({
      verdict: "ask",
      hard: true,
      reason: "another window",
      grants: false,
    });
  });

  // Rules 7/8 with a dead lease: back to rule 9. Mutation: ignore leaseStatus → red.
  test("an expired lease decides nothing: the plain ask, which may grant", () => {
    const spent = leaseOn(notes, { expiresAt: T0 });
    expect(decideDesktopAction(spent, action("type", { window: notes }), ctx())).toEqual({
      verdict: "ask",
      hard: false,
      reason: "no control lease on this window",
      grants: true,
    });
  });

  // Rule 9. Mutation: `grants: false` → D3 can never open a lease → red.
  test("with no lease at all the first ask is the one that may grant", () => {
    expect(decideDesktopAction(null, action("observe", { window: notes }), ctx())).toEqual({
      verdict: "ask",
      hard: false,
      reason: "no control lease on this window",
      grants: true,
    });
  });
});

describe("grantLease", () => {
  // Mutation: grant off a hard ask → approving a launch hands over the launched window → red.
  test("only a grants:true decision creates one, on the action's window, for 10 minutes", () => {
    const act = action("type", { window: notes });
    const decision = decideDesktopAction(null, act, ctx());
    const lease = grantLease(decision, act, ctx());
    expect(lease).toEqual({
      sessionId: "s1",
      turnId: "t1",
      window: notes,
      grantedAt: T0,
      expiresAt: T0 + LEASE_DEFAULT_MS,
      extensions: [],
    });
    expect(
      grantLease(decideDesktopAction(null, action("launch"), ctx()), action("launch"), ctx()),
    ).toBeNull();
    expect(
      grantLease(
        decideDesktopAction(leaseOn(notes), action("close", { window: notes }), ctx()),
        action("close", { window: notes }),
        ctx(),
      ),
    ).toBeNull();
  });

  // Mutation: drop the run/refuse check → a refusal yields a lease → red.
  test("never off a run or a refusal", () => {
    const act = action("observe", { window: notes });
    expect(grantLease({ verdict: "run" }, act, ctx())).toBeNull();
    expect(grantLease({ verdict: "refuse", reason: "no" }, act, ctx())).toBeNull();
  });
});

describe("endLease", () => {
  // Mutation: overwrite `ended` → a stop then a window-close reports the wrong reason → red.
  test("the first reason wins, idempotently", () => {
    const stopped = endLease(leaseOn(notes), "stop", T0 + 10);
    expect(stopped.ended).toEqual({ reason: "stop", at: T0 + 10 });
    const again = endLease(stopped, "window-closed", T0 + 20);
    expect(again).toEqual(stopped);
    expect(endLease(again, "stop", T0 + 30)).toEqual(stopped);
  });
});

describe("extendLease", () => {
  // Mutation: `now + LEASE_DEFAULT_MS` instead of `expiresAt + …` → the label lies → red.
  test("adds exactly 10 minutes to expiresAt, records the person, keeps the window", () => {
    const lease = leaseOn(notes);
    const by = { kind: "indicator" } as const;
    const result = extendLease(lease, by, ctx({ now: T0 + 60_000 }));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.lease.expiresAt).toBe(T0 + 2 * LEASE_DEFAULT_MS);
    expect(result.lease.extensions).toEqual([{ by, at: T0 + 60_000 }]);
    expect(result.lease.window).toEqual(notes);
    expect(result.lease.sessionId).toBe("s1");
    expect(result.lease.turnId).toBe("t1");
    // A second click adds ten more, still from the current expiry.
    const twice = extendLease(result.lease, { kind: "device", deviceId: "phone-1" }, ctx());
    expect(twice.ok && twice.lease.expiresAt).toBe(T0 + 3 * LEASE_DEFAULT_MS);
    expect(twice.ok && twice.lease.extensions.length).toBe(2);
    // The input lease is untouched.
    expect(lease.expiresAt).toBe(T0 + LEASE_DEFAULT_MS);
  });

  // Mutation: accept any object → the model could extend its own lease → red.
  test("refuses a model origin, an empty device id, or a wrong shape", () => {
    const lease = leaseOn(notes);
    for (const by of [
      { kind: "model" },
      { kind: "device", deviceId: "" },
      { kind: "device" },
      {},
      { kind: "indicator", deviceId: "x" },
    ]) {
      expect(extendLease(lease, by as never, ctx())).toEqual({ ok: false, reason: "not-a-person" });
    }
    expect(isPersonOrigin({ kind: "indicator" })).toBe(true);
    expect(isPersonOrigin({ kind: "device", deviceId: "phone-1" })).toBe(true);
    expect(isPersonOrigin(null)).toBe(false);
    expect(isPersonOrigin("indicator")).toBe(false);
  });

  // Mutation: skip the liveness test → a dead lease comes back to life → red.
  test("refuses a lease that is over: ended, expired, or another turn", () => {
    expect(extendLease(endLease(leaseOn(notes), "stop", T0), { kind: "indicator" }, ctx())).toEqual(
      { ok: false, reason: "not-live" },
    );
    expect(extendLease(leaseOn(notes, { expiresAt: T0 }), { kind: "indicator" }, ctx())).toEqual({
      ok: false,
      reason: "not-live",
    });
    expect(extendLease(leaseOn(notes), { kind: "indicator" }, ctx({ turnId: "t2" }))).toEqual({
      ok: false,
      reason: "not-live",
    });
  });
});

describe("desktopAskRequest", () => {
  // docs/feat/desktop-control-d4b.md: a grant ask no longer PROMISES the lease in
  // its title — an approval has two forms now — but it still says the lease is on
  // offer (`desktopLease`), which is what a surface keys the second answer on.
  // Mutations: keep the "10 minutes" clause in the title → red; drop the flag →
  // only «Deny · Allow once» is offered for an ask that grants → red.
  test("a grant ask names the op and the window, and offers the lease", () => {
    const act = action("type", { window: notes });
    const decision = decideDesktopAction(null, act, ctx());
    if (decision.verdict !== "ask") {
      throw new Error("expected an ask");
    }
    const req = desktopAskRequest(decision, act);
    expect(req.kind).toBe("desktop_action");
    expect(req.tool).toBe(DESKTOP_ACTION_TOOL);
    expect(req.level).toBe("ask");
    expect(req.input).toEqual(act);
    expect(req.title).toContain("Type into");
    expect(req.title).toContain(notes.title);
    // The promise moved to the answer: the question says nothing about minutes.
    expect(req.title).not.toContain("10 min");
    expect(req.title).not.toContain("control this window");
    expect(req.title).not.toContain("asked every time");
    expect(req.desktopLease).toBe(true);
    // Once-only in core: the ask cannot become a lasting "always" (D0's kind).
    expect(req.suggestion).toBeUndefined();
  });

  // fix/desktop-ask-buttons: an ask whose decision remembers says so, and the
  // option set offers the session. Mutation: set it on every ask → the other
  // two rows are red.
  test("a remembering ask offers the session; hard and non-auto asks do not", () => {
    const act = action("type", { window: notes });
    const grant = decideDesktopAction(null, act, ctx({ auto: true }));
    if (grant.verdict !== "ask") {
      throw new Error("expected an ask");
    }
    expect(grant.remember).toBe("app");
    expect(desktopAskRequest(grant, act).desktopSession).toBe(true);
    // The once-per-session disclosure is a session grant too (amend. 2).
    const disclosure = decideDesktopAction(
      null,
      action("display_capture"),
      ctx({ auto: true, grants: { apps: ["notes"] } }),
    );
    if (disclosure.verdict !== "ask") {
      throw new Error("expected an ask");
    }
    expect(disclosure.remember).toBe("display");
    expect(desktopAskRequest(disclosure, action("display_capture")).desktopSession).toBe(true);
    // The same ask with auto OFF: no grant is remembered, so the approval is
    // only this action.
    const plain = decideDesktopAction(null, act, ctx());
    if (plain.verdict !== "ask") {
      throw new Error("expected an ask");
    }
    expect(plain.remember).toBeUndefined();
    expect(desktopAskRequest(plain, act).desktopSession).toBeUndefined();
    // A hard every-time ask (a password field) remembers nothing either.
    const hard = decideDesktopAction(
      null,
      action("type", { window: notes, passwordField: true }),
      ctx({ auto: true }),
    );
    if (hard.verdict !== "ask") {
      throw new Error("expected an ask");
    }
    expect(hard.remember).toBeUndefined();
    expect(
      desktopAskRequest(hard, action("type", { window: notes, passwordField: true }))
        .desktopSession,
    ).toBeUndefined();
  });

  // fix/desktop-ask-buttons D3: the titles, exactly. Mutation: return nothing
  // for every reason → the after-web page name is lost → red.
  test("every title is exact, and a reason that only restates the op is dropped", () => {
    const taint: TurnTaint = { sources: ["evil.example"] };
    const titleOf = (
      op: Parameters<typeof action>[0],
      over: Parameters<typeof action>[1],
      context: Partial<DesktopContext>,
    ) => {
      const act = action(op, over);
      const decision = decideDesktopAction(null, act, ctx(context));
      if (decision.verdict !== "ask") {
        throw new Error(`${op}: expected an ask`);
      }
      return desktopAskRequest(decision, act).title;
    };
    expect(titleOf("type", { window: notes }, { auto: true })).toBe(
      "Let tentacle control “Notes”?",
    );
    expect(titleOf("clipboard_read", {}, { auto: true })).toBe("Read the clipboard");
    expect(titleOf("display_capture", {}, { auto: true })).toBe("Capture the whole screen");
    expect(titleOf("display_capture", {}, {})).toBe("Capture the whole screen · asked every time");
    expect(titleOf("launch", { app: "TextEdit" }, {})).toBe("Launch “TextEdit” · asked every time");
    expect(titleOf("launch", { app: "  " }, {})).toBe("Launch an app · asked every time");
    expect(titleOf("launch", { app: "Terminal", terminal: true }, { auto: true })).toBe(
      "Launch “Terminal” · asked every time: a terminal or an editor can answer tentacle's own prompts (Terminal)",
    );
    expect(titleOf("launch", { app: "TextEdit" }, { auto: true, taint })).toBe(
      "Launch “TextEdit” · asked every time: after reading evil.example",
    );
    expect(titleOf("launch", { app: "TextEdit" }, { taint })).toBe(
      "Launch “TextEdit” · asked every time: after reading evil.example",
    );
  });

  test("a model-written app name is one line of at most 80 characters", () => {
    const launchTitle = (app: string, auto: boolean) => {
      const act = action("launch", { app });
      const decision = decideDesktopAction(null, act, ctx(auto ? { auto } : {}));
      if (decision.verdict !== "ask") {
        throw new Error("expected an ask");
      }
      return desktopAskRequest(decision, act).title;
    };
    expect(launchTitle("Text\nEdit\t\u0007  Pro", false)).toBe(
      "Launch “Text Edit Pro” · asked every time",
    );
    expect(launchTitle("Text\nEdit", true)).toBe("Let tentacle control “Text Edit”?");
    expect(launchTitle("a".repeat(200), false)).toBe(
      `Launch “${"a".repeat(79)}…” · asked every time`,
    );
  });

  // «Allow once» approves ONE action, so the card must say which.
  test("an app's first contact names the action; a remembering ask offers no lease", () => {
    const act = action("close", { window: notes });
    const decision = decideDesktopAction(null, act, ctx({ auto: true }));
    if (decision.verdict !== "ask") {
      throw new Error("expected an ask");
    }
    expect(desktopAskRequest(decision, act).detail).toBe(
      `Close “${notes.title}” · Notes · w-notes`,
    );
    const type = action("type", { window: notes });
    const grant = decideDesktopAction(null, type, ctx({ auto: true }));
    if (grant.verdict !== "ask") {
      throw new Error("expected an ask");
    }
    expect(grant.grants).toBe(true);
    expect(desktopAskRequest(grant, type).desktopLease).toBeUndefined();
  });

  // The lock screen shows only the detail, cut at 160 characters
  // (`ACTIVITY_PREVIEW_MAX`), and the title is the APP's (a document, a mail
  // subject). Mutation: put the uncapped title in the detail → red.
  test("a long window title never hides what will be typed", () => {
    const window = { ...notes, title: `a\n${"x".repeat(200)}` };
    const act = action("type", { window });
    const decision = decideDesktopAction(null, act, ctx({ auto: true }));
    if (decision.verdict !== "ask") {
      throw new Error("expected an ask");
    }
    const payload = 'type "rm -rf ~/work"';
    const detail = desktopAskRequest(decision, act, payload).detail ?? "";
    expect(detail.slice(0, 160)).toContain(payload);
    expect(detail).toStartWith(`Type into “a ${"x".repeat(37)}…” · `);
  });

  // Mutation: drop "asked every time" from a hard ask → the person thinks their
  // approval covered the rest of the turn → red.
  test("a hard ask says it is asked every time, and why", () => {
    const act = action("display_capture");
    const decision = decideDesktopAction(leaseOn(notes), act, ctx());
    if (decision.verdict !== "ask") {
      throw new Error("expected an ask");
    }
    const req = desktopAskRequest(decision, act);
    expect(req.kind).toBe("desktop_action");
    expect(req.title).toContain("Capture the whole screen");
    expect(req.title).toContain("asked every time");
    expect(req.title).toContain("the whole screen");
    expect(req.title).not.toContain("10 minutes");
    expect(req.desktopLease).toBeUndefined();
  });

  // The flag is the DECISION's (`grants`), never the op's: every hard rule — an
  // O10 chord, a password field, a browser window, another window inside a live
  // lease — offers no lease, so its surface shows «Deny · Allow once».
  // Mutation: return `desktopLease: true` unconditionally → red.
  test("no hard ask offers the lease", () => {
    const cases: readonly (readonly [string, DesktopLease | null, Parameters<typeof action>[1]])[] =
      [
        ["an O10 chord", null, { window: notes, hard: true }],
        ["a password field", null, { window: notes, passwordField: true }],
        ["a browser window", null, { window: chrome }],
        ["another window inside a live lease", leaseOn(notes), { window: budget }],
      ];
    for (const [name, lease, over] of cases) {
      const act = action("type", over);
      const decision = decideDesktopAction(lease, act, ctx());
      if (decision.verdict !== "ask") {
        throw new Error(`${name}: expected an ask`);
      }
      expect(decision.grants).toBe(false);
      expect(desktopAskRequest(decision, act).desktopLease).toBeUndefined();
    }
  });
});

// docs/fix/desktop-windows-usability.md: a panel is its own window (often its
// own process), carrying more than one name.
describe("panels and their names", () => {
  const document: DesktopWindow = { app: "TextEdit", id: "w-doc", title: "Untitled" };
  const panel: DesktopWindow = {
    app: "Open and Save Panel Service (TextEdit)",
    id: "w-panel",
    title: "Open",
    host: "TextEdit",
    aliases: ["TextEdit"],
  };

  // Mutation: rule 1 matches `window.app` only → a panel of a never-capture app
  // is asked, not refused → red.
  test("rule 1 refuses on an alias, case-insensitively", () => {
    const secret: DesktopWindow = {
      app: "Open and Save Panel Service (1Password)",
      id: "w-1p",
      title: "Open",
      aliases: ["1Password"],
    };
    expect(
      decideDesktopAction(
        null,
        action("observe", { window: secret }),
        ctx({ neverCapture: ["1password"] }),
      ),
    ).toEqual({ verdict: "refuse", reason: "this window is never captured or controlled" });
  });

  // OD1. Mutations: rule 7 compares the app only (the host-owned dialog), or
  // lets the lease's app cover a window it HOSTS → the panel runs unasked → red.
  test("a lease on the document does not cover its panel or its sheet", () => {
    const sheet: DesktopWindow = { app: "TextEdit", id: "w-sheet", title: "Save" };
    for (const window of [panel, sheet]) {
      expect(decideDesktopAction(leaseOn(document), action("type", { window }), ctx())).toEqual({
        verdict: "ask",
        hard: true,
        reason: "another window",
        grants: false,
      });
    }
  });

  // Mutation: keep `app · id` → the person never sees whose panel it is → red.
  test("the ask names the host and the raw process", () => {
    const act = action("focus", { window: panel });
    const decision = decideDesktopAction(null, act, ctx());
    const req = desktopAskRequest(decision as never, act);
    expect(req.detail).toBe("TextEdit (panel: Open and Save Panel Service (TextEdit)) · w-panel");
    const plain = action("focus", { window: document });
    expect(desktopAskRequest(decideDesktopAction(null, plain, ctx()) as never, plain).detail).toBe(
      "TextEdit · w-doc",
    );
  });
});

// D1 (docs/feat/desktop-control-d1.md, orchestrator decision 1): listing every
// open window discloses titles (mail subjects, document names), so it is a HARD
// ask — every time, even inside a live lease, and it never grants one.
describe("list_windows (D1)", () => {
  // Mutation: drop the `list_windows` HARD_REASONS row → rule 4 refuses it ("names
  // no window") instead of asking → red.
  test("asks hard, never grants, with no lease at all", () => {
    const act = action("list_windows");
    const decision = decideDesktopAction(null, act, ctx());
    expect(decision).toEqual({
      verdict: "ask",
      hard: true,
      reason: "listing every open window",
      grants: false,
    });
    const req = desktopAskRequest(decision as never, act);
    expect(req.title).toBe("List the open windows · asked every time");
    expect(req.title).not.toContain("10 minutes");
  });

  // Mutation: let rule 7 (the lease's own window) cover it → red: a one-window
  // lease would silently cover a whole-desktop listing.
  test("asks even inside a live lease on a window", () => {
    expect(decideDesktopAction(leaseOn(notes), action("list_windows"), ctx())).toEqual({
      verdict: "ask",
      hard: true,
      reason: "listing every open window",
      grants: false,
    });
  });

  // Mutation: drop the `neverCapture` short-circuit (or make rule 3 run first) →
  // the listing would run despite a never-capture window existing → red.
  test("a never-capture window in the person's list does not turn it into a refusal", () => {
    // The listing itself is still asked (D1 decision 3 hides such a window from
    // the RESULT, in the tool); the person's list never blocks the ask.
    const decision = decideDesktopAction(
      null,
      action("list_windows"),
      ctx({ neverCapture: ["1Password"] }),
    );
    expect(decision.verdict).toBe("ask");
  });
});

describe("rule 5b: a terminal or an IDE is never leased (D3 O6)", () => {
  const iterm: DesktopWindow = {
    app: "iTerm2",
    id: "w-term",
    title: "zsh — tentacle",
    terminal: true,
  };

  // Mutation: drop the rule (or move it after rule 7) → a lease on a terminal
  // runs unasked, so the model can type "y" to tentacle's own hard ask → red.
  test("inside a live lease on that very window, typing still asks and grants nothing", () => {
    expect(decideDesktopAction(leaseOn(iterm), action("type", { window: iterm }), ctx())).toEqual({
      verdict: "ask",
      hard: true,
      reason: "a terminal or an editor can answer tentacle's own prompts",
      grants: false,
    });
  });

  // The ask it raises never promises ten minutes — the title is what a person reads.
  test("its ask is a once-only one, and says why", () => {
    const act = action("keys", { window: iterm });
    const decision = decideDesktopAction(null, act, ctx());
    const req = desktopAskRequest(decision as never, act);
    expect(req.title).toBe(
      "Press keys in “zsh — tentacle” · asked every time: a terminal or an editor can answer tentacle's own prompts",
    );
    expect(req.title).not.toContain("10 minutes");
  });

  // Rules 1b and 5 stay first: a browser window keeps its own reasons even if
  // it were also reported as a terminal (a browser-based IDE), so the message
  // names the browser tools.
  test("a browser window keeps its own reasons", () => {
    const ide: DesktopWindow = { ...chrome, terminal: true };
    expect(decideDesktopAction(null, action("observe", { window: ide }), ctx())).toEqual({
      verdict: "ask",
      hard: true,
      reason: "use the browser tools",
      grants: false,
    });
    expect(decideDesktopAction(null, action("type", { window: ide }), ctx())).toEqual({
      verdict: "ask",
      hard: true,
      reason: "a page in Chrome — the browser tools cannot reach it",
      grants: false,
    });
  });
});

describe("leaseDurationMs: the person's minutes, clamped (d4c)", () => {
  // Mutation: `return minutes * 60_000` without the clamp → a 0- or 241-min grant → red.
  test("absent, NaN and Infinity are the default 10", () => {
    for (const minutes of [undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect([minutes, leaseDurationMs(minutes)]).toEqual([minutes, LEASE_DEFAULT_MS]);
    }
  });

  test("a whole count is itself, a fraction truncates, anything out of range clamps", () => {
    expect(leaseDurationMs(1)).toBe(60_000);
    expect(leaseDurationMs(45)).toBe(45 * 60_000);
    expect(leaseDurationMs(LEASE_CAP_MINUTES)).toBe(LEASE_CAP_MS);
    expect(leaseDurationMs(1.5)).toBe(60_000);
    expect(leaseDurationMs(0)).toBe(60_000);
    expect(leaseDurationMs(-5)).toBe(60_000);
    expect(leaseDurationMs(241)).toBe(LEASE_CAP_MS);
    expect(leaseDurationMs(99_999)).toBe(LEASE_CAP_MS);
  });
});

describe("parseLeaseMinutes: what a person may type (d4c OD5)", () => {
  // Mutation: `Number(text)` alone → "1.5" or "abc" becomes a lease length → red.
  test("digits 1..240 only, everything else null", () => {
    const cases: readonly (readonly [string, number | null])[] = [
      ["", null],
      [" ", null],
      ["0", null],
      ["1", 1],
      ["10", 10],
      ["45", 45],
      ["240", 240],
      ["241", null],
      ["007", 7],
      ["1.5", null],
      ["abc", null],
      ["-1", null],
      ["9999", null],
      ["1 0", null],
    ];
    for (const [text, expected] of cases) {
      expect([text, parseLeaseMinutes(text)]).toEqual([text, expected]);
    }
  });
});

describe("grantLease: the person's own duration (d4c)", () => {
  // Mutation: `ctx.now + LEASE_DEFAULT_MS` always → every grant is ten minutes → red.
  test("each chosen duration exactly, and the clamp on nonsense", () => {
    const act = action("type", { window: notes });
    const decision = decideDesktopAction(null, act, ctx());
    const cases: readonly (readonly [number | undefined, number])[] = [
      [undefined, LEASE_DEFAULT_MS],
      [1, 60_000],
      [10, LEASE_DEFAULT_MS],
      [45, 45 * 60_000],
      [240, LEASE_CAP_MS],
      [Number.NaN, LEASE_DEFAULT_MS],
      [0, 60_000],
      [241, LEASE_CAP_MS],
      [1.5, 60_000],
    ];
    for (const [minutes, expected] of cases) {
      const lease = grantLease(decision, act, ctx(), minutes);
      expect([minutes, lease?.expiresAt]).toEqual([minutes, T0 + expected]);
      expect(lease?.grantedAt).toBe(T0);
    }
  });

  // A duration never makes a hard ask grant one.
  test("no duration grants a lease off an ask that grants nothing", () => {
    const act = action("launch");
    expect(grantLease(decideDesktopAction(null, act, ctx()), act, ctx(), 240)).toBeNull();
  });
});

describe("extendLease: the person's minutes, capped at 4 h ahead (d4c OD3)", () => {
  // Mutation: drop the `Math.min(…, ctx.now + LEASE_CAP_MS)` → one tap reaches past 4 h → red.
  test("adds the chosen minutes to the current expiry", () => {
    const lease = leaseOn(notes);
    const at = ctx({ now: T0 + 60_000 });
    const thirty = extendLease(lease, { kind: "device", deviceId: "phone-1" }, at, 30);
    expect(thirty.ok && thirty.lease.expiresAt).toBe(T0 + LEASE_DEFAULT_MS + 30 * 60_000);
    // Absent minutes: still the default 10.
    const plain = extendLease(lease, { kind: "indicator" }, at);
    expect(plain.ok && plain.lease.expiresAt).toBe(T0 + 2 * LEASE_DEFAULT_MS);
  });

  // The cap bounds the time AHEAD, never the lease's own life: a 240-min grant
  // plus another 240 min of them at once still ends 241 min from `now`.
  test("caps the result at now + 240 min", () => {
    const big = leaseOn(notes, { expiresAt: T0 + LEASE_CAP_MS });
    const now = T0 + 60_000;
    const again = extendLease(big, { kind: "indicator" }, ctx({ now }), 240);
    expect(again.ok && again.lease.expiresAt).toBe(now + LEASE_CAP_MS);
    // Well inside the cap it adds everything the person asked for.
    const roomy = leaseOn(notes, { expiresAt: T0 + 5 * 60_000 });
    const added = extendLease(roomy, { kind: "indicator" }, ctx({ now }), 60);
    expect(added.ok && added.lease.expiresAt).toBe(T0 + 65 * 60_000);
  });

  // Extending on every minute never gets further than 4 h from the clock: an
  // hour of clicks adds nothing on top of an hour of hands.
  test("repeated extends cannot add up past now + 240 min", () => {
    let lease = leaseOn(notes, { expiresAt: T0 + LEASE_CAP_MS });
    for (let minute = 1; minute <= 3; minute += 1) {
      const now = T0 + minute * 60_000;
      const step = extendLease(lease, { kind: "indicator" }, ctx({ now }), 240);
      expect(step.ok).toBe(true);
      if (step.ok) {
        lease = step.lease;
        expect(lease.expiresAt).toBe(now + LEASE_CAP_MS);
      }
    }
  });

  // Nothing about the duration weakens the two runtime refusals.
  test("still refuses a non-person, an ended lease and another turn, with minutes", () => {
    expect(extendLease(leaseOn(notes), { kind: "model" } as never, ctx(), 30)).toEqual({
      ok: false,
      reason: "not-a-person",
    });
    expect(
      extendLease(endLease(leaseOn(notes), "stop", T0), { kind: "indicator" }, ctx(), 30),
    ).toEqual({ ok: false, reason: "not-live" });
    expect(extendLease(leaseOn(notes), { kind: "indicator" }, ctx({ turnId: "t2" }), 30)).toEqual({
      ok: false,
      reason: "not-live",
    });
  });
});

describe("a 240-minute lease ends exactly like a 10-minute one (d4c)", () => {
  // Mutation: make any end reason read the duration → a long lease outlives its turn → red.
  test("every end reason, and a turn mismatch, ends it whatever its length", () => {
    const reasons: readonly LeaseEndReason[] = [
      "expiry",
      "stop",
      "user-input",
      "window-closed",
      "focus-lost",
      "turn-end",
      "detach",
    ];
    for (const reason of reasons) {
      const lease = grantLease(
        decideDesktopAction(null, action("type", { window: notes }), ctx()),
        action("type", { window: notes }),
        ctx(),
        240,
      );
      expect(lease?.expiresAt).toBe(T0 + LEASE_CAP_MS);
      if (lease === null) {
        return;
      }
      const ended = endLease(lease, reason, T0 + 1_000);
      expect(leaseStatus(ended, ctx({ now: T0 + 1_000 }))).toEqual({ live: false, reason });
    }
    const long = leaseOn(notes, { expiresAt: T0 + LEASE_CAP_MS });
    expect(leaseStatus(long, ctx({ now: T0 + 1_000, turnId: "t2" }))).toEqual({
      live: false,
      reason: "turn-end",
    });
    // ... and it stops covering actions the moment its turn is gone.
    expect(
      decideDesktopAction(long, action("type", { window: notes }), ctx({ turnId: "t2" })),
    ).toEqual({
      verdict: "ask",
      hard: false,
      reason: "no control lease on this window",
      grants: true,
    });
  });
});

/**
 * feat/desktop-auto-accept D1 (+ the owner's amendments 1/2): with the session's
 * auto-accept on, a turn it positively owns is LENT its own desktop — one ask
 * per app per session, and these five still ask. Mutation for the whole block:
 * drop the `auto`/`grants` reads in `decideDesktopAction` → every row here is
 * back to the ask below.
 */
describe("auto-accept lends the session's own desktop (desktop-auto-accept)", () => {
  const auto = (over: Partial<DesktopContext> = {}): DesktopContext => ctx({ auto: true, ...over });
  const lent = { apps: ["notes"] } as const;

  test("an app's FIRST contact asks once, and an app already lent is granted", () => {
    expect(decideDesktopAction(null, action("type", { window: notes }), auto())).toEqual({
      verdict: "ask",
      hard: false,
      reason: "no control lease on this window",
      grants: true,
      remember: "app",
    });
    // Mutation: key the grant on the window id (or ignore `grants`) → red.
    expect(
      decideDesktopAction(null, action("type", { window: notes }), auto({ grants: lent })),
    ).toEqual({ verdict: "grant" });
    // Case/space-insensitive, like the helper's own spelling.
    expect(
      decideDesktopAction(
        null,
        action("type", { window: notes }),
        auto({ grants: { apps: [" NOTES "] } }),
      ),
    ).toEqual({ verdict: "grant" });
    // Another app, still unlent, is ITS own first contact (amend. 1).
    expect(
      decideDesktopAction(null, action("type", { window: budget }), auto({ grants: lent })),
    ).toEqual({
      verdict: "ask",
      hard: false,
      reason: "no control lease on this window",
      grants: true,
      remember: "app",
    });
  });

  test("auto OFF is exactly today's table (no `grant`, no `once`, no `remember`)", () => {
    const rows: readonly DesktopAction[] = [
      action("type", { window: notes }),
      action("keys", { window: notes, hard: true }),
      action("mouse", { window: notes }),
      action("list_windows"),
      action("launch", { app: "Notes" }),
      action("close", { window: notes }),
      action("clipboard_read"),
      action("clipboard_write"),
      action("display_capture"),
    ];
    for (const row of rows) {
      const off = decideDesktopAction(null, row, ctx());
      expect(["ask", "run"].includes(off.verdict)).toBe(true);
      if (off.verdict === "run") {
        expect(off.once).toBeUndefined();
      }
      if (off.verdict === "ask") {
        expect(off.remember).toBeUndefined();
      }
      // A grant set on the context changes NOTHING when auto is off.
      expect(decideDesktopAction(null, row, ctx({ grants: { ...lent, display: true } }))).toEqual(
        off,
      );
    }
  });

  test("the listing, the clipboard write and a launch of a lent app run on a one-shot", () => {
    for (const row of [
      action("list_windows"),
      action("clipboard_write"),
      action("launch", { app: "Notes" }),
      action("close", { window: notes }),
    ]) {
      expect(decideDesktopAction(null, row, auto({ grants: lent }))).toEqual({
        verdict: "run",
        once: true,
      });
    }
    // `launch` naming an app nobody lent is that app's first contact.
    expect(
      decideDesktopAction(null, action("launch", { app: "Finder" }), auto({ grants: lent })),
    ).toEqual({
      verdict: "ask",
      hard: true,
      reason: "launching an app (Finder)",
      grants: false,
      remember: "app",
    });
  });

  // Review round 1, finding 3: the app's grant must not lend a LAUNCH of it —
  // arbitrary argv there is a command outside tentacle's own shell gate.
  // Mutation: drop the `action.terminal` rule in rule 3 → the second launch runs
  // unasked (one ask for two launches).
  test("launching a terminal/IDE asks EVERY time, even with that app lent", () => {
    const lentTerm = auto({ grants: { apps: ["terminal", "iterm", "code"] } });
    for (const app of ["Terminal", "iTerm", "Code"]) {
      expect(
        decideDesktopAction(null, action("launch", { app, terminal: true }), lentTerm),
      ).toEqual({
        verdict: "ask",
        hard: true,
        reason: `a terminal or an editor can answer tentacle's own prompts (${app})`,
        grants: false,
      });
    }
  });

  test("what still asks under auto: terminal/IDE and a password field EVERY time", () => {
    expect(
      decideDesktopAction(
        null,
        action("type", { window: { ...notes, app: "Terminal", terminal: true } }),
        auto({ grants: { apps: ["terminal"] } }),
      ),
    ).toEqual({
      verdict: "ask",
      hard: true,
      reason: "a terminal or an editor can answer tentacle's own prompts",
      grants: false,
    });
    expect(
      decideDesktopAction(
        null,
        action("type", { window: notes, passwordField: true }),
        auto({ grants: lent }),
      ),
    ).toEqual({ verdict: "ask", hard: true, reason: "a password field", grants: false });
  });

  test("the whole screen and the clipboard are allowed ONCE per session (amend. 2)", () => {
    expect(decideDesktopAction(null, action("display_capture"), auto())).toEqual({
      verdict: "ask",
      hard: true,
      reason: "the whole screen",
      grants: false,
      remember: "display",
    });
    expect(
      decideDesktopAction(null, action("display_capture"), auto({ grants: { display: true } })),
    ).toEqual({ verdict: "run", once: true });
    expect(decideDesktopAction(null, action("clipboard_read"), auto())).toEqual({
      verdict: "ask",
      hard: true,
      reason: "reading the clipboard",
      grants: false,
      remember: "clipboard_read",
    });
    expect(
      decideDesktopAction(
        null,
        action("clipboard_read"),
        auto({ grants: { clipboardRead: true } }),
      ),
    ).toEqual({ verdict: "run", once: true });
  });

  // Q1 (fix/desktop-browser-routing): a browser window is LOOKED at, never
  // acted on — a grant, a lease or auto-accept never lends one. Mutation: let
  // the browser rule fall through to `lent`, or drop `close` from its ops → red.
  test("acting on a browser window is refused while the browser tools are linked", () => {
    for (const op of ["type", "mouse", "keys", "focus", "close"] as const) {
      expect(
        decideDesktopAction(
          null,
          action(op, { window: chrome, browserTools: true }),
          auto({ grants: { apps: ["chrome"] } }),
        ),
      ).toEqual({
        verdict: "refuse",
        reason: "use the browser tools (browser_*): the desktop may only look at a browser window",
      });
    }
    // Without auto it is the same refusal: no page of a browser is desktop work.
    expect(
      decideDesktopAction(null, action("type", { window: chrome, browserTools: true }), ctx()),
    ).toEqual({
      verdict: "refuse",
      reason: "use the browser tools (browser_*): the desktop may only look at a browser window",
    });
  });

  test("without the browser tools, acting on a browser asks EVERY time and lends nothing", () => {
    const expected = {
      verdict: "ask",
      hard: true,
      reason: "a page in Chrome — the browser tools cannot reach it",
      grants: false,
    } as const;
    const granted = auto({ grants: { apps: ["chrome"] } });
    // A grant on the app and a LIVE lease on that very window do not help.
    for (const op of ["type", "mouse", "keys", "focus", "close"] as const) {
      expect(decideDesktopAction(leaseOn(chrome), action(op, { window: chrome }), granted)).toEqual(
        expected,
      );
      expect(decideDesktopAction(null, action(op, { window: chrome }), ctx())).toEqual(expected);
    }
    // Asked again on the next call: no `remember`, so an approval grants nothing.
    expect(decideDesktopAction(null, action("type", { window: chrome }), granted)).toEqual(
      expected,
    );
  });

  test("observing a browser window is unchanged, and neverCapture still beats it", () => {
    expect(decideDesktopAction(null, action("observe", { window: chrome }), ctx())).toEqual({
      verdict: "ask",
      hard: true,
      reason: "use the browser tools",
      grants: false,
    });
    expect(decideDesktopAction(null, action("observe", { window: chrome }), auto())).toEqual({
      verdict: "ask",
      hard: true,
      reason: "use the browser tools (Chrome)",
      grants: false,
      remember: "app",
    });
    expect(
      decideDesktopAction(
        leaseOn(chrome),
        action("observe", { window: chrome }),
        auto({ grants: { apps: ["chrome"] } }),
      ),
    ).toEqual({ verdict: "run" });
    // Rule 1 first: a never-captured browser is refused whatever the flag.
    expect(
      decideDesktopAction(
        null,
        action("type", { window: chrome, browserTools: true }),
        ctx({ neverCapture: ["chrome"] }),
      ),
    ).toEqual({ verdict: "refuse", reason: "this window is never captured or controlled" });
  });

  test("a hard chord is a one-shot on a lent app and a first contact elsewhere", () => {
    expect(
      decideDesktopAction(
        null,
        action("keys", { window: notes, hard: true }),
        auto({ grants: lent }),
      ),
    ).toEqual({ verdict: "run", once: true });
    expect(
      decideDesktopAction(null, action("keys", { window: notes, hard: true }), auto()),
    ).toEqual({
      verdict: "ask",
      hard: true,
      reason: "that key chord (Notes)",
      grants: false,
      remember: "app",
    });
  });

  test("a second window of a lent app replaces the lease; its own window still runs", () => {
    const lease = leaseOn(notes);
    const other = { ...notes, id: "w-notes-2", title: "Untitled 2" };
    expect(
      decideDesktopAction(lease, action("type", { window: other }), auto({ grants: lent })),
    ).toEqual({ verdict: "grant" });
    expect(
      decideDesktopAction(lease, action("type", { window: notes }), auto({ grants: lent })),
    ).toEqual({ verdict: "run" });
    // An unlent app inside a live lease is that app's first contact, not a lease.
    expect(
      decideDesktopAction(lease, action("type", { window: budget }), auto({ grants: lent })),
    ).toEqual({
      verdict: "ask",
      hard: true,
      reason: "another window (Numbers)",
      grants: false,
      remember: "app",
    });
  });

  test("never-capture and logout-class stay refused, lent or not (P4)", () => {
    expect(
      decideDesktopAction(
        null,
        action("type", { window: notes }),
        auto({ neverCapture: ["notes"], grants: lent }),
      ),
    ).toEqual({ verdict: "refuse", reason: "this window is never captured or controlled" });
  });
});

// docs/feat/turn-taint.md D3: in a turn that has read web content, each risky
// class the session would LEND asks a person instead — hard, no lease, no
// session `remember`, the reason naming the source. A clean turn is today's
// verdict exactly (the non-regression half of each row).
describe("turn taint (feat/turn-taint D3)", () => {
  const finder: DesktopWindow = { app: "Finder", id: "w1", title: "Documents" };
  const term: DesktopWindow = { app: "Terminal", id: "w2", title: "zsh", terminal: true };
  const taint: TurnTaint = { sources: ["evil.example"] };
  const base = { sessionId: "s", turnId: "t", now: 0, neverCapture: [] as string[] };
  const autoLent = (extra: Partial<DesktopContext> = {}): DesktopContext => ({
    ...base,
    auto: true,
    grants: { apps: ["Finder"] },
    ...extra,
  });
  const hardTainted = (reason: string): DesktopDecision => ({
    verdict: "ask",
    hard: true,
    reason: `${reason} — after reading evil.example`,
    grants: false,
  });
  const chord: DesktopAction = { op: "keys", window: finder, hard: true };
  const clip: DesktopAction = { op: "clipboard_write" };
  const launch: DesktopAction = { op: "launch", app: "Finder" };

  test("clean turn: the lent chord, clipboard write and launch run (today)", () => {
    expect(decideDesktopAction(null, chord, autoLent())).toEqual({ verdict: "run", once: true });
    expect(decideDesktopAction(null, clip, autoLent())).toEqual({ verdict: "run", once: true });
    expect(decideDesktopAction(null, launch, autoLent())).toEqual({ verdict: "run", once: true });
  });

  test("tainted: the lent chord asks hard, no lease, no remember", () => {
    expect(decideDesktopAction(null, chord, autoLent({ taint }))).toEqual(
      hardTainted("that key chord (Finder)"),
    );
  });

  test("tainted: a first-contact chord asks without remembering the app", () => {
    expect(decideDesktopAction(null, chord, autoLent({ taint, grants: {} }))).toEqual(
      hardTainted("that key chord (Finder)"),
    );
  });

  test("tainted: clipboard_write asks hard", () => {
    expect(decideDesktopAction(null, clip, autoLent({ taint }))).toEqual(
      hardTainted("writing the clipboard"),
    );
  });

  test("tainted: launch of a lent app and a first contact ask hard, no remember", () => {
    expect(decideDesktopAction(null, launch, autoLent({ taint }))).toEqual(
      hardTainted("launching an app (Finder)"),
    );
    expect(decideDesktopAction(null, launch, autoLent({ taint, grants: {} }))).toEqual(
      hardTainted("launching an app (Finder)"),
    );
  });

  test("tainted: close is NOT in the list — still lent", () => {
    const close: DesktopAction = { op: "close", window: finder };
    expect(decideDesktopAction(null, close, autoLent({ taint }))).toEqual({
      verdict: "run",
      once: true,
    });
  });

  test("tainted: a terminal launch and a terminal window name the source", () => {
    const termLaunch: DesktopAction = { op: "launch", app: "Terminal", terminal: true };
    expect(decideDesktopAction(null, termLaunch, autoLent({ taint }))).toEqual(
      hardTainted("a terminal or an editor can answer tentacle's own prompts (Terminal)"),
    );
    expect(decideDesktopAction(null, { op: "type", window: term }, autoLent({ taint }))).toEqual(
      hardTainted("a terminal or an editor can answer tentacle's own prompts"),
    );
  });

  test("non-auto: the hard asks are unchanged except the reason naming the source", () => {
    const manual = { ...base, taint };
    expect(decideDesktopAction(null, chord, manual)).toEqual(hardTainted("that key chord"));
    expect(decideDesktopAction(null, clip, manual)).toEqual(hardTainted("writing the clipboard"));
    expect(decideDesktopAction(null, launch, manual)).toEqual(hardTainted("launching an app"));
    // close is not escalated: its reason stays today's.
    expect(decideDesktopAction(null, { op: "close", window: finder }, manual)).toEqual({
      verdict: "ask",
      hard: true,
      reason: "closing a window",
      grants: false,
    });
  });

  test("refuse rules still win in a tainted turn", () => {
    expect(decideDesktopAction(null, chord, autoLent({ taint, neverCapture: ["Finder"] }))).toEqual(
      { verdict: "refuse", reason: "this window is never captured or controlled" },
    );
    expect(decideDesktopAction(null, { op: "keys", hard: true }, autoLent({ taint }))).toEqual({
      verdict: "refuse",
      reason: "the action names no window",
    });
  });

  test("an empty taint is a clean turn", () => {
    expect(decideDesktopAction(null, chord, autoLent({ taint: { sources: [] } }))).toEqual({
      verdict: "run",
      once: true,
    });
  });
});
