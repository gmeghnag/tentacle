import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILENAME, DEFAULT_CONTEXT_WINDOW } from "../src/defaults.ts";
import { ConfigError, loadConfig } from "../src/load.ts";
import { interpolateProviderKeys, lowerProviders } from "../src/providers.ts";
import { FileConfigSchema } from "../src/schema.ts";

let dir: string;
let configDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-providers-"));
  configDir = join(dir, "cfg");
  await mkdir(configDir, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const baseEnv = (
  extra: Record<string, string | undefined> = {},
): Record<string, string | undefined> => ({
  HOME: dir,
  TENTACLE_NO_SKILLS: "1",
  ...extra,
});

/** Write `config.jsonc` and load it: the path a person's file really takes. */
async function load(file: unknown, env: Record<string, string | undefined> = baseEnv()) {
  await writeFile(join(configDir, CONFIG_FILENAME), JSON.stringify(file), "utf8");
  return loadConfig({ env, configDir, cwd: "/launch", scaffold: false });
}

/** The messages a config file earns at validation (the start-up error's text). */
function issues(file: unknown): string[] {
  const parsed = FileConfigSchema.safeParse(file);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
}

/** The plan's own example (docs/feat/model-providers.md Context). */
const NEW_SHAPE = {
  providers: {
    anthropic: {
      provider: "anthropic",
      apiKey: "${ANTHROPIC_API_KEY}",
      models: { sonnet: { id: "claude-sonnet-5-5", input: ["text", "image"] } },
    },
    home: { baseURL: "http://127.0.0.1:11434/v1", models: { qwen: { id: "qwen3:8b" } } },
  },
  model: "sonnet",
  profiles: { local: { model: "qwen" } },
};

describe("the new shape loads", () => {
  test("main model, alias entries, providers and the key from ${VAR}", async () => {
    const cfg = await load(NEW_SHAPE, baseEnv({ ANTHROPIC_API_KEY: "sk-ant-x" }));

    expect(cfg.model).toBe("claude-sonnet-5-5");
    expect(cfg.provider).toBe("anthropic");
    expect(cfg.baseURL).toBe("https://api.anthropic.com/v1");
    expect(cfg.sources.apiKey).toBe("interpolated");
    expect(cfg.apiKeyVariable).toBe("ANTHROPIC_API_KEY");
    expect(cfg.apiKey).toBe("sk-ant-x");
    // The screen shows the alias, never the server id (D4).
    expect(cfg.mainEntry).toBe("sonnet");
    // Every provider is known, in use or not: its key file is hidden (D3).
    expect(Object.keys(cfg.providers).sort()).toEqual(["anthropic", "home"]);
    expect(cfg.providers.home?.models).toEqual(["qwen"]);
    expect(cfg.models.qwen?.model).toBe("qwen3:8b");
    expect(cfg.models.qwen?.baseURL).toBe("http://127.0.0.1:11434/v1");
  });

  test("an alias inherits NOTHING from the main model (the repro's trap)", async () => {
    const cfg = await load({
      providers: {
        anthropic: {
          provider: "anthropic",
          apiKey: "sk-x",
          models: { sonnet: { id: "claude-sonnet-5-5" } },
          contextWindow: 1_000_000,
          maxTokens: 64_000,
          images: true,
        },
        home: { baseURL: "http://127.0.0.1:11434/v1", models: { qwen: { id: "qwen3:8b" } } },
      },
      model: "sonnet",
    });

    const local = cfg.models.qwen;
    expect(local?.contextWindow).toBe(DEFAULT_CONTEXT_WINDOW);
    expect(local?.maxTokens).toBeUndefined();
    expect(local?.images).toBeUndefined();
    // The main model keeps what its provider states.
    expect(cfg.contextWindow).toBe(1_000_000);
    expect(cfg.maxTokens).toBe(64_000);
    expect(cfg.images).toBe(true);
  });

  test("a provider's limits reach its aliases, and an alias's own limit wins", async () => {
    const cfg = await load({
      providers: {
        home: {
          baseURL: "http://127.0.0.1:11434/v1",
          contextWindow: 32_768,
          models: { qwen: { id: "qwen3:8b" }, small: { id: "qwen3:1b", contextWindow: 8_192 } },
        },
      },
      model: "qwen",
    });

    expect(cfg.models.qwen?.contextWindow).toBe(32_768);
    expect(cfg.models.small?.contextWindow).toBe(8_192);
  });

  test("input: [text, image] reads as images: true", async () => {
    const cfg = await load({
      providers: {
        anthropic: {
          provider: "anthropic",
          apiKey: "sk-x",
          models: { sonnet: { id: "sonnet-id", input: ["text", "image"] } },
        },
      },
      model: "sonnet",
    });
    expect(cfg.images).toBe(true);
  });

  test("a profile names another alias, connection and all", async () => {
    const cfg = await load(NEW_SHAPE, baseEnv({ ANTHROPIC_API_KEY: "sk-ant-x" }));
    const local = await load(
      {
        ...NEW_SHAPE,
        profiles: { local: { model: "qwen" } },
      },
      baseEnv({ ANTHROPIC_API_KEY: "sk-ant-x" }),
    ).then(() =>
      loadConfig({
        env: baseEnv({ ANTHROPIC_API_KEY: "sk-ant-x" }),
        configDir,
        cwd: "/launch",
        scaffold: false,
        profile: "local",
      }),
    );

    // The base file itself is untouched by a profile run.
    expect(cfg.model).toBe("claude-sonnet-5-5");
    expect(local.model).toBe("qwen3:8b");
    expect(local.baseURL).toBe("http://127.0.0.1:11434/v1");
    expect(local.mainEntry).toBe("qwen");
  });

  test("an old-shape entry still inherits the main model's limits", async () => {
    // The old shape must not move (D2): an own-connection entry inherits.
    const cfg = await load({
      model: {
        provider: "anthropic",
        apiKey: "sk-x",
        model: "claude-sonnet-5-5",
        maxTokens: 64_000,
        images: true,
      },
      models: { local: { baseURL: "http://127.0.0.1:11434/v1", model: "qwen3:8b" } },
    });
    expect(cfg.models.local?.maxTokens).toBe(64_000);
    expect(cfg.models.local?.images).toBe(true);
    expect(cfg.providers).toEqual({});
  });
});

describe("the shape's rules name the exact keys", () => {
  const providerModels = { sonnet: { id: "sonnet-id" } };

  test("a duplicate alias names both places", () => {
    expect(
      issues({
        providers: {
          home: { baseURL: "http://127.0.0.1:1/v1", models: { qwen: { id: "a" } } },
          work: { baseURL: "http://127.0.0.1:2/v1", models: { qwen: { id: "b" } } },
        },
        model: "qwen",
      }),
    ).toContain('alias "qwen" is defined in both providers.home.models and providers.work.models');
  });

  test("an alias and a provider cannot share a name", () => {
    expect(
      issues({
        providers: {
          home: { baseURL: "http://127.0.0.1:1/v1", models: { qwen: { id: "a" } } },
          work: { baseURL: "http://127.0.0.1:2/v1", models: { work: { id: "b" } } },
        },
        model: "qwen",
      }),
    ).toContain(
      '"work" is both a provider name and an alias: rename one (a model is named by alias only)',
    );
  });

  test("mixing the two shapes names the key to remove", () => {
    const both = issues({
      providers: { home: { baseURL: "http://127.0.0.1:1/v1" } },
      model: "home",
      models: { fast: { model: "x" } },
    });
    expect(both).toContain("this file mixes the two config shapes: remove models");
    const objectModel = issues({
      providers: { home: { baseURL: "http://127.0.0.1:1/v1" } },
      model: { model: "x" },
    });
    expect(objectModel).toContain("this file mixes the two config shapes: remove model");
    const inProfile = issues({
      providers: { home: { baseURL: "http://127.0.0.1:1/v1", models: { qwen: { id: "a" } } } },
      model: "qwen",
      profiles: { local: { model: { model: "x" } } },
    });
    expect(inProfile).toContain(
      "profiles.local: this file mixes the two config shapes: remove model",
    );
  });

  test("a provider file needs a model", () => {
    expect(issues({ providers: { home: { baseURL: "http://127.0.0.1:1/v1" } } })).toContain(
      'providers: set "model" to a model alias',
    );
  });

  test("`default` is reserved, for a provider and for an alias", () => {
    expect(
      issues({
        providers: { default: { baseURL: "http://127.0.0.1:1/v1", models: { a: { id: "a" } } } },
        model: "a",
      }).join("\n"),
    ).toContain('"default" is a reserved name');
    expect(
      issues({
        providers: { home: { baseURL: "http://127.0.0.1:1/v1", models: { default: { id: "a" } } } },
        model: "default",
      }).join("\n"),
    ).toContain('"default" is a reserved name');
  });

  test("an unknown alias names what exists; a provider as the main model is allowed", () => {
    expect(
      issues({
        providers: {
          anthropic: { provider: "anthropic", apiKey: "k", models: providerModels },
          home: { baseURL: "http://127.0.0.1:1/v1" },
        },
        model: "snt",
      }),
    ).toContain('model: "snt" is not a model alias (defined: sonnet)');
    expect(
      issues({
        providers: {
          anthropic: { provider: "anthropic", apiKey: "k", models: providerModels },
          home: { baseURL: "http://127.0.0.1:1/v1" },
        },
        model: "home",
      }),
    ).toEqual([]);
  });

  test("titleModel and the sub-agent names are checked against the aliases", () => {
    const base = {
      providers: { anthropic: { provider: "anthropic", apiKey: "k", models: providerModels } },
      model: "sonnet",
    };
    expect(issues({ ...base, titleModel: "haiku" })).toContain(
      'titleModel: "haiku" is not a model alias (defined: sonnet)',
    );
    expect(issues({ ...base, subagents: { types: { helper: { model: "haiku" } } } })).toContain(
      'subagents.types.helper.model: "haiku" is not a model alias (defined: sonnet)',
    );
    expect(issues({ ...base, subagents: { selectableModels: ["haiku"] } })).toContain(
      'subagents.selectableModels: "haiku" is not a model alias (defined: sonnet)',
    );
    const profile = issues({ ...base, profiles: { local: { model: "haiku" } } });
    expect(profile).toContain(
      'profiles.local: model: "haiku" is not a model alias (defined: sonnet)',
    );
  });

  test("two key forms, and images beside input, on one level", () => {
    expect(
      issues({
        providers: {
          home: {
            baseURL: "http://127.0.0.1:1/v1",
            apiKey: "k",
            apiKeyCommand: "pass show x",
            models: { a: { id: "a" } },
          },
        },
        model: "a",
      }),
    ).toContain('providers.home: set either "apiKey" or "apiKeyCommand", not both');
    expect(
      issues({
        providers: {
          home: {
            baseURL: "http://127.0.0.1:1/v1",
            images: true,
            input: ["text"],
            models: { a: { id: "a" } },
          },
        },
        model: "a",
      }),
    ).toContain('providers.home: set either "images" or "input", not both');
    // The rule holds for the old shape's levels too.
    expect(issues({ model: { model: "x", images: false, input: ["text"] } })).toContain(
      'model: set either "images" or "input", not both',
    );
  });

  test("input must contain text", () => {
    expect(
      issues({
        providers: {
          home: { baseURL: "http://127.0.0.1:1/v1", input: ["image"], models: { a: { id: "a" } } },
        },
        model: "a",
      }).join("\n"),
    ).toContain('input: must contain "text"');
  });
});

describe("keys: ${VAR}, missing, unused, literal", () => {
  const withKey = (key: string) => ({
    providers: {
      anthropic: {
        provider: "anthropic",
        apiKey: key,
        models: { sonnet: { id: "claude-sonnet-5-5" } },
      },
    },
    model: "sonnet",
  });

  test("a set variable becomes the key in memory; the file is untouched", async () => {
    await writeFile(
      join(configDir, CONFIG_FILENAME),
      JSON.stringify(withKey("${ANTHROPIC_API_KEY}")),
      "utf8",
    );
    const cfg = await loadConfig({
      env: baseEnv({ ANTHROPIC_API_KEY: "sk-ant-x" }),
      configDir,
      cwd: "/launch",
      scaffold: false,
    });
    expect(cfg.apiKey).toBe("sk-ant-x");
    expect(cfg.sources.apiKey).toBe("interpolated");
    expect(await readFile(join(configDir, CONFIG_FILENAME), "utf8")).toContain(
      "${ANTHROPIC_API_KEY}",
    );
  });

  test("a missing variable stops a run that uses the provider, naming only the NAME", async () => {
    await writeFile(
      join(configDir, CONFIG_FILENAME),
      JSON.stringify(withKey("${ANTHROPIC_API_KEY}")),
      "utf8",
    );
    const failure = loadConfig({ env: baseEnv(), configDir, cwd: "/launch", scaffold: false });
    await expect(failure).rejects.toThrow("anthropic needs ANTHROPIC_API_KEY");
    // An empty variable is the same as a missing one.
    const empty = loadConfig({
      env: baseEnv({ ANTHROPIC_API_KEY: "" }),
      configDir,
      cwd: "/launch",
      scaffold: false,
    });
    await expect(empty).rejects.toThrow(ConfigError);
  });

  test("the message offers a profile that would work", async () => {
    await writeFile(
      join(configDir, CONFIG_FILENAME),
      JSON.stringify({
        providers: {
          anthropic: {
            provider: "anthropic",
            apiKey: "${ANTHROPIC_API_KEY}",
            models: { sonnet: { id: "claude-sonnet-5-5" } },
          },
          home: { baseURL: "http://127.0.0.1:11434/v1", models: { qwen: { id: "qwen3:8b" } } },
        },
        model: "sonnet",
        profiles: { local: { model: "qwen" } },
      }),
      "utf8",
    );
    await expect(
      loadConfig({ env: baseEnv(), configDir, cwd: "/launch", scaffold: false }),
    ).rejects.toThrow("anthropic needs ANTHROPIC_API_KEY (or start with --profile local)");
  });

  test("a provider the run does not use costs no stop, and keeps no key", async () => {
    const cfg = await load({
      providers: {
        home: { baseURL: "http://127.0.0.1:11434/v1", models: { qwen: { id: "qwen3:8b" } } },
        anthropic: {
          provider: "anthropic",
          apiKey: "${ANTHROPIC_API_KEY}",
          models: { sonnet: { id: "claude-sonnet-5-5" } },
        },
      },
      model: "qwen",
    });
    expect(cfg.models.sonnet?.apiKey).toBeUndefined();
    // The source still says WHY there is none, so a relay can answer `unavailable`.
    expect(cfg.models.sonnet?.apiKeySource).toBe("interpolated");
    expect(cfg.models.sonnet?.apiKeyVariable).toBe("ANTHROPIC_API_KEY");
  });

  test("an old-shape apiKey stays literal", async () => {
    const cfg = await load({
      model: { apiKey: "${ANTHROPIC_API_KEY}", model: "claude-sonnet-5-5" },
    });
    expect(cfg.apiKey).toBe("${ANTHROPIC_API_KEY}");
    expect(cfg.sources.apiKey).toBe("file");
  });

  test("a pod load runs no provider command, with or without the flag", async () => {
    const commands: string[] = [];
    const runCommand = (command: string) => {
      commands.push(command);
      return Promise.resolve("key");
    };
    await writeFile(
      join(configDir, CONFIG_FILENAME),
      JSON.stringify({
        providers: {
          home: {
            baseURL: "http://127.0.0.1:11434/v1",
            apiKeyCommand: "pass show home",
            models: { qwen: { id: "qwen3:8b" } },
          },
          other: {
            baseURL: "http://127.0.0.1:2/v1",
            apiKeyCommand: "pass show other",
            models: { o: { id: "o" } },
          },
        },
        model: "qwen",
      }),
      "utf8",
    );
    await loadConfig({
      env: baseEnv(),
      configDir,
      cwd: "/launch",
      scaffold: false,
      podDaemon: true,
      otherProviderKeys: true,
      runCommand,
    });
    expect(commands).toEqual([]);
  });

  test("an unused provider's command runs only where /model works, and never stops the start", async () => {
    const commands: string[] = [];
    const runCommand = (command: string) => {
      commands.push(command);
      return command === "pass show other"
        ? Promise.reject(new Error("no such entry"))
        : Promise.resolve("home-key");
    };
    const file = {
      providers: {
        home: {
          baseURL: "http://127.0.0.1:11434/v1",
          apiKeyCommand: "pass show home",
          models: { qwen: { id: "qwen3:8b" } },
        },
        other: {
          baseURL: "http://127.0.0.1:2/v1",
          apiKeyCommand: "pass show other",
          models: { o: { id: "o" } },
        },
      },
      model: "qwen",
    };
    await writeFile(join(configDir, CONFIG_FILENAME), JSON.stringify(file), "utf8");
    // Without the flag a provider nobody uses costs no command.
    await loadConfig({ env: baseEnv(), configDir, cwd: "/launch", scaffold: false, runCommand });
    expect(commands).toEqual(["pass show home"]);
    commands.length = 0;
    // With it, both run, and the unused one's failure leaves it keyless.
    const cfg = await loadConfig({
      env: baseEnv(),
      configDir,
      cwd: "/launch",
      scaffold: false,
      otherProviderKeys: true,
      runCommand,
    });
    expect(commands.sort()).toEqual(["pass show home", "pass show other"]);
    expect(cfg.apiKey).toBe("home-key");
    expect(cfg.models.o?.apiKey).toBeUndefined();
  });
});

describe("--model reads an alias", () => {
  test("an alias becomes the run's main model", async () => {
    await writeFile(join(configDir, CONFIG_FILENAME), JSON.stringify(NEW_SHAPE), "utf8");
    const cfg = await loadConfig({
      env: baseEnv({ ANTHROPIC_API_KEY: "sk-ant-x" }),
      configDir,
      cwd: "/launch",
      scaffold: false,
      model: "qwen",
      modelEntry: true,
    });
    expect(cfg.model).toBe("qwen3:8b");
    expect(cfg.mainEntry).toBe("qwen");
  });
});

describe("how a model is chosen from the command line and the environment", () => {
  const loadWith = async (
    env: Record<string, string | undefined>,
    over: { model?: string; file?: unknown } = {},
  ) => {
    await writeFile(
      join(configDir, CONFIG_FILENAME),
      JSON.stringify(over.file ?? NEW_SHAPE),
      "utf8",
    );
    return loadConfig({
      env: baseEnv(env),
      configDir,
      cwd: "/launch",
      scaffold: false,
      ...(over.model !== undefined ? { model: over.model } : {}),
    });
  };

  test("--model <alias> needs only THAT provider's key", async () => {
    // Mutation: choose after lowering → the main provider's missing key stops it.
    const cfg = await loadWith({}, { model: "qwen" });
    expect([cfg.model, cfg.baseURL]).toEqual(["qwen3:8b", "http://127.0.0.1:11434/v1"]);
  });

  test("--model <alias> never carries the environment's key or server to another", async () => {
    const cfg = await loadWith(
      { TENTACLE_MODEL_API_KEY: "env-key", TENTACLE_MODEL_BASE_URL: "http://127.0.0.1:9/v1" },
      { model: "qwen" },
    );
    expect(cfg.apiKey).toBeUndefined();
    expect(cfg.baseURL).toBe("http://127.0.0.1:11434/v1");
  });

  test("TENTACLE_MODEL reads an alias too, and --model beats it", async () => {
    expect((await loadWith({ TENTACLE_MODEL: "qwen" })).mainEntry).toBe("qwen");
    const cfg = await loadWith({ TENTACLE_MODEL: "sonnet" }, { model: "qwen" });
    expect(cfg.mainEntry).toBe("qwen");
  });

  test("a provider name is the provider's own model; any other text is an id on the main server", async () => {
    const named = await loadWith({}, { model: "home" });
    expect([named.model, named.baseURL, named.mainProvider]).toEqual([
      "",
      "http://127.0.0.1:11434/v1",
      "home",
    ]);
    const cfg = await loadWith({ ANTHROPIC_API_KEY: "k" }, { model: "claude-x" });
    expect([cfg.model, cfg.baseURL]).toEqual(["claude-x", "https://api.anthropic.com/v1"]);
    expect(cfg.mainEntry).toBeUndefined();
  });

  test("another setting from the environment drops the alias from the screen", async () => {
    for (const name of ["TENTACLE_MODEL_API_KEY", "TENTACLE_MODEL_BASE_URL"]) {
      const value = name.endsWith("URL") ? "http://127.0.0.1:9/v1" : "k";
      const cfg = await loadWith({ ANTHROPIC_API_KEY: "k", [name]: value });
      expect(cfg.mainEntry).toBeUndefined();
    }
  });

  test("an alias with no providers in the file is refused, at the top and in a profile", () => {
    expect(issues({ model: "sonnet" })[0]).toContain('defines no "providers"');
    expect(issues({ profiles: { p: { model: "sonnet" } } })[0]).toContain("profiles.p.model");
  });

  test("the old format is noticed; the first-run file and the new format are not", async () => {
    expect((await loadWith({}, { file: { model: { model: "x" } } })).oldShape).toBe(true);
    expect((await loadWith({}, { file: { model: {} } })).oldShape).toBeUndefined();
    expect((await loadWith({ ANTHROPIC_API_KEY: "k" })).oldShape).toBeUndefined();
  });
});

describe("one key command for a used and an unused alias", () => {
  test("its failure still stops the start, whatever the alias is called", async () => {
    // Mutation: let the first name own the command → the unused alias hides it.
    await writeFile(
      join(configDir, CONFIG_FILENAME),
      JSON.stringify({
        providers: {
          home: { baseURL: "http://127.0.0.1:1/v1", models: { zmain: { id: "z" } } },
          cloud: {
            baseURL: "http://127.0.0.1:2/v1",
            apiKeyCommand: "fails",
            models: { aunused: { id: "a" }, title: { id: "t" } },
          },
        },
        model: "zmain",
        titleModel: "title",
      }),
      "utf8",
    );
    const failure = loadConfig({
      env: baseEnv(),
      configDir,
      cwd: "/launch",
      scaffold: false,
      otherProviderKeys: true,
      runCommand: () => Promise.reject(new ConfigError("apiKeyCommand failed")),
    });
    await expect(failure).rejects.toThrow("models.title.apiKeyCommand failed");
  });
});

describe("interpolateProviderKeys and lowerProviders stay pure", () => {
  test("the input file is never mutated", () => {
    const file = FileConfigSchema.parse(withShape());
    const before = JSON.stringify(file);
    const out = interpolateProviderKeys(file, { ANTHROPIC_API_KEY: "sk-x" });
    expect(JSON.stringify(file)).toBe(before);
    expect(out.file.providers?.anthropic?.apiKey).toBe("sk-x");
    expect(out.keys.anthropic).toEqual({ variable: "ANTHROPIC_API_KEY", value: "sk-x" });
    const lowered = lowerProviders(out.file, out.keys);
    expect(JSON.stringify(file)).toBe(before);
    expect(lowered.mainEntry).toBe("sonnet");
    expect(lowered.limitsSet.sonnet).toEqual(["images"]);
  });
});

function withShape() {
  return {
    providers: {
      anthropic: {
        provider: "anthropic",
        apiKey: "${ANTHROPIC_API_KEY}",
        models: { sonnet: { id: "claude-sonnet-5-5", input: ["text", "image"] } },
      },
    },
    model: "sonnet",
  };
}
