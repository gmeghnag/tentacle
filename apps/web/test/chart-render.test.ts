/**
 * docs/feat/web-inline-visuals.md OD2 — a `chart` tool row draws as an inline
 * `<svg>` at the column width, under its title alone, in the prose lane: no
 * `<details>`, no card. Mutations: `visualKind` → null (red); ignore the width
 * (red on the viewBox test).
 */
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolRow } from "../../mobile/src/transcript-rows.ts";
import { TranscriptTool } from "../src/transcript/Scene3dRow.tsx";
import { bashRow, chartRow } from "./support/visual-fixtures.ts";

const html = (row: ToolRow, columnWidth?: number, dark = false) =>
  renderToStaticMarkup(
    createElement(TranscriptTool, {
      row,
      live: null,
      onLive: () => {},
      dark,
      locale: "it-IT",
      ...(columnWidth === undefined ? {} : { columnWidth }),
    }),
  );

describe("the chart row (server markup)", () => {
  test("an <svg> with the layout's marks, the title as caption, NO <details>, no border class", () => {
    const out = html(chartRow(), 600);
    expect(out).toContain("<svg");
    expect(out).toContain('class="vis-caption">Ricavi<');
    expect(out).not.toContain("<details");
    expect(out).not.toContain('class="tool');
    expect(out).toContain("<path");
    expect(out).toContain("vis-row");
    expect(out).toContain("lane-prose");
    expect(out).not.toContain("lane-wide");
  });

  test("the svg's viewBox width IS the column width (360 … 720, in 8 px steps)", () => {
    for (const w of [360, 480, 600, 720]) {
      expect(html(chartRow(), w)).toContain(`viewBox="0 0 ${w} `);
    }
    expect(html(chartRow(), 603)).toContain('viewBox="0 0 600 ');
  });

  test("before the first measure only the caption shows (height reserved, no generic row)", () => {
    const out = html(chartRow());
    expect(out).toContain('class="vis-caption">Ricavi<');
    expect(out).not.toContain("<svg");
    expect(out).not.toContain("<details");
  });

  test("no inline style attribute anywhere (the page's CSP)", () => {
    expect(html(chartRow(), 600)).not.toMatch(/\sstyle="/);
  });

  test("dark and light draw with different token colours", () => {
    expect(html(chartRow(), 600, true)).not.toBe(html(chartRow(), 600, false));
  });

  test("series differ by glyph or dash, not hue alone: a legend carries a glyph per series", () => {
    const out = html(chartRow(), 360);
    // The legend, when the layout shows one, draws each series' marker next to its name.
    if (out.includes("vis-legend")) expect(out).toMatch(/vis-legend[\s\S]*<(circle|rect|path)/);
  });

  test("an invalid spec, an error or a denied call is the generic tool row", () => {
    for (const r of [
      chartRow("c", { args: '{"nope":1}' }),
      chartRow("c", { status: "error" }),
      chartRow("c", { status: "denied" }),
    ]) {
      const out = html(r, 600);
      expect(out).toContain("<details");
      expect(out).not.toContain("<svg");
    }
    expect(html(bashRow(), 600)).toContain("<details");
  });
});
