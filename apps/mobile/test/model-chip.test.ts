import { describe, expect, test } from "bun:test";
import {
  MODEL_LOCKED_TOAST,
  chipPress,
  modelChipMaxWidth,
  modelChipView,
  splitModelName,
} from "../src/model-chip.ts";

describe("splitModelName (composed on shortModel)", () => {
  test("plain id: the name alone, no qualifier", () => {
    expect(splitModelName("claude-sonnet-4-5")).toEqual({ name: "claude-sonnet-4-5" });
  });
  test("a :tag is the dimmed qualifier", () => {
    expect(splitModelName("qwen3:8b")).toEqual({ name: "qwen3", qualifier: "8b" });
  });
  test("the namespace goes (last slash), then the tag splits", () => {
    expect(splitModelName("x/qwen3:8b")).toEqual({ name: "qwen3", qualifier: "8b" });
    expect(splitModelName("a/b:tag/c")).toEqual({ name: "c" });
  });
  test("a dated id stays whole (two dates must stay distinguishable)", () => {
    expect(splitModelName("claude-sonnet-4-5-20250929").name).toBe("claude-sonnet-4-5-20250929");
  });
  test("empty / trailing colon: never a blank word", () => {
    expect(splitModelName("")).toEqual({ name: "" });
    expect(splitModelName("qwen3:")).toEqual({ name: "qwen3" });
  });
});

describe("modelChipView", () => {
  test("no model yet → not visible (never an empty pill)", () => {
    expect(modelChipView({ model: undefined, canSwitch: true }).visible).toBe(false);
    expect(modelChipView({ model: "", canSwitch: true }).visible).toBe(false);
  });
  test("switchable: visible, not locked, label is the full id", () => {
    const v = modelChipView({ model: "x/qwen3:8b", canSwitch: true });
    expect(v).toMatchObject({ visible: true, locked: false, name: "qwen3", qualifier: "8b" });
    expect(v.accessibilityLabel).toBe("Model x/qwen3:8b");
  });
  test("locked: the label carries the toast's words", () => {
    const v = modelChipView({ model: "m", canSwitch: false });
    expect(v.locked).toBe(true);
    expect(v.accessibilityLabel).toBe(`Model m, ${MODEL_LOCKED_TOAST}`);
  });
});

describe("chipPress / toast", () => {
  test("locked → toast, unlocked → the existing picker", () => {
    expect(chipPress({ locked: true })).toBe("toast");
    expect(chipPress({ locked: false })).toBe("open-models");
  });
  test("exact owner wording", () => {
    expect(MODEL_LOCKED_TOAST).toBe("Model is set by this session");
  });
});

describe("modelChipMaxWidth", () => {
  test("402 pt compact: the input keeps >= 80 pt", () => {
    const max = modelChipMaxWidth(402, "compact");
    const field = 402 - 24 - 14;
    expect(field - 44 - 4 - max - 4 - 44).toBeGreaterThanOrEqual(80);
  });
  test("open shape allows more; never negative on tiny widths", () => {
    expect(modelChipMaxWidth(402, "open")).toBeGreaterThan(modelChipMaxWidth(402, "compact"));
    expect(modelChipMaxWidth(0, "compact")).toBe(0);
    expect(modelChipMaxWidth(-5, "open")).toBe(0);
  });
});
