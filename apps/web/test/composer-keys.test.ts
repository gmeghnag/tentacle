/** docs/feat/web-app-chat.md §7: the composer's keys, one pure decision. */
import { describe, expect, test } from "bun:test";
import { type KeyInput, keyAction } from "../src/composer-keys.ts";

const k = (over: Partial<KeyInput>): KeyInput => ({
  key: "Enter",
  shift: false,
  isComposing: false,
  running: false,
  text: "hello",
  ...over,
});

describe("keyAction", () => {
  test("Enter idle sends, Enter while running queues", () => {
    expect(keyAction(k({}))).toBe("send");
    expect(keyAction(k({ running: true }))).toBe("queue");
  });
  test("Shift+Enter is a newline, idle or running", () => {
    expect(keyAction(k({ shift: true }))).toBe("newline");
    expect(keyAction(k({ shift: true, running: true }))).toBe("newline");
  });
  test("Esc stops only a running turn", () => {
    expect(keyAction(k({ key: "Escape", running: true }))).toBe("stop");
    expect(keyAction(k({ key: "Escape", running: false }))).toBe("none");
  });
  test("a blank Enter does nothing (never a stop)", () => {
    expect(keyAction(k({ text: "  \n " }))).toBe("none");
    expect(keyAction(k({ text: "", running: true }))).toBe("none");
  });
  test("an IME-composing key never sends a half word", () => {
    expect(keyAction(k({ isComposing: true }))).toBe("none");
    expect(keyAction(k({ isComposing: true, running: true }))).toBe("none");
    expect(keyAction(k({ key: "Escape", isComposing: true, running: true }))).toBe("none");
  });
  test("other keys do nothing", () => {
    expect(keyAction(k({ key: "a" }))).toBe("none");
  });
});
