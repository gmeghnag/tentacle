/** `scene3d_motion` (docs/eval/scene3d-motion.md OD3): the on-demand motion format. */
import { describe, expect, test } from "bun:test";
import { type ExecutionEnvironment, MOTION_GUIDE, type Tool } from "@tentacle/core";
import * as tools from "../src/index.ts";

const env: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};
const ctx = { sessionId: "s1", signal: new AbortController().signal, env };

describe("scene3d_motion", () => {
  const exported = tools as Record<string, unknown>;
  const tool = (): Tool => {
    const t = exported.scene3dMotionTool as Tool | undefined;
    if (t === undefined) throw new Error("scene3dMotionTool is not exported");
    return t;
  };
  test("is exported from @tentacle/tools, pure data, no arguments", () => {
    expect(tool().name).toBe("scene3d_motion");
    expect(exported.SCENE3D_MOTION_TOOL_NAME).toBe("scene3d_motion");
    expect(tool().permission).toBe("none");
    expect(tool().jsonSchema).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
  });
  test("its description costs ≤ 400 bytes and points physics elsewhere", () => {
    expect(Buffer.byteLength(tool().description)).toBeLessThanOrEqual(400);
    expect(tool().description).toContain("For things that fall or collide use scene3d_physics");
  });
  test("offered by the physics gate: a mechanism request yes, a static scene no", () => {
    // Mutation: drop `offered` → it is in every request.
    const offered = tool().offered;
    if (offered === undefined) throw new Error("scene3d_motion must be offered on request only");
    const user = (content: string) => ({ role: "user" as const, content });
    expect(offered([user("Disegna in 3D il bagno: 2 × 2,5 m, box doccia in vetro")])).toBe(false);
    expect(offered([user("un motore V8 in 3D a 3000 giri al minuto")])).toBe(true);
    expect(offered()).toBe(false);
  });
  test("returns the guide through a registry, with or without stray arguments", async () => {
    const reg = new tools.ToolRegistry();
    reg.register(tool());
    for (const args of ["{}", '{"topic":"v8"}']) {
      const r = await reg.execute("scene3d_motion", args, ctx);
      expect(r.isError).toBeUndefined();
      expect(r.content).toBe(MOTION_GUIDE);
    }
  });
});
