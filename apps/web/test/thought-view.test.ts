/**
 * docs/fix/web-hide-reasoning.md: the web transcript never shows the model's
 * reasoning text, only «∴ Thought · 12 s» (phone parity).
 * Mutation: restore the old `Prose muted` branch in Session.tsx → the guard is red.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ReasoningRow } from "../../mobile/src/transcript-rows.ts";
import { reasoningRowView } from "../src/thought-view.ts";

const SAMPLE = `User's question: "Tell me about Dante." No tools needed.`;
const row = (over: Partial<ReasoningRow>): ReasoningRow => ({
  kind: "reasoning",
  key: "r1",
  text: SAMPLE,
  version: SAMPLE.length,
  ...over,
});

describe("reasoningRowView", () => {
  test("shows the duration, never the text", () => {
    const v = reasoningRowView(row({ ms: 12000 }));
    expect(v.label).toBe("∴ Thought · 12 s");
    expect(v.label + v.a11yLabel).not.toContain("Dante");
  });
  test("live (no ms): label is exactly «∴ Thought»", () => {
    expect(reasoningRowView(row({ text: SAMPLE.repeat(50) })).label).toBe("∴ Thought");
  });
  test("reload (empty text, stored ms)", () => {
    expect(reasoningRowView(row({ text: "", version: 0, ms: 4000 })).label).toBe("∴ Thought · 4 s");
  });
  test("sub-second", () => {
    expect(reasoningRowView(row({ ms: 400 })).label).toContain("<1 s");
  });
  test("no ms and no text never throws", () => {
    expect(reasoningRowView(row({ text: "", version: 0 })).label).toBe("∴ Thought");
  });
});

describe("Session.tsx reasoning case", () => {
  test("never reads row.text", () => {
    const src = readFileSync(new URL("../src/screens/Session.tsx", import.meta.url), "utf8");
    const start = src.indexOf('case "reasoning"');
    const end = src.indexOf('case "tool"');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(src.slice(start, end)).not.toContain("row.text");
  });
});
