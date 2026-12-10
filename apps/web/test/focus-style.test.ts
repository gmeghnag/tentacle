import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { modalityAfter } from "../src/input-modality.ts";

const srcDir = new URL("../src/", import.meta.url).pathname;
const css = readFileSync(join(srcDir, "styles.css"), "utf8");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const BLUE =
  /--c-accent|#0e7490|#22d3ee|\bblue\b|Highlight|-webkit-focus-ring-color|outline:\s*auto|accent-color/i;

describe("focus style (static scan)", () => {
  test("no :focus* rule paints a ring/border/shadow in blue or the browser default", () => {
    const bad: string[] = [];
    for (const m of css.matchAll(/([^{}]*:focus[^{}]*)\{([^}]*)\}/g)) {
      const body = m[2] ?? "";
      for (const d of body.split(";")) {
        if (/^\s*(outline|box-shadow|border)/.test(d) && BLUE.test(d))
          bad.push(`${m[1]?.trim()} { ${d.trim()} }`);
      }
    }
    expect(bad).toEqual([]);
  });

  test("no inline style in src sets a blue focus ring", () => {
    for (const f of walk(srcDir)) {
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(/\boutline(Color)?\s*:[^;\n]*/g))
        expect(m[0]).not.toMatch(BLUE);
    }
  });

  test("global rules: mouse focus shows nothing, keyboard focus is a neutral outline", () => {
    expect(css).toMatch(/:focus:not\(:focus-visible\)\s*\{\s*outline:\s*none/);
    expect(css).toMatch(/(^|\n):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--c-sec\)/);
  });

  test("text fields: ring hidden unless the user last used the keyboard", () => {
    expect(css).toMatch(/textarea:focus-visible,\s*input:focus-visible\s*\{\s*outline:\s*none/);
    expect(css).toMatch(
      /html\[data-input="key"\] textarea:focus-visible,\s*html\[data-input="key"\] input:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--c-sec\)/,
    );
  });

  test("rail rows keep the inside offset", () => {
    expect(css).toMatch(/\.wv-head:focus-visible[^{]*\{[^}]*outline-offset:\s*-2px/);
  });
});

describe("input modality", () => {
  test("Tab → key; pointerdown → pointer; caret-moving keys never switch to key", () => {
    for (const k of [
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "PageUp",
      "PageDown",
    ]) {
      expect(modalityAfter({ type: "keydown", key: k }, "pointer")).toBe("pointer");
    }
    expect(modalityAfter({ type: "keydown", key: "Tab" }, "pointer")).toBe("key");
    expect(modalityAfter({ type: "pointerdown" }, "key")).toBe("pointer");
  });
  test("a typed letter leaves the modality unchanged", () => {
    expect(modalityAfter({ type: "keydown", key: "a" }, "pointer")).toBe("pointer");
    expect(modalityAfter({ type: "keydown", key: "a" }, "key")).toBe("key");
  });
  test("an unknown event leaves it unchanged", () => {
    expect(modalityAfter({ type: "wheel" }, "key")).toBe("key");
  });
});
