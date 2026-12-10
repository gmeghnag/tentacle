/**
 * Width per block (docs/feat/web-app-chat.md §5): the owner's conversation
 * variant B «lettura larga» as ONE decision. Prose reads at ≤ 720 px; tool
 * groups, code, diffs, tables and asks use the wide lane (≤ 1040 px); a user
 * bubble sits on the right edge of the wide lane. Components only map a lane to
 * its class; the CSS for the classes is generated here (`laneCss`, served as a
 * virtual stylesheet by `vite.config.ts`), so the numbers have no second copy.
 */
import type { MdBlock } from "../../mobile/src/markdown.ts";
import type { Row } from "../../mobile/src/transcript-rows.ts";

export const PROSE_MAX_PX = 720;
export const WIDE_MAX_PX = 1040;

export type Lane = "prose" | "wide";

/** A transcript row's kind, plus the page's own rows: an ask, a pending (queued) bubble. */
export type LaneKind = Row["kind"] | "ask" | "pending";

export interface RowLane {
  /** `per-block`: the row's markdown blocks pick their own lane (`mdBlockLane`). */
  readonly lane: Lane | "per-block";
  readonly align: "start" | "end";
}

/**
 * Where every visual (chart, diagram, 3D scene, image) sits: the PROSE column,
 * at the shared left edge (docs/feat/web-inline-visuals.md OD1) — in the
 * conversation, at its reading width, never a wider surface beside it.
 */
export const VISUAL_LANE: Lane = "prose";

export function rowLane(row: { readonly kind: LaneKind; readonly visual?: boolean }): RowLane {
  switch (row.kind) {
    case "user":
    case "pending":
      return { lane: "wide", align: "end" };
    case "tool":
      return { lane: row.visual === true ? VISUAL_LANE : "wide", align: "start" };
    case "ask":
      return { lane: "wide", align: "start" };
    case "assistant":
    case "reasoning":
      return { lane: "per-block", align: "start" };
    case "notice":
    case "context":
      return { lane: "prose", align: "start" };
  }
}

export function mdBlockLane(block: MdBlock): Lane {
  switch (block.kind) {
    case "code":
    case "table":
      return "wide";
    case "paragraph":
    case "heading":
    case "list":
    case "quote":
    case "rule":
    case "literal":
      return "prose";
  }
}

/** The lane → class map the components use. */
export const LANE_CLASS: Readonly<Record<Lane, string>> = {
  prose: "lane-prose",
  wide: "lane-wide",
};

/** The two lane classes, from the constants above. */
export function laneCss(): string {
  return [
    // Variant B has ONE left edge: a prose row starts where the wide lane starts
    // (the transcript centres a WIDE column), it is only narrower on the right.
    `.row.${LANE_CLASS.prose} { max-width: ${PROSE_MAX_PX}px; width: 100%; margin-left: max(0px, calc((100% - ${WIDE_MAX_PX}px) / 2)); margin-right: auto; }`,
    // `.row.lane-wide` (0,2,0) so a later bare `.row` rule cannot narrow it; plain `.lane-wide` stays for non-row users (composer, chips).
    `.row.${LANE_CLASS.wide} { max-width: ${WIDE_MAX_PX}px; width: 100%; }`,
    `.${LANE_CLASS.wide} { max-width: ${WIDE_MAX_PX}px; width: 100%; }`,
    "",
  ].join("\n");
}
