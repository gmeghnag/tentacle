/** The `/model` picker's rows and keys (docs/feat/model-providers-s2.md D5). Pure. */
import { describe, expect, test } from "bun:test";
import type { ModelsResult } from "@tentacle/protocol";
import type { KeySnapshot } from "../src/keys/snapshot.ts";
import {
  MODEL_PICKER_HINT,
  itemAtLine,
  modelPickerBusy,
  modelPickerChoice,
  modelPickerKey,
  modelPickerNext,
  modelPickerOpenAt,
  modelPickerView,
} from "../src/model-picker.ts";
import { modelPanel } from "../src/panel.ts";
import { modelKind } from "../src/panels/model.ts";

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
        { alias: "qwen", id: "qwen3:8b", contextWindow: 32768, description: "fast" },
        { id: "qwen3:14b", contextWindow: 40000, images: true },
        ...Array.from({ length: 6 }, (_, i) => ({ id: `extra-${i}` })),
      ],
    },
    { provider: "work", local: true, state: "asking", models: [] },
    {
      provider: "openai",
      local: false,
      state: "no-key",
      keyVariable: "OPENAI_API_KEY",
      models: [{ alias: "sonnet", id: "claude-sonnet-5-5", contextWindow: 200000 }],
    },
    { provider: "lab", local: true, state: "unreachable", models: [] },
  ],
};

const texts = (data: ModelsResult | null, filter = "", cursor = 0) =>
  modelPickerView(data, { cursor, filter }, 120, 50).rows.map((row) => row.text);

describe("rows (A_main / A_states)", () => {
  test("heads carry the state in words; rows: ✓ alias id window · image · description", () => {
    expect(texts(RESULT, "", 0)).toEqual([
      "home",
      "❯ ✓ qwen  qwen3:8b  33k · fast · current",
      "    qwen3:14b  40k · image",
      "    extra-0",
      "    extra-1",
      "    extra-2",
      "    extra-3",
      "    + 2 more · type to filter",
      "work · asking…",
      "openai · no key, not asked — set OPENAI_API_KEY",
      "    sonnet  claude-sonnet-5-5  200k",
      "lab · not reachable — its aliases stay listed",
    ]);
    const view = modelPickerView(RESULT, { cursor: 0, filter: "" }, 120, 50);
    expect(view.title).toBe("Model — this session only");
    expect(view.hint).toBe(MODEL_PICKER_HINT);
  });

  test("before the first answer: one `asking…` row", () => {
    expect(texts(null)).toEqual(["  asking…"]);
  });

  test("an older daemon's answer renders as one `models` group", () => {
    const { groups: _drop, ...old } = RESULT;
    expect(texts(old)).toEqual([
      "models",
      "❯ ✓ qwen  qwen3:8b  33k · current",
      "    sonnet  claude-sonnet-5-5  200k",
    ]);
  });
});

describe("filter (A_filter)", () => {
  test("typing filters, the title shows it, every match is shown", () => {
    let state = { cursor: 3, filter: "" };
    for (const ch of "extra") {
      state = modelPickerNext(RESULT, state, modelPickerKey(ch, {}));
    }
    expect(state).toEqual({ cursor: 0, filter: "extra" });
    const view = modelPickerView(RESULT, state, 120, 50);
    expect(view.title).toBe("Model · filter: extra▏ — this session only");
    expect(view.rows.filter((row) => row.kind === "child")).toHaveLength(6);
    state = modelPickerNext(RESULT, state, modelPickerKey("", { backspace: true }));
    expect(state.filter).toBe("extr");
  });

  test("no match says so", () => {
    expect(texts(RESULT, "zzz")).toEqual(['  no model matches "zzz"']);
  });
});

describe("keys and the pick", () => {
  test("q and letters are the filter; Esc closes; Tab is reserved", () => {
    expect(modelPickerKey("q", {})).toEqual({ kind: "type", text: "q" });
    expect(modelPickerKey("", { escape: true })).toEqual({ kind: "close" });
    expect(modelPickerKey("\t", { tab: true })).toEqual({ kind: "tab" });
    expect(modelPickerKey("c", { ctrl: true })).toEqual({ kind: "none" });
  });

  test("the cursor walks model rows only, wrapping; opens on the row in use", () => {
    const picked: ModelsResult = { ...RESULT, active: "sonnet" };
    const open = modelPickerOpenAt(picked);
    expect(modelPickerChoice(picked, open)).toEqual({ pick: "sonnet", current: true });
    const next = modelPickerNext(picked, open, { kind: "down" });
    expect(next.cursor).toBe(0);
    expect(modelPickerChoice(picked, { cursor: 1, filter: "" })).toEqual({
      pick: { provider: "home", id: "qwen3:14b" },
      current: false,
    });
  });

  test("the panel consumes Tab and letters (never the composer's); Enter mid-turn only warns", () => {
    const panel = modelPanel(RESULT);
    const snap = (char: string, key: object, running = false) =>
      ({ char, key, running: () => running, compacting: () => false }) as unknown as KeySnapshot;
    const tab = modelKind.key(panel, snap("\t", { tab: true }));
    expect(tab.verdict).toBe("consumed");
    expect(tab.effects).toEqual([]);
    expect(modelKind.key(panel, snap("q", {})).verdict).toBe("consumed");
    const moved = { ...panel, state: { cursor: 1, filter: "" } };
    expect(modelKind.key(moved, snap("\r", { return: true })).effects).toEqual([
      { kind: "setModel", pick: { provider: "home", id: "qwen3:14b" } },
    ]);
    const busy = modelKind.key(moved, snap("\r", { return: true }, true));
    expect(busy.effects.map((effect) => effect.kind)).toEqual(["pushNotice"]);
  });

  test("a click on a head selects nothing; on a row selects it", () => {
    expect(itemAtLine(RESULT, "", 0)).toBeUndefined();
    expect(itemAtLine(RESULT, "", 2)).toBe(1);
  });

  test("mid-turn and mid-compaction: refused, nothing queued", () => {
    expect(modelPickerBusy(false, false)).toBeUndefined();
    expect(JSON.stringify(modelPickerBusy(true, false))).toContain("a turn is running");
    expect(JSON.stringify(modelPickerBusy(false, true))).toContain("a compaction is running");
  });
});
