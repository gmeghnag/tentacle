import { describe, expect, test } from "bun:test";
import { encodeBlobChunk } from "@tentacle/protocol";
import { BlobMux, MAX_OPEN_STREAMS } from "../src/blob-mux.ts";

const chunk = (stream: number, offset: number, length: number): Uint8Array =>
  encodeBlobChunk({ stream, offset, payload: Uint8Array.from({ length }, (_, i) => i % 251) });

describe("BlobMux (BF3, receiver side)", () => {
  test("open: ids are allocated in order, size 0 and over-cap are refused, and only 4 stay open", () => {
    const mux = new BlobMux();
    expect(mux.open(0, 100)).toEqual({ refused: "size" });
    expect(mux.open(-1, 100)).toEqual({ refused: "size" });
    expect(mux.open(101, 100)).toEqual({ refused: "size" });
    expect(mux.open(Number.NaN, 100)).toEqual({ refused: "size" });
    const ids: number[] = [];
    for (let i = 0; i < MAX_OPEN_STREAMS; i += 1) {
      const opened = mux.open(10, 100);
      if ("refused" in opened) throw new Error(opened.refused);
      ids.push(opened.stream);
    }
    expect(ids).toEqual([1, 2, 3, 4]);
    expect(mux.open(10, 100)).toEqual({ refused: "too-many" });
    // Closing one frees a slot, and the id is never handed out again.
    mux.close(1);
    const again = mux.open(10, 100);
    if ("refused" in again) throw new Error(again.refused);
    expect(again.stream).toBe(5);
  });

  test("a resumed stream starts at `have`: that offset is a chunk, 0 is a duplicate", () => {
    const mux = new BlobMux();
    const opened = mux.open(10, 100, 6);
    if ("refused" in opened) throw new Error(opened.refused);
    const { stream } = opened;
    expect(mux.have(stream)).toBe(6);
    expect(mux.accept(chunk(stream, 0, 4))).toEqual({ kind: "duplicate" });
    expect(mux.accept(chunk(stream, 8, 2))).toEqual({ kind: "violation", reason: "gap" });
    expect(mux.accept(chunk(stream, 6, 4)).kind).toBe("chunk");
    expect(mux.have(stream)).toBe(10);
  });

  test("a start at or past the size, negative or fractional, is refused", () => {
    const mux = new BlobMux();
    for (const have of [10, 11, -1, 1.5, Number.NaN]) {
      expect(mux.open(10, 100, have)).toEqual({ refused: "size" });
    }
  });

  test("in-order chunks advance have, and a resend of what we hold is a duplicate", () => {
    const mux = new BlobMux();
    const opened = mux.open(6, 100);
    if ("refused" in opened) throw new Error(opened.refused);
    const { stream } = opened;
    const first = mux.accept(chunk(stream, 0, 4));
    expect(first.kind).toBe("chunk");
    expect(mux.have(stream)).toBe(4);
    expect(mux.accept(chunk(stream, 0, 4))).toEqual({ kind: "duplicate" });
    expect(mux.accept(chunk(stream, 1, 2))).toEqual({ kind: "duplicate" });
    expect(mux.have(stream)).toBe(4);
    expect(mux.accept(chunk(stream, 4, 2)).kind).toBe("chunk");
    expect(mux.have(stream)).toBe(6);
    // Past the declared size, nothing more is accepted.
    expect(mux.accept(chunk(stream, 6, 1))).toEqual({ kind: "violation", reason: "past-size" });
  });

  test("a gap, a partial overlap and a never-allocated id are violations", () => {
    const mux = new BlobMux();
    const opened = mux.open(100, 200);
    if ("refused" in opened) throw new Error(opened.refused);
    const { stream } = opened;
    expect(mux.accept(chunk(stream, 4, 4))).toEqual({ kind: "violation", reason: "gap" });
    expect(mux.accept(chunk(stream, 0, 4)).kind).toBe("chunk");
    expect(mux.accept(chunk(stream, 2, 4))).toEqual({ kind: "violation", reason: "gap" });
    expect(mux.accept(chunk(stream + 100, 0, 1))).toEqual({
      kind: "violation",
      reason: "unknown-stream",
    });
    expect(mux.have(stream + 100)).toBe(0);
  });

  test("a frame for a closed stream is late and counted, never delivered", () => {
    const mux = new BlobMux();
    const opened = mux.open(4, 100);
    if ("refused" in opened) throw new Error(opened.refused);
    const { stream } = opened;
    expect(mux.accept(chunk(stream, 0, 2)).kind).toBe("chunk");
    mux.close(stream);
    expect(mux.accept(chunk(stream, 2, 2))).toEqual({ kind: "late" });
    expect(mux.accept(chunk(stream, 0, 2))).toEqual({ kind: "late" });
    expect(mux.lateFrames).toBe(2);
    // A closed id is never reallocated, so it stays late rather than becoming a
    // stream a forged frame could join.
    const next = mux.open(4, 100);
    if ("refused" in next) throw new Error(next.refused);
    expect(next.stream).not.toBe(stream);
    mux.closeAll();
    expect(mux.have(next.stream)).toBe(0);
    expect(mux.accept(chunk(next.stream, 0, 1))).toEqual({ kind: "late" });
  });

  test("a malformed frame's reason comes through unchanged", () => {
    const mux = new BlobMux();
    expect(mux.accept(new Uint8Array(3))).toEqual({ kind: "violation", reason: "short" });
    const opened = mux.open(10, 100);
    if ("refused" in opened) throw new Error(opened.refused);
    const truncated = chunk(opened.stream, 0, 4).subarray(0, 10);
    expect(mux.accept(truncated)).toEqual({ kind: "violation", reason: "short" });
    expect(mux.have(opened.stream)).toBe(0);
  });
});
