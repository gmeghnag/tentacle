import { describe, expect, test } from "bun:test";
import {
  type DesktopDialogButton,
  type DesktopDialogChoice,
  asksBeforePressing,
} from "../src/desktop-dialog.ts";

// docs/fix/desktop-sheet-dialog.md D4 (T4): which dialog button is asked about. The
// rule reads identifiers and roles, never a title: every case below holds in any
// language, and some titles lie on purpose.

const button = (label: string, over: Partial<DesktopDialogButton> = {}): DesktopDialogButton => ({
  label,
  id: "",
  default: false,
  cancel: false,
  ...over,
});
const choice = (
  presses: readonly DesktopDialogButton[],
  over: Partial<DesktopDialogChoice> = {},
): DesktopDialogChoice => ({ dialog: "", buttons: 3, presses, text: "", ...over });

/** One dialog in five languages: [discard, cancel, confirm]. */
const TITLES = [
  ["Delete", "Cancel", "Save"],
  ["Löschen", "Abbrechen", "Sichern"],
  ["削除", "キャンセル", "保存"],
  ["حذف", "إلغاء", "حفظ"],
  // Titles swapped: only the identifiers are right.
  ["Save", "Delete", "Cancel"],
] as const;

describe("the save sheet: only «don't save» is asked", () => {
  const sheet = { dialog: "save-panel" };
  for (const [discard, cancel, save] of TITLES) {
    test(`${discard} · ${cancel} · ${save}`, () => {
      const ask = (label: string, id: string) =>
        asksBeforePressing(choice([button(label, { id })], sheet));
      expect(ask(discard, "DontSaveButton")).toBe(true);
      expect(ask(cancel, "CancelButton")).toBe(false);
      expect(ask(save, "OKButton")).toBe(false);
    });
  }

  test("a key that may press any of its buttons is asked; without «don't save», not", () => {
    const save = button("保存", { id: "OKButton" });
    const cancel = button("キャンセル", { id: "CancelButton" });
    const discard = button("削除", { id: "DontSaveButton" });
    expect(asksBeforePressing(choice([discard, cancel, save], sheet))).toBe(true);
    expect(asksBeforePressing(choice([cancel, save], { ...sheet, buttons: 2 }))).toBe(false);
  });

  test("the open panel is a file panel too", () => {
    const open = button("Öffnen", { id: "OKButton" });
    expect(asksBeforePressing(choice([open], { dialog: "open-panel", buttons: 9 }))).toBe(false);
  });
});

describe("an alert: every button but Cancel is asked", () => {
  for (const [discard, cancel, confirm] of TITLES) {
    test(`${discard} · ${cancel} · ${confirm}`, () => {
      expect(asksBeforePressing(choice([button(discard, { id: "action-button-3" })]))).toBe(true);
      expect(asksBeforePressing(choice([button(confirm, { default: true })]))).toBe(true);
      expect(asksBeforePressing(choice([button(cancel, { cancel: true })]))).toBe(false);
    });
  }

  test("a key that may press Cancel or another one is asked", () => {
    const both = [button("OK", { default: true }), button("Annulla", { cancel: true })];
    expect(asksBeforePressing(choice(both, { buttons: 2 }))).toBe(true);
  });

  test("an identifier of the save sheet means nothing elsewhere", () => {
    expect(asksBeforePressing(choice([button("OK", { id: "OKButton" })]))).toBe(true);
  });
});

describe("a single-button alert is never asked, whatever it says", () => {
  for (const label of ["OK", "Löschen", "削除", "Delete everything", ""]) {
    test(`«${label}»`, () => {
      expect(asksBeforePressing(choice([button(label)], { buttons: 1 }))).toBe(false);
    });
  }
});

describe("what cannot be read is asked", () => {
  test("no button readable, whatever else is claimed", () => {
    for (const dialog of ["", "save-panel", "open-panel"]) {
      for (const buttons of [0, 1, 3]) {
        expect(asksBeforePressing(choice([], { dialog, buttons }))).toBe(true);
      }
    }
  });

  test("a button of a dialog too large to count", () => {
    expect(asksBeforePressing(choice([button("OK")], { buttons: 0 }))).toBe(true);
  });
});
