/**
 * One switch (docs/feat/mobile-tool-toggles.md OD7): every switch of the app is
 * `ui/Toggle.tsx`, the native one tinted with the app accent. Pinned from the
 * source (`.tsx` screens are not importable from Bun).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });

const importsSwitch = (code: string): boolean =>
  [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*"react-native";/g)].some((match) =>
    (match[1] ?? "").split(",").some((name) => name.trim() === "Switch"),
  );

describe("one Toggle", () => {
  test("only ui/Toggle.tsx imports react-native's Switch", () => {
    const users = sources(SRC)
      .filter((path) => importsSwitch(readFileSync(path, "utf8")))
      .map((path) => path.slice(SRC.length + 1));
    expect(users).toEqual([join("ui", "Toggle.tsx")]);
  });

  test("it tints the on track with the app accent and leaves the off track and thumb to UIKit", () => {
    const code = readFileSync(join(SRC, "ui", "Toggle.tsx"), "utf8");
    expect(code).toContain("trackColor={{ true: palette.accentFill }}");
    expect(code).not.toContain("false: palette");
    expect(code).not.toContain("thumbColor");
  });
});
