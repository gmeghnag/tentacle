/**
 * The rail's geometry for the browser (docs/feat/web-v2-rail.md), pure. Every
 * number is the phone's (`step-rail.ts`, `chevron.ts`); the browser's type scale
 * is 1, so a phone point is a CSS px. The CSS only consumes the variables.
 */
import { CHEVRON_BOX, chevronTurn } from "../../mobile/src/chevron.ts";
import {
  BRANCH_REACH,
  BRANCH_TURN,
  GUTTER,
  branchGeometry,
  nodeY,
} from "../../mobile/src/step-rail.ts";
import { type NodeKind, railSegments } from "./rail-segments.ts";

/**
 * Air between the group header's chevron box and its words, px. Owner 10/12: the
 * mockup's ≈ 3 px was too tight. The phone's 4 pt gap after a glyph left-aligned
 * in a 12 pt box leaves ≈ 8 pt of air; here the box is the rail gutter, so the gap
 * is wider to keep that air.
 */
export const GROUP_HEAD_GAP = 10;

/** The chevron's box: the rail gutter, so glyph and rail line share one axis. */
export const GROUP_CHEVRON_BOX = GUTTER;

/** The phone's box for the same glyph (kept for the test that pins the air). */
export const PHONE_CHEVRON_BOX = CHEVRON_BOX.group;

/** CSS custom properties for one step (`subline` = a `$ command` line sits under the intent). */
export function railVars(
  subline: boolean,
  node: NodeKind = "dot",
): Readonly<Record<string, string>> {
  const ny = nodeY(1, subline);
  // The row's height is only known to the browser (`.wv-down` runs to `bottom: 0`), so only the
  // tops and the `up`/`branch` heights are read from here.
  const seg = railSegments({
    ny,
    rowHeight: ny,
    thread: { up: true, down: true },
    node,
    ...(subline ? { branch: branchGeometry(1) } : {}),
  });
  return {
    "--rail-gutter": `${GUTTER}px`,
    "--rail-ny": `${ny}px`,
    "--rail-up-top": `${seg.up?.top ?? 0}px`,
    "--rail-up-h": `${seg.up?.height ?? 0}px`,
    "--rail-down-top": `${seg.down?.top ?? ny}px`,
    "--rail-branch-top": `${seg.branch?.top ?? ny}px`,
    "--rail-branch-h": `${seg.branch?.height ?? 0}px`,
    "--rail-turn": `${BRANCH_TURN}px`,
    "--rail-reach": `${BRANCH_REACH}px`,
    "--rail-head-gap": `${GROUP_HEAD_GAP}px`,
  };
}

/** The group chevron's turn: `rotate` degrees and the lift that keeps it on the text's centre. */
export function groupChevron(open: boolean): { readonly deg: number; readonly lift: number } {
  return chevronTurn("group", open);
}
