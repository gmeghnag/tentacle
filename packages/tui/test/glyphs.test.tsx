/**
 * docs/fix/windows-tui-keys B — ASCII markers in the legacy Windows console.
 *
 * `glyphs.ts` decides the set from a HOST (platform + env), so the choice is
 * pure and testable from any machine, and `setGlyphHost` makes a win32 host
 * provable here (no `process.platform` conditional, no skip). The consumers are
 * checked at their own seams (`StatusBar`, `inputRender`), and the last test is
 * the CLASS guard: the two glyphs exist in `glyphs.ts` and nowhere else.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "ink-testing-library";
import { StatusBar } from "../src/components/StatusBar.tsx";
import { ASCII_GLYPHS, UNICODE_GLYPHS, glyphSet, glyphs, setGlyphHost } from "../src/glyphs.ts";
import { inputRender } from "../src/input-view.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI SGR codes
const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

afterEach(() => {
  setGlyphHost(null);
});

describe("the set a host gets", () => {
  const TABLE: readonly {
    host: { platform: string; env: Record<string, string> };
    ascii: boolean;
  }[] = [
    { host: { platform: "win32", env: {} }, ascii: true },
    // `WT_SESSION=""` is unset: an empty value is not Windows Terminal.
    { host: { platform: "win32", env: { WT_SESSION: "" } }, ascii: true },
    { host: { platform: "win32", env: { WT_SESSION: "4f1c-2b7e" } }, ascii: false },
    { host: { platform: "darwin", env: {} }, ascii: false },
    { host: { platform: "linux", env: {} }, ascii: false },
    // WSL inside Windows Terminal is a Linux host: Unicode, as today.
    { host: { platform: "linux", env: { WT_SESSION: "4f1c-2b7e" } }, ascii: false },
  ];

  for (const row of TABLE) {
    test(`${row.host.platform} with WT_SESSION=${JSON.stringify(row.host.env.WT_SESSION ?? null)}`, () => {
      expect(glyphSet(row.host)).toEqual(row.ascii ? ASCII_GLYPHS : UNICODE_GLYPHS);
    });
  }

  test("the two sets differ in every field, and are one cell apart for nothing", () => {
    expect(ASCII_GLYPHS.autoAccept).toBe(">>");
    expect(ASCII_GLYPHS.pointer).toBe(">");
    expect(ASCII_GLYPHS.remote).toBe("<>");
    expect(UNICODE_GLYPHS.autoAccept).toBe("\u23f5\u23f5");
    expect(UNICODE_GLYPHS.pointer).toBe("\u276f");
    expect(UNICODE_GLYPHS.remote).toBe("\u21c4");
  });

  test("glyphs() reads the override, and `null` restores the process's", () => {
    setGlyphHost({ platform: "win32", env: {} });
    expect(glyphs()).toEqual(ASCII_GLYPHS);
    setGlyphHost({ platform: "darwin", env: {} });
    expect(glyphs()).toEqual(UNICODE_GLYPHS);
    setGlyphHost(null);
    // This host is not win32 (the suite runs on macOS/Linux, and a win32 host
    // without WT_SESSION has no bun test runner): Unicode either way.
    expect(glyphs()).toEqual(glyphSet({ platform: process.platform, env: process.env }));
  });
});

describe("the consumers paint the host's set", () => {
  const bar = (autoApprove: boolean): string => {
    const app = render(
      <StatusBar
        cwd="/w"
        tokens={null}
        contextTokens={null}
        contextWindow={128_000}
        autoApprove={autoApprove}
        columns={100}
      />,
    );
    const frame = strip(app.lastFrame() ?? "");
    app.unmount();
    return frame;
  };

  test("win32, no Windows Terminal: `>>` in the status bar, no `⏵`", () => {
    setGlyphHost({ platform: "win32", env: {} });
    expect(bar(false)).toContain(">> auto-accept off");
    expect(bar(true)).toContain(">> auto-accept on");
    expect(bar(false)).not.toContain("⏵");
  });

  test("win32, inside Windows Terminal: unchanged Unicode", () => {
    setGlyphHost({ platform: "win32", env: { WT_SESSION: "4f1c-2b7e" } });
    expect(bar(false)).toContain("⏵⏵ auto-accept off");
    expect(bar(false)).not.toContain(">>");
  });

  test("the input box's first prefix is `> ` on win32 and `❯ ` elsewhere", () => {
    const prefix = (): string => inputRender("hi", 2, null, 4).rows[0]?.prefix ?? "";
    setGlyphHost({ platform: "win32", env: {} });
    expect(prefix()).toBe("> ");
    setGlyphHost({ platform: "darwin", env: {} });
    expect(prefix()).toBe("❯ ");
  });
});

/**
 * The class guard: neither glyph may be written outside `glyphs.ts`. Comments are
 * Comments are stripped first — the only other occurrences are prose explaining the rule.
 */
describe("one source for each glyph", () => {
  const SRC = join(import.meta.dir, "..", "src");

  const sources = (): string[] => {
    const files = [
      ...new Bun.Glob("**/*.ts").scanSync({ cwd: SRC }),
      ...new Bun.Glob("**/*.tsx").scanSync({ cwd: SRC }),
    ];
    return files.filter((f) => f !== "glyphs.ts").map((f) => join(SRC, f));
  };

  const withoutComments = (text: string): string =>
    text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  test("no `❯`, `⏵` or `⇄` literal outside glyphs.ts", () => {
    const offenders = sources().filter((path) => {
      const code = withoutComments(readFileSync(path, "utf8"));
      return (
        code.includes("\u276f") || code.includes("\u23f5") || code.includes("\u21c4")
      );
    });
    expect(offenders).toEqual([]);
  });

  test("the scan is not vacuous: it sees the sources, and glyphs.ts holds them", () => {
    // A broken glob or a moved tree would make the test above pass by finding
    // nothing at all, so the scan's own reach is pinned.
    const all = sources();
    expect(all.length).toBeGreaterThan(50);
    expect(all.some((p) => p.replaceAll("\\", "/").endsWith("components/StatusBar.tsx"))).toBe(
      true,
    );
    const own = withoutComments(readFileSync(join(SRC, "glyphs.ts"), "utf8"));
    expect(own).toContain("\u276f");
    expect(own).toContain("\u23f5");
    expect(own).toContain("\u21c4");
  });
});
