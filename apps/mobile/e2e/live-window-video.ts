/**
 * Flow 51c's moving picture (docs/feat/desktop-live-view-phone.md, step D): a
 * DRAWN window as H.264, generated per run like `pngFixture`. Never a capture of
 * anybody's screen.
 *
 * Constrained baseline, level 3.1 (what the media sidecar offers), one IDR then
 * P frames, an access-unit delimiter before each. The encoder is the smallest
 * legal one: a macroblock is either raw samples (`I_PCM`) or skipped, so there is
 * no transform, no prediction and no table.
 */

const MB = 16;
export const LIVE_WINDOW = { width: 352, height: 224 } as const;
const COLS = LIVE_WINDOW.width / MB;
const ROWS = LIVE_WINDOW.height / MB;
/** The bar moves one macroblock every this many frames: ~6 s across at 30 fps. */
const FRAMES_PER_STEP = 8;
/** The bar's rows, in macroblocks; its width is two. */
const BAR = { top: 11, rows: 2, cols: 2 } as const;

export type Rgb = readonly [number, number, number];
/** Two colours no screen of the app uses: `live-picture-check.ts` looks for both. */
export const MARKER_A: Rgb = [230, 0, 150];
export const MARKER_B: Rgb = [120, 220, 0];

const PAPER: Rgb = [236, 236, 241];
const CHROME: Rgb = [201, 201, 210];
const SIDE: Rgb = [220, 220, 228];
const INK: Rgb = [138, 138, 148];
const BAR_COLOR: Rgb = [58, 110, 165];

/** x, y, w, h, colour: later ones paint over earlier ones. */
const SHAPES: readonly (readonly [number, number, number, number, Rgb])[] = [
  [0, 0, 352, 20, CHROME],
  [8, 6, 8, 8, INK],
  [20, 6, 8, 8, INK],
  [32, 6, 8, 8, INK],
  [136, 7, 80, 6, INK],
  [0, 20, 84, 204, SIDE],
  [10, 34, 56, 6, INK],
  [10, 48, 44, 6, INK],
  [10, 62, 60, 6, INK],
  [100, 32, 80, 48, MARKER_A],
  [256, 32, 80, 48, MARKER_B],
  [100, 98, 236, 6, INK],
  [100, 112, 204, 6, INK],
  [100, 126, 220, 6, INK],
];

/** Bits, most significant first. */
class Bits {
  private readonly bytes: number[] = [];
  private used = 0;

  bit(value: number): void {
    if (this.used === 0) this.bytes.push(0);
    if (value !== 0) {
      const last = this.bytes.length - 1;
      this.bytes[last] = (this.bytes[last] ?? 0) | (0x80 >> this.used);
    }
    this.used = (this.used + 1) % 8;
  }
  u(value: number, width: number): void {
    for (let i = width - 1; i >= 0; i--) this.bit((value >> i) & 1);
  }
  /** Unsigned Exp-Golomb. */
  ue(value: number): void {
    const width = Math.floor(Math.log2(value + 1));
    this.u(0, width);
    this.u(value + 1, width + 1);
  }
  align(): void {
    while (this.used !== 0) this.bit(0);
  }
  /** Whole bytes; the caller has aligned. */
  raw(bytes: Uint8Array): void {
    for (const byte of bytes) this.bytes.push(byte);
  }
  /** The payload closed by its stop bit. */
  end(): number[] {
    this.bit(1);
    return this.bytes;
  }
}

/** One NAL unit: start code, header, payload with emulation prevention. */
function nal(header: number, payload: readonly number[]): number[] {
  const out = [0, 0, 0, 1, header];
  let zeros = 0;
  for (const byte of payload) {
    if (zeros >= 2 && byte <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return out;
}

function parameterSets(): number[] {
  const sps = new Bits();
  sps.u(66, 8); // baseline
  sps.u(0xe0, 8); // constrained
  sps.u(31, 8); // level 3.1
  sps.ue(0);
  sps.ue(4); // frame_num: 8 bits
  sps.ue(2); // output order = decode order
  sps.ue(1); // one reference frame
  sps.bit(0);
  sps.ue(COLS - 1);
  sps.ue(ROWS - 1);
  sps.bit(1); // frames only
  sps.bit(1); // direct_8x8_inference
  sps.bit(0); // no cropping
  sps.bit(0); // no VUI
  const pps = new Bits();
  pps.ue(0);
  pps.ue(0);
  pps.bit(0); // CAVLC
  pps.bit(0);
  pps.ue(0); // one slice group
  pps.ue(0);
  pps.ue(0);
  pps.bit(0);
  pps.u(0, 2);
  pps.ue(0);
  pps.ue(0);
  pps.ue(0);
  pps.bit(1); // the slice says whether it deblocks
  pps.bit(0);
  pps.bit(0);
  return [...nal(0x67, sps.end()), ...nal(0x68, pps.end())];
}

const clamp = (value: number): number => Math.max(16, Math.min(235, Math.round(value)));
/** BT.601, limited range. */
const yuv = ([r, g, b]: Rgb): Rgb => [
  clamp(16 + 0.257 * r + 0.504 * g + 0.098 * b),
  clamp(128 - 0.148 * r - 0.291 * g + 0.439 * b),
  clamp(128 + 0.439 * r - 0.368 * g - 0.071 * b),
];

/** The drawn window at a point, with the bar on its `bar`-th step. */
export function colourAt(x: number, y: number, bar: number): Rgb {
  const col = Math.floor(x / MB);
  const row = Math.floor(y / MB);
  if (row >= BAR.top && row < BAR.top + BAR.rows && barCovers(col, bar)) return BAR_COLOR;
  let colour = PAPER;
  for (const [left, top, w, h, fill] of SHAPES) {
    if (x >= left && x < left + w && y >= top && y < top + h) colour = fill;
  }
  return colour;
}

const barCovers = (col: number, bar: number): boolean =>
  Array.from({ length: BAR.cols }, (_, i) => (bar + i) % COLS).includes(col);

/** One macroblock's 384 samples: 16×16 luma, then 8×8 of each chroma. */
function samples(col: number, row: number, bar: number): Uint8Array {
  const out = new Uint8Array(384);
  for (let i = 0; i < 256; i++) {
    out[i] = yuv(colourAt(col * MB + (i % 16), row * MB + (i >> 4), bar))[0];
  }
  for (let i = 0; i < 64; i++) {
    const [, u, v] = yuv(colourAt(col * MB + (i % 8) * 2, row * MB + (i >> 3) * 2, bar));
    out[256 + i] = u;
    out[320 + i] = v;
  }
  return out;
}

const DELIMITER = nal(0x09, [0xf0]);

function keyframe(): number[] {
  const bits = new Bits();
  bits.ue(0);
  bits.ue(7); // I
  bits.ue(0);
  bits.u(0, 8); // frame_num
  bits.ue(0); // idr_pic_id
  bits.u(0, 2); // dec_ref_pic_marking
  bits.ue(0); // QP delta
  bits.ue(1); // no deblocking
  for (let mb = 0; mb < COLS * ROWS; mb++) {
    bits.ue(25); // I_PCM
    bits.align();
    bits.raw(samples(mb % COLS, Math.floor(mb / COLS), 0));
  }
  return [...DELIMITER, ...parameterSets(), ...nal(0x65, bits.end())];
}

/** A P frame: the macroblocks the bar entered or left, everything else skipped. */
function delta(frameNum: number, before: number, after: number): number[] {
  const bits = new Bits();
  bits.ue(0);
  bits.ue(5); // P
  bits.ue(0);
  bits.u(frameNum, 8);
  bits.bit(0); // default reference count
  bits.bit(0); // default reference list
  bits.bit(0); // sliding window
  bits.ue(0); // QP delta
  bits.ue(1); // no deblocking
  let skipped = 0;
  for (let mb = 0; mb < COLS * ROWS; mb++) {
    const col = mb % COLS;
    const row = Math.floor(mb / COLS);
    const inBand = row >= BAR.top && row < BAR.top + BAR.rows;
    if (!inBand || barCovers(col, before) === barCovers(col, after)) {
      skipped++;
      continue;
    }
    bits.ue(skipped);
    skipped = 0;
    bits.ue(5 + 25); // I_PCM inside a P slice
    bits.align();
    bits.raw(samples(col, row, after));
  }
  if (skipped > 0) bits.ue(skipped);
  return [...DELIMITER, ...nal(0x41, bits.end())];
}

/** The whole clip: one keyframe, then the bar once across. Played in a loop. */
export function liveWindowVideo(): Uint8Array {
  const out: number[][] = [keyframe()];
  for (let frame = 1; frame < COLS * FRAMES_PER_STEP; frame++) {
    out.push(
      delta(frame, Math.floor((frame - 1) / FRAMES_PER_STEP), Math.floor(frame / FRAMES_PER_STEP)),
    );
  }
  return Uint8Array.from(out.flat());
}
