import { describe, expect, test } from "bun:test";
import {
  ATTACHMENT_CHUNK_BYTES,
  BLOB_CHUNK_MAX_BYTES,
  BLOB_FRAME_VERSION,
  BLOB_HEADER_BYTES,
  BLOB_KIND_CHUNK,
  MAX_BYTES_FRAME,
  decodeBlobFrame,
  encodeBlobChunk,
} from "../src/index.ts";

const payloadOf = (length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, i) => (i * 7 + 1) % 251);

describe("blob frame codec (BF3)", () => {
  test("the constants line up: one 256 KiB chunk per frame, header included", () => {
    expect(BLOB_HEADER_BYTES).toBe(16);
    expect(BLOB_FRAME_VERSION).toBe(1);
    expect(BLOB_KIND_CHUNK).toBe(1);
    expect(ATTACHMENT_CHUNK_BYTES).toBe(BLOB_CHUNK_MAX_BYTES);
    expect(MAX_BYTES_FRAME).toBe(BLOB_HEADER_BYTES + BLOB_CHUNK_MAX_BYTES);
    expect(MAX_BYTES_FRAME).toBe(262_160);
  });

  test("round-trips at 1 B and at the full 256 KiB, with stream and offset intact", () => {
    for (const payload of [payloadOf(1), payloadOf(BLOB_CHUNK_MAX_BYTES)]) {
      const frame = encodeBlobChunk({ stream: 7, offset: 0x1_0000_0005, payload });
      const decoded = decodeBlobFrame(frame);
      if (!decoded.ok) throw new Error(`expected ok, got ${decoded.reason}`);
      expect(decoded.stream).toBe(7);
      expect(decoded.offset).toBe(0x1_0000_0005);
      expect(decoded.payload).toEqual(payload);
      // A view, not a copy: the receiver decides what to keep.
      expect(decoded.payload.buffer).toBe(frame.buffer);
    }
  });

  test("the payload view sees the frame's bytes, and a u32 stream wraps as a u32", () => {
    const frame = encodeBlobChunk({ stream: 0xffff_ffff, offset: 0, payload: payloadOf(4) });
    const decoded = decodeBlobFrame(frame);
    if (!decoded.ok) throw new Error(decoded.reason);
    expect(decoded.stream).toBe(0xffff_ffff);
    frame[BLOB_HEADER_BYTES] = 0x42;
    expect(decoded.payload[0]).toBe(0x42);
  });

  test("every refusal names its reason", () => {
    const good = encodeBlobChunk({ stream: 1, offset: 0, payload: payloadOf(4) });
    const broken = (at: number, value: number): Uint8Array => {
      const copy = new Uint8Array(good);
      copy[at] = value;
      return copy;
    };
    const reasonOf = (bytes: Uint8Array): string => {
      const decoded = decodeBlobFrame(bytes);
      return decoded.ok ? "<ok>" : decoded.reason;
    };
    expect(reasonOf(good.subarray(0, BLOB_HEADER_BYTES - 1))).toBe("short");
    expect(reasonOf(broken(0, 2))).toBe("version");
    expect(reasonOf(broken(1, 9))).toBe("kind");
    expect(reasonOf(broken(2, 1))).toBe("reserved");
    expect(reasonOf(broken(3, 1))).toBe("reserved");
    expect(reasonOf(good.subarray(0, BLOB_HEADER_BYTES))).toBe("empty");
    const huge = new Uint8Array(BLOB_HEADER_BYTES + BLOB_CHUNK_MAX_BYTES + 1);
    huge.set(good.subarray(0, BLOB_HEADER_BYTES));
    expect(reasonOf(huge)).toBe("too-large");
    // 2^53 needs the top u32 above 2^21 - 1: refused rather than silently rounded.
    const offsetTooBig = new Uint8Array(good);
    offsetTooBig[9] = 0x20;
    offsetTooBig[10] = 0x00;
    offsetTooBig[11] = 0x00;
    expect(reasonOf(offsetTooBig)).toBe("offset");
    // Exactly Number.MAX_SAFE_INTEGER is still readable.
    const maxSafe = new Uint8Array(good);
    maxSafe[8] = 0x00;
    maxSafe[9] = 0x1f;
    maxSafe[10] = 0xff;
    maxSafe[11] = 0xff;
    maxSafe[11] = 0xff;
    maxSafe[12] = 0xff;
    maxSafe[13] = 0xff;
    maxSafe[14] = 0xff;
    maxSafe[15] = 0xff;
    const decoded = decodeBlobFrame(maxSafe);
    if (!decoded.ok) throw new Error(decoded.reason);
    expect(decoded.offset).toBe(Number.MAX_SAFE_INTEGER);
  });

  test("an encoded frame always fits one byte frame, and a full chunk is the cap", () => {
    const full = encodeBlobChunk({
      stream: 1,
      offset: 0,
      payload: payloadOf(BLOB_CHUNK_MAX_BYTES),
    });
    expect(full.length).toBe(MAX_BYTES_FRAME);
    expect(decodeBlobFrame(full).ok).toBe(true);
  });
});
