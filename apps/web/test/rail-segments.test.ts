/**
 * docs/fix/web-rail-polish.md: the rail line is continuous across the transcript's
 * row gap, stops at a node's edge, and a click never paints the UA's blue ring.
 * Mutation: ROW_GAP = 0 or NODE_RADIUS = 0 -> red.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { branchGeometry, nodeY } from "../../mobile/src/step-rail.ts";
import type { ThreadPos } from "../../mobile/src/tool-steps.ts";
import { NODE_RADIUS, type NodeKind, ROW_GAP, railSegments } from "../src/rail-segments.ts";

const KINDS: NodeKind[] = ["dot", "therefore"];
const THREADS: ThreadPos[] = [
  { up: false, down: false },
  { up: false, down: true },
  { up: true, down: false },
  { up: true, down: true },
];

describe("railSegments", () => {
  test("no gap: row N's down ends where row N+1's up starts, over the row gap", () => {
    for (const subline of [true, false]) {
      for (const h of [40, 56, 120]) {
        const ny = nodeY(1, subline);
        const a = railSegments({
          ny,
          rowHeight: h,
          thread: { up: false, down: true },
          node: "dot",
        });
        const b = railSegments({
          ny,
          rowHeight: h,
          thread: { up: true, down: false },
          node: "dot",
        });
        if (!a.down || !b.up) throw new Error("segments missing");
        // Row B sits at y = h + ROW_GAP in A's coordinates.
        expect(a.down.top + a.down.height).toBe(h);
        expect(h + ROW_GAP + b.up.top).toBe(h);
      }
    }
  });

  test("segments never enter the node's interval, dot and therefore", () => {
    for (const node of KINDS) {
      const r = NODE_RADIUS[node];
      for (const subline of [true, false]) {
        const ny = nodeY(1, subline);
        const s = railSegments({
          ny,
          rowHeight: 80,
          thread: { up: true, down: true },
          node,
          ...(subline ? { branch: branchGeometry(1) } : {}),
        });
        if (!s.up || !s.down) throw new Error("segments missing");
        expect(s.up.top + s.up.height).toBeLessThanOrEqual(ny - r);
        expect(s.down.top).toBeGreaterThanOrEqual(ny + r);
        if (subline) {
          if (!s.branch) throw new Error("branch missing");
          expect(s.branch.top).toBeGreaterThanOrEqual(ny + r);
        }
        for (const sp of [s.up, s.down, s.branch])
          if (sp) expect(sp.height).toBeGreaterThanOrEqual(0);
      }
    }
  });

  test("the first row of a run draws nothing above, the last nothing below", () => {
    for (const thread of THREADS) {
      const s = railSegments({ ny: 12, rowHeight: 40, thread, node: "dot" });
      expect(s.up === null).toBe(!thread.up);
      expect(s.down === null).toBe(!thread.down);
    }
  });

  test("a mismatched flag ends the line at the row's own bottom, visibly", () => {
    const s = railSegments({
      ny: 12,
      rowHeight: 40,
      thread: { up: false, down: true },
      node: "dot",
    });
    expect(s.down ? s.down.top + s.down.height : -1).toBe(40);
  });

  test("a tiny row never gives a negative height", () => {
    const s = railSegments({
      ny: 12,
      rowHeight: 4,
      thread: { up: true, down: true },
      node: "therefore",
    });
    expect(s.down?.height).toBe(0);
  });

  test("matches the phone: without the radius the centres are nodeY / branchGeometry", () => {
    const ny = nodeY(1, true);
    const b = branchGeometry(1);
    const s = railSegments({
      ny,
      rowHeight: 80,
      thread: { up: true, down: true },
      node: "dot",
      branch: b,
    });
    expect((s.up?.top ?? 0) + (s.up?.height ?? 0) + NODE_RADIUS.dot).toBe(ny);
    expect((s.down?.top ?? 0) - NODE_RADIUS.dot).toBe(ny);
    expect((s.branch?.top ?? 0) - NODE_RADIUS.dot).toBe(b.top);
    expect((s.branch?.top ?? 0) + (s.branch?.height ?? 0)).toBe(b.top + b.height);
  });
});

describe("focus styling (CSS pin)", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

  test("mouse focus shows nothing, keyboard focus is a neutral outline", () => {
    expect(css).toMatch(/:focus:not\(:focus-visible\)\s*\{\s*outline:\s*none/);
    expect(css).toMatch(/(^|\n):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--c-sec\)/);
    expect(css).toMatch(/\.wv-head:focus-visible[^{]*\{[^}]*outline-offset:\s*-2px/);
    for (const m of css.matchAll(/outline[^;]*;/g)) expect(m[0]).not.toContain("--c-accent");
  });

  test("ROW_GAP is the transcript's real gap and the radii are the nodes' real boxes", () => {
    expect(css).toMatch(new RegExp(`\\.transcript \\{[^}]*gap: ${ROW_GAP}px`));
    const box = (sel: string) =>
      Number(new RegExp(`${sel} \\{[^}]*?width: (\\d+)px`).exec(css)?.[1] ?? Number.NaN);
    expect(box("\\.wv-node")).toBe(NODE_RADIUS.dot * 2);
    expect(box("\\.wv-therefore")).toBe(NODE_RADIUS.therefore * 2);
  });

  test("the segments read the variables, not the node centre", () => {
    expect(css).toMatch(/\.wv-up \{[^}]*top: var\(--rail-up-top\)/);
    expect(css).toMatch(/\.wv-down \{[^}]*top: var\(--rail-down-top\)/);
  });
});
