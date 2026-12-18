import { describe, expect, test } from "bun:test";
import {
  DESKTOP_FAILURE_CODES,
  DESKTOP_HELPER_PROTOCOL,
  DesktopHelperError,
  DesktopInputRequest,
  desktopFailureReason,
  dialogChoiceOf,
  parseDesktopReply,
} from "../src/desktop-wire.ts";

// docs/fix/desktop-sheet-dialog.md D3: the helper's refusal of a dialog button,
// and the answer that carries the approved one back.

const reply = (choice: unknown) =>
  parseDesktopReply(
    JSON.stringify({ id: 7, ok: false, error: { code: "dialog_choice", message: "", choice } }),
  );
const DELETE = { label: "削除", id: "DontSaveButton", default: false, cancel: false };
const named = { dialog: "save-panel", buttons: 3, presses: [DELETE] };
const choiceIn = (parsed: ReturnType<typeof parseDesktopReply>) =>
  parsed !== null && !parsed.ok ? parsed.error.choice : "not an error reply";

describe("dialog_choice on the wire", () => {
  test("the number moved: an older helper would skip the rule in silence", () => {
    expect(DESKTOP_HELPER_PROTOCOL).toBeGreaterThanOrEqual(4);
  });

  test("the error carries what would be pressed, the dialog's text and how far it got", () => {
    const choice = { ...named, text: "Keep it?", done: 2 };
    expect(choiceIn(reply(choice))).toEqual(choice);
  });

  test("a fact the helper leaves out is «not known», never a pass", () => {
    const sparse = { presses: [{ label: "OK" }] };
    expect(choiceIn(reply(sparse))).toEqual({
      dialog: "",
      buttons: 0,
      presses: [{ label: "OK", id: "", default: false, cancel: false }],
      text: "",
    });
  });

  test("a malformed or absent choice keeps the refusal, with no choice", () => {
    expect(choiceIn(reply({ ...named, presses: "Delete" }))).toBeUndefined();
    // Labels alone: the shape of a helper that reports no facts.
    expect(choiceIn(reply({ ...named, presses: ["Delete"] }))).toBeUndefined();
    expect(choiceIn(reply({ ...named, presses: [{ ...DELETE, cancel: "no" }] }))).toBeUndefined();
    expect(choiceIn(reply(undefined))).toBeUndefined();
    expect(choiceIn(reply({ presses: [], text: "", done: -1 }))).toBeUndefined();
  });

  test("an input carries the approved buttons, for every kind", () => {
    const choice = named;
    for (const input of [
      { kind: "type", text: "a\n" },
      { kind: "keys", chords: ["enter"] },
      { kind: "mouse", action: "click", x: 1, y: 2 },
    ]) {
      const sent = { id: 1, op: "input", token: "t", window: "w", input: { ...input, choice } };
      expect(DesktopInputRequest.parse(sent).input.choice).toEqual(choice);
    }
  });
});

describe("dialogChoiceOf", () => {
  test("a helper's refusal becomes the choice to decide; anything else does not", () => {
    const choice = { ...named, text: "Keep it?" };
    expect(dialogChoiceOf(new DesktopHelperError("dialog_choice", "", choice))).toEqual(choice);
    expect(dialogChoiceOf(new DesktopHelperError("covered", ""))).toBeUndefined();
    expect(dialogChoiceOf(new Error("dialog_choice"))).toBeUndefined();
  });
  test("a refusal that says nothing is an unreadable dialog, never «no dialog»", () => {
    expect(dialogChoiceOf(new DesktopHelperError("dialog_choice", ""))).toEqual({
      dialog: "",
      buttons: 0,
      presses: [],
      text: "",
    });
  });
  test("the code is known, and has words of its own", () => {
    expect(DESKTOP_FAILURE_CODES as readonly string[]).toContain("dialog_choice");
    expect(desktopFailureReason("dialog_choice")).toBe(
      "the dialog changed — nothing more was done, look again",
    );
  });
});
