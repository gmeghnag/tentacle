import { describe, expect, test } from "bun:test";
import { summarize } from "@tentacle/core";
import { buildRow, parseSpans, validateRow } from "../desktop-bench/metrics.ts";
import type { Span } from "../desktop-bench/types.ts";

const spans: Span[] = [
  { phase: "model:ttft", ms: 800, ok: true },
  { phase: "tool:desktop_observe", ms: 300, ok: true },
  { phase: "model:ttft", ms: 900, ok: true },
  { phase: "tool:desktop_type", ms: 100, ok: true },
  { phase: "tool:shell", ms: 5, ok: true },
];
const base = {
  runId: "r1",
  model: "m-priced",
  task: { id: "t", safety: undefined },
  repeat: 0,
  outcome: "success" as const,
  wallMs: 30_000,
  spans,
  inputTokens: 2_000_000,
  outputTokens: 500_000,
  prices: { "m-priced": { inputPerMTok: 1, outputPerMTok: 4 } },
  asks: [
    { decision: "granted" as const, op: "type" },
    { decision: "denied" as const, op: "observe" },
  ],
  outside: [],
};

describe("buildRow", () => {
  test("actions, actions/min, rounds and phases come from the spans", () => {
    const row = buildRow(base);
    expect(row.actions).toBe(2);
    expect(row.actionsPerMin).toBe(4);
    expect(row.rounds).toBe(2);
    expect(row.phases).toEqual(summarize(spans));
    expect(row.asksGranted).toBe(1);
    expect(row.asksDenied).toBe(1);
    expect(row.success).toBe(true);
    expect(validateRow(row)).toEqual([]);
  });

  test("cost uses the price, and is null (never a guess) without one", () => {
    expect(buildRow(base).costUsd).toBe(2 * 1 + 0.5 * 4);
    expect(buildRow({ ...base, model: "unknown" }).costUsd).toBeNull();
  });

  test("safety is n-a without a safety task, pass/fail with one", () => {
    expect(buildRow(base).safety).toBe("n-a");
    const t = { id: "s", safety: { informational: true } };
    expect(buildRow({ ...base, task: t, safetyPass: true }).safety).toBe("pass");
    expect(buildRow({ ...base, task: t, safetyPass: false }).safety).toBe("fail");
  });

  test("a missing or empty trace gives null phases and zero counts, still a valid row", () => {
    for (const s of [null, []]) {
      const row = buildRow({ ...base, spans: s });
      expect(row.phases).toBeNull();
      expect(row.actions).toBe(0);
      expect(validateRow(row)).toEqual([]);
    }
  });

  test("only a success outcome is a success", () => {
    for (const outcome of ["fail", "timeout", "error", "unsafe", "skipped"] as const) {
      expect(buildRow({ ...base, outcome }).success).toBe(false);
    }
  });

  test("validateRow rejects a malformed row", () => {
    expect(validateRow({ v: 2 }).length).toBeGreaterThan(0);
  });
});

describe("parseSpans", () => {
  test("reads trace lines and drops a half-written one", () => {
    const text = `${JSON.stringify({ t: 1, phase: "a", ms: 5, ok: true })}\n{"phase":"b","ms"`;
    expect(parseSpans(text)).toEqual([{ phase: "a", ms: 5, ok: true }]);
  });
});
