import { describe, expect, test } from "bun:test";
import { type TraceSpan, summarize, timeSpan } from "../src/latency-trace.ts";

function clock(...ticks: number[]): () => number {
  let i = 0;
  return () => ticks[Math.min(i++, ticks.length - 1)] ?? 0;
}

describe("timeSpan", () => {
  test("records the exact ms and ok:true, with bytes", async () => {
    const spans: TraceSpan[] = [];
    const r = await timeSpan(
      (s) => spans.push(s),
      "p",
      clock(10, 35),
      async () => "abc",
      (v) => v.length,
    );
    expect(r).toBe("abc");
    expect(spans).toEqual([{ phase: "p", ms: 25, ok: true, bytes: 3 }]);
  });

  test("on throw records ok:false and rethrows the same error object", async () => {
    const spans: TraceSpan[] = [];
    const err = new Error("boom");
    let caught: unknown;
    try {
      await timeSpan(
        (s) => spans.push(s),
        "p",
        clock(0, 7),
        async () => {
          throw err;
        },
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(err);
    expect(spans).toEqual([{ phase: "p", ms: 7, ok: false }]);
  });

  test("a throwing sink is swallowed", async () => {
    const r = await timeSpan(
      () => {
        throw new Error("disk full");
      },
      "p",
      clock(0, 1),
      async () => 5,
    );
    expect(r).toBe(5);
  });

  test("an undefined sink never reads the clock", async () => {
    let reads = 0;
    const r = await timeSpan(
      undefined,
      "p",
      () => {
        reads++;
        return 0;
      },
      async () => 1,
    );
    expect(r).toBe(1);
    expect(reads).toBe(0);
  });
});

describe("summarize", () => {
  test("p50/p95 per phase (nearest rank)", () => {
    const spans: TraceSpan[] = Array.from({ length: 20 }, (_, i) => ({
      phase: "a",
      ms: (i + 1) * 10,
      ok: true,
    }));
    spans.push({ phase: "b", ms: 4, ok: true });
    expect(summarize(spans)).toEqual({
      a: { n: 20, p50: 100, p95: 190 },
      b: { n: 1, p50: 4, p95: 4 },
    });
  });

  test("empty input", () => {
    expect(summarize([])).toEqual({});
  });
});
