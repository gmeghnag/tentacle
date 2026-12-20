import { describe, expect, test } from "bun:test";
import {
  DESKTOP_ACTION_TOOL,
  PermissionBroker,
  type PermissionRequest,
  askOptions,
  wireOption,
} from "@tentacle/core";
import { render } from "ink-testing-library";
import { createElement } from "react";
import { askMenu, askSourceOf } from "../src/ask-menu.ts";
import { PermissionPrompt, permissionPromptRows } from "../src/components/PermissionPrompt.tsx";
import {
  type DialogContext,
  type ReplyMode,
  isTyping,
  pickedOf,
  replyView,
  stepPermissionKey,
} from "../src/permission-reply.ts";
import {
  type PermissionController,
  permissionCaption,
  permissionView,
  usePermissionBroker,
} from "../src/permission-ui.ts";
import { NO_KEY } from "./key-snapshot.ts";
import { choicesFor, menuFor } from "./support-ask-menu.ts";

/** The asks the router's view would mark `fieldEditable` (this laptop's own daemon). */
const EDITABLE = new WeakSet<PermissionRequest>();
const menuOfAsk = (req: PermissionRequest, minutes = "") =>
  menuFor(req, minutes, false, EDITABLE.has(req));
const buildPermissionChoices = (req: PermissionRequest, minutes = "") =>
  choicesFor(req, minutes, false, EDITABLE.has(req));
const captionOf = (req: PermissionRequest, minutes = "") =>
  permissionCaption(req, menuOfAsk(req, minutes), minutes);

// docs/feat/desktop-control.md, slice D0: the daemon offers a desktop action
// allow-once / deny only, so an "always" choice here would be refused as
// "option not offered".
// docs/feat/desktop-control-d4b.md D3/D4: a GRANT ask offers the 10-minute
// lease as a second row (only when the daemon says it can open one), and one
// dim caption row says what it lends. A hard ask keeps two buttons.

const COLUMNS = 60;

/** Poll `condition`; THROWS on a timeout, so a wait can never pass vacuously (AGENTS §9). */
async function until(condition: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) {
      throw new Error(`until: timed out waiting for ${String(condition)}`);
    }
    await new Promise((r) => setTimeout(r, 1));
  }
}

/**
 * The ask's answer: a grant ask (`desktopLease`) or a hard one; `field` is the
 * view's `fieldEditable` (docs/feat/desktop-control-d4c.md D7) — unset for a
 * pod-forwarded ask, which is what the fixed label pins.
 */
const desktopAsk = (lease: boolean, reply = false, field = false): PermissionRequest => {
  const req: PermissionRequest = {
    kind: "desktop_action",
    tool: DESKTOP_ACTION_TOOL,
    level: "ask",
    title: lease
      ? "Type into “Notes — scratch”"
      : "Type into “Notes — scratch” — asked every time: password",
    detail: "Type into “Notes — scratch”",
    input: {},
    ...(lease ? { desktopLease: true as const } : {}),
    ...(reply ? { reply: { maxChars: 2000 } } : {}),
  };
  if (field) {
    EDITABLE.add(req);
  }
  return req;
};

const ctx = (req: PermissionRequest, selected = 0, minutes = ""): DialogContext => ({
  menu: menuOfAsk(req, minutes),
  now: 0,
  selected,
  maxChars: 2000,
  armed: true,
  platform: "darwin",
});

const MENU_MODE: ReplyMode = { mode: "menu" };

const frameOf = (
  req: PermissionRequest,
  selected = 0,
  reply?: ReplyMode,
  minutes = "",
): string[] => {
  const detailRows = permissionView(req, null, COLUMNS).detailRows.length;
  const replyShown =
    reply === undefined ? undefined : replyView(reply, COLUMNS, req.reply?.maxChars ?? 0);
  const { lastFrame, unmount } = render(
    createElement(PermissionPrompt, {
      req,
      menu: menuOfAsk(req, minutes),
      selected,
      cwd: "/w",
      columns: COLUMNS,
      leaseMinutes: minutes,
      ...(replyShown === undefined ? {} : { reply: replyShown }),
    }),
  );
  const lines = (lastFrame() ?? "").split("\n");
  unmount();
  expect(detailRows).toBeGreaterThan(0);
  return lines;
};

describe("buildPermissionChoices for desktop_action", () => {
  test("a grant ask: Allow once · Allow 10 min · Deny, the narrow one first", () => {
    // Order is the decision (D3): row 0 is what Enter answers. Mutation: put the
    // lease first → the reflex key lends the window for 10 minutes.
    const choices = buildPermissionChoices(desktopAsk(true));
    expect(choices.map((c) => c.label)).toEqual(["Allow once", "Allow 10 min", "Deny"]);
    expect(choices[0]?.response).toEqual({ allowed: true, scope: "once" });
    expect(choices[1]?.response).toEqual({ allowed: true, scope: "once", choice: "lease" });
    expect(choices[2]?.response).toEqual({ allowed: false });
    // No lasting rule either way: the lease is turn-bound, never a session rule.
    expect(choices.some((c) => c.response.scope === "session")).toBe(false);
  });

  test("a hard ask keeps two buttons and offers no lease", () => {
    // Mutation: offer the lease whenever the kind is `desktop_action` → red here
    // (and the daemon would refuse the option as "option not offered").
    const choices = buildPermissionChoices(desktopAsk(false));
    expect(choices.map((c) => c.label)).toEqual(["Allow once", "Deny"]);
    expect(choices.map((c) => c.response.allowed)).toEqual([true, false]);
    expect(choices.some((c) => c.response.choice !== undefined)).toBe(false);
  });

  // fix/desktop-ask-buttons: a remembering ask has three rows; `y` is the one
  // action, `a` the session grant.
  test("a remembering ask: three rows, y = once, a = for this session", () => {
    const req = { ...desktopAsk(false), desktopSession: true as const };
    expect(buildPermissionChoices(req).map((c) => c.label)).toEqual([
      "Allow once",
      "Allow for this session",
      "Deny",
    ]);
    const press = (key: string) => stepPermissionKey(MENU_MODE, key, NO_KEY, ctx(req)).action;
    expect(press("y")).toEqual({
      kind: "answer",
      response: { allowed: true, scope: "once", optionId: "allow_once" },
    });
    expect(press("a")).toEqual({
      kind: "answer",
      response: { allowed: true, scope: "session", optionId: "desktop_session" },
    });
  });

  // feat/desktop-whole-pc D6 (review finding 5): the widest answer is its own
  // row, never row 0 (Enter), and no key picks it — `a` stays the session's.
  // Mutation: put it before the session option → `a` widens to the PC → red.
  test("a whole-PC offer adds its row after the session, and no key picks it", () => {
    const remembering = { ...desktopAsk(false), desktopSession: true as const };
    const req = { ...remembering, desktopWholePc: true as const };
    EDITABLE.add(req);
    const choices = buildPermissionChoices(req);
    expect(choices.map((c) => c.label)).toEqual([
      "Allow once",
      "Allow for this session",
      "▣ Whole computer for ‹ 30 › min",
      "Deny",
    ]);
    expect(choices[2]?.response).toEqual({
      allowed: true,
      scope: "once",
      choice: "whole_pc",
      value: 30,
    });
    const menu = menuOfAsk(req);
    expect([menu.preselect, menu.keys.y, menu.keys.a]).toEqual([0, 0, 1]);
    expect(buildPermissionChoices(remembering).some((c) => c.response.choice === "whole_pc")).toBe(
      false,
    );
  });

  // D9, the owner's TUI variant A: ONE row, ←→ changes its minutes. Mutations:
  // the step answers; it wraps; Enter sends the rendered value; digits type → red.
  test("←→ steps the minutes inside the row, stops at the ends, and Enter sends them", () => {
    const req = {
      ...desktopAsk(false),
      desktopSession: true as const,
      desktopWholePc: true as const,
    };
    EDITABLE.add(req);
    const ROW = 2;
    const left = { ...NO_KEY, leftArrow: true };
    const right = { ...NO_KEY, rightArrow: true };
    // The menu of the FIRST frame throughout: keys typed faster than a render.
    const press = (state: ReplyMode, key: typeof NO_KEY, row = ROW, char = "") =>
      stepPermissionKey(state, char, key, ctx(req, row));
    let state: ReplyMode = MENU_MODE;
    const values: (number | undefined)[] = [];
    for (const key of [left, left, right, right, right, right, right]) {
      const step = press(state, key);
      expect(step.action).toEqual({ kind: "none" });
      state = step.state;
      values.push(pickedOf(state));
    }
    expect(values).toEqual([15, 15, 30, 60, 120, 120, 120]);
    expect(press(state, { ...NO_KEY, return: true }).action).toMatchObject({
      kind: "answer",
      response: { allowed: true, choice: "whole_pc", value: 120 },
    });
    const source = { ...askSourceOf(req), fieldEditable: true as const };
    expect(askMenu(source, { req, picked: 120 }).choices[ROW]?.label).toBe(
      "▣ Whole computer for ‹ 120 › min",
    );
    // On any other row the arrows do nothing, and no digit opens a typed field.
    expect(press(MENU_MODE, right, 0).state).toEqual(MENU_MODE);
    expect(press(MENU_MODE, NO_KEY, ROW, "9").state).toEqual(MENU_MODE);
    // Moving off the row and back keeps what was picked.
    expect(press(state, { ...NO_KEY, upArrow: true }).state).toEqual(state);
  });

  test("the frame: the row, its line of limits, and the height the layout counted", () => {
    const req = {
      ...desktopAsk(false),
      desktopSession: true as const,
      desktopWholePc: true as const,
    };
    EDITABLE.add(req);
    const detailRows = permissionView(req, null, 78).detailRows.length;
    const menu = menuOfAsk(req);
    const frameAt = (selected: number) => {
      const { lastFrame, unmount } = render(
        createElement(PermissionPrompt, { req, menu, selected, cwd: "/w", columns: 78 }),
      );
      const lines = (lastFrame() ?? "").split("\n");
      unmount();
      return lines;
    };
    const lines = frameAt(2);
    const row = lines.findIndex((l) => l.includes("❯ ▣ Whole computer for ‹ 30 › min"));
    expect(row).toBeGreaterThan(0);
    expect(lines[row + 1]).toContain(
      "←→ change: 15 · 30 · 60 · 120 — browsers and terminals always ask",
    );
    expect(lines[row + 2]).toContain("Deny");
    expect(lines.length).toBe(permissionPromptRows(menu.rows.length, detailRows));
    expect(frameAt(0).length).toBe(lines.length);
    expect(permissionCaption(req, menu)).toBeNull();
  });

  test("where the number may not be changed it is a plain row that names it", () => {
    const req = {
      ...desktopAsk(false),
      desktopSession: true as const,
      desktopWholePc: true as const,
    };
    const menu = menuOfAsk(req);
    expect(menu.choices[2]?.label).toBe("▣ Whole computer for 30 min");
    expect(menu.choices[2]?.response.value).toBeUndefined();
    expect(menu.rows.some((r) => r.kind === "note")).toBe(false);
    expect(menu.keys.a).toBe(1);
  });

  test("the reply row comes last, after Deny", () => {
    const choices = buildPermissionChoices(desktopAsk(true, true));
    expect(choices.map((c) => c.label)).toEqual([
      "Allow once",
      "Allow 10 min",
      "Deny",
      "No, let's talk about it",
    ]);
    expect(choices[3]?.reply).toBe(true);
  });
});

describe("the quick keys on a lease ask", () => {
  test("`y` answers Allow once — without a choice, so no lease", () => {
    // Mutation: `y` answers `choices[1]` (the lease) → red.
    const step = stepPermissionKey(MENU_MODE, "y", NO_KEY, ctx(desktopAsk(true)));
    expect(step.action).toEqual({
      kind: "answer",
      response: { allowed: true, scope: "once", optionId: "allow_once" },
    });
  });

  test("`a` answers NOTHING: the lease has no quick key", () => {
    // `permission-reply.ts:171-176`: `a` means "don't ask again", and a row that
    // carries a `choice` is never picked by a quick key. Mutation: drop that
    // guard → `a` lends the window for 10 minutes.
    const step = stepPermissionKey(MENU_MODE, "a", NO_KEY, ctx(desktopAsk(true)));
    expect(step.action).toEqual({ kind: "none" });
  });

  test("arrow + Enter is the only way to the lease", () => {
    const step = stepPermissionKey(
      MENU_MODE,
      "",
      { ...NO_KEY, return: true },
      ctx(desktopAsk(true), 1),
    );
    expect(step.action).toEqual({
      kind: "answer",
      response: { allowed: true, scope: "once", choice: "lease", optionId: "desktop_lease" },
    });
  });
});

describe("permissionCaption", () => {
  test("a grant ask carries D4's sentence about the lease", () => {
    expect(captionOf(desktopAsk(true))).toBe(
      "10 min = only this window, only this turn. Stop it from the PC.",
    );
  });

  test("a hard ask carries none (its title already says «asked every time»)", () => {
    // D5. Mutation: return the caption for every desktop ask → a button that is
    // not drawn is explained.
    expect(captionOf(desktopAsk(false))).toBeNull();
  });

  test("no other ask carries one", () => {
    expect(
      captionOf({
        tool: "shell",
        level: "ask",
        title: "Run a shell command",
        input: {},
      }),
    ).toBeNull();
  });
});

describe("the dialog's height matches the layout's count", () => {
  test("the caption IS a row: the frame is exactly one the layout budgeted", () => {
    const req = desktopAsk(true);
    const detailRows = permissionView(req, null, COLUMNS).detailRows.length;
    const lines = frameOf(req);
    // Mutation: forget `captionRow` in `app-layout.ts` → the dialog is one row
    // taller than `activeRows` says and the transcript viewport drifts.
    expect(permissionPromptRows(3, detailRows, true, undefined, false, true)).toBe(
      permissionPromptRows(3, detailRows, true) + 1,
    );
    expect(lines.length).toBe(permissionPromptRows(3, detailRows, true, undefined, false, true));
    expect(lines.join("\n")).toContain("10 min = only this window, only this turn.");
  });

  test("a hard ask draws no caption row", () => {
    const req = desktopAsk(false);
    const detailRows = permissionView(req, null, COLUMNS).detailRows.length;
    const lines = frameOf(req);
    expect(lines.length).toBe(permissionPromptRows(2, detailRows, true));
    expect(lines.join("\n")).not.toContain("10 min =");
  });

  test("the caption is not drawn in reply mode, and costs no row there", () => {
    // Mutation: draw it in both branches → the field's block is one row taller
    // than `replyRows` says, and the field scrolls off the dialog.
    const req = desktopAsk(true, true);
    const reply: ReplyMode = { mode: "reply", editor: { value: "", cursor: 0, anchor: null } };
    const detailRows = permissionView(req, null, COLUMNS).detailRows.length;
    const rows = replyView(reply, COLUMNS, 2000).rows.length;
    expect(permissionPromptRows(4, detailRows, true, rows, false, true)).toBe(
      permissionPromptRows(4, detailRows, true, rows),
    );
    const lines = frameOf(req, 0, reply);
    expect(lines.join("\n")).not.toContain("10 min =");
    expect(lines.length).toBe(permissionPromptRows(4, detailRows, true, rows));
  });
});

// docs/feat/desktop-control-d4c.md D7: the person granting control picks the
// lease's DURATION. The field is the selected lease row itself, so the answer
// menu never grows a row; `desktopLeaseMinutes` is the laptop-only bit that
// says a field may be offered at all (a pod-forwarded ask never carries it).
const LEASE_ROW = 1;

describe("the minutes field on the lease row", () => {
  test("with the bit, the row and its response carry the typed minutes", () => {
    const req = desktopAsk(true, false, true);
    const choices = buildPermissionChoices(req, "45");
    expect(choices.map((c) => c.label)).toEqual(["Allow once", "Allow 45 min", "Deny"]);
    expect(choices[LEASE_ROW]?.response).toEqual({
      allowed: true,
      scope: "once",
      choice: "lease",
      value: 45,
    });
    // Nothing typed: the default, and NO `value` — the daemon's own
    // default is that same 10 minutes, so the absent field says exactly it.
    const empty = buildPermissionChoices(req, "");
    expect(empty[LEASE_ROW]?.label).toBe("Allow 10 min");
    expect(empty[LEASE_ROW]?.response).toEqual({
      allowed: true,
      scope: "once",
      choice: "lease",
    });
  });

  test("an invalid field value never reaches a response", () => {
    // Defence in depth: `parseLeaseMinutes` is the one gate (AGENTS §7 — the
    // daemon re-checks the number itself). Mutation: `Number(text)` unguarded →
    // red here (`0` min would be sent and the daemon would refuse the answer).
    for (const text of ["0", "241", "1.5", "abc"]) {
      const choices = buildPermissionChoices(desktopAsk(true, false, true), text);
      // Spelled as typed — never relabelled as the default it would not send.
      expect(choices[LEASE_ROW]?.label).toBe(`Allow ${text} min`);
      expect(choices[LEASE_ROW]?.response.value).toBeUndefined();
    }
  });

  test("without `fieldEditable` the row is the fixed «Allow 10 min»", () => {
    // The pod rule at the TUI's own layer: a request the pod forwarded never
    // offers a field, so no text can ever reach the wire. Mutation: label from
    // the text alone → red.
    const choices = buildPermissionChoices(desktopAsk(true), "45");
    expect(choices.map((c) => c.label)).toEqual(["Allow once", "Allow 10 min", "Deny"]);
    expect(choices[LEASE_ROW]?.response).toEqual({
      allowed: true,
      scope: "once",
      choice: "lease",
    });
  });

  test("the caption says the chosen minutes, and what to type when invalid", () => {
    const req = desktopAsk(true, false, true);
    const sentence = (n: number) =>
      `${n} min = only this window, only this turn. Stop it from the PC.`;
    expect(captionOf(req, "45")).toBe(sentence(45));
    expect(captionOf(req, "")).toBe(sentence(10));
    expect(captionOf(req, "0")).toBe("Type 1–240 min.");
    expect(captionOf(req, "241")).toBe("Type 1–240 min.");
    // No bit: the D4b sentence, whatever a stale field would say.
    expect(captionOf(desktopAsk(true), "0")).toBe(sentence(10));
  });
});

// Review of feat/desktop-whole-pc: which keys start the question's 500 ms again.
describe("typing a message over the question, and answering it", () => {
  const MINUTES: ReplyMode = { mode: "minutes", text: "12" };
  const typing = (
    char: string,
    key: Partial<typeof NO_KEY> = {},
    mode: ReplyMode = MENU_MODE,
    armed = true,
  ) => {
    const pressed = { ...NO_KEY, ...key };
    const c = { ...ctx(desktopAsk(true, true, true), LEASE_ROW, "12"), armed };
    return isTyping(mode, stepPermissionKey(mode, char, pressed, c), char, pressed);
  };

  // Mutation: only letters count, or only the menu does → red.
  test("typed for something else: the wait starts again", () => {
    for (const char of ["h", "é", " ", ".", "hello", "Y"]) expect(typing(char)).toBe(true);
    expect(typing("", { backspace: true })).toBe(true);
    // An approving letter the wait swallowed was part of the message.
    expect(typing("y", {}, MENU_MODE, false)).toBe(true);
    expect(typing("a", {}, MENU_MODE, false)).toBe(true);
    // «wait 5 more»: the digit opened the minutes, what follows is still a message.
    for (const char of [" ", "m"]) expect(typing(char, {}, MINUTES)).toBe(true);
  });

  // Mutation: `isMousePrefix(rest)` dropped → a report cut short by the read
  // restarts the wait → red.
  test("a mouse report, whole or cut short, is not typing", () => {
    expect(typing("\u001b[<64;10;5M")).toBe(false);
    expect(typing("\u001b[<64;10;5M\u001b[<65;16;")).toBe(false);
  });

  // Mutation: `reports.length > 0` alone → the letter is swallowed as mouse
  // text and does not restart the wait → red.
  test("a letter next to a mouse report is typing", () => {
    expect(typing("\u001b[<64;10;5Ma")).toBe(true);
  });

  // Mutation: every key restarts it → an arrow and a quick Enter do nothing → red.
  test("the keys of the answer itself never do", () => {
    for (const key of ["upArrow", "downArrow", "leftArrow", "rightArrow", "pageDown"] as const) {
      expect(typing("", { [key]: true })).toBe(false);
    }
    for (const armed of [true, false]) {
      expect(typing("", { return: true }, MENU_MODE, armed)).toBe(false);
      expect(typing("", { escape: true }, MENU_MODE, armed)).toBe(false);
    }
    // A digit that opens the minutes of its row, the next ones, and their Backspace.
    expect(typing("3")).toBe(false);
    expect(typing("0", {}, MINUTES)).toBe(false);
    expect(typing("", { backspace: true }, MINUTES)).toBe(false);
    expect(typing("y")).toBe(false);
    expect(typing("t")).toBe(false);
  });
});

describe("the minutes field's keys", () => {
  const field = (text: string): ReplyMode => ({ mode: "minutes", text });
  const RETURN = { ...NO_KEY, return: true };
  const BACKSPACE = { ...NO_KEY, backspace: true };

  test("a digit on the lease row opens the field", () => {
    // Mutation: open it on any row → a digit typed for the main input would be
    // swallowed by the prompt.
    const step = stepPermissionKey(
      MENU_MODE,
      "4",
      NO_KEY,
      ctx(desktopAsk(true, false, true), LEASE_ROW),
    );
    expect(step.state).toEqual({ mode: "minutes", text: "4" });
    expect(step.action).toEqual({ kind: "none" });
  });

  test("no bit, no field: the same digit on the same row does nothing", () => {
    // The pod rule once more: `Allow 10 min` is not editable.
    const step = stepPermissionKey(MENU_MODE, "4", NO_KEY, ctx(desktopAsk(true), LEASE_ROW));
    expect(step.state).toEqual(MENU_MODE);
    expect(step.action).toEqual({ kind: "none" });
  });

  test("digits append up to three, Backspace deletes", () => {
    const c = ctx(desktopAsk(true, false, true), LEASE_ROW, "12");
    expect(stepPermissionKey(field("12"), "0", NO_KEY, c).state).toEqual({
      mode: "minutes",
      text: "120",
    });
    // A fourth digit is refused: no lease is longer than 240 minutes, so a
    // four-digit value could never be valid (`parseLeaseMinutes`).
    expect(stepPermissionKey(field("120"), "5", NO_KEY, c).state).toEqual({
      mode: "minutes",
      text: "120",
    });
    expect(stepPermissionKey(field("12"), "", BACKSPACE, c).state).toEqual({
      mode: "minutes",
      text: "1",
    });
    // The last digit deleted closes the field: the row is back on its default
    // 10, so the label never names a number Enter would not send.
    expect(stepPermissionKey(field("1"), "", BACKSPACE, c).state).toEqual({ mode: "menu" });
  });

  test("Enter answers the lease with the typed minutes", () => {
    const step = stepPermissionKey(
      field("45"),
      "",
      RETURN,
      ctx(desktopAsk(true, false, true), LEASE_ROW, "45"),
    );
    expect(step.action).toEqual({
      kind: "answer",
      response: {
        allowed: true,
        scope: "once",
        choice: "lease",
        value: 45,
        optionId: "desktop_lease",
      },
    });
  });

  test("Enter answers nothing on empty or invalid text", () => {
    // Mutation: answer with `Number(text) || default` → `0`/`241` would lend a
    // window the daemon then refuses, and the ask would stay pending.
    for (const text of ["", "0", "241", "000"]) {
      const step = stepPermissionKey(
        field(text),
        "",
        RETURN,
        ctx(desktopAsk(true, false, true), LEASE_ROW, text),
      );
      expect(step.action).toEqual({ kind: "none" });
    }
  });

  test("the arming window still gates the lease answer", () => {
    // A lease is an APPROVAL (docs/fix/quit-enter-ask.md): a key typed for the
    // input underneath must not lend the window.
    const c = { ...ctx(desktopAsk(true, false, true), LEASE_ROW, "45"), armed: false };
    expect(stepPermissionKey(field("45"), "", RETURN, c).action).toEqual({ kind: "none" });
  });

  test("Escape leaves the field without answering", () => {
    const step = stepPermissionKey(
      field("45"),
      "",
      { ...NO_KEY, escape: true },
      ctx(desktopAsk(true, false, true), LEASE_ROW, "45"),
    );
    expect(step.state).toEqual(MENU_MODE);
    expect(step.action).toEqual({ kind: "none" });
  });

  test("the menu's own keys still answer the other rows", () => {
    // `y` never lands on the lease: it is Allow once, field or no field.
    const step = stepPermissionKey(
      MENU_MODE,
      "y",
      NO_KEY,
      ctx(desktopAsk(true, false, true), LEASE_ROW),
    );
    expect(step.action).toEqual({
      kind: "answer",
      response: { allowed: true, scope: "once", optionId: "allow_once" },
    });
  });
});

describe("the field's frame", () => {
  test("the typed minutes show in the row and the caption; no row is added", () => {
    const req = desktopAsk(true, false, true);
    const detailRows = permissionView(req, null, COLUMNS).detailRows.length;
    const lines = frameOf(req, LEASE_ROW, undefined, "45");
    // Mutation: give the field its own row → the dialog is one row taller than
    // `permissionPromptRows` says and the transcript viewport drifts.
    expect(lines.length).toBe(permissionPromptRows(3, detailRows, true, undefined, false, true));
    const text = lines.join("\n");
    expect(text).toContain("Allow 45 min");
    expect(text).toContain("45 min = only this window, only this turn.");
  });

  test("invalid text: the row spells it as typed, the caption says what to type", () => {
    const req = desktopAsk(true, false, true);
    const text = frameOf(req, LEASE_ROW, undefined, "241").join("\n");
    expect(text).toContain("Allow 241 min");
    expect(text).toContain("Type 1–240 min.");
  });
});

describe("the controller hands the field to the dialog", () => {
  test("the typed minutes reach the row's label and its answer", async () => {
    // The wiring itself (AppView's `leaseMinutes`, `app-layout`'s caption row,
    // `permission-ui.ts`'s `leaseMinutesOf(mode)`), through the REAL controller:
    // because `stepMinutes` answers from the field's text, a controller that
    // dropped the text would lend 45 min while the row promised 10.
    // Held until the hook installs its requester: the default broker would
    // `allowAll` the ask before the dialog ever shows.
    const permissions = new PermissionBroker(undefined, { holdUntilSet: true });
    const seen: { current: PermissionController | null } = { current: null };
    const Host = (): null => {
      seen.current = usePermissionBroker(permissions);
      return null;
    };
    const { unmount } = render(createElement(Host));
    try {
      // As over RPC: the router's view says the number is editable.
      const req = desktopAsk(true);
      const options = askOptions(req).map(wireOption);
      void permissions.request(req, { ask: { options, undrawn: 0, fieldEditable: true } });
      await until(() => seen.current?.pending !== null && seen.current?.pending !== undefined);
      expect(seen.current?.choices[LEASE_ROW]?.label).toBe("Allow 10 min");
      seen.current?.setMode({ mode: "minutes", text: "45" });
      await until(() => seen.current?.leaseMinutes === "45");
      expect(seen.current?.leaseMinutes).toBe("45");
      expect(seen.current?.choices[LEASE_ROW]?.label).toBe("Allow 45 min");
      expect(seen.current?.choices[LEASE_ROW]?.response.value).toBe(45);
    } finally {
      unmount();
    }
  });

  // Mutation: the controller stops passing `picked` → the row stays on 30 → red.
  test("the picked minutes reach the whole-PC row; a new ask starts from 30", async () => {
    const permissions = new PermissionBroker(undefined, { holdUntilSet: true });
    const seen: { current: PermissionController | null } = { current: null };
    const Host = (): null => {
      seen.current = usePermissionBroker(permissions);
      return null;
    };
    const { unmount } = render(createElement(Host));
    const label = () => seen.current?.choices[2]?.label;
    try {
      const req = {
        ...desktopAsk(false),
        desktopSession: true as const,
        desktopWholePc: true as const,
      };
      const ask = {
        options: askOptions(req).map(wireOption),
        undrawn: 0,
        fieldEditable: true as const,
      };
      void permissions.request(req, { ask });
      await until(() => label() === "▣ Whole computer for ‹ 30 › min");
      seen.current?.setMode({ mode: "menu", picked: 60 });
      await until(() => label() === "▣ Whole computer for ‹ 60 › min");
      expect(seen.current?.choices[2]?.response.value).toBe(60);
      seen.current?.answer({ allowed: false });
      await until(() => seen.current?.pending === null);
      void permissions.request({ ...req }, { ask });
      await until(() => seen.current?.pending !== null);
      expect(label()).toBe("▣ Whole computer for ‹ 30 › min");
    } finally {
      unmount();
    }
  });
});
