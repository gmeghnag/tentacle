/**
 * `session/models`' groups, pure (docs/feat/model-providers-s2.md D3/S2-OD4):
 * one group per provider of the daemon's config, its aliases first and then
 * the ids its server listed; an old-shape file gets ONE `models` group with
 * the migrate hint and no discovery.
 */
import { describe, expect, test } from "bun:test";
import { MIGRATE_HINT, modelGroups, startTargetOf } from "../src/model-groups.ts";

const HEAH = {
  start: { model: "qwen3:8b", entry: "qwen" },
  entries: [{ name: "qwen", model: "qwen3:8b" }],
};

const PROVIDERS = [
  {
    provider: "home",
    local: true,
    aliases: [{ alias: "qwen", id: "qwen3:8b", contextWindow: 32768, description: "the fast one" }],
  },
  { provider: "anthropic", local: false, aliases: [] },
];

describe("modelGroups", () => {
  test("an old-shape file: ONE `models` group, the hint, and no discovery", () => {
    const groups = modelGroups({ ...HEAH, local: true, discovered: [] });
    expect(groups).toEqual([
      {
        provider: "models",
        local: true,
        state: "ok",
        hint: MIGRATE_HINT,
        models: [{ alias: "qwen", id: "qwen3:8b" }],
      },
    ]);
  });

  test("one group per provider, `asking` before a server says anything", () => {
    const groups = modelGroups({ ...HEAH, providers: PROVIDERS, discovered: [] });
    expect(groups.map((group) => [group.provider, group.local, group.state])).toEqual([
      ["home", true, "asking"],
      ["anthropic", false, "asking"],
    ]);
    expect(groups[0]?.models).toEqual([
      { alias: "qwen", id: "qwen3:8b", contextWindow: 32768, description: "the fast one" },
    ]);
  });

  test("discovered ids follow the aliases, and an id an alias already names is not repeated", () => {
    const groups = modelGroups({
      ...HEAH,
      providers: PROVIDERS,
      discovered: [
        {
          provider: "home",
          local: true,
          state: "ok",
          ids: ["qwen3:8b", "qwen3:14b", "llama3:8b"],
          facts: { "qwen3:14b": { contextWindow: 40000, images: true } },
        },
        {
          provider: "anthropic",
          local: false,
          state: "no-key",
          keyVariable: "ANTHROPIC_API_KEY",
          ids: [],
        },
      ],
    });
    expect(groups[0]?.models).toEqual([
      { alias: "qwen", id: "qwen3:8b", contextWindow: 32768, description: "the fast one" },
      { id: "qwen3:14b", contextWindow: 40000, images: true },
      { id: "llama3:8b" },
    ]);
    expect(groups[1]?.state).toBe("no-key");
    expect(groups[1]?.keyVariable).toBe("ANTHROPIC_API_KEY");
    expect(groups[1]?.models).toEqual([]);
  });

  test("the server's facts beat the config's, and an absent fact stays absent", () => {
    const groups = modelGroups({
      ...HEAH,
      providers: [
        {
          provider: "home",
          local: true,
          aliases: [
            { alias: "qwen", id: "qwen3:8b", contextWindow: 32768, images: true },
            { alias: "other", id: "x", contextWindow: 4096 },
          ],
        },
      ],
      discovered: [
        {
          provider: "home",
          local: true,
          state: "ok",
          ids: [],
          // `images: false` is a server SAYING no; a missing fact says nothing.
          facts: { "qwen3:8b": { contextWindow: 40000, images: false } },
        },
      ],
    });
    expect(groups[0]?.models).toEqual([
      { alias: "qwen", id: "qwen3:8b", contextWindow: 40000, images: false },
      { alias: "other", id: "x", contextWindow: 4096 },
    ]);
  });

  test("an unreachable server keeps its aliases listed", () => {
    const groups = modelGroups({
      ...HEAH,
      providers: PROVIDERS,
      discovered: [{ provider: "home", local: true, state: "unreachable", ids: [] }],
    });
    expect(groups[0]?.state).toBe("unreachable");
    expect(groups[0]?.models.map((row) => row.alias)).toEqual(["qwen"]);
  });
});

describe("startTargetOf (review round 1)", () => {
  const dupGroups = modelGroups({
    start: { model: "qwen3:8b" },
    entries: [],
    providers: [
      {
        provider: "home",
        local: true,
        aliases: [{ alias: "h", id: "qwen3:8b", contextWindow: 1 }],
      },
      { provider: "work", local: true, aliases: [] },
    ],
    discovered: [
      { provider: "home", local: true, state: "ok", ids: ["qwen3:8b", "llama3"] },
      { provider: "work", local: true, state: "ok", ids: ["qwen3:8b"] },
    ],
  });

  test("the named provider wins when two servers list the start id", () => {
    expect(startTargetOf({ model: "qwen3:8b", provider: "work" }, dupGroups)).toEqual({
      provider: "work",
      id: "qwen3:8b",
    });
    expect(startTargetOf({ model: "qwen3:8b", provider: "home" }, dupGroups)).toEqual({
      provider: "home",
      id: "qwen3:8b",
    });
  });

  test("a named provider that lists nothing is never replaced by another server", () => {
    // Review round 2, finding 2b: home is the start's provider but its server
    // did not answer, and work happens to list the same id. Naming work would
    // mark its row `current`, so picking it would send `null` and leave the
    // session on home (the round 1 bug in a narrower case).
    const silent = modelGroups({
      start: { model: "qwen3:8b", provider: "home" },
      entries: [],
      providers: [
        { provider: "home", local: true, aliases: [] },
        { provider: "work", local: true, aliases: [] },
      ],
      discovered: [
        { provider: "home", local: true, state: "unreachable", ids: [] },
        { provider: "work", local: true, state: "ok", ids: ["qwen3:8b"] },
      ],
    });
    expect(startTargetOf({ model: "qwen3:8b", provider: "home" }, silent)).toBeUndefined();
  });

  test("two servers and no named provider: no guess — nothing is marked", () => {
    expect(startTargetOf({ model: "qwen3:8b" }, dupGroups)).toBeUndefined();
  });

  test("one listing is the start row even without a named provider", () => {
    expect(startTargetOf({ model: "llama3" }, dupGroups)).toEqual({
      provider: "home",
      id: "llama3",
    });
  });

  test("an alias start needs no target (its alias row is unique)", () => {
    expect(startTargetOf({ model: "qwen3:8b", entry: "h" }, dupGroups)).toBeUndefined();
    expect(startTargetOf({ model: "absent" }, dupGroups)).toBeUndefined();
  });
});
