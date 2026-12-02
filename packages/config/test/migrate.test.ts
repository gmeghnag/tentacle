import { describe, expect, test } from "bun:test";
import { migrationDifferences, planMigration } from "../src/migrate.ts";
import { type FileConfig, FileConfigSchema } from "../src/schema.ts";

type Planned = Extract<ReturnType<typeof planMigration>, { kind: "plan" }>;

function plan(file: unknown): Planned & { config: FileConfig } {
  const result = planMigration(typeof file === "string" ? file : JSON.stringify(file, null, 2));
  if (result.kind !== "plan") {
    throw new Error(`expected a plan, got ${JSON.stringify(result)}`);
  }
  return { ...result, config: FileConfigSchema.parse(result.after) };
}

/** Shaped like the owner's file: the home model three times, the others twice. */
const OWNER = {
  model: {
    baseURL: "http://192.168.1.50:30000/v1",
    model: "qwen3.8",
    contextWindow: 262_144,
    images: true,
    autoTitle: true,
    titleModel: "qwen3.8",
  },
  models: {
    haiku: {
      provider: "anthropic",
      baseURL: "https://api.anthropic.com/v1",
      model: "claude-haiku-5-5",
      apiKeyCommand: "cat ~/keys/anthropic",
      description: "small and fast",
      contextWindow: 200_000,
      maxTokens: 32_000,
    },
    deepseek: {
      baseURL: "https://api.deepseek.com/v1",
      model: "deepseek-v4",
      apiKeyCommand: "cat ~/keys/deepseek",
      contextWindow: 128_000,
      images: false,
    },
    home: { model: "qwen3.8" },
  },
  subagents: { types: { general: { model: "haiku" } }, selectableModels: ["haiku", "home"] },
  profiles: {
    local: {
      model: {
        baseURL: "http://192.168.1.50:30000/v1",
        model: "qwen3.8",
        contextWindow: 262_144,
        images: true,
      },
    },
    work: {
      model: {
        baseURL: "https://api.deepseek.com/v1",
        model: "deepseek-v4",
        apiKeyCommand: "cat ~/keys/deepseek",
        contextWindow: 128_000,
        images: false,
      },
      models: {
        haiku: {
          provider: "anthropic",
          baseURL: "https://api.anthropic.com/v1",
          model: "claude-haiku-5-5",
          apiKeyCommand: "cat ~/keys/anthropic",
          description: "small and fast",
          contextWindow: 200_000,
          maxTokens: 32_000,
        },
      },
      subagents: { types: { explore: { model: "haiku" } } },
    },
  },
};

describe("planMigration", () => {
  test("a file like the owner's: each server and each model is said once", () => {
    const { config } = plan(OWNER);
    const servers = Object.values(config.providers ?? {}).map((p) => p.baseURL ?? "anthropic");
    expect([...servers].sort()).toEqual([
      "anthropic",
      "http://192.168.1.50:30000/v1",
      "https://api.deepseek.com/v1",
    ]);
    expect(config.model).toBe("home");
    expect(config.models).toBeUndefined();
    expect(config.profiles?.local?.model).toBeUndefined();
    expect(config.profiles?.work?.model).toBe("deepseek");
    expect(config.profiles?.work?.models).toBeUndefined();
    expect(config.autoTitle).toBe(true);
    expect(config.titleModel).toBe("home");
  });

  test("inherited limits are written out, and images becomes input", () => {
    const { config } = plan({
      model: { model: "big", apiKey: "k", maxTokens: 64_000, images: true },
      models: { small: { model: "little" } },
    });
    const models = Object.assign(
      {},
      ...Object.values(config.providers ?? {}).map((p) => p.models ?? {}),
    );
    expect(models.small).toEqual({ id: "little", maxTokens: 64_000, input: ["text", "image"] });
    expect(plan({ model: { model: "x", images: false } }).text).toContain('"text"');
  });

  test("the old and the new file behave the same, checked on the written text", () => {
    const { config } = plan(OWNER);
    expect(migrationDifferences(FileConfigSchema.parse(OWNER), config)).toEqual([]);
  });

  test("one entry name meaning two models in two profiles becomes two aliases", () => {
    const { config, renamed } = plan({
      model: { model: "main", apiKey: "k" },
      models: { fast: { model: "fast-a" } },
      subagents: { types: { general: { model: "fast" } }, selectableModels: ["fast"] },
      profiles: { other: { models: { fast: { model: "fast-b" } } } },
    });
    expect(renamed).toEqual([{ from: "fast", to: "fast-2" }]);
    expect(config.subagents?.types?.general?.model).toBe("fast");
    expect(config.profiles?.other?.subagents?.types?.general?.model).toBe("fast-2");
    expect(config.profiles?.other?.subagents?.selectableModels).toEqual(["fast-2"]);
  });

  test("two keys on one server are two providers; an alias keeps its name first", () => {
    const { config } = plan({
      model: { baseURL: "https://api.acme.com/v1", model: "a", apiKey: "k1" },
      models: { acme: { baseURL: "https://api.acme.com/v1", model: "b", apiKey: "k2" } },
    });
    expect(Object.keys(config.providers ?? {}).sort()).toEqual(["acme-2", "acme-3"]);
    expect(config.model).toBe("a");
    expect(
      Object.values(config.providers ?? {})
        .map((p) => p.apiKey)
        .sort(),
    ).toEqual(["k1", "k2"]);
  });

  test("an entry named `default`, and a model id `default`, get a legal name", () => {
    const { config, renamed } = plan({
      model: { apiKey: "k" },
      models: { default: { model: "x" } },
    });
    expect(renamed.map((r) => r.from)).toEqual(["default"]);
    expect(config.model).not.toBe("default");
  });

  test("a title model is an id on the profile's own server, as before", () => {
    const { config } = plan({
      model: { baseURL: "http://localhost:1/v1", model: "a", titleModel: "t" },
      profiles: { cloud: { model: { baseURL: "https://api.acme.com/v1", model: "b" } } },
    });
    expect(config.titleModel).toBe("t");
    // The old profile kept the id `t` and sent it to ITS server: a second alias.
    expect(config.profiles?.cloud?.titleModel).toBe("t-2");
    expect(config.providers?.acme?.models?.["t-2"]?.id).toBe("t");
  });

  test("comments outside the rewritten parts stay", () => {
    const { text, hasComments } = plan(
      '{\n  // keep me\n  "maxIterations": 8,\n  "model": { "model": "x" /* gone */ }\n}\n',
    );
    expect(text).toContain("// keep me");
    expect(text).not.toContain("gone");
    expect(hasComments).toBe(true);
  });

  test("nothing to do: the first-run file, an empty file, the new shape", () => {
    expect(planMigration('{ "model": {} }').kind).toBe("nothing");
    expect(planMigration("").kind).toBe("nothing");
    expect(planMigration(plan(OWNER).text).kind).toBe("nothing");
  });

  test("a key that looks like ${VAR} would change meaning: refused, value not shown", () => {
    const refused = planMigration('{ "model": { "model": "x", "apiKey": "${MY_KEY}" } }');
    expect(refused.kind).toBe("refused");
    expect(JSON.stringify(refused)).toContain("main model");
    expect(JSON.stringify(refused)).not.toContain("MY_KEY");
  });

  test("a broken file is refused", () => {
    expect(planMigration('{ "model": ').kind).toBe("refused");
    expect(planMigration('{ "model": { "nope": 1 } }').kind).toBe("refused");
  });
});

describe("migrationDifferences is the safety net", () => {
  const before = FileConfigSchema.parse(OWNER);
  /** The migrated file with one thing changed. */
  const broken = (change: (file: FileConfig) => void): string[] => {
    const file = structuredClone(plan(OWNER).config);
    change(file);
    return migrationDifferences(before, file);
  };
  const model = (file: FileConfig, alias: string) =>
    Object.values(file.providers ?? {}).find((p) => p.models?.[alias])?.models?.[alias];

  test("one lost limit is found, and named by place", () => {
    const found = broken((file) => {
      const haiku = model(file, "haiku");
      if (haiku) {
        haiku.maxTokens = undefined;
      }
    });
    expect(found).toContain("the base settings: sub-agent models");
    expect(found).toContain("profile local: sub-agent models");
    // `work` has its own alias: there the old entry took `images: false` from
    // another main model, and a different limit is a different model.
    expect(found.some((line) => line.startsWith("profile work"))).toBe(false);
  });

  test("another key, another server, another id, other titles", () => {
    expect(
      broken((file) => {
        for (const provider of Object.values(file.providers ?? {})) {
          if (provider.apiKeyCommand?.includes("deepseek")) {
            provider.apiKeyCommand = "cat ~/keys/other";
          }
        }
      }),
    ).toContain("profile work: main model");
    expect(
      broken((file) => {
        const home = model(file, "home");
        if (home) {
          home.id = "other";
        }
      }),
    ).toContain("the base settings: main model");
    expect(
      broken((file) => {
        file.autoTitle = false;
      }),
    ).toContain("the base settings: automatic titles");
    expect(
      broken((file) => {
        file.titleModel = "haiku";
      }),
    ).toContain("the base settings: title model");
  });
});

/** A keyless main model, and an entry on the same server. */
const KEYLESS = JSON.stringify({
  model: { baseURL: "https://llm.example.com/v1", model: "big" },
  models: { fast: { model: "small" } },
});

describe("planMigration and the environment's connection (review round 1, 2)", () => {
  test.each([
    ["TENTACLE_MODEL_API_KEY", "sk-env"],
    ["TENTACLE_MODEL_BASE_URL", "https://other.example.com/v1"],
  ])("%s reaching an inheriting entry today refuses the migration", (name, value) => {
    const result = planMigration(KEYLESS, { [name]: value });
    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.error).toContain(name);
      expect(result.details).toContain("the base settings: one of the models");
      expect(JSON.stringify(result)).not.toContain(value);
    }
  });

  test("the variable changes nothing when no entry inherits: the file never holds it", () => {
    const result = planMigration('{ "model": { "model": "big" } }', {
      TENTACLE_MODEL_API_KEY: "sk-env",
      TENTACLE_MODEL_BASE_URL: "https://other.example.com/v1",
    });
    expect(result.kind).toBe("plan");
    expect(JSON.stringify(result)).not.toContain("sk-env");
    expect(JSON.stringify(result)).not.toContain("other.example.com");
  });

  test("the plan names the aliases a keyless main model's variable will not reach", () => {
    expect(plan(KEYLESS).keyless).toEqual(["fast"]);
    expect(plan('{ "model": { "model": "big" } }').keyless).toEqual([]);
    expect(plan(OWNER).keyless).toEqual([]);
  });
});
