import { describe, expect, test } from "bun:test";
import {
  type LabelBox,
  SCENE3D_MARKS_DEFAULT,
  declutterLabels,
  dotAt,
  hoverAt,
  labelRect,
  markControls,
  marksKey,
  parseMarks,
  sceneMarkCounts,
  toggleMarks,
} from "../src/index.ts";

const box = (x: number, y: number, depth: number, w = 80, h = 20): LabelBox => ({
  x,
  y,
  w,
  h,
  depth,
  onScreen: true,
});
const opts = { focus: null, pad: 2 };

describe("declutterLabels", () => {
  test("two overlapping pills: the nearer is full, the farther a dot", () => {
    expect(declutterLabels([box(100, 100, 0.9), box(110, 105, 0.4)], opts)).toEqual([
      "dot",
      "full",
    ]);
  });

  test("focus promotes the farther one and demotes the nearer", () => {
    const items = [box(100, 100, 0.9), box(110, 105, 0.4)];
    expect(declutterLabels(items, { focus: 0, pad: 2 })).toEqual(["full", "dot"]);
  });

  test("an out-of-range focus is ignored", () => {
    const items = [box(100, 100, 0.9), box(110, 105, 0.4)];
    expect(declutterLabels(items, { focus: 7, pad: 2 })).toEqual(["dot", "full"]);
    expect(declutterLabels(items, { focus: -1, pad: 2 })).toEqual(["dot", "full"]);
  });

  test("disjoint pills are all full", () => {
    expect(declutterLabels([box(50, 50, 0.5), box(300, 50, 0.6), box(50, 300, 0.7)], opts)).toEqual(
      ["full", "full", "full"],
    );
  });

  test("ties break by index, whatever the input order", () => {
    const a = box(100, 100, 0.5);
    const b = box(105, 100, 0.5);
    expect(declutterLabels([a, b], opts)).toEqual(["full", "dot"]);
    expect(declutterLabels([b, a], opts)).toEqual(["full", "dot"]);
  });

  test("an anchor behind the camera or off the viewport is off (and never blocks)", () => {
    const hidden = { ...box(100, 100, 0.1), onScreen: false };
    expect(declutterLabels([hidden, box(100, 100, 0.5)], opts)).toEqual(["off", "full"]);
  });

  test("everything overlapping: exactly one full, the nearest", () => {
    const items = [0.8, 0.3, 0.6, 0.5].map((d, i) => box(100 + i, 100 + i, d));
    expect(declutterLabels(items, opts)).toEqual(["dot", "full", "dot", "dot"]);
  });

  test("empty → []", () => {
    expect(declutterLabels([], opts)).toEqual([]);
  });

  test("property: no two full rects intersect (seeded random 50)", () => {
    let seed = 42;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let round = 0; round < 20; round++) {
      const items = Array.from({ length: 50 }, () =>
        box(rnd() * 400, rnd() * 300, rnd(), 30 + rnd() * 90, 14 + rnd() * 10),
      );
      const focus = round % 2 === 0 ? Math.floor(rnd() * 50) : null;
      const modes = declutterLabels(items, { focus, pad: 2 });
      const full = items.filter((_, i) => modes[i] === "full").map((b) => labelRect(b, 2));
      expect(full.length).toBeGreaterThan(0);
      for (let i = 0; i < full.length; i++) {
        for (let j = i + 1; j < full.length; j++) {
          const a = full[i];
          const b = full[j];
          if (a === undefined || b === undefined) continue;
          const hit = a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
          expect(hit).toBe(false);
        }
      }
      if (focus !== null) expect(modes[focus]).toBe("full");
    }
  });
});

describe("dotAt", () => {
  const items = [box(100, 100, 0.9), box(110, 105, 0.4), box(300, 300, 0.95)];
  const modes = declutterLabels(items, opts);

  test("hits the nearest dot within the radius", () => {
    expect(modes[0]).toBe("dot");
    expect(dotAt(items, modes, 103, 101, 12)).toBe(0);
  });

  test("never hits a full item, misses beyond the radius", () => {
    expect(dotAt(items, modes, 110, 105, 3)).toBeNull();
    expect(dotAt(items, modes, 300, 300, 12)).toBeNull();
    expect(dotAt(items, modes, 160, 160, 12)).toBeNull();
  });

  test("two dots in range: the closer to the point wins", () => {
    const xs = [box(100, 100, 0.2), box(100, 100, 0.5), box(108, 100, 0.6)];
    const m = declutterLabels(xs, opts);
    expect(m).toEqual(["full", "dot", "dot"]);
    expect(dotAt(xs, m, 107, 100, 12)).toBe(2);
    expect(dotAt(xs, m, 101, 100, 12)).toBe(1);
  });
});

describe("hoverAt", () => {
  const ho = { radius: 12, pad: 4 };

  test("clustered anchors: the hovered label stays while the mouse jitters (no flicker)", () => {
    // 0 nearer, 1 farther, anchors 8 px apart: both within the radius of a point between them
    const items = [box(100, 100, 5, 60, 16), box(108, 100, 6, 60, 16)];
    let hover: number | null = null;
    let modes = declutterLabels(items, { focus: null, pad: 4 });
    expect(modes).toEqual(["full", "dot"]);
    const seen: (number | null)[] = [];
    for (let step = 0; step < 6; step++) {
      const next = hoverAt(items, modes, hover, 104 + (step % 2) * 0.5, 100, ho);
      if (next !== hover) {
        hover = next;
        modes = declutterLabels(items, { focus: hover, pad: 4 });
      }
      seen.push(hover);
    }
    expect(seen).toEqual([1, 1, 1, 1, 1, 1]);
    expect(modes).toEqual(["dot", "full"]);
  });

  test("off the hovered label's pill and anchor: the dot under the mouse, else null", () => {
    const items = [box(100, 100, 5, 60, 16), box(108, 100, 6, 60, 16), box(300, 300, 7, 60, 16)];
    const modes = declutterLabels(items, { focus: 1, pad: 4 });
    expect(modes).toEqual(["dot", "full", "full"]);
    // on the hovered pill, far from its anchor: kept
    expect(hoverAt(items, modes, 1, 135, 90, ho)).toBe(1);
    // nowhere near any label: cleared
    expect(hoverAt(items, modes, 1, 200, 200, ho)).toBeNull();
    // no previous hover: the dot under the point
    expect(hoverAt(items, modes, null, 101, 100, ho)).toBe(0);
    // a previous hover that is now off screen is not kept
    const off = [{ ...box(100, 100, 5, 60, 16), onScreen: false }];
    expect(hoverAt(off, ["off"], 0, 100, 100, ho)).toBeNull();
  });
});

describe("marks", () => {
  test("the default: labels on, measures off", () => {
    expect(SCENE3D_MARKS_DEFAULT).toEqual({ labels: true, measures: false });
  });

  test("parseMarks: a bad shape falls back to the default per field", () => {
    expect(parseMarks(undefined)).toEqual({ labels: true, measures: false });
    expect(parseMarks("x")).toEqual({ labels: true, measures: false });
    expect(parseMarks({ labels: "no", measures: 1 })).toEqual({ labels: true, measures: false });
    expect(parseMarks({ labels: false, measures: true })).toEqual({
      labels: false,
      measures: true,
    });
  });

  test("toggleMarks flips one field, returns a new object", () => {
    const m = { labels: true, measures: false };
    expect(toggleMarks(m, "measures")).toEqual({ labels: true, measures: true });
    expect(toggleMarks(m, "labels")).toEqual({ labels: false, measures: false });
    expect(m).toEqual({ labels: true, measures: false });
  });

  test("marksKey: l L m M only", () => {
    expect(marksKey("l")).toBe("labels");
    expect(marksKey("L")).toBe("labels");
    expect(marksKey("m")).toBe("measures");
    expect(marksKey("M")).toBe("measures");
    for (const k of ["r", "1", "Escape", "", "ll"]) expect(marksKey(k)).toBeNull();
  });

  test("sceneMarkCounts: spec-level counts, absent lists are 0", () => {
    expect(sceneMarkCounts({})).toEqual({ labels: 0, dimensions: 0 });
    expect(sceneMarkCounts({ labels: [1, 2], dimensions: [1] })).toEqual({
      labels: 2,
      dimensions: 1,
    });
  });

  test("markControls: null when the scene has nothing to toggle", () => {
    expect(markControls({ labels: 0, dimensions: 0 }, SCENE3D_MARKS_DEFAULT)).toEqual({
      labels: null,
      measures: null,
    });
  });

  test("markControls: icon + word per state, measures lit per state", () => {
    const v = { labels: 3, dimensions: 2 };
    expect(markControls(v, { labels: true, measures: false })).toEqual({
      labels: { on: true, icon: "tag", word: "on" },
      measures: { lit: false },
    });
    expect(markControls(v, { labels: false, measures: true })).toEqual({
      labels: { on: false, icon: "tag.slash", word: "off" },
      measures: { lit: true },
    });
  });
});
