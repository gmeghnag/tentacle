/**
 * HEIC/HEIF → JPEG, the pure half (docs/feat/image-heic.md D1): the ONE truth
 * both entry points (`fs_read`, a TUI attach) share about what is asked of the
 * decoder and what is believed of its answer.
 *
 * Pure: no I/O. The decoder is macOS's own, in a child process
 * (`@tentacle/tools` `heic-convert.ts`), injected here as `HeicOps`.
 */
import { ATTACHMENT_NAME_MAX_CHARS } from "./attachments.ts";
import { type ImageFileInfo, imageOverCapReason, inspectImageFile } from "./image-file.ts";
import { readJpegHeader } from "./jpeg-decode.ts";

/**
 * The longest side an `fs_read` conversion keeps: the 12 MP class, which fits
 * the JPEG decode budget, so `image_view`'s `low`/`region` work on it.
 */
export const HEIC_FILE_MAX_EDGE = 4032;
/**
 * The longest side an attach keeps: the phone's `PHOTO_MAX_EDGE`
 * (`apps/mobile/src/photo-input.ts`), restated — mobile is not importable here.
 */
export const HEIC_ATTACH_MAX_EDGE = 2048;
/** The phone's quality 0.8, in the decoder's 0–100. */
export const HEIC_JPEG_QUALITY = 80;
/** A declared size over this is refused before any decode (48 MP ProRAW passes). */
export const HEIC_MAX_PIXELS = 64_000_000;
/** How many times an output over the byte cap is asked again, ×0.75 each. */
export const HEIC_MAX_STEPS = 3;
/** One child process's whole life. */
export const HEIC_CONVERT_TIMEOUT_MS = 20_000;
/**
 * The decoder's address space on a Linux host (its child runs under
 * `ulimit -v`): a 24 MP grid needs ffmpeg more than 2 GiB (every tile is bound
 * at once) and a 48 MP one converts at 4 GiB (docs/fix/heic-linux.md Step 0).
 */
export const HEIC_DECODER_MEMORY_BYTES = 4 * 1024 * 1024 * 1024;
/**
 * Why a Linux host with no decoder of its own refuses, in one sentence: what to
 * install. Ubuntu's `libheif-examples` alone has no HEVC plugin (Step 0), and
 * ffmpeg only composes a tiled HEIC from 8.1 on.
 */
export const HEIC_NO_DECODER_LINUX =
  "no HEIC decoder on this host: install libheif (heif-dec; on Ubuntu also libheif-plugin-libde265) or ffmpeg 8.1 or newer to read HEIC";

/** A converted picture: `width`/`height` are the JPEG's STORED size. */
export interface HeicConverted {
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
}

/** One sentence, with no file name: the caller prefixes the file it knows. */
export interface HeicRefusal {
  readonly refused: string;
}

/** Convert one HEIC's bytes. Never throws: every failure is a refusal. */
export type HeicConverter = (
  bytes: Uint8Array,
  limits: HeicLimits,
) => Promise<HeicConverted | HeicRefusal>;

export interface HeicLimits {
  /** The longest side wanted; a smaller source is never upscaled. */
  readonly maxEdge: number;
  /** The most bytes the JPEG may weigh. */
  readonly maxBytes: number;
}

export interface HeicSize {
  readonly w: number;
  readonly h: number;
}

/** A quarter turn, CCW, as HEIF's `irot` stores it (`angle` in 90° units). */
export type HeifRotation = 0 | 90 | 180 | 270;

/** The primary item's STORED size and its quarter turn: what the boxes declare. */
export interface HeifSize extends HeicSize {
  readonly rotation: HeifRotation;
}

/** The decoder's two effects, bound to one input. */
export interface HeicOps {
  /** The declared size; `undefined` when there is none to read. */
  size(): Promise<HeicSize | HeicRefusal | undefined>;
  /** Decode to JPEG, shrinking the longest side to `edge` when one is given. */
  toJpeg(edge: number | undefined): Promise<Uint8Array | HeicRefusal>;
}

const BROKEN_OUTPUT = "the HEIC is corrupt or truncated (its decoded JPEG is not whole)";

/**
 * The side to ask for. `downscale` false means "ask for no side": `sips -Z`
 * UPSCALES a smaller picture, so it is passed only to shrink.
 */
export function heicTarget(
  size: HeicSize | undefined,
  maxEdge: number,
): { readonly edge: number; readonly downscale: boolean } | HeicRefusal {
  // `!(x >= 1)` refuses NaN too.
  if (size === undefined || !(size.w >= 1) || !(size.h >= 1)) {
    return { refused: "the HEIC is corrupt (no readable size)" };
  }
  if (size.w * size.h > HEIC_MAX_PIXELS) {
    return {
      refused: `the HEIC is ${size.w}×${size.h}, over the ${HEIC_MAX_PIXELS / 1_000_000} MP limit`,
    };
  }
  const long = Math.max(size.w, size.h);
  const edge = Math.min(maxEdge, long);
  return { edge, downscale: edge < long };
}

/**
 * Is the decoder's output the whole picture asked for? Its exit code says
 * nothing: a truncated input exits 0 with a broken JPEG. So the output passes
 * the file checks AND the strict header walk, and its longest side is the one
 * planned (a lying declared size, or an upscale, fails here).
 */
export function checkHeicOutput(jpeg: Uint8Array, edge: number): ImageFileInfo | HeicRefusal {
  const info = inspectImageFile(jpeg, { maxEdge: edge });
  if (
    !info.ok ||
    info.mimeType !== "image/jpeg" ||
    "refused" in readJpegHeader(jpeg) ||
    Math.max(info.width, info.height) !== edge
  ) {
    return { refused: BROKEN_OUTPUT };
  }
  return info;
}

/** The whole conversion's branching, over the injected effects. */
export async function convertHeicWith(
  limits: HeicLimits,
  ops: HeicOps,
): Promise<HeicConverted | HeicRefusal> {
  const size = await ops.size();
  if (size !== undefined && "refused" in size) {
    return size;
  }
  const target = heicTarget(size, limits.maxEdge);
  if ("refused" in target) {
    return target;
  }
  // `heicTarget` refused an absent size, so there is one here.
  const source = size as HeicSize;
  let { edge, downscale } = target;
  for (let step = 0; ; step += 1) {
    const jpeg = await ops.toJpeg(downscale ? edge : undefined);
    if (!(jpeg instanceof Uint8Array)) {
      return jpeg;
    }
    const info = checkHeicOutput(jpeg, edge);
    if ("refused" in info) {
      return info;
    }
    if (jpeg.length <= limits.maxBytes) {
      return {
        bytes: jpeg,
        width: info.width,
        height: info.height,
        sourceWidth: source.w,
        sourceHeight: source.h,
      };
    }
    if (step >= HEIC_MAX_STEPS) {
      return { refused: imageOverCapReason(jpeg.length, limits.maxBytes) };
    }
    edge = Math.max(1, Math.floor(edge * 0.75));
    downscale = true;
  }
}

/** A box's type and the byte range of its payload (`body` … `end`). */
interface IsoBox {
  readonly type: string;
  readonly body: number;
  readonly end: number;
}

/** A header is size(4) + type(4); 64-bit sizes add 8 more. */
const BOX_HEADER_MIN = 8;
/** No real HEIF holds this many boxes; a loop or a lie is not walked further. */
const MAX_BOXES = 4096;

/** One box at `at`, bounded by `end`; `undefined` for anything unexpected. */
function isoBox(bytes: Uint8Array, at: number, end: number): IsoBox | undefined {
  if (at < 0 || at + BOX_HEADER_MIN > end) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size = view.getUint32(at);
  let body = at + BOX_HEADER_MIN;
  if (size === 1) {
    if (at + 16 > end) {
      return undefined;
    }
    const large = view.getBigUint64(at + BOX_HEADER_MIN);
    if (large > BigInt(Number.MAX_SAFE_INTEGER)) {
      return undefined;
    }
    size = Number(large);
    body = at + 16;
  } else if (size === 0) {
    // To the end of what contains it.
    size = end - at;
  }
  const type = String.fromCharCode(
    bytes[at + 4] ?? 0,
    bytes[at + 5] ?? 0,
    bytes[at + 6] ?? 0,
    bytes[at + 7] ?? 0,
  );
  if (size < body - at || at + size > end) {
    return undefined;
  }
  return { type, body, end: at + size };
}

/** Every box in `[start, end)`, in order; a bad one ends the walk. */
function isoBoxes(bytes: Uint8Array, start: number, end: number): IsoBox[] {
  const boxes: IsoBox[] = [];
  let at = start;
  while (at + BOX_HEADER_MIN <= end && boxes.length < MAX_BOXES) {
    const box = isoBox(bytes, at, end);
    if (box === undefined) {
      return boxes;
    }
    boxes.push(box);
    at = box.end;
  }
  return boxes;
}

/** The first child of `parent` (a container) of that type. */
function childBox(bytes: Uint8Array, parent: IsoBox, type: string): IsoBox | undefined {
  return isoBoxes(bytes, parent.body, parent.end).find((box) => box.type === type);
}

/**
 * The property indexes the `ipma` associates with `item`; `undefined` if the
 * table does not hold together.
 */
function associatedProperties(bytes: Uint8Array, ipma: IsoBox, item: number): number[] | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[ipma.body] ?? 0;
  const flags =
    ((bytes[ipma.body + 1] ?? 0) << 16) |
    ((bytes[ipma.body + 2] ?? 0) << 8) |
    (bytes[ipma.body + 3] ?? 0);
  const twoBytes = (flags & 1) === 1;
  let at = ipma.body + 4;
  if (at + 4 > ipma.end) {
    return undefined;
  }
  const entries = view.getUint32(at);
  at += 4;
  const idBytes = version < 1 ? 2 : 4;
  for (let entry = 0; entry < entries && entry < MAX_BOXES; entry += 1) {
    if (at + idBytes + 1 > ipma.end) {
      return undefined;
    }
    const id = idBytes === 2 ? view.getUint16(at) : view.getUint32(at);
    at += idBytes;
    const count = bytes[at] ?? 0;
    at += 1;
    const width = twoBytes ? 2 : 1;
    if (at + count * width > ipma.end) {
      return undefined;
    }
    const start = at;
    at += count * width;
    if (id !== item) {
      continue;
    }
    const indexes: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const offset = start + i * width;
      indexes.push(
        twoBytes
          ? (((bytes[offset] ?? 0) & 0x7f) << 8) | (bytes[offset + 1] ?? 0)
          : (bytes[offset] ?? 0) & 0x7f,
      );
    }
    return indexes;
  }
  return undefined;
}

/**
 * The size a HEIF declares for its primary item, from the boxes alone (no
 * child, no dial: one parser for `heif-dec` and `ffmpeg`): `meta` → `pitm` →
 * `iprp` (`ipco` properties, `ipma` associations) → the primary item's `ispe`,
 * plus its `irot` quarter turn. For a grid item the `ispe` is the whole
 * picture. Anything unexpected (no boxes, a size past the buffer, a loop) is
 * `undefined`, never a throw; a lying size is caught later by
 * `checkHeicOutput`.
 */
export function readHeifSize(bytes: Uint8Array): HeifSize | undefined {
  try {
    const meta = isoBoxes(bytes, 0, bytes.length).find((box) => box.type === "meta");
    if (meta === undefined) {
      return undefined;
    }
    // `meta` is a FullBox: version + flags, then the children.
    const metaChildren = meta.body + 4;
    if (metaChildren > meta.end) {
      return undefined;
    }
    const pitm = isoBoxes(bytes, metaChildren, meta.end).find((box) => box.type === "pitm");
    const iprp = isoBoxes(bytes, metaChildren, meta.end).find((box) => box.type === "iprp");
    if (pitm === undefined || iprp === undefined) {
      return undefined;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = bytes[pitm.body] ?? 0;
    if (pitm.body + 4 + (version < 1 ? 2 : 4) > pitm.end) {
      return undefined;
    }
    const primary = version < 1 ? view.getUint16(pitm.body + 4) : view.getUint32(pitm.body + 4);
    const ipco = childBox(bytes, iprp, "ipco");
    const ipma = childBox(bytes, iprp, "ipma");
    if (ipco === undefined || ipma === undefined) {
      return undefined;
    }
    const indexes = associatedProperties(bytes, ipma, primary);
    if (indexes === undefined) {
      return undefined;
    }
    const properties = isoBoxes(bytes, ipco.body, ipco.end);
    let w: number | undefined;
    let h: number | undefined;
    let rotation: HeifRotation = 0;
    for (const index of indexes) {
      // `ipma`'s indexes are 1-based; 0 means "no property".
      const property = index === 0 ? undefined : properties[index - 1];
      if (property === undefined) {
        return undefined;
      }
      if (property.type === "ispe") {
        // `ispe` is a FullBox: version + flags, then width, height.
        if (property.body + 12 > property.end) {
          return undefined;
        }
        w = view.getUint32(property.body + 4);
        h = view.getUint32(property.body + 8);
      } else if (property.type === "irot") {
        if (property.body + 1 > property.end) {
          return undefined;
        }
        rotation = (((bytes[property.body] ?? 0) & 3) * 90) as HeifRotation;
      }
    }
    if (w === undefined || h === undefined || !(w >= 1) || !(h >= 1)) {
      return undefined;
    }
    return { w, h, rotation };
  } catch {
    // A DataView read past the buffer is a refused size, not a thrown tool.
    return undefined;
  }
}

/**
 * The name a converted picture wears (the phone's `nameForType` rule): the
 * extension agrees with the bytes; a name with no extension is left alone.
 */
export function heicJpegName(name: string): string {
  const at = name.lastIndexOf(".");
  if (at <= 0 || /^\.jpe?g$/i.test(name.slice(at))) {
    return name;
  }
  // `.jpg` can be WIDER than what it replaces; the wire's name bound holds.
  let stem = name.slice(0, at);
  while (stem.length + ".jpg".length > ATTACHMENT_NAME_MAX_CHARS) {
    stem = [...stem].slice(0, -1).join("");
  }
  return `${stem}.jpg`;
}

/** A marker's format: the source size is named only when the picture shrank. */
export function heicFormatLabel(
  c: Pick<HeicConverted, "width" | "height" | "sourceWidth" | "sourceHeight">,
): string {
  const shrank = Math.max(c.width, c.height) < Math.max(c.sourceWidth, c.sourceHeight);
  return shrank ? `HEIC ${c.sourceWidth}×${c.sourceHeight}→JPEG` : "HEIC→JPEG";
}
