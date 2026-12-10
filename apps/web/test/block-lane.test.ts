/**
 * docs/feat/web-app-chat.md §5: the owner's variant B (prose ≤ 720 px, wide
 * blocks ≤ 1040 px, user bubbles on the right edge) as one decision.
 * Mutation: map `table` to `prose` → red.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { MdBlock } from "../../mobile/src/markdown.ts";
import {
  LANE_CLASS,
  type LaneKind,
  PROSE_MAX_PX,
  VISUAL_LANE,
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

  test("a visual tool row (chart, diagram, scene, image) is the PROSE lane: same left edge as prose", () => {
    expect(VISUAL_LANE).toBe("prose");
    expect(rowLane({ kind: "tool", visual: true })).toEqual({ lane: "prose", align: "start" });
    expect(rowLane({ kind: "tool", visual: false })).toEqual({ lane: "wide", align: "start" });
    expect(LANE_CLASS[VISUAL_LANE]).toBe("lane-prose");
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

  test("prose starts on the wide lane's LEFT edge, never centred inside it (variant B: one left edge)", () => {
    const prose = laneCss()
      .split("\n")
      .find((l) => l.includes(".lane-prose"));
    expect(prose).toBeDefined();
    // The row is centred as a WIDE column, so its left margin is half the space the wide lane leaves.
    expect(prose ?? "").toContain(`margin-left: max(0px, calc((100% - ${WIDE_MAX_PX}px) / 2))`);
    expect(prose ?? "").toContain("margin-right: auto");
    // Specific enough to beat `.row { margin: 0 auto }` whatever the stylesheet order.
    expect(prose ?? "").toContain(".row.lane-prose");
  });

  test("the wide lane is a .row rule, so stylesheet order cannot shrink it", () => {
    expect(laneCss()).toContain(".row.lane-wide { max-width: 1040px; width: 100%; }");
  });

  test("no bare `.row` rule in styles.css sets max-width", () => {
    const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
    for (const m of css.matchAll(/(^|\})\s*([^{}]+)\{([^{}]*)\}/g)) {
      const sels = (m[2] ?? "").split(",").map((x) => x.trim());
      if (sels.includes(".row")) expect(m[3]).not.toContain("max-width");
    }
  });
});
