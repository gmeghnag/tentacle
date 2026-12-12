/**
 * docs/feat/visual-api.md V1: every name list a visual joins DERIVES from the
 * one `VISUAL_KINDS` table, and each derived list equals the literal it
 * replaced — so the move is behaviour-neutral, and dropping a visual from the
 * table drops it from every list at once.
 */
import { describe, expect, test } from "bun:test";
import {
  TOOL_GROUPS,
  VISUAL_KINDS,
  visualDrawTools,
  visualGroupTools,
  visualKindOfArtifact,
  visualKindOfTool,
  visualTitledTools,
} from "../src/index.ts";

describe("VISUAL_KINDS derives the lists it replaced, literal for literal", () => {
  test("the `visuals` tool group, in its historical order", () => {
    expect(visualGroupTools()).toEqual([
      "chart",
      "diagram",
      "scene3d",
      "scene3d_physics",
      "scene3d_motion",
      "present",
    ]);
    expect(TOOL_GROUPS.visuals).toEqual(visualGroupTools());
  });

  test("the drawing tools (never to a child; a solo TUI row)", () => {
    expect([...visualDrawTools()].sort()).toEqual(["chart", "diagram", "present", "scene3d"]);
  });

  test("the title-summarised rows (phone + TUI subtitle)", () => {
    expect([...visualTitledTools()].sort()).toEqual(["chart", "diagram", "scene3d"]);
  });

  test("a format tool draws nothing: no kind, not a drawing tool", () => {
    expect(visualKindOfTool("scene3d_motion")).toBeUndefined();
    expect(visualDrawTools()).not.toContain("scene3d_physics");
  });

  test("lookups by tool name and by artifact kind", () => {
    expect(visualKindOfTool("chart")?.kind).toBe("chart");
    expect(visualKindOfTool("mcp__srv__chart")).toBeUndefined();
    expect(visualKindOfArtifact("scene3d")?.kind).toBe("scene3d");
    // `present` presents any kind: an image artifact is not a visual kind.
    expect(visualKindOfArtifact("image")).toBeUndefined();
    expect(visualKindOfArtifact("other")).toBeUndefined();
  });

  test("a table without a visual drops it from EVERY derived list", () => {
    const without = VISUAL_KINDS.filter((v) => v.kind !== "diagram");
    expect(visualGroupTools(without)).not.toContain("diagram");
    expect(visualDrawTools(without)).not.toContain("diagram");
    expect(visualTitledTools(without)).not.toContain("diagram");
  });
});
