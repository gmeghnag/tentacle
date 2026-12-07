/**
 * sensors wiring (docs/feat/mobile-sensors-tools.md D1/T6): `sensor_status` and
 * `sensor_read` are registered only where a host passes the daemon's window
 * (`serve`), every session starts with them OFF unless `tools.enabled` names
 * them, and a pod/worker build (no option to pass) registers neither.
 * Mutation: drop the `options.sensors !== undefined` check → the worker build
 * gains both tools → red.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "@tentacle/config";
import type { SensorReader } from "@tentacle/core";
import { SENSOR_TOOL_NAMES, sensorsNoticeText } from "@tentacle/tools";
import { createServeAgent } from "../src/serve.ts";
import { buildAgent, createSkillScan } from "../src/wiring.ts";
import { workerAgentFactory } from "../src/worker.ts";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "sensors-wiring-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function configIn(over: Record<string, unknown> = {}) {
  const config = await loadConfig({
    configDir: join(dir, "config"),
    cwd: dir,
    scaffold: false,
    env: { HOME: dir, TENTACLE_MODEL_API_KEY: "k" },
  });
  return { ...config, ...over };
}

interface Built {
  readonly config: { tools: { get(n: string): unknown } };
  capabilities(): { disabledTools: readonly string[] };
}
const built = (agent: unknown): Built => agent as Built;
const registered = (agent: unknown): string[] =>
  SENSOR_TOOL_NAMES.filter((name) => built(agent).config.tools.get(name) !== undefined);

const reader: SensorReader = {
  hasSources: () => true,
  sources: () => [],
  batches: () => [],
};

describe("sensors D1: registration follows the host's option, never the config", () => {
  test("the worker (and so a pod) passes no window: neither tool exists", async () => {
    const wired = workerAgentFactory(await configIn(), {});
    expect(registered(wired.agent)).toEqual([]);
  });

  test("`serve` with the window registers both, OFF by default", async () => {
    const wired = buildAgent(await configIn(), { sensors: reader });
    expect(registered(wired.agent)).toEqual([...SENSOR_TOOL_NAMES]);
    const disabled = built(wired.agent).capabilities().disabledTools;
    for (const name of SENSOR_TOOL_NAMES) expect(disabled).toContain(name);
  });

  test("`tools.enabled.sensors: true` leaves them ON", async () => {
    const wired = buildAgent(await configIn({ toolsEnabled: { sensors: true } }), {
      sensors: reader,
    });
    const disabled = built(wired.agent).capabilities().disabledTools;
    for (const name of SENSOR_TOOL_NAMES) expect(disabled).not.toContain(name);
  });

  test("createServeAgent threads the daemon's window through", async () => {
    const wired = createServeAgent(
      await configIn(),
      {},
      createSkillScan(await configIn()),
      { cwd: dir },
      undefined,
      undefined,
      undefined,
      undefined,
      reader,
    );
    expect(registered(wired.agent)).toEqual([...SENSOR_TOOL_NAMES]);
  });
});

describe("sensors Q8: the notice follows the model's provider (wiring)", () => {
  const noticeOf = (agent: unknown): string | undefined =>
    (
      built(agent).config.tools.get("sensor_read") as
        | { offerNotice?: () => string | undefined }
        | undefined
    )?.offerNotice?.();

  test("a cloud anthropic endpoint (old shape) gets the notice naming the provider", async () => {
    const wired = buildAgent(await configIn({ baseURL: "https://api.anthropic.com" }), {
      sensors: reader,
    });
    expect(noticeOf(wired.agent)).toBe(sensorsNoticeText("anthropic"));
  });

  test("a local endpoint gets none", async () => {
    const wired = buildAgent(await configIn({ baseURL: "http://localhost:8080/v1" }), {
      sensors: reader,
    });
    expect(noticeOf(wired.agent)).toBeUndefined();
  });
});
