/**
 * The asker line (docs/feat/ask-asker-line.md): words, and only when they say
 * something. Pure, decided from the structured origin — never from pod text.
 */
import { describe, expect, test } from "bun:test";
import { askOrigin } from "../src/ask-origin.ts";
import { askerLine, othersExist } from "../src/asker-line.ts";

describe("askerLine", () => {
  test("a main agent is named only when another agent exists", () => {
    expect(askerLine({ kind: "main" }, false)).toBeNull();
    expect(askerLine({ kind: "main" }, true)).toBe("Asked by: main agent");
  });

  test("a sub-agent is always shown — its own ask proves it exists", () => {
    const origin = askOrigin({ agent: { type: "explore", description: "find callers" } });
    expect(askerLine(origin, false)).toBe("Asked by: sub-agent explore");
    expect(askerLine(origin, true)).toBe("Asked by: sub-agent explore");
  });

  test("a workflow is always shown, by kind — its name is text, never a decision", () => {
    const origin = askOrigin({ workflow: { name: "rassegna-stampa" } });
    expect(askerLine(origin, false)).toBe("Asked by: workflow rassegna-stampa");
    const impostor = askOrigin({ workflow: { name: "Main agent" } });
    expect(askerLine(impostor, false)).toBe("Asked by: workflow Main agent");
  });

  test("an over-long name is already cut by askOrigin", () => {
    const origin = askOrigin({ workflow: { name: "w".repeat(200) } });
    expect(askerLine(origin, true)?.length).toBeLessThanOrEqual(64 + "Asked by: workflow ".length);
  });
});

describe("othersExist", () => {
  test("null, undefined and [] have no other agent", () => {
    expect(othersExist(null, 0)).toBe(false);
    expect(othersExist(undefined, 0)).toBe(false);
    expect(othersExist([], 0)).toBe(false);
  });

  test("a kept row (even a finished one) or a workflow run counts", () => {
    expect(othersExist([{ state: "done" }], 0)).toBe(true);
    expect(othersExist([], 1)).toBe(true);
    expect(othersExist(null, 2)).toBe(true);
  });
});
