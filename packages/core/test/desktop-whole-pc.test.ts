/**
 * feat/desktop-whole-pc T1 (load-bearing): a whole-PC action reaches EXACTLY the
 * rules an action on a granted app reaches, and the three exclusions (a browser,
 * a terminal, a never-captured window) reach exactly the rules of an app nobody
 * granted. The table compares decisions, never a verdict typed by hand.
 */
import { describe, expect, test } from "bun:test";
import {
  DESKTOP_WHOLE_PC_OPTION,
  askOptions,
  validateAskChoices,
  wireOption,
} from "../src/ask-choices.ts";
import {
  type DesktopAction,
  type DesktopContext,
  type DesktopLease,
  type DesktopOp,
  type DesktopWindow,
  decideDesktopAction,
  decideDialogChoice,
  desktopAskRequest,
  grantLease,
} from "../src/desktop-lease.ts";

const PLAIN: DesktopWindow = { app: "Notes", id: "7", title: "List" };
const EXCLUDED: Readonly<Record<string, DesktopWindow>> = {
  browser: { app: "Google Chrome", id: "8", title: "Page", browser: true },
  terminal: { app: "Terminal", id: "9", title: "zsh", terminal: true },
  neverCapture: { app: "1Password", id: "10", title: "Vault" },
};
const WINDOW_OPS: readonly DesktopOp[] = ["observe", "type", "keys", "mouse", "focus", "close"];
const SCREEN_OPS: readonly DesktopOp[] = [
  "list_windows",
  "clipboard_read",
  "clipboard_write",
  "display_capture",
];

const base: DesktopContext = {
  sessionId: "s",
  turnId: "t",
  now: 1_000,
  neverCapture: ["1password"],
  auto: true,
  grants: {},
};
const whole: DesktopContext = { ...base, wholePc: true };
const granted = (app: string): DesktopContext => ({ ...base, grants: { apps: [app] } });

/** No lease, a live one on the same window, a live one on another window. */
function leases(window: DesktopWindow): readonly (DesktopLease | null)[] {
  const open = (target: DesktopWindow) =>
    grantLease({ verdict: "grant" }, { op: "observe", window: target }, base);
  return [null, open(window), open({ app: "Mail", id: "99", title: "Inbox" })];
}

/** Every shape of a window action: as it is, a password field, a hard chord. */
function actions(op: DesktopOp, window: DesktopWindow): readonly DesktopAction[] {
  return [
    { op, window },
    { op, window, passwordField: true },
    { op, window, hard: true },
  ];
}

/** The same decision in both contexts, for every lease and every action shape. */
function sameDecisions(
  op: DesktopOp,
  window: DesktopWindow,
  a: DesktopContext,
  b: DesktopContext,
): void {
  for (const lease of leases(window)) {
    for (const action of actions(op, window)) {
      expect(decideDesktopAction(lease, action, a)).toEqual(decideDesktopAction(lease, action, b));
    }
  }
}

describe("whole-PC is «every app granted», minus the exclusions (T1)", () => {
  for (const op of WINDOW_OPS) {
    test(`${op}: a plain window decides as on a granted app`, () => {
      sameDecisions(op, PLAIN, whole, granted("Notes"));
    });
    for (const [kind, window] of Object.entries(EXCLUDED)) {
      test(`${op}: a ${kind} window decides as if nothing was granted`, () => {
        sameDecisions(op, window, whole, base);
      });
    }
  }

  test("launch: a plain app as granted; a browser, a terminal or a password manager not", () => {
    const plain: DesktopAction = { op: "launch", app: "Notes" };
    expect(decideDesktopAction(null, plain, whole)).toEqual(
      decideDesktopAction(null, plain, granted("Notes")),
    );
    const excluded: readonly DesktopAction[] = [
      { op: "launch", app: "Google Chrome", browserApp: true },
      { op: "launch", app: "Terminal", terminal: true },
      { op: "launch", app: "1Password", neverCaptureApp: true },
    ];
    for (const action of excluded) {
      const decision = decideDesktopAction(null, action, whole);
      expect(decision).toEqual(decideDesktopAction(null, action, base));
      expect(decision.verdict).toBe("ask");
    }
  });

  test("an action that names no app is never covered", () => {
    expect(decideDesktopAction(null, { op: "launch" }, whole)).toEqual(
      decideDesktopAction(null, { op: "launch" }, base),
    );
  });

  test("the screen-wide disclosures keep their own once-per-session asks (D3)", () => {
    for (const op of SCREEN_OPS) {
      expect(decideDesktopAction(null, { op }, whole)).toEqual(
        decideDesktopAction(null, { op }, base),
      );
    }
    expect(decideDesktopAction(null, { op: "display_capture" }, whole).verdict).toBe("ask");
    expect(decideDesktopAction(null, { op: "clipboard_read" }, whole).verdict).toBe("ask");
  });

  // turn-taint (D2, re-derived after the merge): the escalation is applied AFTER
  // `lent`, so a tainted turn escalates a whole-PC action as a granted app's.
  // Mutation: `afterWeb` skipped when `ctx.wholePc` → red.
  test("after a web read: the same decisions as on a granted app, risky ones asked", () => {
    const taint = { sources: ["evil.example"] };
    for (const op of WINDOW_OPS) {
      sameDecisions(op, PLAIN, { ...whole, taint }, { ...granted("Notes"), taint });
      for (const window of Object.values(EXCLUDED)) {
        sameDecisions(op, window, { ...whole, taint }, { ...base, taint });
      }
    }
    const risky: readonly DesktopAction[] = [
      { op: "launch", app: "Notes" },
      { op: "launch", app: "Terminal", terminal: true },
      { op: "keys", window: PLAIN, hard: true },
      { op: "type", window: EXCLUDED.terminal },
      { op: "clipboard_write" },
    ];
    for (const action of risky) {
      const decision = decideDesktopAction(null, action, { ...whole, taint });
      expect(decision).toMatchObject({ verdict: "ask", hard: true, grants: false });
      expect(decision.verdict === "ask" && decision.reason).toContain("after reading evil.example");
      expect(decision).not.toHaveProperty("remember");
    }
  });

  // fix/desktop-browser-routing (owner Q1): rule 1b comes before `lent`.
  test("an act on a page is the browser tools' work, consent or not", () => {
    const action: DesktopAction = { op: "type", window: EXCLUDED.browser, browserTools: true };
    expect(decideDesktopAction(null, action, whole).verdict).toBe("refuse");
  });

  test("without auto-accept the consent lends nothing (D1)", () => {
    const { auto: _auto, ...off } = base;
    for (const op of WINDOW_OPS) {
      sameDecisions(op, PLAIN, { ...off, wholePc: true }, off);
    }
  });
});

// fix/desktop-sheet-dialog: its rule reads auto-accept only, never the consent.
test("a dialog's button: auto-accept off asks, consent or not; on goes ahead", () => {
  const press = { label: "削除", id: "", default: false, cancel: false };
  const choice = { dialog: "", buttons: 2, presses: [press], text: "" };
  const { auto: _auto, ...off } = base;
  for (const taint of [undefined, { sources: ["evil.example"] }]) {
    const read = taint === undefined ? {} : { taint };
    const asked = decideDialogChoice(choice, { ...off, ...read, wholePc: true });
    expect(asked).toMatchObject({ verdict: "ask", hard: true, grants: false });
    expect(asked).not.toHaveProperty("remember");
    expect(decideDialogChoice(choice, { ...whole, ...read })).toEqual({ verdict: "run" });
  }
});

describe("the ask offers the consent only where it would cover the action (T5)", () => {
  const firstContact = (action: DesktopAction) => {
    const decision = decideDesktopAction(null, action, base);
    if (decision.verdict !== "ask") throw new Error("expected an ask");
    return decision;
  };

  test("a plain app's first contact offers it; without presence it does not", () => {
    const action: DesktopAction = { op: "observe", window: PLAIN };
    const offered = desktopAskRequest(firstContact(action), action, undefined, true);
    expect(offered.desktopWholePc).toBe(true);
    expect(desktopAskRequest(firstContact(action), action).desktopWholePc).toBeUndefined();
  });

  // The mockup author's flag (2026-12-18): an app's first contact is a SESSION ask,
  // so an option declared only in the lease set would never be offered. Mutation:
  // move it back to the lease set (where the merge first put it) → red.
  test("the ask a first contact raises really carries the option, after the session's", () => {
    const action: DesktopAction = { op: "observe", window: PLAIN };
    const raised = desktopAskRequest(firstContact(action), action, undefined, true);
    expect(raised.desktopSession).toBe(true);
    const options = askOptions(raised);
    expect(validateAskChoices(options)).toBeNull();
    expect(options.map((o) => o.id).slice(0, 4)).toEqual([
      "allow_once",
      "desktop_session",
      DESKTOP_WHOLE_PC_OPTION,
      "reject_once",
    ]);
    const wire = options.map(wireOption).find((o) => o.optionId === DESKTOP_WHOLE_PC_OPTION);
    // A client that cannot pick must not draw it: «Allow 30 min» hides the scope.
    expect(wire).toEqual({
      optionId: DESKTOP_WHOLE_PC_OPTION,
      name: "Whole computer",
      role: "allow",
      lasting: true,
      field: {
        kind: "minutes",
        min: 15,
        max: 120,
        default: 30,
        unit: "min",
        choices: [15, 30, 60, 120],
      },
      requires: ["field-choices"],
    });
    const without = desktopAskRequest(firstContact(action), action);
    expect(askOptions(without).map((o) => o.id)).not.toContain(DESKTOP_WHOLE_PC_OPTION);
  });

  // Review round 1 finding 2. Mutation: drop `wholePcCovers(action)` from
  // `desktopAskRequest` → Chrome's first contact offers the whole computer → red.
  test("a browser window or a browser launch never offers it", () => {
    const browser = EXCLUDED.browser;
    const cases: readonly DesktopAction[] = [
      ...(browser === undefined ? [] : [{ op: "observe" as const, window: browser }]),
      { op: "launch", app: "Google Chrome", browserApp: true },
    ];
    expect(cases.length).toBe(2);
    for (const action of cases) {
      const decision = firstContact(action);
      expect(decision.remember).toBe("app");
      expect(desktopAskRequest(decision, action, undefined, true).desktopWholePc).toBeUndefined();
    }
  });
});
