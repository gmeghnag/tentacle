import { describe, expect, test } from "bun:test";
import type { DesktopDialogButton, DesktopDialogChoice } from "../src/desktop-dialog.ts";
import {
  type DesktopContext,
  type DesktopWindow,
  decideDialogChoice,
  desktopAskRequest,
  dialogButtons,
} from "../src/desktop-lease.ts";
import type { TurnTaint } from "../src/turn-taint.ts";

// docs/fix/desktop-sheet-dialog.md D5 and D7 (T5): when a dialog's button is
// asked, and what the person reads.

const ctx = (over: Partial<DesktopContext> = {}): DesktopContext => ({
  sessionId: "s1",
  turnId: "t1",
  now: 1_000,
  neverCapture: [],
  ...over,
});
const web: TurnTaint = { sources: ["example.com"] };

/** An alert of three buttons of which an input would press these. */
const alert = (
  labels: readonly string[],
  text = "",
  over: Partial<DesktopDialogButton> = {},
): DesktopDialogChoice => ({
  dialog: "",
  buttons: 3,
  presses: labels.map((label) => ({ label, id: "", default: false, cancel: false, ...over })),
  text,
});

describe("decideDialogChoice", () => {
  const del = alert(["削除"], "この書類を削除しますか?");
  const save = alert(["キャンセル"], del.text, { cancel: true });
  const dontSave = {
    ...alert(["削除"], del.text, { id: "DontSaveButton" }),
    dialog: "save-panel",
  };

  test("Cancel runs, whatever the context", () => {
    expect(decideDialogChoice(save, ctx())).toEqual({ verdict: "run" });
    expect(decideDialogChoice(save, ctx({ taint: web }))).toEqual({ verdict: "run" });
  });

  test("any other button asks, opens no lease and remembers nothing", () => {
    expect(decideDialogChoice(del, ctx())).toEqual({
      verdict: "ask",
      hard: true,
      reason: "a choice in a dialog",
      grants: false,
    });
  });

  test("auto mode goes by itself (the owner, 18/12)", () => {
    expect(decideDialogChoice(del, ctx({ auto: true, grants: {} }))).toEqual({ verdict: "run" });
  });

  // The owner, 18/12 (OD2 = B). Mutation: decide the web first, as before → red.
  test("auto mode goes by itself also in a turn that read the web", () => {
    for (const choice of [del, dontSave]) {
      const decision = decideDialogChoice(choice, ctx({ auto: true, grants: {}, taint: web }));
      expect(decision).toEqual({ verdict: "run" });
    }
  });

  test("auto off in such a turn asks, naming the source", () => {
    expect(decideDialogChoice(del, ctx({ taint: web }))).toEqual({
      verdict: "ask",
      hard: true,
      reason: "a choice in a dialog — after reading example.com",
      grants: false,
    });
  });

  test("an unreadable dialog asks", () => {
    expect(decideDialogChoice(alert([]), ctx()).verdict).toBe("ask");
  });
});

describe("the ask of a dialog choice", () => {
  const edit: DesktopWindow = { app: "TextEdit", id: "972", title: "Untitled.rtf" };
  const ask = (presses: readonly string[], text: string, over: Partial<DesktopContext> = {}) => {
    const choice = alert(presses, text);
    const decision = decideDialogChoice(choice, ctx(over));
    if (decision.verdict !== "ask") throw new Error("expected an ask");
    return desktopAskRequest(decision, { op: "mouse", window: edit, choice }, "click at 158,367");
  };

  test("it names the button, the app and the dialog's words; no lease, no session", () => {
    const request = ask(["Delete"], "Do you want to keep\nthis new document “Untitled.rtf”?");
    expect(request.title).toBe("Choose “Delete” in “TextEdit” · asked every time");
    expect(request.detail).toBe(
      "Do you want to keep this new document “Untitled.rtf”? · TextEdit · 972",
    );
    expect("desktopLease" in request).toBe(false);
    expect("desktopSession" in request).toBe(false);
  });

  test("app-written text is one line and bounded", () => {
    const request = ask([`Delete\n${"x".repeat(200)}`], "y".repeat(500));
    expect(request.title).not.toContain("\n");
    expect(request.title.length).toBeLessThan(160);
    expect(request.detail).toBe(`${"y".repeat(119)}… · TextEdit · 972`);
  });

  test("several possible buttons are all named; none readable says so", () => {
    expect(ask(["Delete", "Cancel", "Save"], "").title).toBe(
      "Choose “Delete”, “Cancel” or “Save” in “TextEdit” · asked every time",
    );
    for (const presses of [[], [""]]) {
      expect(ask(presses, "").title).toBe(
        "Choose an unreadable button in “TextEdit” · asked every time",
      );
    }
  });

  test("over four buttons, the ones that need the ask are named first", () => {
    const cancel = alert(["A", "B"], "", { cancel: true }).presses;
    const choice = { ...alert(["C", "D", "E"]), buttons: 5 };
    const all = { ...choice, presses: [...cancel, ...choice.presses] };
    expect(dialogButtons(all)).toBe("“C”, “D”, “E”, “A” or 1 more");
  });

  test("after a web read the title names the source", () => {
    expect(ask(["Delete"], "", { taint: web }).title).toBe(
      "Choose “Delete” in “TextEdit” · asked every time: after reading example.com",
    );
  });
});
