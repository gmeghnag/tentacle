/**
 * Q1 (fix/desktop-browser-routing D3): "the browser tools can act on this
 * window's browser right now?". A daemon's link is LAZY, so `status()` alone
 * says `idle` until a browser tool ran — the hub answering is the real signal,
 * and a probe that hangs or throws must read as NOT linked (a hard ask is safe,
 * a refusal on a guess is not).
 */
import { describe, expect, test } from "bun:test";
import { browserLinked } from "../src/browser-link.ts";

const linkOf = (state: "idle" | "connected") => ({ status: () => ({ state }) as never });

describe("browserLinked", () => {
  // Mutation: probe first / ignore `status()` → a probe call on every act → red.
  test("a connected link answers true without probing", async () => {
    let probes = 0;
    const linked = await browserLinked(linkOf("connected"), async () => {
      probes += 1;
      return false;
    });
    expect(linked).toBe(true);
    expect(probes).toBe(0);
  });

  test("an idle link asks the hub", async () => {
    expect(await browserLinked(linkOf("idle"), async () => true)).toBe(true);
    expect(await browserLinked(linkOf("idle"), async () => false)).toBe(false);
  });

  // Mutation: await the probe alone (no race) → this test hangs → red.
  test("a probe that never answers is false within the timeout", async () => {
    const started = Date.now();
    const linked = await browserLinked(linkOf("idle"), () => new Promise<boolean>(() => {}), 20);
    expect(linked).toBe(false);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  // Mutation: let a rejection escape → the act fails instead of asking → red.
  test("a probe that throws is false", async () => {
    expect(
      await browserLinked(linkOf("idle"), () => Promise.reject(new Error("no socket")), 20),
    ).toBe(false);
  });
});
