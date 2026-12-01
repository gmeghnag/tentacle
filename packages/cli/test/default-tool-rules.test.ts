/**
 * docs/feat/default-toolrules.md T3, docs/feat/default-prompt-fixes.md: the head
 * a real wiring (`loadConfig` + `buildAgent`) sends carries the default's "Use"
 * tool rules, each naming a tool the request actually offers, and the
 * environment block still comes last, right after "Working efficiently".
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatRequest, ModelProvider, StreamEvent } from "@tentacle/core";
import { type TentacleConfig, loadConfig } from "../src/config.ts";
import { buildAgent } from "../src/wiring.ts";

class RecordingModel implements ModelProvider {
  readonly id = "recording";
  readonly requests: ChatRequest[] = [];
  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(request);
    yield { type: "done" };
  }
}

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function load(file: Record<string, unknown> = {}): Promise<TentacleConfig> {
  const dir = await mkdtemp(join(tmpdir(), "toolrules-"));
  dirs.push(dir);
  const configDir = join(dir, "config");
  const cwd = join(dir, "my-project");
  await mkdir(configDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  await writeFile(join(configDir, "config.jsonc"), JSON.stringify(file));
  // Skills and AGENTS.md off: the head is the identity and the environment block.
  const env = { TENTACLE_NO_SKILLS: "1", TENTACLE_NO_AGENTS_MD: "1" };
  return loadConfig({ configDir, cwd, env });
}

/** The first request of one turn: its system head and the tools offered. */
async function firstRequest(config: TentacleConfig): Promise<ChatRequest> {
  const model = new RecordingModel();
  const { agent } = buildAgent(config, { modelOverride: model });
  for await (const _event of agent.run("s", [{ role: "user", content: "go" }])) {
    // drained
  }
  const request = model.requests[0];
  expect(request).toBeDefined();
  if (request === undefined) {
    throw new Error("no request was sent");
  }
  return request;
}

/** The `<rules>` block of a system head, as the rule lines name their tools. */
function ruleToolNames(head: string): string[] {
  const block = /<rules>\n([\s\S]*?)\n<\/rules>/.exec(head)?.[1] ?? "";
  return [...block.matchAll(/^- Use (\S+)/gm)].map((m) => m[1] as string);
}

describe("the default prompt's tool rules (docs/feat/default-toolrules.md T3)", () => {
  test('the "Use" rules name four tools, in order, and all are offered', async () => {
    const request = await firstRequest(await load());
    const head = String(request.messages[0]?.content);
    expect(request.messages[0]?.role).toBe("system");
    expect(ruleToolNames(head)).toEqual(["shell", "fs_read", "fs_multi_edit", "fs_write"]);
    const offered = (request.tools ?? []).map((tool) => tool.name);
    for (const name of ruleToolNames(head)) {
      expect(offered).toContain(name);
    }
  });

  test("the default prompt comes before the environment appendix", async () => {
    const config = await load();
    const head = String((await firstRequest(config)).messages[0]?.content);
    expect(head).toContain("reason only about the next step.\n\n<cwd>");
    expect(head.endsWith(`<platform>${process.platform}</platform>\n`)).toBe(true);
  });
});
