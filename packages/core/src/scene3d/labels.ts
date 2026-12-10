/**
 * Scene3d labels and measures (docs/feat/scene3d-labels.md): which marks a
 * viewer draws, the controls that toggle them, and the label declutter. Pure —
 * no three, no DOM, no React: the page (`scene3d-viewer/driver.ts`) projects the
 * anchors and draws; the phone and the browser page render the controls.
 *
 * Declutter (owner variant B): the nearest label wins; a label whose pill would
 * cover an already-placed one collapses to a hollow dot at its anchor; a focused
 * label (a tap / hover on its dot) is placed first.
 */

/** Which marks a viewer draws. Per row, never persisted (D4). */
export interface Scene3dMarks {
  labels: boolean;
  measures: boolean;
}

/** Labels on (decluttered), measures off until the «Measures» chip is on. */
export const SCENE3D_MARKS_DEFAULT: Readonly<Scene3dMarks> = Object.freeze({
  labels: true,
  measures: false,
});

/** A request's marks: any non-boolean field takes the default (never throws). */
export function parseMarks(x: unknown): Scene3dMarks {
  const o = typeof x === "object" && x !== null ? (x as Record<string, unknown>) : {};
  return {
    labels: typeof o.labels === "boolean" ? o.labels : SCENE3D_MARKS_DEFAULT.labels,
    measures: typeof o.measures === "boolean" ? o.measures : SCENE3D_MARKS_DEFAULT.measures,
  };
}

export type Scene3dMarkKind = keyof Scene3dMarks;

export function toggleMarks(marks: Scene3dMarks, which: Scene3dMarkKind): Scene3dMarks {
  return { ...marks, [which]: !marks[which] };
}

/** The browser page's keys: `l`/`L` labels, `m`/`M` measures (unmodified keys only). */
export function marksKey(key: string): Scene3dMarkKind | null {
  if (key === "l" || key === "L") return "labels";
  if (key === "m" || key === "M") return "measures";
  return null;
}

export interface Scene3dMarkControls {
  /** The labels toggle: tag icon full / struck + the word (never colour alone). */
  labels: { on: boolean; icon: "tag" | "tag.slash"; word: "on" | "off" } | null;
  /** The «Measures» chip: lit = ✓ + fill + bold. */
  measures: { lit: boolean } | null;
}

/** A scene's mark counts, spec-level (every variant) — `markControls`' input. */
export function sceneMarkCounts(spec: {
  labels?: readonly unknown[];
  dimensions?: readonly unknown[];
}): { labels: number; dimensions: number } {
  return { labels: spec.labels?.length ?? 0, dimensions: spec.dimensions?.length ?? 0 };
}

/**
 * The controls a scene gets: none for a kind it has nothing of (D6). Counts are
 * spec-level (every variant), so a variant switch never makes a control jump.
 */
export function markControls(
  scene: { labels: number; dimensions: number },
  marks: Scene3dMarks,
): Scene3dMarkControls {
  return {
    labels:
      scene.labels > 0
        ? marks.labels
          ? { on: true, icon: "tag", word: "on" }
          : { on: false, icon: "tag.slash", word: "off" }
        : null,
    measures: scene.dimensions > 0 ? { lit: marks.measures } : null,
  };
}

/**
 * A label on screen, CSS px: `x,y` = the projected anchor (the pill sits
 * centred above it), `w,h` = the pill, `depth` = distance ahead of the camera
 * (smaller = nearer),
 * `onScreen` = in front of the camera and inside the viewport.
 */
export interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  onScreen: boolean;
}

export type LabelMode = "full" | "dot" | "off";

/** The pill's rectangle (screen y grows down), grown by `pad` on every side. */
export function labelRect(
  b: LabelBox,
  pad: number,
): { x0: number; y0: number; x1: number; y1: number } {
  return { x0: b.x - b.w / 2 - pad, y0: b.y - b.h - pad, x1: b.x + b.w / 2 + pad, y1: b.y + pad };
}

/**
 * Greedy declutter, by input index: the focus first (if in range and on
 * screen), then nearest first, ties by index. A pill that would intersect an
 * already-`full` one is a `dot`; an anchor not on screen is `off`. Never two
 * `full` rects intersect; with any label on screen at least one is `full`.
 */
export function declutterLabels(
  items: readonly LabelBox[],
  opts: { focus: number | null; pad: number },
): LabelMode[] {
  const modes: LabelMode[] = items.map((b) => (b.onScreen ? "dot" : "off"));
  const order = items
    .map((_, i) => i)
    .filter((i) => items[i]?.onScreen === true)
    .sort((a, b) => {
      if (a === opts.focus) return -1;
      if (b === opts.focus) return 1;
      const da = items[a]?.depth ?? 0;
      const db = items[b]?.depth ?? 0;
      return da !== db ? da - db : a - b;
    });
  const placed: ReturnType<typeof labelRect>[] = [];
  for (const i of order) {
    const b = items[i];
    if (b === undefined) continue;
    const r = labelRect(b, opts.pad);
    if (placed.some((p) => r.x0 < p.x1 && p.x0 < r.x1 && r.y0 < p.y1 && p.y0 < r.y1)) continue;
    placed.push(r);
    modes[i] = "full";
  }
  return modes;
}

/** The tap/hover hit-test: the `dot` whose anchor is nearest `(x, y)` within `radius`, else null. */
export function dotAt(
  items: readonly LabelBox[],
  modes: readonly LabelMode[],
  x: number,
  y: number,
  radius: number,
): number | null {
  let best: number | null = null;
  let bestD = radius;
  for (const [i, b] of items.entries()) {
    if (modes[i] !== "dot") continue;
    const d = Math.hypot(b.x - x, b.y - y);
    if (best === null ? d <= bestD : d < bestD) {
      best = i;
      bestD = d;
    }
  }
  return best;
}

/**
 * The mouse-hover decision (the browser page): the label `prev` stays hovered
 * while the point is still on its pill (grown by `pad`) or within `radius` of
 * its anchor; otherwise the `dot` under the point (`dotAt`), else null.
 * `prev` is checked FIRST: hovering it demotes a nearer clustered label to a
 * dot whose anchor may also be under the mouse, and checking that dot first
 * would swap the two on every move (the flicker).
 */
export function hoverAt(
  items: readonly LabelBox[],
  modes: readonly LabelMode[],
  prev: number | null,
  x: number,
  y: number,
  opts: { radius: number; pad: number },
): number | null {
  const b = prev === null ? undefined : items[prev];
  if (prev !== null && b !== undefined && modes[prev] !== "off") {
    const r = labelRect(b, opts.pad);
    const onPill = x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
    if (onPill || Math.hypot(x - b.x, y - b.y) <= opts.radius) return prev;
  }
  return dotAt(items, modes, x, y, opts.radius);
}
