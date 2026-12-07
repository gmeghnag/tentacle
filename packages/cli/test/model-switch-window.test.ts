/**
 * The `/model` switch forwards the output cap and the server-window probe of the
 * CURRENT target (docs/feat/context-exhaustion-s2.md Tests 4).
 */
import { describe, expect, test } from "bun:test";
import type { ModelProvider } from "@tentacle/core";
import type { TentacleConfig } from "../src/config.ts";
import { createModelSwitch } from "../src/model-provider.ts";

function fake(id: string, cap: number | undefined, server: number | undefined): ModelProvider {
  return {
    id,
    ...(cap !== undefined ? { maxOutputTokens: cap } : {}),
    ...(server !== undefined ? { serverContextWindow: async () => server } : {}),
    async *stream() {},
  };
}

describe("createModelSwitch forwards the window members", () => {
  test("the start target's, then the selected target's", async () => {
    const config = {
      model: "main",
      contextWindow: 115_000,
      baseURL: "http://x",
      mainEntry: undefined,
      models: { small: { model: "small-id", contextWindow: 32_000 } },
    } as unknown as Pick<
      TentacleConfig,
      "model" | "contextWindow" | "models" | "baseURL" | "mainEntry"
    >;
    const other = fake("small", 4096, 30_000);
    const sw = createModelSwitch(config, fake("main", 32_768, 130_048), {
      forEntry: () => other,
      forId: () => other,
      forDiscovered: () => {
        throw new Error("unused");
      },
    });
    expect(sw.provider.maxOutputTokens).toBe(32_768);
    expect(await sw.provider.serverContextWindow?.()).toBe(130_048);
    sw.select("small");
    expect(sw.provider.maxOutputTokens).toBe(4096);
    expect(await sw.provider.serverContextWindow?.()).toBe(30_000);
  });

  test("a target without them → undefined", async () => {
    const config = {
      model: "main",
      contextWindow: 1000,
      baseURL: "http://x",
      mainEntry: undefined,
      models: {},
    } as unknown as Pick<
      TentacleConfig,
      "model" | "contextWindow" | "models" | "baseURL" | "mainEntry"
    >;
    const bare = fake("main", undefined, undefined);
    const sw = createModelSwitch(config, bare, {
      forEntry: () => bare,
      forId: () => bare,
      forDiscovered: () => {
        throw new Error("unused");
      },
    });
    expect(sw.provider.maxOutputTokens).toBeUndefined();
    expect(await sw.provider.serverContextWindow?.()).toBeUndefined();
  });
});
