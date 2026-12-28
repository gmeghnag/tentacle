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

describe("modelChipMaxWidth (the open row's budget, independent literals)", () => {
  const row = {
    fontScale: 1,
    sendNow: false,
    caption: false,
    micShown: true,
    slotShown: true,
  };
  test("390 pt: Send now + mic + slot leave 108 pt; without Send now 208 pt", () => {
    expect(modelChipMaxWidth({ ...row, windowWidth: 390, sendNow: true })).toBe(108);
    expect(modelChipMaxWidth({ ...row, windowWidth: 390 })).toBe(208);
  });
  test("402 pt with Send now: 120 pt", () => {
    expect(modelChipMaxWidth({ ...row, windowWidth: 402, sendNow: true })).toBe(120);
  });
  test("the mic caption (26 pt + a gap) lowers it", () => {
    expect(modelChipMaxWidth({ ...row, windowWidth: 390, sendNow: true, caption: true })).toBe(78);
  });
  test("a larger font widens Send now: 1.4 at 390 pt", () => {
    // 348 − (44 + 44 + 36 + ceil(96 × 1.4) = 135) − 5 gaps × 4
    expect(modelChipMaxWidth({ ...row, windowWidth: 390, sendNow: true, fontScale: 1.4 })).toBe(
      348 - 44 - 44 - 36 - 135 - 20,
    );
  });
  test("a missing mic or slot gives its room back", () => {
    expect(modelChipMaxWidth({ ...row, windowWidth: 390, micShown: false })).toBeGreaterThan(208);
    expect(modelChipMaxWidth({ ...row, windowWidth: 390, slotShown: false })).toBeGreaterThan(208);
  });
  test("never below the floor, never negative", () => {
    expect(modelChipMaxWidth({ ...row, windowWidth: 0 })).toBe(64);
    expect(modelChipMaxWidth({ ...row, windowWidth: -5, sendNow: true, caption: true })).toBe(64);
    expect(modelChipMaxWidth({ ...row, windowWidth: 320, sendNow: true, caption: true })).toBe(64);
  });
});
