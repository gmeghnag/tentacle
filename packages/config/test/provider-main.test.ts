import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILENAME } from "../src/defaults.ts";
import { type LoadConfigOptions, type ModelResolver, loadConfig } from "../src/load.ts";
import { addressLabel, modelCatalogue, modelLabel } from "../src/models.ts";
import { FileConfigSchema } from "../src/schema.ts";

// A provider name as the MAIN model (docs/feat/model-providers-s3b.md S3-A).

let dir: string;
let configDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-provider-main-"));
  configDir = join(dir, "cfg");
  await mkdir(configDir, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const FILE = {
  providers: {
    openai: { baseURL: "https://api.openai.com/v1", apiKey: "${OPENAI_API_KEY}" },
    home: {
      baseURL: "http://127.0.0.1:11434/v1",
      contextWindow: 32000,
      models: { qwen: { id: "qwen3:8b", contextWindow: 8000 } },
    },
  },
  model: "home",
};

async function load(
  file: unknown,
  env: Record<string, string | undefined> = {},
  over: Partial<LoadConfigOptions> = {},
) {
  await writeFile(join(configDir, CONFIG_FILENAME), JSON.stringify(file), "utf8");
  return loadConfig({
    env: { HOME: dir, TENTACLE_NO_SKILLS: "1", ...env },
    configDir,
    cwd: "/launch",
    scaffold: false,
    ...over,
  });
}

/** A resolver that records what it was asked, and answers `answer`. */
function resolver(answer: Awaited<ReturnType<ModelResolver>>) {
  const asked: Parameters<ModelResolver>[0][] = [];
  const fn: ModelResolver = async (server) => {
    asked.push(server);
    return answer;
  };
  return { asked, fn };
}

describe("a provider name as the main model", () => {
  test("the file validates for the main model only", () => {
    expect(FileConfigSchema.safeParse(FILE).success).toBe(true);
    const title = FileConfigSchema.safeParse({ ...FILE, titleModel: "home" });
    expect(title.success).toBe(false);
    const sub = FileConfigSchema.safeParse({
      ...FILE,
      subagents: { types: { x: { model: "home" } } },
    });
    expect(sub.success).toBe(false);
  });

  test("nobody asks: the id is empty, the connection is the provider's, never the built-in server", async () => {
    const cfg = await load(FILE);
    expect(cfg.model).toBe("");
    expect(cfg.mainProvider).toBe("home");
    expect(cfg.baseURL).toBe("http://127.0.0.1:11434/v1");
    expect(cfg.contextWindow).toBe(32000);
    expect(cfg.baseURL).not.toContain("8080");
    expect(cfg.mainEntry).toBeUndefined();
  });

  test("the server's id is used, with the provider's shared limits", async () => {
    const r = resolver({ kind: "ok", ids: ["llama3"], id: "llama3" });
    const cfg = await load(FILE, {}, { resolveModel: r.fn });
    expect([cfg.model, cfg.mainProvider, cfg.contextWindow]).toEqual(["llama3", undefined, 32000]);
    expect(r.asked).toEqual([{ kind: "openai", baseURL: "http://127.0.0.1:11434/v1" }]);
    // How many the server listed rides along, for the one line the start says.
    expect([cfg.namedProvider, cfg.mainProviderModels]).toEqual(["home", 1]);
    const many = resolver({ kind: "ok", ids: ["a", "b", "c"], id: "a" });
    expect((await load(FILE, {}, { resolveModel: many.fn })).mainProviderModels).toBe(3);
    // An id typed over the file's provider: no provider chose it, no count.
    const typed = await load(FILE, {}, { resolveModel: many.fn, model: "typed-id" });
    expect(typed.mainProviderModels).toBeUndefined();
  });

  test("an id that is one of the provider's aliases runs as that alias, with its limits", async () => {
    const r = resolver({ kind: "ok", ids: ["qwen3:8b"] });
    const cfg = await load(FILE, {}, { resolveModel: r.fn });
    expect([cfg.model, cfg.mainEntry, cfg.contextWindow]).toEqual(["qwen3:8b", "qwen", 8000]);
  });

  test("no answer, or no model listed, leaves the id empty and says why", async () => {
    const down = await load(FILE, {}, { resolveModel: resolver({ kind: "unreachable" }).fn });
    expect([down.model, down.mainProvider, down.mainProviderAnswer]).toEqual([
      "",
      "home",
      "unreachable",
    ]);
    const none = await load(FILE, {}, { resolveModel: resolver({ kind: "ok", ids: [] }).fn });
    expect([none.model, none.mainProviderAnswer]).toEqual(["", "empty"]);
  });

  test("a pod daemon load asks nothing", async () => {
    const r = resolver({ kind: "ok", ids: ["x"], id: "x" });
    const cfg = await load(FILE, {}, { resolveModel: r.fn, podDaemon: true });
    expect(r.asked).toEqual([]);
    expect(cfg.model).toBe("");
  });

  test("TENTACLE_MODEL=<server id> is that id on the provider: nothing is asked, nothing is unknown", async () => {
    const r = resolver({ kind: "ok", ids: ["x"], id: "x" });
    const cfg = await load(FILE, { TENTACLE_MODEL: "my-id" }, { resolveModel: r.fn });
    expect([cfg.model, cfg.baseURL, cfg.mainProvider]).toEqual([
      "my-id",
      "http://127.0.0.1:11434/v1",
      undefined,
    ]);
    expect(r.asked).toEqual([]);
  });

  test("an exported but empty TENTACLE_MODEL is no id: the server is asked", async () => {
    const r = resolver({ kind: "ok", ids: ["x"], id: "x" });
    const cfg = await load(FILE, { TENTACLE_MODEL: "" }, { resolveModel: r.fn });
    expect(cfg.model).toBe("x");
    expect(r.asked.length).toBe(1);
  });

  test("an empty model on an old-shape file never starts asking", async () => {
    const r = resolver({ kind: "ok", ids: ["x"], id: "x" });
    const cfg = await load({ model: {} }, { TENTACLE_MODEL: "" }, { resolveModel: r.fn });
    expect(cfg.model).toBe("");
    expect(r.asked).toEqual([]);
    expect(cfg.mainProvider).toBeUndefined();
  });

  test("--model home and TENTACLE_MODEL=home name the provider; the word is never a model id", async () => {
    const other = { ...FILE, model: "openai", profiles: {} };
    const r = resolver({ kind: "ok", ids: ["llama3"], id: "llama3" });
    const flag = await load(other, { OPENAI_API_KEY: "k" }, { model: "home", resolveModel: r.fn });
    expect([flag.model, flag.baseURL]).toEqual(["llama3", "http://127.0.0.1:11434/v1"]);
    const env = await load(
      other,
      { OPENAI_API_KEY: "k", TENTACLE_MODEL: "home" },
      { resolveModel: r.fn },
    );
    expect(env.model).toBe("llama3");
    // the cloud key never went to home
    expect(r.asked.every((a) => a.apiKey === undefined)).toBe(true);
  });

  test("a changed server is refused: no key goes to it just to ask", async () => {
    const r = resolver({ kind: "ok", ids: ["x"], id: "x" });
    for (const name of ["TENTACLE_PROVIDER", "TENTACLE_MODEL_BASE_URL"]) {
      const value = name === "TENTACLE_PROVIDER" ? "anthropic" : "http://127.0.0.1:9/v1";
      await expect(load(FILE, { [name]: value }, { resolveModel: r.fn })).rejects.toThrow(
        `"home" is a provider name, and ${name} changes its server: set TENTACLE_MODEL too`,
      );
    }
    expect(r.asked).toEqual([]);
  });

  test("a ${VAR} key: sent to its own server, reported as interpolated; a missing one names the variable", async () => {
    const file = { ...FILE, model: "openai" };
    const r = resolver({ kind: "ok", ids: ["gpt-x"], id: "gpt-x" });
    const cfg = await load(file, { OPENAI_API_KEY: "sk-1" }, { resolveModel: r.fn });
    expect([cfg.apiKey, cfg.sources.apiKey, cfg.apiKeyVariable]).toEqual([
      "sk-1",
      "interpolated",
      "OPENAI_API_KEY",
    ]);
    expect(r.asked[0]?.apiKey).toBe("sk-1");
    r.asked.length = 0;
    await expect(load(file, {}, { resolveModel: r.fn })).rejects.toThrow(
      "openai needs OPENAI_API_KEY",
    );
    expect(r.asked).toEqual([]);
  });

  test("the key command runs once: for the question and for the run", async () => {
    const file = {
      providers: { home: { baseURL: "http://127.0.0.1:11434/v1", apiKeyCommand: "get-key" } },
      model: "home",
    };
    let runs = 0;
    const r = resolver({ kind: "ok", ids: ["x"], id: "x" });
    const cfg = await load(
      file,
      {},
      {
        resolveModel: r.fn,
        runCommand: async () => {
          runs++;
          return "from-command\n";
        },
      },
    );
    expect(runs).toBe(1);
    expect(r.asked[0]?.apiKey).toBe("from-command");
    expect(cfg.apiKey).toBe("from-command");
  });

  test("while the id is unknown the label and the /model list show the address, never the word home", async () => {
    const cfg = await load(FILE);
    expect(modelLabel(cfg)).toBe("127.0.0.1:11434");
    expect(modelCatalogue(cfg).start.model).toBe("127.0.0.1:11434");
    expect(addressLabel("not a url")).toBe("");
  });
});
