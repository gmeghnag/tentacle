/**
 * feat/notices-wording: the writing rules of docs/eval/notices-audit.md §3 are
 * enforced on the SOURCE, not by review. A headline is a plain sentence in the
 * person's words: capitalised, no full stop, no long dash, no «Error:», no
 * machinery nouns (daemon, runtime, stream, kept index, DSML), no internal ids,
 * and no command that no longer exists.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { unavailableHere } from "@tentacle/core";
import ts from "typescript";

const root = join(import.meta.dir, "../../..");

const SOURCES = [
  "packages/tui/src",
  "packages/cli/src",
  "packages/core/src",
  "apps/mobile/src",
].flatMap((dir) =>
  // `scanSync` answers `\` on win32: the allowlist below is keyed by the
  // repo-relative forward-slash path, so normalise here (never in the source).
  [...new Bun.Glob("**/*.{ts,tsx}").scanSync(join(root, dir))].map(
    (f) => `${dir}/${f.replaceAll("\\", "/")}`,
  ),
);

/** The words of the machinery: the person reads what HAPPENED, not our parts. */
const MACHINERY = ["daemon", "runtime", "stream", "kept index", "dsml", "index file"];

/** Commands that are gone: a notice must not send the person to them. */
const STALE = ["/attach ", "/close"];

/**
 * The allowlist, one entry per line that legitimately breaks a rule, each with
 * its reason. A leading command name (`/quit it first`) or a leading
 * placeholder (`<url>`) is the shape, not a lower-case sentence.
 */
const ALLOW: Record<string, string> = {
  "packages/cli/src/workspace-mount.ts": "a y/N prompt and a CLI diagnostic, not a headline",
  "packages/tui/src/background-list.ts": "a row status glyph, not a notice",
  "packages/cli/src/engine-runtime.ts":
    "the CLI's own bracketed `[pod] …` progress lines on stderr, not transcript rows",
  // The two redirects NAME the command they retired: that is the whole line.
  "packages/tui/src/commands/attach.ts": "«/attach is now /attachment», the redirect itself",
  "packages/tui/src/commands/close.ts": "«/close is now /quit», the redirect itself",
};

/** Every `info(<literal>)` / `warning(<literal>)` headline, with its file:line. */
function headlines(): { file: string; line: number; text: string }[] {
  const out: { file: string; line: number; text: string }[] = [];
  for (const file of SOURCES) {
    if (ALLOW[file]) continue;
    const sf = ts.createSourceFile(
      file,
      readFileSync(join(root, file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && /^(info|warning)$/.test(n.expression.getText())) {
        const arg = n.arguments[0];
        if (arg && (ts.isStringLiteralLike(arg) || ts.isTemplateExpression(arg))) {
          const text = ts.isStringLiteralLike(arg)
            ? arg.text
            : arg.head.text +
              arg.templateSpans
                .map((s) => `\${${s.expression.getText()}}${s.literal.text}`)
                .join("");
          const { line } = sf.getLineAndCharacterOfPosition(arg.getStart(sf));
          out.push({ file, line: line + 1, text });
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}

describe("source scan: every headline obeys the writing rules", () => {
  const all = headlines();

  test("the scan sees the producers (it is not vacuous)", () => {
    expect(all.length).toBeGreaterThan(60);
  });

  test("no full stop, no long dash, no «Error:»", () => {
    const bad = all.filter(
      (h) => /[.]$/.test(h.text) || h.text.includes("—") || h.text.includes("Error:"),
    );
    expect(bad.map((h) => `${h.file}:${h.line} ${h.text}`)).toEqual([]);
  });

  test("a headline starts with a capital, a command, a placeholder or a quoted name", () => {
    // A name may be a proper noun (`${app} is no longer kept updated`) and a
    // quoted title its own sentence: the rules apply to OUR words.
    const ok = (text: string) => /^[A-Z0-9]/.test(text) || /^[/<$"]/.test(text);
    const bad = all.filter((h) => !ok(h.text));
    expect(bad.map((h) => `${h.file}:${h.line} ${h.text}`)).toEqual([]);
  });

  test("no machinery noun and no internal id", () => {
    const bad = all.filter((h) => {
      const lower = h.text.toLowerCase();
      return MACHINERY.some((w) => lower.includes(w)) || /\b(bg|sa|sc)-\d+\b/.test(h.text);
    });
    expect(bad.map((h) => `${h.file}:${h.line} ${h.text}`)).toEqual([]);
  });

  test("no notice sends the person to a command that is gone", () => {
    const bad = all.filter((h) => STALE.some((c) => h.text.includes(c)));
    expect(bad.map((h) => `${h.file}:${h.line} ${h.text}`)).toEqual([]);
  });
});

describe("the shared templates say it once", () => {
  test("a missing feature names WHAT, in the person's words", () => {
    expect(unavailableHere("writing to sub-agents")).toBe(
      "Writing to sub-agents isn't available in this session",
    );
  });
});
