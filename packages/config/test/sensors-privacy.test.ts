/**
 * Who gets the sensors privacy notice (docs/feat/mobile-sensors-tools.md T9,
 * owner Q8, D6): pure, so every branch (provider name, an override either way,
 * an alias vs a provider used by its own name, the old-shape host fallback,
 * entry vs mainEntry) is decided here without a provider or a config file.
 */
import { describe, expect, test } from "bun:test";
import type { LoweredProvider } from "../src/providers.ts";
import { ProviderConfigSchema } from "../src/schema.ts";
import { sensorsNoticeFor } from "../src/sensors-privacy.ts";

const provider = (name: string, over: Partial<LoweredProvider> = {}): LoweredProvider => ({
  name,
  provider: "openai",
  baseURL: "http://localhost:8080/v1",
  models: [`${name}-model`],
  apiKeySource: "file",
  ...over,
});

const config = (over: {
  providers?: LoweredProvider[];
  mainEntry?: string;
  baseURL?: string;
  namedProvider?: string;
}) => ({
  baseURL: over.baseURL ?? "http://localhost:8080/v1",
  providers: Object.fromEntries((over.providers ?? []).map((p) => [p.name, p])),
  ...(over.mainEntry === undefined ? {} : { mainEntry: over.mainEntry }),
  ...(over.namedProvider === undefined ? {} : { namedProvider: over.namedProvider }),
});

describe("sensorsNoticeFor (T9/F8/F9)", () => {
  test("the anthropic and openai providers warn by NAME; any other does not", () => {
    const cfg = config({
      providers: [
        provider("anthropic", { provider: "anthropic", baseURL: "https://api.anthropic.com" }),
        provider("openai", { baseURL: "https://api.openai.com/v1" }),
        // A cloud endpoint under another name is NOT warned by default (Q8).
        provider("home", { baseURL: "https://api.openai.com/v1" }),
      ],
    });
    expect(sensorsNoticeFor(cfg, "anthropic-model")).toBe("anthropic");
    expect(sensorsNoticeFor(cfg, "openai-model")).toBe("openai");
    expect(sensorsNoticeFor(cfg, "home-model")).toBeUndefined();
  });

  test("a provider named openai on a LOCAL endpoint still warns (the name decides)", () => {
    const cfg = config({ providers: [provider("openai")] });
    expect(sensorsNoticeFor(cfg, "openai-model")).toBe("openai");
  });

  test("providers.*.sensorsWarning overrides the default both ways", () => {
    const cfg = config({
      providers: [
        provider("anthropic", { sensorsWarning: false }),
        provider("home", { sensorsWarning: true }),
      ],
    });
    expect(sensorsNoticeFor(cfg, "anthropic-model")).toBeUndefined();
    expect(sensorsNoticeFor(cfg, "home-model")).toBe("home");
  });

  test("a provider used by its own name (no aliases) matches by name", () => {
    const cfg = config({ providers: [provider("openai", { models: [] })] });
    expect(sensorsNoticeFor(cfg, "openai")).toBe("openai");
  });

  test('the by-name main shape (`model: "home"`) keeps its override (production: entry null)', () => {
    // `loadConfig` reports this shape as `namedProvider` with no `mainEntry`
    // (fix round 1, finding 2): production passes `entry` null, never the name.
    const cfg = config({
      providers: [
        provider("home", { models: [], sensorsWarning: true }),
        provider("anthropic", { models: [], sensorsWarning: false }),
      ],
      namedProvider: "home",
    });
    expect(sensorsNoticeFor(cfg, null)).toBe("home");
    const off = config({
      providers: [provider("anthropic", { models: [], sensorsWarning: false })],
      namedProvider: "anthropic",
    });
    expect(sensorsNoticeFor(off, null)).toBeUndefined();
    // A provider with its own aliases, named as the main model, matches too.
    const aliased = config({
      providers: [provider("home", { sensorsWarning: true })],
      namedProvider: "home",
    });
    expect(sensorsNoticeFor(aliased, null)).toBe("home");
  });

  test("an old-shape file or a raw id falls back to the cloud endpoint host", () => {
    expect(sensorsNoticeFor(config({ baseURL: "https://api.anthropic.com" }), null)).toBe(
      "anthropic",
    );
    expect(sensorsNoticeFor(config({ baseURL: "https://api.openai.com/v1" }), "gpt-x")).toBe(
      "openai",
    );
    expect(sensorsNoticeFor(config({ baseURL: "http://localhost:8080/v1" }), null)).toBeUndefined();
    expect(sensorsNoticeFor(config({ baseURL: "http://__proto__/v1" }), null)).toBeUndefined();
    expect(sensorsNoticeFor(config({ baseURL: "not a url" }), null)).toBeUndefined();
  });

  test("entry null falls back to mainEntry", () => {
    const cfg = config({
      providers: [provider("anthropic"), provider("home")],
      mainEntry: "anthropic-model",
    });
    expect(sensorsNoticeFor(cfg, null)).toBe("anthropic");
    // A live switch wins over the run's alias.
    expect(sensorsNoticeFor(cfg, "home-model")).toBeUndefined();
  });

  test("the schema accepts the key (the repro's third line)", () => {
    expect(ProviderConfigSchema.safeParse({ sensorsWarning: true }).success).toBe(true);
    expect(ProviderConfigSchema.safeParse({ sensorsWarning: "yes" }).success).toBe(false);
  });
});
