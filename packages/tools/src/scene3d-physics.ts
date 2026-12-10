/**
 * `scene3d_physics` (docs/feat/scene3d-physics.md OD1): the physics format of a
 * scene, loaded ON DEMAND. It takes no arguments and returns `PHYSICS_GUIDE`
 * (the format + one validated example), so the base `scene3d` description and
 * schema stay byte-identical (owner constraint 2: physics must not cost every
 * static scene its tokens). Physics scenes still go through `scene3d`.
 */
import type { Tool, ToolResult } from "@tentacle/core";
import { PHYSICS_GUIDE } from "@tentacle/core";
import { z } from "zod";

export const SCENE3D_PHYSICS_TOOL_NAME = "scene3d_physics";

/** ≤ 400 bytes (pinned by test): the whole per-request cost of physics. */
const DESCRIPTION =
  "The physics format for scene3d: things that fall, bounce, roll or swing on hinges (the user presses Start). Call it ONLY when the user asks for motion or physics, before your scene3d call; it returns the format and an example. Static scenes never need it.";

export const scene3dPhysicsTool: Tool<Record<string, unknown>> = {
  name: SCENE3D_PHYSICS_TOOL_NAME,
  description: DESCRIPTION,
  // No arguments; stray ones are ignored (a small model may send `{"topic":…}`).
  inputSchema: z.record(z.unknown()),
  jsonSchema: { type: "object", properties: {}, additionalProperties: false },
  permission: "none",
  // Reads a constant: never conflicts.
  concurrency: () => [],
  async execute(): Promise<ToolResult> {
    return { content: PHYSICS_GUIDE };
  },
};
