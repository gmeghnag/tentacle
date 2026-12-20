/**
 * feat/desktop-auto-accept D7: the right slot's indicator, and its ONE addition.
 * PURE, so this is the whole behaviour — the bar only paints the string.
 * Mutation: drop the `desktop` branch → the second row is red.
 */
import { describe, expect, test } from "bun:test";
import { autoAcceptHints } from "../src/auto-accept-hint.ts";

const autoAcceptHint = (facts: Parameters<typeof autoAcceptHints>[0]) => autoAcceptHints(facts)[0];

describe("the auto-accept indicator", () => {
  test("off is off, and names the switch the person has", () => {
    expect(autoAcceptHint({ on: false })).toBe("auto-accept off (shift+tab)");
    // A daemon with the desktop does not change the OFF text: today's asks.
    expect(autoAcceptHint({ on: false, desktop: true })).toBe("auto-accept off (shift+tab)");
  });

  test("on says whether it now includes desktop control", () => {
    expect(autoAcceptHint({ on: true })).toBe("auto-accept on");
    expect(autoAcceptHint({ on: true, desktop: true })).toBe("auto-accept on (+desktop)");
  });
});
