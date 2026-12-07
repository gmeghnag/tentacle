/**
 * The phone's Model sheet view-model (docs/feat/model-providers-s2.md D6): heads
 * and rows from the shared catalogue rule, the row in use, what a tap sends, and
 * when a tap does nothing (refusal, a pick in flight, no answer yet).
 */
import { describe, expect, test } from "bun:test";
import type { ModelsResult } from "@tentacle/protocol";
import {
  type ModelSheetInput,
  type ModelSheetState,
  modelErrorText,
  modelSheetView,
  pickAt,
} from "../src/model-picker.ts";
import { NOT_CONNECTED, SESSION_ENDED, WAITS_FOR_TURN } from "../src/session-commands.ts";

const result: ModelsResult = {
  start: { model: "qwen3:8b", contextWindow: 32768, entry: "fast" },
  entries: [
    { name: "fast", model: "qwen3:8b", contextWindow: 32768 },
    { name: "big", model: "gpt-5", contextWindow: 200000 },
  ],
  active: null,
  groups: [
    {
      provider: "home",
      local: true,
      state: "ok",
      models: [
        { id: "llama3" },
        { alias: "fast", id: "qwen3:8b", contextWindow: 32768, images: true },
        ...["a", "b", "c", "d", "e", "f"].map((id) => ({ id: `extra-${id}` })),
      ],
    },
    {
      provider: "openai",
      local: false,
      state: "no-key",
      keyVariable: "OPENAI_API_KEY",
      models: [{ alias: "big", id: "gpt-5", contextWindow: 200000 }],
    },
  ],
};

const idle: ModelSheetState = { result, filter: "", choosing: false, error: null };

function input(over: Partial<ModelSheetInput> = {}): ModelSheetInput {
  return { state: idle, link: "up", turnRunning: false, ended: false, ...over };
}

describe("modelSheetView", () => {
  test("a head per provider (kind, count or state words), aliases first, then ids", () => {
    const view = modelSheetView(input());
    const heads = view.items.filter((item) => item.kind === "head");
    expect(
      heads.map((head) => (head.kind === "head" ? [head.name, head.local, head.footnote] : [])),
    ).toEqual([
      ["home", true, "local · 8 models"],
      ["openai", false, "no key, not asked — set OPENAI_API_KEY"],
    ]);
    const homeRows = view.items
      .slice(
        1,
        view.items.findIndex((item, i) => i > 0 && item.kind === "head"),
      )
      .flatMap((item) => (item.kind === "row" ? [item.title] : []));
    // The alias first; then at most 5 discovered ids (S2-OD7); the rest collapse.
    expect(homeRows).toEqual(["fast", "llama3", "extra-a", "extra-b", "extra-c", "extra-d"]);
    expect(
      view.items.some((item) => item.kind === "more" && item.text === "2 more · type to filter"),
    ).toBe(true);
  });

  test("the alias row is tall, its id and facts under it; the start alias is in use", () => {
    const view = modelSheetView(input());
    const fast = view.items.find((item) => item.kind === "row" && item.title === "fast");
    expect(fast).toMatchObject({ tall: true, inUse: true, detail: "qwen3:8b · 33k · image" });
    const inUse = view.items.filter((item) => item.kind === "row" && item.inUse);
    expect(inUse).toHaveLength(1);
  });

  test("a tap sends the row's own pick: the start alias as null, a discovered id as its pair", () => {
    const view = modelSheetView(input());
    const at = (title: string): number => {
      const row = view.items.find((item) => item.kind === "row" && item.title === title);
      return row?.kind === "row" ? row.index : -1;
    };
    expect(pickAt(view, at("fast"))).toBeNull();
    expect(pickAt(view, at("llama3"))).toEqual({ provider: "home", id: "llama3" });
    expect(pickAt(view, at("big"))).toBe("big");
    expect(pickAt(view, 99)).toBeUndefined();
  });

  test("the filter keeps every match, uncollapsed", () => {
    const view = modelSheetView(input({ state: { ...idle, filter: "extra" } }));
    const rows = view.items.filter((item) => item.kind === "row");
    expect(rows).toHaveLength(6);
    expect(view.items.some((item) => item.kind === "more")).toBe(false);
    expect(view.filter).toBe("extra");
  });

  test("before the first answer: Asking…, nothing to tap", () => {
    const view = modelSheetView(input({ state: { ...idle, result: null } }));
    expect(view.asking).toBe(true);
    expect(view.items).toEqual([]);
    expect(view.enabled).toBe(false);
  });

  test("refusal: mid-turn, offline, ended — every row dimmed, a tap does nothing", () => {
    for (const [over, words] of [
      [{ turnRunning: true }, WAITS_FOR_TURN],
      [{ link: "down" as const }, NOT_CONNECTED],
      [{ ended: true }, SESSION_ENDED],
    ] as const) {
      const view = modelSheetView(input(over));
      expect(view.refusal).toBe(words);
      expect(view.enabled).toBe(false);
      expect(pickAt(view, 1)).toBeUndefined();
    }
  });

  test("a pick in flight: no second tap (no queue)", () => {
    const view = modelSheetView(input({ state: { ...idle, choosing: true } }));
    expect(view.refusal).toBeNull();
    expect(pickAt(view, 1)).toBeUndefined();
  });

  test("an older daemon (no groups): one `models` group, the start row in use and sends null", () => {
    const { groups: _groups, ...old } = result;
    const view = modelSheetView(input({ state: { ...idle, result: old } }));
    const rows = view.items.filter((item) => item.kind === "row");
    expect(rows.map((row) => (row.kind === "row" ? [row.title, row.inUse] : []))).toEqual([
      ["fast", true],
      ["big", false],
    ]);
    expect(pickAt(view, 0)).toBeNull();
  });
});

describe("modelErrorText", () => {
  test("one line, the action named, never a stack", () => {
    expect(modelErrorText(new Error("turn in progress\n  at x"), "switch")).toBe(
      "The switch was refused: turn in progress at x",
    );
    expect(modelErrorText(new Error(""), "read")).toBe("Could not list the models.");
  });
});
