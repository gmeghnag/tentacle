import { describe, expect, test } from "bun:test";
import {
  DELETE_EVENTS,
  ENTER_EVENTS,
  KEYS_MAX,
  KEYS_TAIL,
  typeBudgetMs,
  typePlan,
} from "../src/typing.js";

// biome-ignore lint/suspicious/noExplicitAny: CDP command shapes
type Any = Record<string, any>;

const keys = (plan: { commands: Any[] }) =>
  plan.commands
    .filter((c) => c.method === "Input.dispatchKeyEvent")
    .map((c) => `${c.params.type}:${c.params.key}`);

describe("typing plan (docs/fix/browser-type-real-input.md)", () => {
  // Step 0's exact shape: 12 code points → 12 keyDown(text)/keyUp pairs, in order,
  // and NO Input.insertText (insertText opened the list but never filled it).
  test("attachable + focused: one keyDown(text)/keyUp pair per code point, no insertText", () => {
    const plan = typePlan({ text: "Roma Termini" });
    expect(plan).toMatchObject({ via: "keys" });
    expect("bulk" in plan).toBe(false);
    expect(keys(plan)).toEqual(
      [..."Roma Termini"].flatMap((ch) => [`keyDown:${ch}`, `keyUp:${ch}`]),
    );
    expect(plan.commands.some((c) => c.method === "Input.insertText")).toBe(false);
    for (const c of plan.commands) {
      expect(c.method).toBe("Input.dispatchKeyEvent");
      if (c.params.type === "keyDown") {
        expect(c.params.text).toBe(c.params.key);
        expect(c.params.unmodifiedText).toBe(c.params.key);
      }
    }
  });

  test("an emoji is ONE key pair (surrogate pairs stay whole)", () => {
    const plan = typePlan({ text: "a😀" });
    expect(keys(plan)).toEqual(["keyDown:a", "keyUp:a", "keyDown:😀", "keyUp:😀"]);
  });

  test('a newline is Enter (a key), never a key named "\\n"', () => {
    const plan = typePlan({ text: "a\nb" });
    expect(keys(plan)).toEqual([
      "keyDown:a",
      "keyUp:a",
      "rawKeyDown:Enter",
      "char:Enter",
      "keyUp:Enter",
      "keyDown:b",
      "keyUp:b",
    ]);
  });

  test("text over KEYS_MAX: one insertText head, KEYS_TAIL pairs as keys, bulk:true", () => {
    const text = "x".repeat(KEYS_MAX + 10);
    const plan = typePlan({ text });
    expect(plan).toMatchObject({ via: "keys", bulk: true });
    const inserts = plan.commands.filter((c) => c.method === "Input.insertText");
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.params.text).toBe("x".repeat(KEYS_MAX + 10 - KEYS_TAIL));
    expect(keys(plan)).toHaveLength(KEYS_TAIL * 2);
    // Head first, then the tail's keys.
    expect(plan.commands[0]?.method).toBe("Input.insertText");
    // A huge text stays bounded: 64 KB is one insertText + 32 CDP calls.
    const big = typePlan({ text: "y".repeat(64 * 1024) });
    expect(big.commands).toHaveLength(1 + KEYS_TAIL * 2);
  });

  test("exactly KEYS_MAX is keys only; one more switches to head + tail", () => {
    expect(typePlan({ text: "z".repeat(KEYS_MAX) }).commands).toHaveLength(KEYS_MAX * 2);
    expect(typePlan({ text: "z".repeat(KEYS_MAX + 1) }).bulk).toBe(true);
  });

  test("submit sends the real Enter events after the text", () => {
    const plan = typePlan({ text: "hi", submit: true });
    expect(plan.commands.slice(-ENTER_EVENTS.length)).toEqual(ENTER_EVENTS);
    expect(ENTER_EVENTS.map((c) => c.params.type)).toEqual(["rawKeyDown", "char", "keyUp"]);
    const ch = ENTER_EVENTS[1]?.params;
    expect(ch).toMatchObject({ key: "Enter", code: "Enter", text: "\r" });
    expect(ENTER_EVENTS[0]?.params.windowsVirtualKeyCode).toBe(13);
  });

  test("empty text clears with Delete on the selection", () => {
    const plan = typePlan({ text: "" });
    expect(plan.commands).toEqual(DELETE_EVENTS);
    expect(DELETE_EVENTS[0]?.params).toMatchObject({ key: "Delete", code: "Delete" });
  });

  test("declined / not attachable / not focused → value, with the reason and NO command", () => {
    const declined = typePlan({ text: "hi", declined: true, attachable: false, focused: false });
    expect(declined).toMatchObject({ via: "value" });
    expect(declined.why).toContain("cancelled");
    expect("commands" in declined).toBe(false);
    const detached = typePlan({ text: "hi", attachable: false });
    expect(detached.why).toContain("cannot attach");
    const unfocused = typePlan({ text: "hi", focused: false });
    expect(unfocused.why).toContain("focus");
    expect("commands" in unfocused).toBe(false);
  });

  test("a keystroke budget stays under the hub's 30 s op timeout", () => {
    expect(typeBudgetMs("Roma Termini", 3000)).toBe(3120);
    expect(typeBudgetMs("", 3000)).toBe(3010);
    expect(typeBudgetMs("a".repeat(64 * 1024), 3000)).toBe(3000 + 10 * KEYS_MAX);
  });
});
