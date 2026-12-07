/**
 * The daemon's own discovery (docs/feat/model-providers-s2.md D1) and the
 * discovered pick's provider (D3): states, keys per provider, reuse,
 * single-flight, and a dead server never hiding the others.
 */
import { describe, expect, test } from "bun:test";
import type { LoweredProvider, TentacleConfig } from "@tentacle/config";
import type { CreateModelProviderOptions } from "@tentacle/providers";
import { createModelDiscovery } from "../src/model-discovery.ts";
import { createModelProviders, createModelSwitch } from "../src/model-provider.ts";

const lowered = (over: Partial<LoweredProvider> & Pick<LoweredProvider, "name" | "baseURL">) =>
  ({
    provider: "openai",
    models: [],
    apiKeySource: "none",
    ...over,
  }) as LoweredProvider;

const PROVIDERS: Record<string, LoweredProvider> = {
  home: lowered({ name: "home", baseURL: "http://127.0.0.1:11434/v1" }),
  work: lowered({
    name: "work",
    baseURL: "http://10.0.0.5:8080/v1",
    apiKeySource: "file",
    hasKey: true,
  }),
  openai: lowered({
    name: "openai",
    baseURL: "https://api.openai.com/v1",
    apiKeySource: "interpolated",
    hasKey: false,
    apiKeyVariable: "OPENAI_API_KEY",
  }),
  cloud: lowered({ name: "cloud", baseURL: "https://models.example.com/v1" }),
  cmd: lowered({
    name: "cmd",
    baseURL: "https://cmd.example.com/v1",
    apiKeySource: "command",
    apiKeyCommand: "false",
  }),
};

/** A fake server per host: what each baseURL answers, and every request seen. */
function servers(answers: Record<string, () => Response | Promise<Response>>) {
  const seen: { url: string; auth: string | null }[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    seen.push({ url, auth: headers.get("authorization") });
    const host = new URL(url).host;
    const answer = answers[host];
    if (answer === undefined) {
      throw new Error("connection refused");
    }
    return answer();
  }) as typeof fetch;
  return { seen, fetchFn };
}

const modelsBody = (...ids: string[]) =>
  Response.json({ object: "list", data: ids.map((id) => ({ id, object: "model" })) });

const state = (rows: readonly { provider: string; state: string }[]) =>
  Object.fromEntries(rows.map((row) => [row.provider, row.state]));

describe("createModelDiscovery", () => {
  test("states: ok, no-key (missing var, failed command, keyless cloud), unreachable, asking", async () => {
    const { fetchFn } = servers({ "10.0.0.5:8080": () => modelsBody("big-model") });
    const discovery = createModelDiscovery({
      providers: PROVIDERS,
      keys: { work: "work-key" },
      fetch: fetchFn,
    });
    expect(state(discovery.snapshot())).toEqual({
      home: "asking",
      work: "asking",
      openai: "no-key",
      cloud: "no-key",
      cmd: "no-key",
    });
    await discovery.refresh();
    const after = discovery.snapshot();
    expect(state(after)).toEqual({
      home: "unreachable",
      work: "ok",
      openai: "no-key",
      cloud: "no-key",
      cmd: "no-key",
    });
    // A dead server never hides the others; the variable NAME only.
    expect(after.find((row) => row.provider === "work")?.ids).toEqual(["big-model"]);
    expect(after.find((row) => row.provider === "openai")?.keyVariable).toBe("OPENAI_API_KEY");
    expect(JSON.stringify(after)).not.toContain("work-key");
    expect(JSON.stringify(after)).not.toContain("10.0.0.5");
  });

  test("each provider's key goes only to its own host; a keyless one is never asked", async () => {
    const { seen, fetchFn } = servers({
      "127.0.0.1:11434": () => modelsBody("qwen3:8b"),
      "10.0.0.5:8080": () => modelsBody("big-model"),
    });
    const discovery = createModelDiscovery({
      providers: PROVIDERS,
      keys: { work: "work-key" },
      fetch: fetchFn,
    });
    await discovery.refresh();
    for (const request of seen) {
      const host = new URL(request.url).host;
      expect(request.auth === null || host === "10.0.0.5:8080").toBe(true);
    }
    expect(seen.some((r) => r.auth === "Bearer work-key")).toBe(true);
    expect(seen.some((r) => r.url.includes("openai.com") || r.url.includes("example.com"))).toBe(
      false,
    );
  });

  test("an answer younger than 60 s is reused; an older one is asked again", async () => {
    let clock = 0;
    let asked = 0;
    const discovery = createModelDiscovery({
      providers: { home: PROVIDERS.home as LoweredProvider },
      now: () => clock,
      list: async () => {
        asked += 1;
        return { kind: "ok", ids: ["a"] };
      },
    });
    await discovery.refresh();
    clock = 59_000;
    await discovery.refresh();
    expect(asked).toBe(1);
    clock = 61_000;
    await discovery.refresh();
    expect(asked).toBe(2);
  });

  test("single-flight: two refreshes at once ask each server once", async () => {
    let asked = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const discovery = createModelDiscovery({
      providers: { home: PROVIDERS.home as LoweredProvider },
      list: async () => {
        asked += 1;
        await gate;
        return { kind: "ok", ids: ["a"] };
      },
    });
    const first = discovery.refresh();
    const second = discovery.refresh();
    release();
    await Promise.all([first, second]);
    expect(asked).toBe(1);
  });

  test("has() reads the LAST ok answer; a thrown list is unreachable, refresh never rejects", async () => {
    let answer: () => Promise<{ kind: "ok"; ids: string[] }> = async () => ({
      kind: "ok",
      ids: ["a"],
    });
    let clock = 0;
    const discovery = createModelDiscovery({
      providers: { home: PROVIDERS.home as LoweredProvider },
      now: () => clock,
      list: () => answer(),
    });
    expect(discovery.has("home", "a")).toBe(false);
    await discovery.refresh();
    expect(discovery.has("home", "a")).toBe(true);
    expect(discovery.has("home", "b")).toBe(false);
    expect(discovery.has("work", "a")).toBe(false);
    answer = async () => {
      throw new Error("boom");
    };
    clock = 120_000;
    await discovery.refresh();
    expect(state(discovery.snapshot())).toEqual({ home: "unreachable" });
  });
});

describe("forDiscovered and the switch", () => {
  const config = (keys: Record<string, string>) =>
    ({
      provider: "openai",
      baseURL: "http://127.0.0.1:11434/v1",
      apiKey: "MAIN-KEY",
      configDir: "/nonexistent",
      models: {},
      model: "qwen3:8b",
      contextWindow: 32768,
      providers: {
        ...PROVIDERS,
        work: { ...PROVIDERS.work, limits: { contextWindow: 64000, maxTokens: 999 } },
      },
      providerKeys: keys,
    }) as unknown as TentacleConfig;

  test("a discovered pick uses ITS provider's endpoint and key, never the main key", () => {
    const made: CreateModelProviderOptions[] = [];
    const create = (options: CreateModelProviderOptions) => {
      made.push(options);
      return { id: options.model, async *stream() {} };
    };
    const providers = createModelProviders(config({ work: "work-key" }), create);
    const picked = providers.forDiscovered("work", "big-model", { contextWindow: 80000 });
    expect(picked.contextWindow).toBe(80000);
    expect(made).toHaveLength(1);
    expect(made[0]?.baseURL).toBe("http://10.0.0.5:8080/v1");
    expect(made[0]?.apiKey).toBe("work-key");
    expect(made[0]?.maxTokens).toBe(999);
    // No fact: the provider's own limit, then the default.
    expect(providers.forDiscovered("work", "other").contextWindow).toBe(64000);
    expect(providers.forDiscovered("home", "x").contextWindow).toBe(128000);
    expect(made.some((options) => options.apiKey === "MAIN-KEY")).toBe(false);
  });

  test("a provider lacking its key throws, and the switch does not move", () => {
    const create = (options: CreateModelProviderOptions) => ({
      id: options.model,
      async *stream() {},
    });
    const cfg = config({});
    const providers = createModelProviders(cfg, create);
    expect(() => providers.forDiscovered("openai", "gpt-x")).toThrow("openai needs OPENAI_API_KEY");
    expect(() => providers.forDiscovered("cloud", "m")).toThrow("cloud has no key");
    const modelSwitch = createModelSwitch(cfg, create({ model: "qwen3:8b" } as never), providers);
    expect(() => modelSwitch.select({ provider: "work", id: "big" })).toThrow();
    expect(modelSwitch.current()).toBeNull();
    expect(modelSwitch.currentTarget?.()).toBeUndefined();
  });

  test("the switch moves to a discovered pair and reports it", () => {
    const create = (options: CreateModelProviderOptions) => ({
      id: options.model,
      async *stream() {},
    });
    const cfg = config({ work: "k" });
    const modelSwitch = createModelSwitch(
      cfg,
      create({ model: "qwen3:8b" } as never),
      createModelProviders(cfg, create),
      () => ({ contextWindow: 70000 }),
    );
    expect(modelSwitch.select({ provider: "work", id: "big" })).toEqual({
      model: "big",
      contextWindow: 70000,
    });
    expect(modelSwitch.current()).toBe("big");
    expect(modelSwitch.currentTarget?.()).toEqual({ provider: "work", id: "big" });
    expect(modelSwitch.provider.id).toBe("big");
    modelSwitch.select(null);
    expect(modelSwitch.currentTarget?.()).toBeUndefined();
  });
});
