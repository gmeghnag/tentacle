/**
 * S5a (docs/feat/model-session-params.md D1): `temperature`, `topP` and
 * `reasoningEffort` are model-entry keys — on the main `model`, on an old-shape
 * `models.*` entry (inheriting the main value when unset, like `maxTokens`), and
 * on a new-shape provider model alias (which inherits nothing).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILENAME } from "../src/defaults.ts";
import { loadConfig } from "../src/load.ts";
import { withMainEntry } from "../src/models.ts";
import { FileConfigSchema } from "../src/schema.ts";

let dir: string;
let configDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "model-sampling-"));
  configDir = join(dir, "cfg");
  await mkdir(configDir, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function load(file: unknown, options: { model?: string; modelEntry?: true } = {}) {
  await writeFile(join(configDir, CONFIG_FILENAME), JSON.stringify(file), "utf8");
  return loadConfig({
    env: { HOME: dir, TENTACLE_NO_SKILLS: "1" },
    configDir,
    cwd: dir,
    scaffold: false,
    ...options,
  });
}

describe("the three sampling keys parse", () => {
  test("boundaries are accepted on the main model", () => {
    for (const model of [
      { temperature: 0 },
      { temperature: 2 },
      { topP: 0 },
      { topP: 1 },
      { reasoningEffort: "off" },
      { reasoningEffort: "high" },
    ]) {
      expect(FileConfigSchema.safeParse({ model }).success).toBe(true);
    }
  });

  test("out of range and an unknown level are refused", () => {
    for (const model of [
      { temperature: 2.1 },
      { temperature: -0.1 },
      { topP: 1.1 },
      { topP: -0.1 },
      { reasoningEffort: "max" },
    ]) {
      expect(FileConfigSchema.safeParse({ model }).success).toBe(false);
    }
  });
});

describe("the values reach the resolved model", () => {
  test("the main model's own values", async () => {
    const cfg = await load({
      model: {
        baseURL: "http://file/v1",
        model: "m",
        temperature: 0.3,
        topP: 0.9,
        reasoningEffort: "low",
      },
    });
    expect(cfg.temperature).toBe(0.3);
    expect(cfg.topP).toBe(0.9);
    expect(cfg.reasoningEffort).toBe("low");
  });

  test("an old-shape `models.*` entry carries its own, and inherits the main value when unset", async () => {
    const cfg = await load({
      model: {
        baseURL: "http://file/v1",
        model: "m",
        temperature: 0.3,
        topP: 0.9,
        reasoningEffort: "low",
      },
      models: {
        own: { temperature: 0.1 },
        inherited: { model: "x" },
      },
    });
    expect(cfg.models.own?.temperature).toBe(0.1);
    // Unset keys inherit the main entry, like `maxTokens`.
    expect(cfg.models.own?.topP).toBe(0.9);
    expect(cfg.models.inherited?.temperature).toBe(0.3);
    expect(cfg.models.inherited?.topP).toBe(0.9);
    expect(cfg.models.inherited?.reasoningEffort).toBe("low");
  });

  test("a new-shape provider alias carries its values and inherits nothing", async () => {
    const cfg = await load({
      providers: {
        home: {
          baseURL: "http://127.0.0.1:11434/v1",
          models: {
            qwen: { id: "qwen3:8b", temperature: 0.4, topP: 0.7, reasoningEffort: "medium" },
            plain: { id: "qwen3:32b" },
          },
        },
      },
      model: "qwen",
    });
    expect(cfg.models.qwen?.temperature).toBe(0.4);
    expect(cfg.models.qwen?.topP).toBe(0.7);
    expect(cfg.models.qwen?.reasoningEffort).toBe("medium");
    expect(cfg.models.plain?.temperature).toBeUndefined();
    expect(cfg.models.plain?.topP).toBeUndefined();
    expect(cfg.models.plain?.reasoningEffort).toBeUndefined();
  });
});

describe("the START model takes its entry's sampling values (withMainEntry)", () => {
  test("a new-shape alias start resolves the alias's values as the main ones", async () => {
    const cfg = await load({
      providers: {
        home: {
          baseURL: "http://127.0.0.1:11434/v1",
          models: {
            qwen: { id: "qwen3:8b", temperature: 0.3, topP: 0.9, reasoningEffort: "off" },
          },
        },
      },
      model: "qwen",
    });
    expect(cfg.mainEntry).toBe("qwen");
    expect(cfg.temperature).toBe(0.3);
    expect(cfg.topP).toBe(0.9);
    expect(cfg.reasoningEffort).toBe("off");
  });

  test("an old-shape entry start keeps the entry's own values, not the main model's", async () => {
    const cfg = await load(
      {
        model: {
          baseURL: "http://file/v1",
          model: "m",
          temperature: 0.3,
          topP: 0.9,
          reasoningEffort: "low",
        },
        models: { own: { model: "x", temperature: 0.1 } },
      },
      { model: "own", modelEntry: true },
    );
    expect(cfg.mainEntry).toBe("own");
    expect(cfg.temperature).toBe(0.1);
    // Unset on the entry, so it inherits the main value (like `maxTokens`).
    expect(cfg.topP).toBe(0.9);
    expect(cfg.reasoningEffort).toBe("low");
  });
});

describe("the five extra sampling keys (docs/feat/model-sampling-params.md)", () => {
  test("boundaries parse on `model`, `models.*` and `providers.*.models.*`", () => {
    const atBounds = {
      topK: 1,
      minP: 0,
      presencePenalty: -2,
      frequencyPenalty: 2,
      repetitionPenalty: 0.5,
    };
    expect(FileConfigSchema.safeParse({ model: atBounds }).success).toBe(true);
    expect(FileConfigSchema.safeParse({ model: atBounds, models: { a: atBounds } }).success).toBe(
      true,
    );
    expect(
      FileConfigSchema.safeParse({
        model: "qwen",
        providers: {
          home: {
            baseURL: "http://127.0.0.1:11434/v1",
            models: { qwen: { id: "q", ...atBounds } },
          },
        },
      }).success,
    ).toBe(true);
  });

  test("out of range and a non-integer topK are refused", () => {
    for (const model of [
      { topK: 0 },
      { topK: 2.5 },
      { minP: 1.5 },
      { minP: -0.1 },
      { presencePenalty: -3 },
      { presencePenalty: 2.1 },
      { frequencyPenalty: -3 },
      { frequencyPenalty: 2.1 },
      { repetitionPenalty: 0 },
      { repetitionPenalty: -1 },
    ]) {
      expect(FileConfigSchema.safeParse({ model }).success).toBe(false);
    }
  });

  test("an old-shape entry inherits the main values; a new-shape alias inherits none", async () => {
    const cfg = await load({
      model: {
        baseURL: "http://file/v1",
        model: "m",
        topK: 20,
        minP: 0.05,
        presencePenalty: 1.5,
        frequencyPenalty: 0.5,
        repetitionPenalty: 1.1,
      },
      models: {
        own: { topK: 40 },
        inherited: { model: "x" },
      },
    });
    expect(cfg.models.own?.topK).toBe(40);
    expect(cfg.models.own?.minP).toBe(0.05);
    expect(cfg.models.inherited?.presencePenalty).toBe(1.5);
    expect(cfg.models.inherited?.repetitionPenalty).toBe(1.1);

    const aliased = await load({
      providers: {
        home: {
          baseURL: "http://127.0.0.1:11434/v1",
          models: {
            qwen: { id: "qwen3:8b", topK: 20, presencePenalty: 1.5 },
            plain: { id: "qwen3:32b" },
          },
        },
      },
      model: "qwen",
    });
    expect(aliased.models.qwen?.topK).toBe(20);
    expect(aliased.models.qwen?.presencePenalty).toBe(1.5);
    expect(aliased.models.plain?.topK).toBeUndefined();
    expect(aliased.models.plain?.presencePenalty).toBeUndefined();
    // The start model (the alias) carries its own values.
    expect(aliased.topK).toBe(20);
    expect(aliased.presencePenalty).toBe(1.5);
  });

  test("withMainEntry takes the entry's values and drops the main model's", async () => {
    const cfg = await load({
      model: "qwen",
      providers: {
        home: {
          baseURL: "http://127.0.0.1:11434/v1",
          models: {
            qwen: { id: "qwen3:8b", topK: 20, minP: 0.05, presencePenalty: 1.5 },
            other: { id: "qwen3:32b", topK: 40 },
          },
        },
      },
    });
    expect(cfg.minP).toBe(0.05);
    const switched = withMainEntry(cfg, "other");
    expect(switched.mainEntry).toBe("other");
    expect(switched.topK).toBe(40);
    // A new-shape alias inherits nothing: the main model's penalties never
    // reach another model.
    expect(switched.minP).toBeUndefined();
    expect(switched.presencePenalty).toBeUndefined();
    expect(switched.frequencyPenalty).toBeUndefined();
    expect(switched.repetitionPenalty).toBeUndefined();
  });
});
