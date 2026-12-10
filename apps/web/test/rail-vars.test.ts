/**
 * docs/feat/web-v2-rail.md D2/D6: the rail numbers are the phone own, and the
 * owner chevron gap fix (10/12) is pinned. Mutation: GROUP_HEAD_GAP = 3 -> red.
 */
import { describe, expect, test } from "bun:test";
import {
  BRANCH_REACH,
  BRANCH_TURN,
  GUTTER,
  branchGeometry,
  nodeY,
} from "../../mobile/src/step-rail.ts";
import {
  GROUP_CHEVRON_BOX,
  GROUP_HEAD_GAP,
  PHONE_CHEVRON_BOX,
  groupChevron,
  railVars,
} from "../src/rail-vars.ts";

describe("railVars", () => {
  test("equals the phone geometry, with and without the $ line", () => {
    for (const subline of [true, false]) {
      const v = railVars(subline);
      const b = branchGeometry(1);
      expect(v["--rail-gutter"]).toBe(`${GUTTER}px`);
      expect(v["--rail-ny"]).toBe(`${nodeY(1, subline)}px`);
      // The branch starts at the node's bottom edge (r = 4), ends where the phone's does.
      if (subline) {
        expect(v["--rail-branch-top"]).toBe(`${b.top + 4}px`);
        expect(v["--rail-branch-h"]).toBe(`${b.height - 4}px`);
      }
      expect(v["--rail-up-top"]).toBe("-8px");
      expect(v["--rail-up-h"]).toBe(`${nodeY(1, subline) - 4 + 8}px`);
      expect(v["--rail-down-top"]).toBe(`${nodeY(1, subline) + 4}px`);
      expect(v["--rail-turn"]).toBe(`${BRANCH_TURN}px`);
      expect(v["--rail-reach"]).toBe(`${BRANCH_REACH}px`);
    }
  });

  test("the node sits lower with a $ line than alone", () => {
    expect(nodeY(1, true)).not.toBe(nodeY(1, false));
    expect(railVars(true)["--rail-ny"]).not.toBe(railVars(false)["--rail-ny"]);
  });
});

describe("group header chevron (owner 10/12)", () => {
  test("a real gap to the words, at least the phone's air, the box is the rail gutter", () => {
    expect(GROUP_HEAD_GAP).toBeGreaterThanOrEqual(8);
    expect(GROUP_CHEVRON_BOX).toBe(GUTTER);
    // The phone: 4 pt gap after a glyph left-aligned in its box.
    expect(GROUP_HEAD_GAP + (GROUP_CHEVRON_BOX - GUTTER)).toBeGreaterThanOrEqual(
      4 + (PHONE_CHEVRON_BOX - GUTTER),
    );
    expect(railVars(false)["--rail-head-gap"]).toBe(`${GROUP_HEAD_GAP}px`);
  });

  test("one chevron turned a quarter when open, as on the phone", () => {
    expect(groupChevron(false).deg).toBe(0);
    expect(groupChevron(true).deg).toBe(90);
    expect(groupChevron(true).lift).toBeGreaterThan(0);
  });
});
