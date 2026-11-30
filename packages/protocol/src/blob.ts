/**
 * The blob frame: one opaque byte frame's payload, as the shared truth of the
 * binary-frame seam (docs/eval/binary-frames.md, slice BF3; BF4/BF5 are the
 * caller). A blob frame rides a `DuplexChannel`'s byte frames — never a text
 * frame — and its header says which stream and which offset, so a receiver can
 * be a pure table (`BlobMux`) instead of a second protocol.
 *
 * ```
 *  0      1      2-3            4-7           8-15            16…
 *  ver=1  kind   reserved = 0   stream (u32)  offset (u64 BE) payload (1..256 KiB)
 * ```
 *
 * The u64 is read as two u32 halves and refused above `Number.MAX_SAFE_INTEGER`
 * (no `BigInt`: the app's Hermes is safe without it, and an offset that large
 * cannot be a real upload anyway). The payload is a VIEW of the frame bytes: a
 * receiver copies only what it keeps.
 *
 * Pure constants and codecs, no schema: `protocol.json` is generated from the
 * `*Schema` zod exports only, so this module adds nothing to the wire here.
 */

/** The one version this codec speaks. */
export const BLOB_FRAME_VERSION = 1;

/** `kind` of a chunk (the only kind today). */
export const BLOB_KIND_CHUNK = 1;

/** `ver ‖ kind ‖ reserved(u16) ‖ stream(u32) ‖ offset(u64)` — the payload starts here. */
export const BLOB_HEADER_BYTES = 16;

/**
 * The most payload one blob frame carries: the `attachment/put` chunk size, so
 * a blob upload and a byte frame are bounded by the SAME number (one constant:
 * `ATTACHMENT_CHUNK_BYTES` is derived from it in `attachment-upload.ts`).
 */
export const BLOB_CHUNK_MAX_BYTES = 256 * 1024;

/** The cap on one opaque byte frame on every channel: the header plus a full chunk. */
export const MAX_BYTES_FRAME = BLOB_HEADER_BYTES + BLOB_CHUNK_MAX_BYTES;

/** One chunk of one blob stream, with the offset its payload sits at. */
export interface BlobChunkFrame {
  readonly stream: number;
  readonly offset: number;
  /** A view of the decoded frame; copy it to keep it. */
  readonly payload: Uint8Array;
}

/** Why a frame is not a valid blob chunk (a TS union: adding one is additive). */
export type BlobDecodeReason =
  | "short"
  | "version"
  | "kind"
  | "reserved"
  | "empty"
  | "too-large"
  | "offset";

export type BlobDecodeResult =
  | ({ readonly ok: true } & BlobChunkFrame)
  | {
      readonly ok: false;
      readonly reason: BlobDecodeReason;
    };

function writeU32(out: Uint8Array, at: number, value: number): void {
  out[at] = (value >>> 24) & 0xff;
  out[at + 1] = (value >>> 16) & 0xff;
  out[at + 2] = (value >>> 8) & 0xff;
  out[at + 3] = value & 0xff;
}

function readU32(bytes: Uint8Array, at: number): number {
  return (
    ((bytes[at] ?? 0) * 0x1000000 +
      ((bytes[at + 1] ?? 0) << 16) +
      ((bytes[at + 2] ?? 0) << 8) +
      (bytes[at + 3] ?? 0)) >>>
    0
  );
}

/** Build one blob chunk frame: header and payload in one fresh buffer. */
export function encodeBlobChunk(frame: BlobChunkFrame): Uint8Array {
  const out = new Uint8Array(BLOB_HEADER_BYTES + frame.payload.length);
  out[0] = BLOB_FRAME_VERSION;
  out[1] = BLOB_KIND_CHUNK;
  out[2] = 0;
  out[3] = 0;
  writeU32(out, 4, frame.stream);
  const hi = Math.floor(frame.offset / 0x100000000);
  writeU32(out, 8, hi);
  writeU32(out, 12, frame.offset - hi * 0x100000000);
  out.set(frame.payload, BLOB_HEADER_BYTES);
  return out;
}

/** The largest value the u64 halves can hold without losing precision. */
const MAX_SAFE_HI = 0x1fffff;

/** Parse one blob chunk frame; every refusal names a reason. */
export function decodeBlobFrame(bytes: Uint8Array): BlobDecodeResult {
  if (bytes.length < BLOB_HEADER_BYTES) return { ok: false, reason: "short" };
  if (bytes[0] !== BLOB_FRAME_VERSION) return { ok: false, reason: "version" };
  if (bytes[1] !== BLOB_KIND_CHUNK) return { ok: false, reason: "kind" };
  if (bytes[2] !== 0 || bytes[3] !== 0) return { ok: false, reason: "reserved" };
  const payload = bytes.subarray(BLOB_HEADER_BYTES);
  if (payload.length === 0) return { ok: false, reason: "empty" };
  if (payload.length > BLOB_CHUNK_MAX_BYTES) return { ok: false, reason: "too-large" };
  const hi = readU32(bytes, 8);
  if (hi > MAX_SAFE_HI) return { ok: false, reason: "offset" };
  return {
    ok: true,
    stream: readU32(bytes, 4),
    offset: hi * 0x100000000 + readU32(bytes, 12),
    payload,
  };
}
