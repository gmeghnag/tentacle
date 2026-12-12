/**
 * `scene3d_motion` (docs/eval/scene3d-motion.md OD3): the motion format of a
 * scene — mechanisms that move by themselves (engines, gears, fans, doors) —
 * loaded ON DEMAND. No arguments; returns `MOTION_GUIDE` (the format + one
 * validated example), so the base `scene3d` description and schema stay
 * byte-identical. Offered by the SAME gate as `scene3d_physics`
 * (`conversationAsksForMotion`); the two descriptions split the job.
 */
import type { Tool, ToolResult } from "@tentacle/core";
import { MOTION_GUIDE, conversationAsksForMotion } from "@tentacle/core";
import { z } from "zod";

export const SCENE3D_MOTION_TOOL_NAME = "scene3d_motion";

/** ≤ 400 bytes (pinned by test): the whole per-request cost of motion. */
const DESCRIPTION =
  "The motion format for scene3d: mechanisms that move by themselves at a set speed — engines (crankshaft, con-rods, pistons), gears, fans, doors opening (the user presses Start). Call it ONLY when the user asks for a moving mechanism, before your scene3d call; it returns the format and an example. For things that fall or collide use scene3d_physics.";

export const scene3dMotionTool: Tool<Record<string, unknown>> = {
  name: SCENE3D_MOTION_TOOL_NAME,
  description: DESCRIPTION,
  // No arguments; stray ones are ignored.
  inputSchema: z.record(z.unknown()),
  jsonSchema: { type: "object", properties: {}, additionalProperties: false },
  permission: "none",
  offered: (conversation) => conversation !== undefined && conversationAsksForMotion(conversation),
  concurrency: () => [],
  async execute(): Promise<ToolResult> {
    return { content: MOTION_GUIDE };
  },
};
