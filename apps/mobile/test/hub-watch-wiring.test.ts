/**
 * «Watch a window» in the hub's plain menu (docs/feat/desktop-live-view-phone.md):
 * a dimmed row draws its reason, opens nothing and keeps the sheet; the screen
 * wires the entry, the context and the pane. The `.tsx` files cannot be imported
 * from Bun (React Native's sources are Flow), so the structure is pinned from
 * the source — the `hub-tap-wiring.test.ts` pattern.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { desktopViewWords } from "../src/desktop-view-copy.ts";
import { watchEntry } from "../src/desktop-view-model.ts";
import { hubActions, menuRow } from "../src/hub-actions.ts";
import { hubContextOf } from "../src/hub-session.ts";

const SRC = join(import.meta.dir, "..", "src");
const code = (...p: string[]) =>
  readFileSync(join(SRC, ...p), "utf8")
    .split("\n")
    .filter((line) => !/^\s*(\/?\*|\/\/)/.test(line))
    .join("\n");
const SCREEN = code("screens", "SessionScreen.tsx");
const SHEETS = code("screens", "session", "SheetsPane.tsx");
const SHEET = code("ui", "ActionSheet.tsx");
const PANE = code("screens", "session", "WatchPane.tsx");

const between = (src: string, from: string, to: string): string => {
  const at = src.indexOf(from);
  expect(at).toBeGreaterThan(-1);
  const end = src.indexOf(to, at + from.length);
  expect(end).toBeGreaterThan(at);
  return src.slice(at, end);
};

describe("the dimmed row", () => {
  test("from the daemon's reason to the row: grey, with why", () => {
    const words = desktopViewWords("en");
    const ctx = hubContextOf({
      link: "up",
      turn: null,
      ended: null,
      dictation: false,
      watch: watchEntry(
        { link: "up", phoneView: { available: false, why: "off" }, mine: false },
        words,
      ),
    });
    const item = hubActions(ctx, { watch: () => {} }).all[0];
    if (item === undefined) throw new Error("no item");
    expect(menuRow(item)).toEqual({
      label: "Watch a window",
      detail: "Off on the computer",
      dimmed: true,
    });
  });

  test("the menu hands every row's reason to the sheet, and the sheet draws it", () => {
    expect(between(SHEETS, 'testID="hub-menu-sheet"', "onCancel")).toContain("...menuRow(item)");
    expect(SHEET).toContain("{action.detail}");
    expect(between(SHEET, "action.dimmed === true\n", ": action.destructive")).toContain(
      "palette.sec",
    );
    expect(SHEET).toContain("accessibilityState={{ disabled: action.dimmed === true }}");
  });

  test("its tap: a light haptic, the flash's side effect, and the sheet stays", () => {
    const pick = between(SCREEN, "hubMenuPick: (id) => {", "closeSelectText");
    const dimmed = between(pick, "?.dimmed === true) {", "}");
    expect(pick.indexOf('playHaptic("light")')).toBeLessThan(pick.indexOf("dimmed === true"));
    expect(dimmed).toContain("flashHub(id)");
    expect(dimmed).toContain("return;");
    // The sheet closes, and the commit runs, only past that return.
    expect(pick.indexOf("setHubMenu(null)")).toBeGreaterThan(pick.indexOf("return;"));
    expect(pick.indexOf("commitHub(id)")).toBeGreaterThan(pick.indexOf("return;"));
  });
});

describe("the wiring", () => {
  test("the entry opens the view; its facts come from the hub slice", () => {
    expect(between(SCREEN, "const hubEntries: HubEntries = {", "};")).toContain(
      "watch: () => controller.watch.open(),",
    );
    expect(between(SCREEN, "return hubContextOf({", "\n    });")).toContain(
      "watch: hubSlice.desktopWatch,",
    );
  });
  test("the pane is down under a native sheet or the lock, and the model hears it", () => {
    expect(between(SCREEN, "<WatchPane", "/>")).toContain("covered={yields || hidden}");
    expect(PANE).toContain("const shown = view !== null && !covered;");
    expect(PANE).toContain("watch.setShown(shown);");
    expect(PANE).toContain("visible={shown}");
    expect(PANE.match(/useSlice\(/g)).toHaveLength(1);
  });
  test("one modal for the picker and the live picture", () => {
    expect(code("screens", "DesktopViewScreen.tsx").match(/<Modal\b/g)).toHaveLength(1);
  });
});
