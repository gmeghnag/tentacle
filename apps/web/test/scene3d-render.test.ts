/**
 * docs/feat/web-scene3d-view.md T6: a scene3d call renders as a scene row (the
 * caption, a poster button labelled with the scene's description, one chip per
 * preset), a forged one as the generic tool row, and no frame before a click.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { summarizeScene, validateScene } from "@tentacle/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { scene3dRowView } from "../../mobile/src/scene3d-row.ts";
import type { ToolRow } from "../../mobile/src/transcript-rows.ts";
import { rowOptions } from "../src/scene3d-web.ts";
import { TranscriptTool } from "../src/transcript/Scene3dRow.tsx";

const SCENE = {
  v: 1,
  title: "Balcone",
  objects: [{ id: "slab", type: "box", size: [4.2, 0.2, 1.3], at: [0, 0.1, 0] }],
  variants: [{ name: "Sera", lights: { preset: "evening" } }, { name: "Tenda" }],
};
const ok = validateScene(SCENE, { mode: "tool" });
const output = ok.ok ? summarizeScene(ok.spec).line : "";
const row = (over: Record<string, unknown> = {}): ToolRow =>
  ({
    kind: "tool",
    key: "t1",
    id: "t1",
    name: "scene3d",
    label: "scene3d",
    args: JSON.stringify(SCENE),
    status: "ok",
    output,
    ...over,
  }) as unknown as ToolRow;
const html = (r: ToolRow, locale = "en-US") =>
  renderToStaticMarkup(
    createElement(TranscriptTool, { row: r, live: null, onLive: () => {}, dark: false, locale }),
  );

describe("the scene row (server markup)", () => {
  test("caption «Title · 3D», a poster button labelled by the description, one chip per preset", () => {
    const out = html(row());
    expect(out).toContain("Balcone · 3D");
    expect(out).toMatch(/<button[^>]*class="s3-view"[^>]*aria-label="3D scene, Balcone, 1 object/);
    expect(out.match(/class="s3-chip"/g)?.length).toBe(3);
    expect(out).toContain("✓ Default");
    expect(out).toContain("Sera");
    expect(out).toContain("Tenda");
  });

  test("no frame before activation (posters are images; the renderer is the host's)", () => {
    expect(html(row())).not.toContain("<iframe");
  });

  test("forged args or a failed call render the generic tool row", () => {
    for (const r of [
      row({ args: '{"v":1,"title":"x","objects":"no"}' }),
      row({ status: "error" }),
    ]) {
      const out = html(r);
      expect(out).not.toContain("s3-view");
      expect(out).toContain('class="tool tone-');
    }
  });

  test("a newer spec shows its caption and the update line, never a scene", () => {
    const out = html(row({ args: JSON.stringify({ ...SCENE, v: 99 }) }), "it-IT");
    expect(out).toContain("Balcone · 3D");
    expect(out).toContain("Questa scena richiede una versione più recente");
    expect(out).not.toContain("s3-view");
  });
});

describe("the scene row sits in the prose column (docs/feat/web-inline-visuals.md OD1/OD5)", () => {
  const css = readFileSync(join(import.meta.dir, "..", "src", "styles.css"), "utf8");
  const rule = (selector: string): string =>
    css.match(new RegExp(`${selector.replace(".", "\\.")}\\s*\\{[^}]*\\}`))?.[0] ?? "";

  test("the row carries the prose lane class, not the wide one", () => {
    const out = html(row());
    expect(out).toContain("lane-prose");
    expect(out).not.toContain("lane-wide");
  });

  test(".s3-row has no max-width of its own (the lane sets the width) and the box stays 4:3", () => {
    expect(rule(".s3-row")).not.toBe("");
    expect(rule(".s3-row")).not.toContain("max-width");
    expect(css).not.toContain("max-width: 600px");
    expect(rule(".s3-box")).toContain("aspect-ratio: 4 / 3");
  });

  test("the poster is asked at the column's 720 px", () => {
    const v = scene3dRowView(row(), rowOptions(false, 1, "en", null));
    expect(v?.kind === "scene" ? v.poster.width : null).toBe(720);
  });
});

describe("the page chunk stays lazy (T7)", () => {
  const SRC = join(import.meta.dir, "..", "src");
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? files(join(dir, e.name))
        : /\.tsx?$/.test(e.name)
          ? [join(dir, e.name)]
          : [],
    );

  test('apps/web/src reaches the page ONLY through import("virtual:scene3d-page"), once', () => {
    const dynamic: string[] = [];
    for (const file of files(SRC)) {
      if (file.endsWith(".d.ts")) continue; // the module's declaration
      const text = readFileSync(file, "utf8");
      expect(text).not.toMatch(/(from|import)\s+["']virtual:scene3d-page["']/);
      if (text.includes('import("virtual:scene3d-page")')) dynamic.push(file.slice(SRC.length + 1));
    }
    expect(dynamic).toEqual(["transcript/Scene3dRow.tsx"]);
  });
});
