/** `scene3d_physics` (docs/feat/scene3d-physics.md OD1): the on-demand physics format. */
import { describe, expect, test } from "bun:test";
import { type ExecutionEnvironment, PHYSICS_GUIDE, type Tool } from "@tentacle/core";
import * as tools from "../src/index.ts";

const env: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};
const ctx = { sessionId: "s1", signal: new AbortController().signal, env };

describe("scene3d_physics", () => {
  const exported = tools as Record<string, unknown>;
  test("is exported from @tentacle/tools, pure data, no arguments", () => {
    const tool = exported.scene3dPhysicsTool as Tool | undefined;
    expect(tool?.name).toBe("scene3d_physics");
    expect(exported.SCENE3D_PHYSICS_TOOL_NAME).toBe("scene3d_physics");
    expect(tool?.permission).toBe("none");
    const conc = tool?.concurrency;
    expect(typeof conc === "function" ? conc({} as never) : conc).toEqual([]);
    expect(tool?.jsonSchema).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
  });
  test("its description costs ≤ 400 bytes", () => {
    const tool = exported.scene3dPhysicsTool as Tool | undefined;
    expect(Buffer.byteLength(tool?.description ?? "x".repeat(401))).toBeLessThanOrEqual(400);
  });
  test("returns the guide, through a registry, with or without stray arguments", async () => {
    const tool = exported.scene3dPhysicsTool as Tool | undefined;
    if (tool === undefined) throw new Error("not exported");
    const reg = new tools.ToolRegistry();
    reg.register(tool);
    for (const args of ["{}", '{"topic":"pendulum"}']) {
      const r = await reg.execute("scene3d_physics", args, ctx);
      expect(r.isError).toBeUndefined();
      expect(r.content).toBe(PHYSICS_GUIDE);
    }
  });
});
