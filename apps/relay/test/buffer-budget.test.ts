import { describe, expect, test } from "bun:test";
import { BufferBudget } from "../src/buffer-budget.ts";

const LIMITS = { legBytes: 1_000, clientBytes: 1_600, globalBytes: 3_000 };

function budget(limits: Partial<typeof LIMITS> = {}): BufferBudget {
  return new BufferBudget({ ...LIMITS, ...limits });
}

describe("BufferBudget — the per-leg bound", () => {
  test("a leg at its cap is fine; one byte past it is refused", () => {
    const b = budget();
    expect(b.observe("l1", "1.2.3.4", 1_000)).toEqual({ ok: true });
    expect(b.observe("l1", "1.2.3.4", 1_001)).toEqual({ ok: false, scope: "leg", close: "l1" });
    expect(b.totalBytes).toBe(1_001);
  });

  test("a re-read REPLACES the leg's value, never adds to it (a drain corrects it)", () => {
    const b = budget();
    b.observe("l1", "1.2.3.4", 900);
    expect(b.observe("l1", "1.2.3.4", 100)).toEqual({ ok: true });
    expect(b.totalBytes).toBe(100);
    // The same leg stated twice at the cap is still under it: absolute, not summed.
    b.observe("l1", "1.2.3.4", 1_000);
    expect(b.observe("l1", "1.2.3.4", 1_000)).toEqual({ ok: true });
  });
});

describe("BufferBudget — the per-client share", () => {
  test("two legs of ONE key cross the share together, though neither is past its leg cap", () => {
    const b = budget();
    expect(b.observe("l1", "1.2.3.4", 900)).toEqual({ ok: true });
    // Same key, second leg: 900 + 900 > 1 600.
    expect(b.observe("l2", "1.2.3.4", 900)).toEqual({ ok: false, scope: "client", close: "l2" });
    // The leg that crossed is the one closed, and a different key is untouched.
    expect(b.observe("l3", "5.6.7.8", 900)).toEqual({ ok: true });
  });

  test("releasing a client's legs deletes its sum (no stale share)", () => {
    const b = budget({ legBytes: 1_800, clientBytes: 1_600 });
    b.observe("l1", "1.2.3.4", 900);
    b.release("l1");
    // The full share is available again: a stale 900 would refuse this.
    expect(b.observe("l2", "1.2.3.4", 1_600)).toEqual({ ok: true });
  });
});

describe("BufferBudget — the global budget picks the LARGEST leg (D5)", () => {
  test("an overrun closes the biggest buffering stream, not the one that crossed", () => {
    const b = budget({ legBytes: 2_000, clientBytes: 2_000, globalBytes: 2_000 });
    b.observe("big", "10.0.0.1", 1_000);
    b.observe("mid", "10.0.0.2", 600);
    // "small" crosses the total (1 000 + 600 + 500 = 2 100 > 2 000)…
    expect(b.observe("small", "10.0.0.3", 500)).toEqual({
      ok: false,
      scope: "global",
      close: "big",
    });
  });

  test("a stream whose reader keeps up is never the one closed while a stuck one exists", () => {
    const b = budget({ legBytes: 2_000, clientBytes: 2_000, globalBytes: 2_000 });
    b.observe("stuck", "10.0.0.1", 1_500);
    b.observe("healthy", "10.0.0.2", 0);
    // The healthy leg's frame crosses the line; the stuck leg is closed instead.
    expect(b.observe("healthy", "10.0.0.2", 600)).toEqual({
      ok: false,
      scope: "global",
      close: "stuck",
    });
  });

  test("a second overrun in the same gap picks another leg (a leg is never chosen twice)", () => {
    const b = budget({ legBytes: 2_000, clientBytes: 2_000, globalBytes: 2_000 });
    b.observe("a", "10.0.0.1", 1_200);
    b.observe("b", "10.0.0.2", 700);
    // Crossing leg "c": the largest is "a"…
    const first = b.observe("c", "10.0.0.3", 200);
    expect(first).toEqual({ ok: false, scope: "global", close: "a" });
    // "a" has not closed yet (its bytes still count); the next overrun picks "b".
    expect(b.observe("c", "10.0.0.3", 300)).toEqual({
      ok: false,
      scope: "global",
      close: "b",
    });
  });

  test("an already-closing leg is not refused twice (its close was decided)", () => {
    const b = budget({ legBytes: 2_000, clientBytes: 2_000, globalBytes: 2_000 });
    b.observe("a", "10.0.0.1", 1_200);
    expect(b.observe("b", "10.0.0.2", 900)).toEqual({ ok: false, scope: "global", close: "a" });
    // The closed leg's own later observe is a plain update.
    expect(b.observe("a", "10.0.0.1", 1_200)).toEqual({ ok: true });
  });
});

describe("BufferBudget — totals, release, idempotence", () => {
  test("release is idempotent and returns every sum to 0", () => {
    const b = budget();
    b.observe("l1", "1.2.3.4", 500);
    b.observe("l2", "5.6.7.8", 400);
    expect(b.totalBytes).toBe(900);
    expect(b.legsWithBytes().sort()).toEqual(["l1", "l2"]);
    b.release("l1");
    b.release("l1");
    b.release("never-observed");
    expect(b.totalBytes).toBe(400);
    b.release("l2");
    expect(b.totalBytes).toBe(0);
    expect(b.legsWithBytes()).toEqual([]);
  });

  test("a leg that drained to 0 leaves the totals without being released", () => {
    const b = budget();
    b.observe("l1", "1.2.3.4", 800);
    b.observe("l1", "1.2.3.4", 0);
    expect(b.totalBytes).toBe(0);
    expect(b.legsWithBytes()).toEqual([]);
  });

  test("a released leg does not keep a client sum (the map follows live legs)", () => {
    const b = budget({ clientBytes: 1_000 });
    b.observe("l1", "1.2.3.4", 900);
    b.release("l1");
    // A fresh leg of the same key may take the WHOLE share again.
    expect(b.observe("l2", "1.2.3.4", 1_000)).toEqual({ ok: true });
    expect(b.totalBytes).toBe(1_000);
  });
});
