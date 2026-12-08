/**
 * The one chevron (docs/feat/browser-ask-switch.md D7): a group header's `❯`
 * turned by the open state, and the desktop banner's, from ONE table — so the
 * two surfaces can never drift to different glyphs or angles.
 */
import { describe, expect, test } from "bun:test";
import { CHEVRON_BOX, chevronTurn } from "../src/chevron.ts";

describe("chevronTurn", () => {
  test("a group header: closed points right, open points down", () => {
    expect(chevronTurn("group", false)).toEqual({ deg: 0, lift: 0 });
    expect(chevronTurn("group", true)).toEqual({ deg: 90, lift: chevronTurn("group", true).lift });
    expect(chevronTurn("group", true).lift).toBeGreaterThan(0);
  });

  test("the lease banner: closed points down, open points up", () => {
    expect(chevronTurn("lease", false).deg).toBe(90);
    expect(chevronTurn("lease", true).deg).toBe(-90);
    // Both states carry the same lift: the glyph turns in place.
    expect(chevronTurn("lease", false).lift).toBe(chevronTurn("lease", true).lift);
    expect(chevronTurn("lease", true).lift).toBeGreaterThan(0);
  });

  test("the box is one width for both states, and never zero", () => {
    for (const place of ["group", "lease"] as const) {
      expect(CHEVRON_BOX[place]).toBeGreaterThan(0);
    }
  });
});
