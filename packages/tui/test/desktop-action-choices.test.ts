import { describe, expect, test } from "bun:test";
import { DESKTOP_ACTION_TOOL, type PermissionRequest } from "@tentacle/core";
import { render } from "ink-testing-library";
import { createElement } from "react";
import { PermissionPrompt, permissionPromptRows } from "../src/components/PermissionPrompt.tsx";
import {
  type DialogContext,
  type ReplyMode,
  replyView,
  stepPermissionKey,
} from "../src/permission-reply.ts";
import { buildPermissionChoices, permissionCaption, permissionView } from "../src/permission-ui.ts";
import { NO_KEY } from "./key-snapshot.ts";

// docs/feat/desktop-control.md, slice D0: the daemon offers a desktop action
// allow-once / deny only, so an "always" choice here would be refused as
// "option not offered".
// docs/feat/desktop-control-d4b.md D3/D4: a GRANT ask offers the 10-minute
// lease as a second row (only when the daemon says it can open one), and one
// dim caption row says what it lends. A hard ask keeps two buttons.

const COLUMNS = 60;

/** The ask's answer: a grant ask (`desktopLease`) or a hard one. */
const desktopAsk = (lease: boolean, reply = false): PermissionRequest => ({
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
});

const ctx = (req: PermissionRequest, selected = 0): DialogContext => ({
  choices: buildPermissionChoices(req),
  selected,
  maxChars: 2000,
  armed: true,
  platform: "darwin",
});

const MENU_MODE: ReplyMode = { mode: "menu" };

const frameOf = (req: PermissionRequest, selected = 0, reply?: ReplyMode): string[] => {
  const choices = buildPermissionChoices(req);
  const detailRows = permissionView(req, null, COLUMNS).detailRows.length;
  const replyShown =
    reply === undefined ? undefined : replyView(reply, COLUMNS, req.reply?.maxChars ?? 0);
  const { lastFrame, unmount } = render(
    createElement(PermissionPrompt, {
      req,
      options: choices.map((c) => c.label),
      selected,
      cwd: "/w",
      columns: COLUMNS,
      ...(replyShown === undefined ? {} : { reply: replyShown }),
      replyable: choices.some((c) => c.reply === true),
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
      response: { allowed: true, scope: "once" },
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
      response: { allowed: true, scope: "once", choice: "lease" },
    });
  });
});

describe("permissionCaption", () => {
  test("a grant ask carries D4's sentence about the lease", () => {
    expect(permissionCaption(desktopAsk(true))).toBe(
      "10 min = only this window, only this turn. Stop it from the PC.",
    );
  });

  test("a hard ask carries none (its title already says «asked every time»)", () => {
    // D5. Mutation: return the caption for every desktop ask → a button that is
    // not drawn is explained.
    expect(permissionCaption(desktopAsk(false))).toBeNull();
  });

  test("no other ask carries one", () => {
    expect(
      permissionCaption({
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
