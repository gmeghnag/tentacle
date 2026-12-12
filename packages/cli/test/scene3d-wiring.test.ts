/**
 * The `scene3d` tool's wiring (docs/feat/scene3d-phone-viewer.md, registration):
 * registered in every session-hosting build beside `chart`/`diagram`, never
 * offered to a child agent — a child's steps are not rows of the user's
 * transcript, so a scene drawn there would be drawn nowhere.
 *
 * Mirrors `diagram-wiring.test.ts` (the same two seams, the same reasons).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatRequest, ExecutionEnvironment, ModelProvider, StreamEvent } from "@tentacle/core";
import { SCENE3D_TOOL_NAME } from "@tentacle/tools";
import { BUILTIN_AGENT_TYPES, createSubagentRunner } from "../../agent/src/subagent.ts";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { buildAgent } from "../src/wiring.ts";

let dir: string;
let config: TentacleConfig;
const saved: Record<string, string | undefined> = {};

/** A computed delete (AGENTS §6: `noDelete` is hand-fixed, not disabled). */
const unsetEnv = (key: string): void => {
  const env = process.env as Record<string, string | undefined>;
  delete env[key];
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-scene3d-"));
  saved.TENTACLE_CONFIG_DIR = process.env.TENTACLE_CONFIG_DIR;
  process.env.TENTACLE_CONFIG_DIR = join(dir, "config"); // never the user's config
  config = await loadConfig({ cwd: dir });
});

afterAll(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) unsetEnv(key);
    else process.env[key] = value;
  }
  await rm(dir, { recursive: true, force: true });
});

const env: ExecutionEnvironment = {
  id: "noop",
  exec: () => Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: () => Promise.resolve(""),
  writeFile: () => Promise.resolve(),
};

describe("`scene3d` is registered in a session-hosting build", () => {
  test("the model is offered it", () => {
    // Mutation: drop `tools.register(scene3dTool)` from `wiring.ts` → not offered.
    const wired = buildAgent(config);
    expect(wired.tools.definitions().some((d) => d.name === SCENE3D_TOOL_NAME)).toBe(true);
  });

  test("its physics format (scene3d_physics) is registered beside it", () => {
    // Mutation: drop `tools.register(scene3dPhysicsTool)` from `wiring.ts` → not registered.
    const names = buildAgent(config)
      .tools.definitions()
      .map((d) => d.name);
    expect(names.indexOf("scene3d_physics")).toBe(names.indexOf(SCENE3D_TOOL_NAME) + 1);
  });

  test("its motion format (scene3d_motion) is registered right after physics", () => {
    // Mutation: drop `tools.register(scene3dMotionTool)` from `wiring.ts` → not registered.
    const names = buildAgent(config)
      .tools.definitions()
      .map((d) => d.name);
    expect(names.indexOf("scene3d_motion")).toBe(names.indexOf("scene3d_physics") + 1);
  });

  test("…but a request carries it only once the user asks for motion (owner 10/12)", async () => {
    // Mutation: drop `offered` from scene3dPhysicsTool → the static request carries it.
    const sent: string[][] = [];
    const model: ModelProvider = {
      id: "rec",
      async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
        sent.push((request.tools ?? []).map((tool) => tool.name));
        yield { type: "text", delta: "ok" };
        yield { type: "done" };
      },
    };
    const { agent } = buildAgent(config, { modelOverride: model });
    const ask = async (text: string): Promise<void> => {
      for await (const _ of agent.run("s", [{ role: "user", content: text }])) {
        // drain
      }
    };
    await ask("Disegna in 3D il bagno: 2 × 2,5 m, box doccia in vetro 80 × 80 in un angolo");
    await ask("Fammi in 3D una palla da basket che rimbalza: la lascio cadere da 2 m");
    expect(sent[0]).toContain(SCENE3D_TOOL_NAME);
    expect(sent[0]).not.toContain("scene3d_physics");
    expect(sent[0]).not.toContain("scene3d_motion");
    expect(sent[1]).toContain("scene3d_physics");
    expect(sent[1]).toContain("scene3d_motion");
    // Nothing else differs: the static request is the motion one minus the companions.
    const companions = ["scene3d_physics", "scene3d_motion"];
    expect(sent[1]?.filter((n) => !companions.includes(n))).toEqual(sent[0] ?? []);
  });

  test("it answers a real call through the wired registry with the summary line", async () => {
    const wired = buildAgent(config);
    const result = await wired.tools.execute(
      SCENE3D_TOOL_NAME,
      JSON.stringify({ v: 1, title: "Cubo", objects: [{ type: "box", size: [1, 1, 1] }] }),
      { sessionId: "s1", signal: new AbortController().signal, env },
    );
    expect(result.isError).toBeUndefined();
    expect(result.content).toStartWith('Scene "Cubo": 1 object');
  });
});

describe("a child agent is never offered `scene3d`", () => {
  const recording = (offeredNames: string[][]): ModelProvider => ({
    id: "rec",
    async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
      offeredNames.push((request.tools ?? []).map((tool) => tool.name));
      yield { type: "text", delta: "report" };
      yield { type: "done" };
    },
  });

  test('a `general` child (tools: "all") does not get it, from a parent that holds it', async () => {
    // Mutation: drop `SCENE3D_TOOL_NAME` from subagent.ts's "never a child" list → offered.
    const offeredNames: string[][] = [];
    const parent = buildAgent(config).tools;
    expect(parent.get(SCENE3D_TOOL_NAME)).toBeDefined();
    const { run } = createSubagentRunner({
      model: recording(offeredNames),
      env,
      tools: parent,
      types: BUILTIN_AGENT_TYPES,
    });
    await run({ description: "d", prompt: "go", type: "general" });
    expect(offeredNames[0]?.length).toBeGreaterThan(0);
    expect(offeredNames[0]).not.toContain(SCENE3D_TOOL_NAME);
    expect(offeredNames[0]).toContain("fs_read");
  });
});
