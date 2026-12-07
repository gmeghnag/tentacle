/**
 * Flow 55's verdict (docs/fix/mobile-hub-spinner-stall.md): the hub's arc turns
 * between two screenshots taken 0.5 s apart. Maestro only drives; this counts the
 * pixels that differ in the right-edge strip where the hub sits. `sips` (macOS)
 * crops the strip and writes it as an uncompressed BMP, so the compare is bytes.
 */
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";

export const ARC_FLOW = "55-hub-arc-spins";
/** The screenshot pairs the flow takes, one per case. */
export const ARC_PAIRS = ["arc-ctl", "arc-hid", "arc-bg1", "arc-bg2", "arc-bgrun"] as const;
/** The strip's left edge, as a share of the screenshot's width (the hub sits at the right edge). */
export const ARC_STRIP_FROM = 0.84;
/** The box's vertical span (share of the height): the hub's default spot above the composer, clear of the header spinner and the turn clock. */
export const ARC_BOX_TOP = 0.82;
export const ARC_BOX_BOTTOM = 0.91;

export interface ArcPair {
  readonly name: string;
  /** Differing pixels in the strip, or null when a shot could not be read. */
  readonly diff: number | null;
}

/** Differing pixels between two same-size BMP files (header-agnostic: the pixel array offset is read). */
export function bmpDiff(a: Uint8Array, b: Uint8Array): number | null {
  if (a.length !== b.length || a.length < 54) {
    return null;
  }
  const view = new DataView(a.buffer, a.byteOffset, a.byteLength);
  const offset = view.getUint32(10, true);
  const bits = view.getUint16(28, true);
  const px = bits / 8;
  if (!Number.isInteger(px) || px < 3) {
    return null;
  }
  let count = 0;
  for (let i = offset; i + px <= a.length; i += px) {
    for (let k = 0; k < px; k++) {
      if (a[i + k] !== b[i + k]) {
        count++;
        break;
      }
    }
  }
  return count;
}

async function strip(png: string, out: string): Promise<Uint8Array | null> {
  const dims = await $`sips -g pixelWidth -g pixelHeight ${png}`.quiet().nothrow();
  const text = dims.stdout.toString();
  const w = Number(/pixelWidth: (\d+)/.exec(text)?.[1]);
  const h = Number(/pixelHeight: (\d+)/.exec(text)?.[1]);
  if (!(w > 0 && h > 0)) {
    return null;
  }
  const x = Math.floor(w * ARC_STRIP_FROM);
  const y = Math.floor(h * ARC_BOX_TOP);
  const ch = Math.floor(h * (ARC_BOX_BOTTOM - ARC_BOX_TOP));
  const res =
    await $`sips -s format bmp -c ${ch} ${w - x} --cropOffset ${y} ${x} ${png} --out ${out}`
      .quiet()
      .nothrow();
  return res.exitCode === 0 ? new Uint8Array(readFileSync(out)) : null;
}

/** The two pairs' differing-pixel counts, from `<dir>/<name>-1.png` and `-2.png`. */
export async function arcDiffs(dir: string, names: readonly string[]): Promise<ArcPair[]> {
  const tmp = join(dir, "arc-strips");
  mkdirSync(tmp, { recursive: true });
  const pairs: ArcPair[] = [];
  for (const name of names) {
    const a = await strip(shotPath(dir, `${name}-1.png`), join(tmp, `${name}-1.bmp`));
    const b = await strip(shotPath(dir, `${name}-2.png`), join(tmp, `${name}-2.bmp`));
    pairs.push({ name, diff: a === null || b === null ? null : bmpDiff(a, b) });
  }
  return pairs;
}

/** Maestro keeps a shot under `<dir>/<run>/<flow>/takeScreenshot/`: find it by name. */
export function shotPath(dir: string, file: string): string {
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop() ?? dir;
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        stack.push(join(cur, entry.name));
      } else if (entry.name === file) {
        return join(cur, entry.name);
      }
    }
  }
  return join(dir, file);
}

/** A pair passes when its shots differ (the arc moved); an unreadable pair is no evidence. */
export function arcReportText(pairs: readonly ArcPair[]): string {
  return pairs
    .map((p) =>
      p.diff === null
        ? `arc ${p.name}: FAIL (unreadable shots)`
        : p.diff > 0
          ? `arc ${p.name}: ok (${p.diff} px differ)`
          : `arc ${p.name}: FAIL (0 px differ: the arc did not move)`,
    )
    .join("\n");
}

export function arcPassed(pairs: readonly ArcPair[]): boolean {
  return pairs.every((p) => p.diff !== null && p.diff > 0);
}
