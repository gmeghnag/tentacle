import { describe, expect, test } from "bun:test";
import { info, warning } from "@tentacle/core";
import {
  CLEARED_ELSEWHERE_NOTICE,
  CLEAR_DID_NOTHING_NOTICE,
  type ClearStep,
  clearCommandStep,
  clearErrorNotice,
  clearFailedNotice,
  clearNoopNotice,
} from "../src/clear-command.ts";

// docs/feat/clear-keeps-jobs.md — T17: the pure decision behind `/clear`.

const base = { running: false, ownTurn: true, compacting: false, clearing: false };
const step = (over: Partial<typeof base>): ClearStep => clearCommandStep({ ...base, ...over });

describe("clearCommandStep", () => {
  test("idle: clear", () => {
    expect(step({})).toBe("clear");
  });

  test("a clear already in flight is busy; a compaction blocks it", () => {
    expect(step({ clearing: true })).toBe("busy");
    expect(step({ clearing: true, running: true })).toBe("busy");
    expect(step({ compacting: true })).toBe("compacting");
  });

  test("an own running turn is stopped first; another device's turn is left to the daemon's refusal", () => {
    // Mutation: swap the `running` / `ownTurn` order → both rows below fail.
    expect(step({ running: true, ownTurn: true })).toBe("stop_then_clear");
    expect(step({ running: true, ownTurn: false })).toBe("clear");
  });
});

describe("notices", () => {
  test("the failure notice says the chat is still the same session", () => {
    expect(clearFailedNotice("a turn is already running")).toEqual(
      warning("/clear failed: a turn is already running — still in this session"),
    );
  });

  test("a dropped link is 'no answer' (the clear may have landed), any other error is 'still in this session'", () => {
    expect(clearErrorNotice("link dropped — the request was not retried")).toEqual(
      warning("/clear: no answer — the screen follows the daemon when the link is back"),
    );
    expect(clearErrorNotice("a turn is already running")).toEqual(
      clearFailedNotice("a turn is already running"),
    );
  });

  test("the foreign-clear notice", () => {
    expect(CLEARED_ELSEWHERE_NOTICE).toEqual(
      info("the conversation was cleared on another device"),
    );
  });

  test("a `{0, 0}` clear with a chat on screen is said; an empty transcript says nothing", () => {
    // docs/fix/clear-silent-noop.md. Mutation: drop `chatShown` → the last two fail.
    expect(clearNoopNotice({ before: 0, after: 0, chatShown: true })).toBe(
      CLEAR_DID_NOTHING_NOTICE,
    );
    expect(clearNoopNotice({ before: 0, after: 0, chatShown: false })).toBeNull();
    // A real clear (it reset something) is never a complaint.
    expect(clearNoopNotice({ before: 6, after: 1, chatShown: true })).toBeNull();
  });
});
