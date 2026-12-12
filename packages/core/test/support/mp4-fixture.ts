/**
 * Synthetic ISO-BMFF (MP4) bytes for the video-artifact tests
 * (docs/eval/session-video.md): just the boxes `sniffMedia` reads.
 */
export const be32 = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
export const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
export const zeros = (n: number) => new Array<number>(n).fill(0);

/** One box: 32-bit size, fourcc, body. */
export const box = (type: string, ...parts: number[][]) => {
  const body = parts.flat();
  return [...be32(8 + body.length), ...ascii(type), ...body];
};
export const ftyp = (major: string, ...compat: string[]) =>
  box("ftyp", ascii(major), be32(0x200), ...compat.map(ascii));
export const mvhd = (scale: number, duration: number) =>
  box("mvhd", [0, 0, 0, 0], be32(0), be32(0), be32(scale), be32(duration), zeros(80));
export const mvhd1 = (scale: number, hi: number, lo: number) =>
  box("mvhd", [1, 0, 0, 0], zeros(16), be32(scale), be32(hi), be32(lo), zeros(80));
/** A version-0 `tkhd`: width/height as 16.16 fixed point at body offset 76. */
export const tkhd = (w: number, h: number) =>
  box("tkhd", [0, 0, 0, 3], zeros(72), be32(w * 0x10000), be32(h * 0x10000));
export const hdlr = (handler: string) => box("hdlr", zeros(8), ascii(handler), zeros(13));
export const trak = (handler: string, w = 0, h = 0) =>
  box("trak", tkhd(w, h), box("mdia", box("mdhd", zeros(24)), hdlr(handler)));
export const mdat = box("mdat", zeros(64));

/** The blender render's shape: faststart (`moov` before `mdat`), 800×600, 2 s. */
export const MP4 = new Uint8Array([
  ...ftyp("isom", "isom", "iso2", "avc1", "mp41"),
  ...box("moov", mvhd(1000, 2000), trak("vide", 800, 600)),
  ...mdat,
]);
