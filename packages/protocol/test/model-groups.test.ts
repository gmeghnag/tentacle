import { describe, expect, test } from "bun:test";
import {
  ModelsParamsSchema,
  ModelsResultSchema,
  SetModelParamsSchema,
  SetModelResultSchema,
} from "../src/session.ts";

const RESULT = {
  start: { model: "qwen3:8b", contextWindow: 32768 },
  entries: [{ name: "sonnet", model: "claude-sonnet-5-5", contextWindow: 200000 }],
  active: null,
  groups: [
    {
      provider: "home",
      local: true,
      state: "ok" as const,
      keyVariable: "HOME_KEY",
      models: [
        { alias: "qwen", id: "qwen3:8b", description: "small", images: true, contextWindow: 32768 },
        { id: "qwen3:30b" },
      ],
    },
    { provider: "work", local: false, state: "no-key" as const, models: [] },
  ],
  activeTarget: { provider: "home", id: "qwen3:8b" },
};

describe("session/models (docs/feat/model-providers-s2.md D2)", () => {
  test("groups and activeTarget are kept, state words bounded", () => {
    const parsed = ModelsResultSchema.parse(RESULT);
    expect(parsed.groups).toEqual(RESULT.groups);
    expect(parsed.activeTarget).toEqual({ provider: "home", id: "qwen3:8b" });
    // Absent fields stay absent: an older daemon's answer parses unchanged.
    const old = ModelsResultSchema.parse({ ...RESULT, groups: undefined, activeTarget: undefined });
    expect(old.groups).toBeUndefined();
    expect(old.activeTarget).toBeUndefined();
  });

  test("an unknown group state is refused (never shown as ok)", () => {
    expect(() =>
      ModelsResultSchema.parse({
        ...RESULT,
        groups: [{ provider: "home", local: true, state: "fine", models: [] }],
      }),
    ).toThrow();
  });

  test("wait is optional and must be a boolean", () => {
    expect(ModelsParamsSchema.parse({ sessionId: "s1" }).wait).toBeUndefined();
    expect(ModelsParamsSchema.parse({ sessionId: "s1", wait: true }).wait).toBe(true);
    expect(() => ModelsParamsSchema.parse({ sessionId: "s1", wait: "yes" })).toThrow();
  });

  test("set_model takes a name, null, or a {provider,id} pair", () => {
    expect(SetModelParamsSchema.parse({ sessionId: "s1", name: "sonnet" }).name).toBe("sonnet");
    expect(SetModelParamsSchema.parse({ sessionId: "s1", name: null }).name).toBeNull();
    expect(
      SetModelParamsSchema.parse({ sessionId: "s1", name: { provider: "home", id: "qwen3:8b" } })
        .name,
    ).toEqual({ provider: "home", id: "qwen3:8b" });
  });

  test("bounds: alias 64 chars, provider 64, id 256, empty refused", () => {
    expect(() => SetModelParamsSchema.parse({ sessionId: "s", name: "" })).toThrow();
    expect(() => SetModelParamsSchema.parse({ sessionId: "s", name: "a".repeat(65) })).toThrow();
    expect(() =>
      SetModelParamsSchema.parse({ sessionId: "s", name: { provider: "", id: "x" } }),
    ).toThrow();
    expect(() =>
      SetModelParamsSchema.parse({ sessionId: "s", name: { provider: "p", id: "x".repeat(257) } }),
    ).toThrow();
  });

  test("set_model result carries the discovered pair when it was one", () => {
    const parsed = SetModelResultSchema.parse({
      active: "qwen3:8b",
      model: "qwen3:8b",
      contextWindow: 32768,
      activeTarget: { provider: "home", id: "qwen3:8b" },
    });
    expect(parsed.activeTarget).toEqual({ provider: "home", id: "qwen3:8b" });
  });
});
