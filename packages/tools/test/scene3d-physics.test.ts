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
  test("offered only once a user message asks for motion in a 3D conversation (owner 10/12)", () => {
    // Mutation: drop `offered` → it is in every request (the +107-token tax).
    const offered = (exported.scene3dPhysicsTool as Tool | undefined)?.offered;
    if (offered === undefined) throw new Error("scene3d_physics must be offered on request only");
    const user = (content: string) => ({ role: "user" as const, content });
    expect(offered([user("Disegna in 3D il bagno: 2 × 2,5 m, box doccia in vetro")])).toBe(false);
    expect(offered([user("Fammi in 3D una palla da basket che rimbalza")])).toBe(true);
    // The conversation-free view (the system prompt's hint) never names it.
    expect(offered()).toBe(false);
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
