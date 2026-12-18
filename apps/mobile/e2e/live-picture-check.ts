/**
 * Flow 51c's verdict (docs/feat/desktop-live-view-phone.md, step D): the picture
 * of the computer's window is really on the phone's screen, and it moves. Maestro
 * only drives; this reads two screenshots taken one after the other.
 *
 * The drawn window (`live-window-video.ts`) has two marker colours no screen of
 * the app uses. Both must be there, in both shots; they also say where the
 * picture is, at any size and either way up, so the band where the bar runs can
 * be compared point by point. A blank box, a spinner or a frozen frame fails.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { shotPath } from "./arc-check.ts";

export const VIEW_FLOW = "51c-desktop-view";
/** The screenshot pairs the flow takes: `<name>-1.png`, `<name>-2.png`. */
export const VIEW_PAIRS = ["view-portrait", "view-landscape"] as const;

export interface Picture {
  readonly width: number;
  readonly height: number;
  /** The colour at a point, top-left origin. */
  readonly at: (x: number, y: number) => readonly [number, number, number];
}

/** An uncompressed 24/32-bit BMP, as `sips` writes it. */
export function readBmp(bytes: Uint8Array): Picture | null {
  if (bytes.length < 54) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = view.getUint32(10, true);
  const width = view.getInt32(18, true);
  const signed = view.getInt32(22, true);
  const height = Math.abs(signed);
  const px = view.getUint16(28, true) / 8;
  if ((px !== 3 && px !== 4) || width <= 0 || height === 0) return null;
  const stride = Math.ceil((width * px) / 4) * 4;
  if (offset + stride * height > bytes.length) return null;
  return {
    width,
    height,
    at: (x, y) => {
      const row = signed > 0 ? height - 1 - y : y;
      const i = offset + row * stride + x * px;
      return [bytes[i + 2] ?? 0, bytes[i + 1] ?? 0, bytes[i] ?? 0];
    },
  };
}

/** By dominance, not distance: the video's and the screen's colour spaces shift both. */
const isMarkerA = (r: number, g: number, b: number): boolean =>
  r > 170 && g < 90 && b > 90 && b < 210;
const isMarkerB = (r: number, g: number, b: number): boolean =>
  g > 170 && b < 110 && r > 70 && r < 200;

interface Spot {
  readonly x: number;
  readonly y: number;
}

/** The middle of the pixels a test picks; `null` under 0.1 % of the screen. */
function middle(picture: Picture, test: (r: number, g: number, b: number) => boolean): Spot | null {
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < picture.height; y += 2) {
    for (let x = 0; x < picture.width; x += 2) {
      if (!test(...picture.at(x, y))) continue;
      count++;
      sumX += x;
      sumY += y;
    }
  }
  if (count * 4 < picture.width * picture.height * 0.001) return null;
  return { x: sumX / count, y: sumY / count };
}

// The drawn window's own units (`live-window-video.ts`): the markers' middles and
// the bar's band.
const A = { x: 140, y: 56 };
const B = { x: 296, y: 56 };
const BAND = { left: 0, right: 352, top: 180, bottom: 204 };
/** A bar that moved one step changes 16 × 24 points on each side of it. */
const MOVED_MIN = 300;
const CHANGED = 40;

export type Verdict = { readonly ok: true; readonly moved: number } | { ok: false; why: string };

export function judgePair(first: Picture, second: Picture): Verdict {
  if (first.width !== second.width || first.height !== second.height) {
    return { ok: false, why: "the two shots have different sizes" };
  }
  const a = middle(first, isMarkerA);
  const b = middle(first, isMarkerB);
  if (a === null || b === null) return { ok: false, why: "no picture: a marker is missing" };
  if (middle(second, isMarkerA) === null || middle(second, isMarkerB) === null) {
    return { ok: false, why: "the picture is gone in the second shot" };
  }
  // One unit along the window's width, and the one «down» from it: a shot taken
  // in landscape may come out on its side.
  const u = { x: (b.x - a.x) / (B.x - A.x), y: (b.y - a.y) / (B.x - A.x) };
  const v = { x: -u.y, y: u.x };
  let moved = 0;
  for (let y = BAND.top; y < BAND.bottom; y++) {
    for (let x = BAND.left; x < BAND.right; x++) {
      const px = Math.round(a.x + u.x * (x - A.x) + v.x * (y - A.y));
      const py = Math.round(a.y + u.y * (x - A.x) + v.y * (y - A.y));
      if (px < 0 || py < 0 || px >= first.width || py >= first.height) continue;
      const one = first.at(px, py);
      const two = second.at(px, py);
      if (one.some((value, i) => Math.abs(value - (two[i] ?? 0)) > CHANGED)) moved++;
    }
  }
  return moved >= MOVED_MIN
    ? { ok: true, moved }
    : { ok: false, why: `the picture is frozen (${moved} points moved)` };
}

async function load(png: string, out: string): Promise<Picture | null> {
  const made = await $`sips -s format bmp ${png} --out ${out}`.quiet().nothrow();
  return made.exitCode === 0 ? readBmp(new Uint8Array(readFileSync(out))) : null;
}

export interface PairReport {
  readonly name: string;
  readonly verdict: Verdict;
}

export async function livePictureReport(
  dir: string,
  names: readonly string[] = VIEW_PAIRS,
): Promise<PairReport[]> {
  const tmp = join(dir, "live-picture");
  mkdirSync(tmp, { recursive: true });
  const out: PairReport[] = [];
  for (const name of names) {
    const [one, two] = await Promise.all(
      ["1", "2"].map((n) => load(shotPath(dir, `${name}-${n}.png`), join(tmp, `${name}-${n}.bmp`))),
    );
    out.push({
      name,
      verdict: one && two ? judgePair(one, two) : { ok: false, why: "unreadable shots" },
    });
  }
  return out;
}

export const livePicturePassed = (pairs: readonly PairReport[]): boolean =>
  pairs.length > 0 && pairs.every((p) => p.verdict.ok);

export const livePictureText = (pairs: readonly PairReport[]): string =>
  pairs
    .map(({ name, verdict }) =>
      verdict.ok
        ? `picture ${name}: ok (${verdict.moved} points moved)`
        : `picture ${name}: FAIL (${verdict.why})`,
    )
    .join("\n");
