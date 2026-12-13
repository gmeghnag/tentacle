import { describe, expect, test } from "bun:test";
import type { TentacleConfig } from "@tentacle/config";
import { asNotice, configNotices, ignoredSamplingNotice } from "../src/config-notices.ts";

/**
 * docs/feat/model-sampling-params.md (orchestrator decision 1): an Anthropic
 * model never receives the penalty keys, so a start says it ONCE — never a
 * per-request warning (which would write raw to the terminal, §7).
 */

const entry = (provider: "openai" | "anthropic", extra: Record<string, number>) =>
  ({ provider, ...extra }) as unknown as TentacleConfig["models"][string];

describe("the ignored-sampling start-up warning", () => {
  test("an Anthropic main model with presencePenalty yields exactly one warning", () => {
    const notice = ignoredSamplingNotice({ provider: "anthropic", presencePenalty: 1.5 });
    expect(notice?.level).toBe("warning");
    expect(notice?.text).toBe("Some sampling settings are not sent");
    expect(notice?.detail).toBe(
      "the main model: presencePenalty — an Anthropic model takes only topK",
    );
  });

  test("two Anthropic entries are still ONE notice naming both", () => {
    const models = {
      a: entry("anthropic", { minP: 0.05 }),
      b: entry("anthropic", { frequencyPenalty: 0.5 }),
    };
    const warnings = configNotices({ autoTitle: false, models } as never)
      .map(asNotice)
      .filter((n) => n.level === "warning");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.text).toBe("Some sampling settings are not sent");
    expect(warnings[0]?.detail).toContain("a, b:");
    expect(warnings[0]?.detail).toContain("minP");
    expect(warnings[0]?.detail).toContain("frequencyPenalty");
  });

  test("an OpenAI entry with penalties, or Anthropic with only topK, says nothing", () => {
    expect(
      ignoredSamplingNotice({
        models: {
          local: entry("openai", { presencePenalty: 1.5 }),
          claude: entry("anthropic", { topK: 20 }),
        },
      }),
    ).toBeUndefined();
    expect(ignoredSamplingNotice({ provider: "anthropic", topK: 20 })).toBeUndefined();
    expect(ignoredSamplingNotice({ provider: "openai", minP: 0.05 })).toBeUndefined();
  });
});
