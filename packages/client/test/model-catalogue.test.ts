import { describe, expect, test } from "bun:test";
import type { ModelsResult } from "@tentacle/protocol";
import {
  catalogueGroups,
  collapse,
  filterGroups,
  isCurrent,
  pickFor,
  resolveTyped,
  stateWords,
} from "../src/model-catalogue.ts";

const ids = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i}` }));

const RESULT: ModelsResult = {
  start: { model: "qwen3:8b", contextWindow: 32768, entry: "qwen" },
  entries: [
    { name: "qwen", model: "qwen3:8b", contextWindow: 32768 },
    { name: "sonnet", model: "claude-sonnet-5-5", contextWindow: 200000 },
  ],
  active: null,
  groups: [
    {
      provider: "home",
      local: true,
      state: "ok",
      models: [
        { alias: "qwen", id: "qwen3:8b", contextWindow: 32768 },
        { id: "qwen3:14b", contextWindow: 40000 },
        { id: "shared:1" },
      ],
    },
    {
      provider: "work",
      local: true,
      state: "ok",
      models: [{ id: "shared:1" }, { id: "llama-3" }],
    },
    {
      provider: "anthropic",
      local: false,
      state: "no-key",
      keyVariable: "ANTHROPIC_API_KEY",
      models: [{ alias: "sonnet", id: "claude-sonnet-5-5", contextWindow: 200000 }],
    },
  ],
};

function group(result: ModelsResult, provider: string) {
  const found = catalogueGroups(result).find((g) => g.provider === provider);
  if (found === undefined) {
    throw new Error(`no group ${provider}`);
  }
  return found;
}

describe("catalogueGroups", () => {
  test("a new daemon's groups are used as they are", () => {
    expect(catalogueGroups(RESULT).map((g) => g.provider)).toEqual(["home", "work", "anthropic"]);
  });

  test("an older daemon (no groups): one `models` group, start first", () => {
    const { groups: _drop, ...old } = RESULT;
    const [only, ...rest] = catalogueGroups(old);
    expect(rest).toEqual([]);
    expect(only?.provider).toBe("models");
    expect(only?.models.map((row) => row.alias ?? row.id)).toEqual(["qwen", "sonnet"]);
  });

  test("an older daemon with a non-entry start: the start id row, then the entries", () => {
    const old: ModelsResult = {
      start: { model: "gpt-x", contextWindow: 8000 },
      entries: [{ name: "sonnet", model: "claude-sonnet-5-5", contextWindow: 200000 }],
      active: null,
    };
    const only = group(old, "models");
    expect(only.models.map((row) => row.alias ?? row.id)).toEqual(["gpt-x", "sonnet"]);
    const [startRow] = only.models;
    expect(startRow !== undefined && pickFor(only, startRow, old)).toBeNull();
    expect(startRow !== undefined && isCurrent(only, startRow, old)).toBe(true);
  });
});

describe("filter and collapse", () => {
  test("a filter keeps matching rows and drops empty groups", () => {
    const kept = filterGroups(catalogueGroups(RESULT), "LLAMA");
    expect(kept.map((g) => [g.provider, g.models.map((row) => row.id)])).toEqual([
      ["work", ["llama-3"]],
    ]);
  });

  test("blank filter keeps everything", () => {
    expect(filterGroups(catalogueGroups(RESULT), "  ")).toEqual(catalogueGroups(RESULT));
  });

  test("unfiltered: aliases plus 5 ids, the rest counted", () => {
    const many: ModelsResult = {
      ...RESULT,
      groups: [
        {
          provider: "home",
          local: true,
          state: "ok",
          models: [{ alias: "qwen", id: "qwen3:8b" }, ...ids(8)],
        },
      ],
    };
    const [shown] = collapse(catalogueGroups(many), "", many);
    expect(shown?.rows.map((row) => row.alias ?? row.id)).toEqual([
      "qwen",
      "m0",
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
    expect(shown?.more).toBe(3);
  });

  test("a filter shows every match, nothing hidden", () => {
    const many: ModelsResult = {
      ...RESULT,
      groups: [{ provider: "home", local: true, state: "ok", models: ids(8) }],
    };
    const [shown] = collapse(filterGroups(catalogueGroups(many), "m"), "m", many);
    expect(shown?.rows.length).toBe(8);
    expect(shown?.more).toBe(0);
  });

  test("the id in use is never collapsed away", () => {
    const many: ModelsResult = {
      ...RESULT,
      active: "m7",
      activeTarget: { provider: "home", id: "m7" },
      groups: [{ provider: "home", local: true, state: "ok", models: ids(8) }],
    };
    const [shown] = collapse(catalogueGroups(many), "", many);
    expect(shown?.rows.map((row) => row.id)).toContain("m7");
    expect(shown?.more).toBe(2);
  });
});

describe("current mark and pick", () => {
  test("start entry is current when nothing is selected", () => {
    const home = group(RESULT, "home");
    expect(home.models.map((row) => isCurrent(home, row, RESULT))).toEqual([true, false, false]);
  });

  test("a discovered pair marks only that provider's row", () => {
    const picked: ModelsResult = {
      ...RESULT,
      active: "shared:1",
      activeTarget: { provider: "work", id: "shared:1" },
    };
    const home = group(picked, "home");
    const work = group(picked, "work");
    expect(home.models.map((row) => isCurrent(home, row, picked))).toEqual([false, false, false]);
    expect(work.models.map((row) => isCurrent(work, row, picked))).toEqual([true, false]);
  });

  test("an older daemon's discovered pick (active = id, no target) marks no alias", () => {
    const picked: ModelsResult = { ...RESULT, active: "qwen3:14b" };
    const home = group(picked, "home");
    expect(home.models.some((row) => isCurrent(home, row, picked))).toBe(false);
  });

  test("pickFor: alias by name, start entry as null, id as its pair", () => {
    const home = group(RESULT, "home");
    const anthropic = group(RESULT, "anthropic");
    const [qwen, fourteen] = home.models;
    const [sonnet] = anthropic.models;
    if (qwen === undefined || fourteen === undefined || sonnet === undefined) {
      throw new Error("rows");
    }
    expect(pickFor(home, qwen, RESULT)).toBeNull();
    expect(pickFor(anthropic, sonnet, RESULT)).toBe("sonnet");
    expect(pickFor(home, fourteen, RESULT)).toEqual({ provider: "home", id: "qwen3:14b" });
  });

  // Review round 1: two servers listing the start id used to mark BOTH rows as
  // current, and both sent `null` — choosing work silently stayed on home.
  const DUP: ModelsResult = {
    start: { model: "qwen3:8b", contextWindow: 32768, provider: "home" },
    entries: [],
    active: null,
    startTarget: { provider: "home", id: "qwen3:8b" },
    groups: [
      {
        provider: "home",
        local: true,
        state: "ok",
        models: [{ id: "qwen3:8b" }, { id: "llama3" }],
      },
      { provider: "work", local: true, state: "ok", models: [{ id: "qwen3:8b" }] },
    ],
  };

  test("two servers list the start id: only startTarget's row is current and picks null", () => {
    const home = group(DUP, "home");
    const work = group(DUP, "work");
    expect(home.models.map((row) => isCurrent(home, row, DUP))).toEqual([true, false]);
    expect(work.models.map((row) => isCurrent(work, row, DUP))).toEqual([false]);
    const [homeStart] = home.models;
    const [workStart] = work.models;
    if (homeStart === undefined || workStart === undefined) {
      throw new Error("rows");
    }
    expect(pickFor(home, homeStart, DUP)).toBeNull();
    expect(pickFor(work, workStart, DUP)).toEqual({ provider: "work", id: "qwen3:8b" });
  });

  test("no startTarget across two groups: nothing marked, every row sends its pair", () => {
    const { startTarget: _target, ...bare } = DUP;
    const home = group(bare, "home");
    const work = group(bare, "work");
    expect(
      catalogueGroups(bare).flatMap((g) => g.models.map((r) => isCurrent(g, r, bare))),
    ).toEqual([false, false, false]);
    const [workStart] = work.models;
    if (workStart === undefined) {
      throw new Error("rows");
    }
    expect(pickFor(work, workStart, bare)).toEqual({ provider: "work", id: "qwen3:8b" });
    expect(home.models.some((row) => pickFor(home, row, bare) === null)).toBe(false);
  });
});

describe("resolveTyped (S2-OD9)", () => {
  test("an alias wins", () => {
    expect(resolveTyped(RESULT, "sonnet")).toEqual({ kind: "pick", pick: "sonnet" });
  });
  test("an id one group lists → its pair", () => {
    expect(resolveTyped(RESULT, "llama-3")).toEqual({
      kind: "pick",
      pick: { provider: "work", id: "llama-3" },
    });
  });
  test("an id two groups list → ambiguous, naming both", () => {
    expect(resolveTyped(RESULT, "shared:1")).toEqual({
      kind: "ambiguous",
      providers: ["home", "work"],
    });
  });
  test("nothing lists it → unknown", () => {
    expect(resolveTyped(RESULT, "nope")).toEqual({ kind: "unknown" });
  });
});

describe("stateWords", () => {
  test("words, never colour; the variable NAME only", () => {
    const base = { provider: "p", local: false, models: [] };
    expect(stateWords({ ...base, state: "ok" })).toBeUndefined();
    expect(stateWords({ ...base, state: "asking" })).toBe("asking…");
    expect(stateWords({ ...base, state: "no-key", keyVariable: "OPENAI_API_KEY" })).toBe(
      "no key, not asked — set OPENAI_API_KEY",
    );
    expect(stateWords({ ...base, state: "no-key" })).toBe("no key, not asked");
    expect(stateWords({ ...base, state: "unreachable" })).toBe(
      "not reachable — its aliases stay listed",
    );
  });
});
