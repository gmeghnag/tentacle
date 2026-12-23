/**
 * feat/desktop-whole-pc P4 (the owner, 2026-12-19): how many questions, and which
 * answers they offer. The whole table: auto mode × `desktop.autoAllowApps` × the kind
 * of target × whose turn it is, down to the options a surface draws.
 */
import { describe, expect, test } from "bun:test";
import { askOptions, validateAskChoices } from "../src/ask-choices.ts";
import {
  type DesktopAction,
  type DesktopContext,
  type DesktopWindow,
  decideDesktopAction,
  desktopAskRequest,
  grantLease,
} from "../src/desktop-lease.ts";
import type { TurnTaint } from "../src/turn-taint.ts";

const NOTES: DesktopWindow = { app: "Notes", id: "7", title: "List" };
const win = (over: Partial<DesktopWindow>): DesktopWindow => ({ ...NOTES, ...over });
const TAINT: TurnTaint = { sources: ["evil.example"] };

const base: DesktopContext = {
  sessionId: "s",
  turnId: "t",
  now: 1_000,
  neverCapture: ["1password"],
};

/** A turn as the tools describe it: only a person's own turn carries any mark. */
const turns = {
  "auto, option": { ...base, own: true, auto: true, allApps: true, grants: {} },
  auto: { ...base, own: true, auto: true, grants: {} },
  off: { ...base, own: true, grants: {} },
  "not the person's": base,
} as const satisfies Record<string, DesktopContext>;
type Turn = keyof typeof turns;

/** `run` · `lend` · `refuse` · the options offered, the preselected one starred. */
function outcome(action: DesktopAction, ctx: DesktopContext): string {
  const decision = decideDesktopAction(null, action, ctx);
  if (decision.verdict === "grant") return "lend";
  if (decision.verdict !== "ask") return decision.verdict;
  const options = askOptions(desktopAskRequest(decision, action));
  expect(validateAskChoices(options)).toBeNull();
  // Whatever is offered or preselected, the quick answer is «Allow once».
  expect(options.filter((o) => o.role === "allow" && o.quick).map((o) => o.id)).toEqual([
    "allow_once",
  ]);
  return options
    .filter((o) => o.role === "allow")
    .map((o) => `${SHORT[o.id] ?? o.id}${o.primary === true && o.lasting === true ? "*" : ""}`)
    .join(" ");
}
const SHORT: Readonly<Record<string, string>> = {
  allow_once: "once",
  desktop_lease: "minutes",
  desktop_session: "session",
};

type Row = readonly [string, DesktopAction, Readonly<Record<Turn, string>>];
const all = (text: string): Readonly<Record<Turn, string>> => ({
  "auto, option": text,
  auto: text,
  off: text,
  "not the person's": text,
});
const ROWS: readonly Row[] = [
  // An ordinary app: one question under auto mode, none with the option.
  ...(["observe", "type", "keys", "mouse", "focus"] as const).map(
    (op): Row => [
      `${op} in an ordinary app`,
      { op, window: NOTES },
      {
        "auto, option": "lend",
        auto: "once session*",
        off: "once minutes session",
        "not the person's": "once minutes",
      },
    ],
  ),
  ...(
    [
      ["launch an ordinary app", { op: "launch", app: "Notes" }],
      ["close its window", { op: "close", window: NOTES }],
      ["an unusual chord in it", { op: "keys", window: NOTES, hard: true }],
    ] as const
  ).map(
    ([name, action]): Row => [
      name,
      action,
      {
        "auto, option": "run",
        auto: "once session*",
        off: "once session",
        "not the person's": "once",
      },
    ],
  ),
  // What auto mode itself lets through, never an app's grant.
  ...(["display_capture", "clipboard_read"] as const).map(
    (op): Row => [
      op,
      { op },
      { "auto, option": "run", auto: "once session", off: "once", "not the person's": "once" },
    ],
  ),
  ...(["list_windows", "clipboard_write"] as const).map(
    (op): Row => [
      op,
      { op },
      { "auto, option": "run", auto: "run", off: "once", "not the person's": "once" },
    ],
  ),
  // Asked every time, whatever is switched on.
  [
    "type in a terminal",
    { op: "type", window: win({ app: "Terminal", terminal: true }) },
    all("once"),
  ],
  ["launch a terminal", { op: "launch", app: "Terminal", terminal: true }, all("once")],
  ["a password field", { op: "type", window: NOTES, passwordField: true }, all("once")],
  // browser-asks-simplify D7: a browser is an ordinary app for the desktop.
  ...(["observe", "type", "keys", "mouse", "focus"] as const).map(
    (op): Row => [
      `${op} in a browser, an ordinary app`,
      { op, window: win({ app: "Safari", browser: true }) },
      {
        "auto, option": "lend",
        auto: "once session*",
        off: "once minutes session",
        "not the person's": "once minutes",
      },
    ],
  ),
  // Not ordinary: the option does not cover them, and nothing is preselected.
  [
    "a site installed as an app",
    { op: "type", window: win({ app: "Mail Site", site: true }) },
    {
      "auto, option": "once session",
      auto: "once session",
      off: "once minutes",
      "not the person's": "once minutes",
    },
  ],
  [
    "launch a password manager",
    { op: "launch", app: "1Password", neverCaptureApp: true },
    {
      "auto, option": "once session",
      auto: "once session",
      off: "once",
      "not the person's": "once",
    },
  ],
  // Refused, whatever is switched on.
  [
    "a password manager's window",
    { op: "observe", window: win({ app: "1Password" }) },
    all("refuse"),
  ],
  [
    "a listed site",
    { op: "observe", window: win({ browser: true, neverPage: "site" }) },
    all("refuse"),
  ],
  ["an unidentified window", { op: "type", window: win({ unidentified: true }) }, all("refuse")],
  ["an unidentified launch", { op: "launch", app: "x", unidentified: true }, all("refuse")],
];

describe("the whole table of questions", () => {
  for (const [name, action, want] of ROWS) {
    for (const turn of Object.keys(turns) as Turn[]) {
      test(`${name} · ${turn}`, () => {
        expect(outcome(action, turns[turn])).toBe(want[turn]);
      });
    }
  }

  // The risky acts after a web read: asked, once only, with the option on too.
  test("after a web read the risky acts are asked, never remembered", () => {
    const risky: readonly DesktopAction[] = [
      { op: "launch", app: "Notes" },
      { op: "clipboard_write" },
      { op: "keys", window: NOTES, hard: true },
      { op: "type", window: win({ app: "Terminal", terminal: true }) },
    ];
    for (const turn of Object.values(turns)) {
      for (const action of risky) expect(outcome(action, { ...turn, taint: TAINT })).toBe("once");
    }
  });
});

// Review finding 8. Today the terminal rule decides a launch first, so this holds the rule
// that builds the question by itself. Mutation: `action.terminal` out of `ordinaryApp` → red.
test("the question about launching a terminal preselects and offers nothing wide", () => {
  const first = {
    verdict: "ask",
    hard: false,
    reason: "",
    grants: false,
    remember: "app",
  } as const;
  const asked = (over: Partial<DesktopAction>) => {
    const request = desktopAskRequest(first, { op: "launch", app: "X", ...over }, undefined, true);
    return [request.desktopSessionFirst, request.desktopWholePc];
  };
  expect(asked({})).toEqual([true, true]);
  for (const over of [{ terminal: true }, { siteApp: true }, { neverCaptureApp: true }] as const) {
    expect([over, asked(over)]).toEqual([over, [undefined, undefined]]);
  }
});

describe("«Allow for this session» with auto mode off covers what it covers with it on", () => {
  const grants = { apps: ["notes"], display: true, clipboardRead: true } as const;
  const on: DesktopContext = { ...turns.auto, grants };
  const off: DesktopContext = { ...turns.off, grants };

  test("the same acts on the app, whatever lease is held", () => {
    const open = (w: DesktopWindow) =>
      grantLease({ verdict: "grant" }, { op: "observe", window: w }, off);
    for (const lease of [null, open(NOTES), open(win({ app: "Mail", id: "9" }))]) {
      for (const op of ["observe", "type", "keys", "mouse", "focus", "close"] as const) {
        for (const over of [{}, { hard: true }, { passwordField: true }] as const) {
          const action: DesktopAction = { op, window: NOTES, ...over };
          const asked = decideDesktopAction(lease, action, off);
          expect(asked).toEqual(decideDesktopAction(lease, action, on));
        }
      }
    }
    expect(outcome({ op: "launch", app: "Notes" }, off)).toBe("run");
  });

  test("nothing wider: another app, the list, the clipboard, the screen still ask", () => {
    expect(outcome({ op: "type", window: win({ app: "Mail", id: "9" }) }, off)).toBe(
      "once minutes session",
    );
    for (const op of [
      "list_windows",
      "clipboard_read",
      "clipboard_write",
      "display_capture",
    ] as const) {
      expect(outcome({ op }, off)).toBe("once");
    }
    // browser-asks-simplify D7: a browser is lent as its app's grant says, like any app.
    const page = win({ app: "Notes", browser: true });
    expect(outcome({ op: "observe", window: page }, off)).toBe(
      outcome({ op: "observe", window: NOTES }, off),
    );
  });

  test("in a turn that is not the person's own a grant lends nothing", () => {
    expect(outcome({ op: "type", window: NOTES }, { ...base, grants })).toBe("once minutes");
  });
});

// Defence in depth: the option means nothing by itself.
test("the option without auto mode, or a consent with it off, lends nothing", () => {
  const ctx: DesktopContext = { ...turns.off, allApps: true, wholePc: true };
  expect(outcome({ op: "type", window: NOTES }, ctx)).toBe("once minutes session");
  expect(outcome({ op: "display_capture" }, ctx)).toBe("once");
});

// The whole computer is auto mode's: with it off the ask never offers it.
test("with auto mode off the ask never offers the whole computer", () => {
  const action: DesktopAction = { op: "type", window: NOTES };
  for (const [turn, want] of [
    ["auto", true],
    ["off", false],
  ] as const) {
    const decision = decideDesktopAction(null, action, turns[turn]);
    if (decision.verdict !== "ask") throw new Error("an ask");
    expect(desktopAskRequest(decision, action, undefined, true).desktopWholePc === true).toBe(want);
  }
});
