/**
 * docs/feat/web-chat-polish.md Tests §1: a code block's lines and token
 * classes. A highlight.js scope maps to ONE of five fixed classes or null —
 * never passed through. Mutation: return the raw scope as the class → red.
 */
import { describe, expect, test } from "bun:test";
import { codeView, tokenClass } from "../src/code-view.ts";

const CLASSES = new Set(["tok-k", "tok-s", "tok-c", "tok-n", "tok-t", null]);

describe("codeView", () => {
  test("a ts block: keyword → tok-k, comment → tok-c, string → tok-s", () => {
    const v = codeView('const a = "x"; // note', "ts");
    expect(v.label).toBe("ts");
    const spans = v.lines[0]?.spans ?? [];
    expect(spans.find((s) => s.text === "const")?.cls).toBe("tok-k");
    expect(spans.find((s) => s.text === "// note")?.cls).toBe("tok-c");
    expect(spans.find((s) => s.text === '"x"')?.cls).toBe("tok-s");
    expect(spans.map((s) => s.text).join("")).toBe('const a = "x"; // note');
  });

  test("every class is one of the five fixed ones (or null)", () => {
    const v = codeView("function f(x: number): string {\n  return `${x}` + 1;\n}", "ts");
    for (const line of v.lines) for (const s of line.spans) expect(CLASSES.has(s.cls)).toBe(true);
    expect(v.lines[0]?.spans.find((s) => s.text === "f")?.cls).toBe("tok-t");
  });

  test("unknown or absent language, or over the size gate → every span plain", () => {
    for (const v of [
      codeView("const a = 1", "klingon"),
      codeView("const a = 1", null),
      codeView(`const a = 1;\n${"x".repeat(20_001)}`, "ts"),
    ]) {
      for (const line of v.lines) for (const s of line.spans) expect(s.cls).toBeNull();
    }
    expect(codeView("x", null).label).toBe("code");
  });

  test("line numbers 1..N, a blank line kept; copyText is the raw text", () => {
    const text = "a = 1\n\nb = 2\n";
    const v = codeView(text, "python");
    expect(v.lines.map((l) => l.no)).toEqual([1, 2, 3]);
    expect(v.lines[1]?.spans.map((s) => s.text).join("")).toBe(" ");
    expect(v.copyText).toBe(text);
  });

  test("code that looks like HTML stays text", () => {
    const text = '<script>alert(1)</script></span><span class="x">';
    const v = codeView(text, "html");
    const out = v.lines.flatMap((l) => l.spans.map((s) => s.text)).join("");
    expect(out).toBe(text);
    for (const line of v.lines) for (const s of line.spans) expect(CLASSES.has(s.cls)).toBe(true);
  });

  test("tokenClass: known heads, an unseen scope → null, never the scope itself", () => {
    expect(tokenClass("keyword")).toBe("tok-k");
    expect(tokenClass("built_in")).toBe("tok-k");
    expect(tokenClass("title function_")).toBe("tok-t");
    expect(tokenClass("number")).toBe("tok-n");
    expect(tokenClass("made-up-scope")).toBeNull();
    expect(tokenClass("plain")).toBeNull();
    expect(tokenClass('x" onclick="y')).toBeNull();
    expect(tokenClass("constructor")).toBeNull();
  });
});
