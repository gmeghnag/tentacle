/**
 * docs/eval/visual-api.md V2 (TUI): one pure resolution of a row's inline
 * renderer. The rendering itself is pinned unchanged by `chart-lines`,
 * `diagram-lines` and `scene3d-row` tests; this file pins the resolution and
 * the fallback (an unknown / MCP / `present` row ⇒ the generic row).
 */
import { describe, expect, test } from "bun:test";
import { visualDrawTools } from "@tentacle/core";
import { TUI_INLINE_VISUALS, tuiInlineVisualOf } from "../src/visual-registry.ts";

describe("tuiInlineVisualOf", () => {
  test("each built-in inline visual resolves by its tool name", () => {
    expect(tuiInlineVisualOf({ name: "chart" })).toBe("chart");
    expect(tuiInlineVisualOf({ name: "diagram" })).toBe("diagram");
    expect(tuiInlineVisualOf({ name: "scene3d" })).toBe("scene3d");
  });

  test("present, a format tool, MCP and unknown names ⇒ the generic row", () => {
    for (const name of ["present", "scene3d_motion", "mcp__srv__chart", "shell", ""]) {
      expect(tuiInlineVisualOf({ name })).toBeUndefined();
    }
  });

  test("every inline visual is a drawing tool of the ONE core table", () => {
    for (const kind of TUI_INLINE_VISUALS) expect(visualDrawTools()).toContain(kind);
  });
});
