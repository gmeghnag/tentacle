/**
 * docs/feat/web-modern-shell.md T1: the `--c-*` tokens the web mirrors from the
 * phone's palette equal `lightPalette` / `darkPalette`, so they cannot drift.
 * Mutation: change one hex in styles.css → red.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { darkPalette, lightPalette } from "../../mobile/src/theme.ts";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const MIRRORED = {
  "--c-page": "page",
  "--c-fill": "fill",
  "--c-tint": "tint",
  "--c-accent": "accent",
  "--c-green": "green",
  "--c-orange": "orange",
  "--c-red": "red",
  "--c-warn-bg": "warnBg",
  "--c-warn-text": "warnText",
  "--c-thought": "thought",
} as const;

function block(dark: boolean): string {
  const m = dark
    ? css.match(/@media \(prefers-color-scheme: dark\) \{\s*:root \{([\s\S]*?)\n {2}\}/)
    : css.match(/:root \{([\s\S]*?)\n\}/);
  return m?.[1] ?? "";
}
const value = (body: string, name: string): string | null => {
  const m = body.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`));
  return m?.[1]?.toLowerCase() ?? null;
};

describe("mirrored phone tokens", () => {
  for (const [dark, palette] of [
    [false, lightPalette],
    [true, darkPalette],
  ] as const) {
    test(dark ? "dark" : "light", () => {
      const body = block(dark);
      for (const [name, field] of Object.entries(MIRRORED)) {
        const want = palette[field as keyof MIRRORED_FIELDS].toLowerCase();
        expect(`${name}=${value(body, name)}`).toBe(`${name}=${want}`);
      }
    });
  }
});

type MIRRORED_FIELDS = Pick<typeof lightPalette, (typeof MIRRORED)[keyof typeof MIRRORED]>;
