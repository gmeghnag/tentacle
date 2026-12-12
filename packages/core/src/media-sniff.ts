/**
 * Is a presented artifact a VIDEO or an AUDIO file, from its bytes alone
 * (docs/feat/session-video.md SV1)? A container sniff, never codec gating: an
 * ISO-BMFF `ftyp` (MP4/M4V/MOV/M4A), an MP3 (`ID3` or an MPEG audio frame), a
 * `RIFF…WAVE`. WebM/MKV/AVI are not recognised: they stay `other` (a file).
 *
 * The bytes may come from a pod (AGENTS §7: not trusted), so the walk is
 * BOUNDED and never throws: at most `MAX_BOXES` boxes, `MAX_DEPTH` levels, and
 * a box whose size runs past its parent stops that level — what was read so far
 * is kept (a video with no dimensions), never guessed. Pure: no I/O.
 */
import { MAX_ARTIFACT_DURATION_MS } from "@tentacle/protocol";

export interface MediaSniff {
  readonly kind: "video" | "audio";
  readonly mimeType: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
}

const MAX_SIDE = 65535;
const MAX_BOXES = 4096;
const MAX_DEPTH = 6;

/** Major/compatible brands that make an `ftyp` a video container. */
const VIDEO_BRANDS = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "M4V ",
  "M4VP",
  "M4VH",
  "dash",
]);
/** Major brands of an audio-only MPEG-4 file (iTunes `.m4a`/`.m4b`). */
const AUDIO_BRANDS = new Set(["M4A ", "M4B "]);
const QUICKTIME = "qt  ";

/** Boxes the walk descends into: down to a track's header and handler. */
const CONTAINERS = new Set(["moov", "trak", "mdia"]);

function u32be(b: Uint8Array, i: number): number | undefined {
  if (i < 0 || i + 4 > b.length) return undefined;
  return (
    (b[i] ?? 0) * 0x1000000 + (((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0))
  );
}

function u32le(b: Uint8Array, i: number): number | undefined {
  if (i < 0 || i + 4 > b.length) return undefined;
  return (
    (b[i + 3] ?? 0) * 0x1000000 + (((b[i + 2] ?? 0) << 16) | ((b[i + 1] ?? 0) << 8) | (b[i] ?? 0))
  );
}

function ascii(b: Uint8Array, i: number, n: number): string {
  if (i < 0 || i + n > b.length) return "";
  return String.fromCharCode(...b.subarray(i, i + n));
}

/** A duration in whole ms, or undefined when unknown, zero or past the wire's cap. */
function millis(units: number, perSecond: number): number | undefined {
  if (!(perSecond > 0) || !(units > 0)) return undefined;
  const ms = Math.round((units / perSecond) * 1000);
  return ms >= 1 && ms <= MAX_ARTIFACT_DURATION_MS ? ms : undefined;
}

interface Track {
  handler: string;
  width?: number;
  height?: number;
}

interface Movie {
  durationMs?: number;
  width?: number;
  height?: number;
  video: boolean;
  audio: boolean;
}

/** `mvhd`: the movie's timescale and duration (version 0: 32-bit, 1: 64-bit). */
function readMvhd(b: Uint8Array, body: number, end: number, movie: Movie): void {
  const version = b[body];
  const scaleAt = body + (version === 1 ? 20 : 12);
  const durAt = scaleAt + 4;
  if (durAt + (version === 1 ? 8 : 4) > end) return;
  const scale = u32be(b, scaleAt) ?? 0;
  let units: number;
  if (version === 1) {
    units = (u32be(b, durAt) ?? 0) * 0x100000000 + (u32be(b, durAt + 4) ?? 0);
  } else {
    units = u32be(b, durAt) ?? 0;
    if (units === 0xffffffff) return; // "unknown"
  }
  const ms = millis(units, scale);
  if (ms !== undefined) movie.durationMs = ms;
}

/** `tkhd`: the track's presentation size, 16.16 fixed point after the matrix. */
function readTkhd(b: Uint8Array, body: number, end: number, track: Track): void {
  const at = body + (b[body] === 1 ? 88 : 76);
  if (at + 8 > end) return;
  const w = Math.floor((u32be(b, at) ?? 0) / 0x10000);
  const h = Math.floor((u32be(b, at + 4) ?? 0) / 0x10000);
  if (w >= 1 && w <= MAX_SIDE && h >= 1 && h <= MAX_SIDE) {
    track.width = w;
    track.height = h;
  }
}

/** Walk sibling boxes in `[start, end)`; a malformed box stops this level only. */
function walk(
  b: Uint8Array,
  start: number,
  end: number,
  depth: number,
  movie: Movie,
  track: Track | undefined,
  count: { n: number },
): void {
  let o = start;
  while (o + 8 <= end && count.n < MAX_BOXES) {
    count.n += 1;
    let size = u32be(b, o) ?? 0;
    const type = ascii(b, o + 4, 4);
    let header = 8;
    if (size === 1) {
      // 64-bit size: anything past 4 GiB is past our (≤ 20 MiB) buffer.
      if (o + 16 > end || u32be(b, o + 8) !== 0) return;
      size = u32be(b, o + 12) ?? 0;
      header = 16;
    } else if (size === 0) {
      size = end - o; // "to the end of the enclosing box"
    }
    if (size < header || o + size > end) return;
    const body = o + header;
    const boxEnd = o + size;
    if (type === "mvhd") {
      readMvhd(b, body, boxEnd, movie);
    } else if (type === "tkhd" && track) {
      readTkhd(b, body, boxEnd, track);
    } else if (type === "hdlr" && track && body + 12 <= boxEnd) {
      track.handler = ascii(b, body + 8, 4);
    } else if (type === "trak" && depth < MAX_DEPTH) {
      const t: Track = { handler: "" };
      walk(b, body, boxEnd, depth + 1, movie, t, count);
      if (t.handler === "vide") {
        movie.video = true;
        if (movie.width === undefined && t.width !== undefined && t.height !== undefined) {
          movie.width = t.width;
          movie.height = t.height;
        }
      } else if (t.handler === "soun") {
        movie.audio = true;
      }
    } else if (CONTAINERS.has(type) && depth < MAX_DEPTH) {
      walk(b, body, boxEnd, depth + 1, movie, track, count);
    }
    o = boxEnd;
  }
}

/** The `ftyp` brands (major first), bounded by the box, or null when there is none. */
function ftypBrands(b: Uint8Array): string[] | null {
  if (ascii(b, 4, 4) !== "ftyp") return null;
  const size = u32be(b, 0) ?? 0;
  const end = Math.min(size, b.length);
  if (size < 16 || end < 16) return null;
  const brands = [ascii(b, 8, 4)];
  for (let i = 16; i + 4 <= end && brands.length < 64; i += 4) {
    brands.push(ascii(b, i, 4));
  }
  return brands;
}

function sniffIsoBmff(b: Uint8Array): MediaSniff | undefined {
  const brands = ftypBrands(b);
  if (brands === null) return undefined;
  const major = brands[0] ?? "";
  const audioBrand = AUDIO_BRANDS.has(major);
  const quicktime = major === QUICKTIME;
  if (!audioBrand && !quicktime && !brands.some((brand) => VIDEO_BRANDS.has(brand))) {
    return undefined;
  }
  const movie: Movie = { video: false, audio: false };
  walk(b, 0, b.length, 0, movie, undefined, { n: 0 });
  const duration = movie.durationMs !== undefined ? { durationMs: movie.durationMs } : {};
  // An audio brand, or a generic one whose tracks are all sound, is audio.
  if (audioBrand || (movie.audio && !movie.video)) {
    return { kind: "audio", mimeType: "audio/mp4", ...duration };
  }
  const dims =
    movie.width !== undefined && movie.height !== undefined
      ? { width: movie.width, height: movie.height }
      : {};
  return {
    kind: "video",
    mimeType: quicktime ? "video/quicktime" : "video/mp4",
    ...dims,
    ...duration,
  };
}

/**
 * An MPEG audio frame header (layer II–III), not AAC/ADTS and not a reserved
 * value. Layer I (`FF FE`/`FF FF` with MPEG-1) is refused: `FF FE` is the
 * UTF-16LE byte-order mark, so a text file must never pass as an `.mp3`.
 */
function isMpegFrame(b: Uint8Array): boolean {
  const b1 = b[1] ?? 0;
  const b2 = b[2] ?? 0;
  if (b[0] !== 0xff || (b1 & 0xe0) !== 0xe0) return false;
  const version = (b1 >> 3) & 0x03;
  const layer = (b1 >> 1) & 0x03;
  const bitrate = (b2 >> 4) & 0x0f;
  const rate = (b2 >> 2) & 0x03;
  return version !== 0x01 && layer !== 0x00 && layer !== 0x03 && bitrate !== 0x0f && rate !== 0x03;
}

/** `RIFF…WAVE`: the duration from `fmt ` byte rate and the `data` chunk size. */
function sniffWav(b: Uint8Array): MediaSniff | undefined {
  if (ascii(b, 0, 4) !== "RIFF" || ascii(b, 8, 4) !== "WAVE") return undefined;
  let byteRate = 0;
  let dataSize = 0;
  let o = 12;
  for (let n = 0; o + 8 <= b.length && n < MAX_BOXES; n += 1) {
    const id = ascii(b, o, 4);
    const size = u32le(b, o + 4) ?? 0;
    if (id === "fmt " && o + 20 <= b.length) {
      byteRate = u32le(b, o + 16) ?? 0;
    } else if (id === "data") {
      dataSize = size;
      break;
    }
    o += 8 + size + (size % 2);
  }
  const ms = millis(dataSize, byteRate);
  return { kind: "audio", mimeType: "audio/wav", ...(ms !== undefined ? { durationMs: ms } : {}) };
}

/** A video/audio file's kind and mime (and what its header says), or undefined. */
export function sniffMedia(bytes: Uint8Array): MediaSniff | undefined {
  const iso = sniffIsoBmff(bytes);
  if (iso) return iso;
  const wav = sniffWav(bytes);
  if (wav) return wav;
  const id3 = ascii(bytes, 0, 3) === "ID3" && (bytes[3] ?? 0) >= 2 && (bytes[3] ?? 0) <= 4;
  if (id3 || isMpegFrame(bytes)) {
    return { kind: "audio", mimeType: "audio/mpeg" };
  }
  return undefined;
}
