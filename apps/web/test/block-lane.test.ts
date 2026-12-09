/**
 * docs/feat/web-app-chat.md §5: the owner's variant B (prose ≤ 720 px, wide
 * blocks ≤ 1040 px, user bubbles on the right edge) as one decision.
 * Mutation: map `table` to `prose` → red.
 */
import { describe, expect, test } from "bun:test";
import type { MdBlock } from "../../mobile/src/markdown.ts";
import {
  type LaneKind,
  PROSE_MAX_PX,
  WIDE_MAX_PX,
  laneCss,
  mdBlockLane,
  rowLane,
} from "../src/block-lane.ts";

describe("block lanes", () => {
  test("the two widths are the owner's", () => {
    expect(PROSE_MAX_PX).toBe(720);
    expect(WIDE_MAX_PX).toBe(1040);
  });

  test("every row kind maps to its lane", () => {
    const cases: [LaneKind, string, "start" | "end"][] = [
      ["user", "wide", "end"],
      ["pending", "wide", "end"],
      ["tool", "wide", "start"],
      ["ask", "wide", "start"],
      ["notice", "prose", "start"],
      ["context", "prose", "start"],
      ["assistant", "per-block", "start"],
      ["reasoning", "per-block", "start"],
    ];
    for (const [kind, lane, align] of cases) {
      expect({ kind, ...rowLane({ kind }) }).toEqual({ kind, lane: lane as never, align });
    }
  });

  test("every markdown block kind maps to its lane", () => {
    const blocks: [MdBlock, string][] = [
      [{ kind: "code", lang: "ts", text: "x" }, "wide"],
      [{ kind: "code", lang: "diff", text: "+a" }, "wide"],
      [{ kind: "table", header: ["a"], rows: [["1"]] }, "wide"],
      [{ kind: "paragraph", children: [] }, "prose"],
      [{ kind: "heading", depth: 2, children: [] }, "prose"],
      [{ kind: "list", ordered: false, start: null, items: [] }, "prose"],
      [{ kind: "quote", children: [] }, "prose"],
      [{ kind: "rule" }, "prose"],
      [{ kind: "literal", text: "<b>" }, "prose"],
    ];
    for (const [block, lane] of blocks) {
      expect(`${block.kind}:${mdBlockLane(block)}`).toBe(`${block.kind}:${lane}`);
    }
  });

  test("the CSS is generated from the constants (no second copy)", () => {
    const css = laneCss();
    expect(css).toContain(".lane-prose");
    expect(css).toContain(`max-width: ${PROSE_MAX_PX}px`);
    expect(css).toContain(".lane-wide");
    expect(css).toContain(`max-width: ${WIDE_MAX_PX}px`);
  });
});
