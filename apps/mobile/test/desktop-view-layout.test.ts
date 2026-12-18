/**
 * The watched window's picture has an AREA in both orientations, and rotating
 * keeps the same WebView (docs/feat/desktop-live-view-phone.md step B). Without
 * the first, the stream plays into a view 0 points high; without the second,
 * turning the phone restarts it.
 *
 * Observed in a CHILD process by `desktop-live-layout-harness.ts` (Yoga, the
 * engine React Native uses; a `mock.module` is process-global).
 *
 * Mutations: hand `DesktopLiveView` a height of 0, or key the picture's box by
 * the orientation → red.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
interface Observed {
  readonly before: Rect | null;
  readonly web: Rect | null;
  readonly picture: Rect;
  readonly close: Rect;
  readonly trail: string;
}

function observe(): Record<string, Observed> {
  const child = Bun.spawnSync({
    cmd: [process.execPath, join(import.meta.dir, "desktop-live-layout-harness.ts")],
    stdout: "pipe",
    stderr: "pipe",
  });
  const line = child.stdout
    .toString()
    .split("\n")
    .find((one) => one.startsWith("VIEW "));
  if (child.exitCode !== 0 || line === undefined) {
    throw new Error(`the layout harness failed (${child.exitCode}): ${child.stderr.toString()}`);
  }
  return JSON.parse(line.slice("VIEW ".length)) as Record<string, Observed>;
}

const seen = observe();
const at = (key: string): Observed => {
  const found = seen[key];
  if (found === undefined) throw new Error(`not observed: ${key}`);
  return found;
};

test.each(["402x874", "440x956", "874x402", "956x440"])(
  "%s: the page waits for the measure, then fills the picture's box",
  (key) => {
    const { before, web, picture } = at(key);
    expect(before).toBeNull();
    expect(web).toEqual(picture);
    expect(picture.height).toBeGreaterThan(300);
    expect(picture.width).toBeGreaterThan(300);
  },
);

test("portrait: the full width, with the strip under it inside the safe area", () => {
  for (const [key, width, height] of [
    ["402x874", 402, 874],
    ["440x956", 440, 956],
  ] as const) {
    const { picture, close } = at(key);
    expect(picture).toMatchObject({ x: 0, y: 62, width });
    expect(close.y).toBeGreaterThanOrEqual(picture.y + picture.height);
    expect(close.y + close.height).toBeLessThanOrEqual(height - 34);
  }
});

test("landscape: the strip is 230 wide beside it, clear of the notch", () => {
  for (const [key, width] of [
    ["874x402", 874],
    ["956x440", 956],
  ] as const) {
    const { picture, close } = at(key);
    expect(picture.x).toBe(62);
    expect(picture.width).toBe(width - 62 - 62 - 230);
    expect(close.x).toBeGreaterThanOrEqual(picture.x + picture.width);
    expect(close.x + close.width).toBeLessThanOrEqual(width - 62);
  }
});

test("rotating the phone keeps the same WebView mounted", () => {
  expect(at("402x874").trail).toContain("DesktopLiveView");
  expect(at("874x402").trail).toBe(at("402x874").trail);
  expect(at("956x440").trail).toBe(at("440x956").trail);
});
