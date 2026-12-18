/**
 * The words of «Watch a window» (docs/feat/desktop-live-view-phone.md): one
 * table, the phone's language, and no product text left in the components.
 */
import { describe, expect, test } from "bun:test";
import { DESKTOP_VIEW_WORDS, desktopViewWords } from "../src/desktop-view-copy.ts";

/** Every word as text: a counted or named one is called with a sample. */
function texts(words: object): Record<string, string> {
  return Object.fromEntries(
    Object.entries(words).map(([key, value]) => [
      key,
      typeof value === "function" ? (value as (x: unknown) => string)(7) : String(value),
    ]),
  );
}
const read = (path: string) => Bun.file(new URL(`../src/${path}`, import.meta.url)).text();

describe("the table", () => {
  test("Italian and English carry the same keys, none empty", () => {
    const { en, it } = DESKTOP_VIEW_WORDS;
    expect(Object.keys(it).sort()).toEqual(Object.keys(en).sort());
    for (const table of [texts(en), texts(it)]) {
      for (const [key, text] of Object.entries(table)) {
        expect(`${key}: ${text.trim()}`).not.toBe(`${key}: `);
      }
    }
  });
  test("Italian for an Italian phone; anything else reads English", () => {
    expect(desktopViewWords("it-IT").entry).toBe("Guarda una finestra");
    for (const locale of ["en-GB", "fr-FR", "", "xx"]) {
      expect(desktopViewWords(locale).entry).toBe("Watch a window");
    }
  });
  test("a window off the screen is never said to BE closed (P6)", () => {
    expect(DESKTOP_VIEW_WORDS.en.hidden).toContain("may be closed, minimised");
    expect(DESKTOP_VIEW_WORDS.it.hidden).toContain("può essere chiusa, ridotta");
  });
  test("nobody is sent to a menu that does not exist", () => {
    for (const table of Object.values(DESKTOP_VIEW_WORDS)) {
      expect(Object.values(texts(table)).join("\n")).not.toMatch(/menu/i);
    }
  });
});

describe("the components hold no product text", () => {
  test.each(["screens/DesktopViewScreen.tsx", "screens/session/WatchPane.tsx"])(
    "%s",
    async (path) => {
      const code = (await read(path)).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      // Text between tags, and a literal given to a prop a person reads or hears.
      expect(code.match(/>\s*[A-Za-z][^<>{}=;()]*\s*<\//g) ?? []).toEqual([]);
      expect(
        code.match(/\b(label|accessibilityLabel|title|placeholder|accessibilityHint)="[^"]*"/g) ??
          [],
      ).toEqual([]);
    },
  );
});
