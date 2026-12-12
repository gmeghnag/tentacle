/**
 * docs/feat/visual-api.md V1: the core `VISUAL_KINDS` table names the tools by
 * string (core never imports `@tentacle/tools`), so pin it to the tools' own
 * constants here — a renamed tool fails this file, not a client at runtime.
 */
import { describe, expect, test } from "bun:test";
import { VISUAL_KINDS, visualGroupTools } from "@tentacle/core";
import { CHART_TOOL_NAME } from "../src/chart.ts";
import { DIAGRAM_TOOL_NAME } from "../src/diagram.ts";
import { PRESENT_TOOL_NAME } from "../src/present.ts";
import { SCENE3D_MOTION_TOOL_NAME } from "../src/scene3d-motion.ts";
import { SCENE3D_PHYSICS_TOOL_NAME } from "../src/scene3d-physics.ts";
import { SCENE3D_TOOL_NAME } from "../src/scene3d.ts";

describe("VISUAL_KINDS names the real tools", () => {
  test("each drawing tool is a real tool constant", () => {
    expect(VISUAL_KINDS.map((v) => v.tool)).toEqual([
      CHART_TOOL_NAME,
      DIAGRAM_TOOL_NAME,
      SCENE3D_TOOL_NAME,
      PRESENT_TOOL_NAME,
    ]);
  });

  test("the format tools are the real on-demand guides", () => {
    expect(visualGroupTools()).toContain(SCENE3D_PHYSICS_TOOL_NAME);
    expect(visualGroupTools()).toContain(SCENE3D_MOTION_TOOL_NAME);
  });
});
