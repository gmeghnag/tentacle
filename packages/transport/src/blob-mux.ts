/**
 * The receiving side of a blob transfer: a pure table of open streams, fed the
 * byte frames a `DuplexChannel` hands to `setOnBytes` (docs/eval/binary-frames.md
 * slice BF3; BF4 wires the `blob/*` control protocol and BF5 reads blobs back).
 *
 * No I/O, no RPC, no clock: `open` decides, `accept` classifies one frame
 * against the stream it names, and every abuse — an unknown id, a gap, a
 * lying offset, a frame past the declared size — is a typed answer, never a
 * throw. Stream ids are allocated here, monotonic and NEVER reused, so a frame
 * for an id we allocated and closed is told apart from a forged one (a
 * never-allocated id is a violation, a closed one is merely late).
 */
import { type BlobDecodeReason, decodeBlobFrame } from "@tentacle/protocol";

/** How many streams one mux holds at once (a sender's window, not a transfer's size). */
export const MAX_OPEN_STREAMS = 4;

export type BlobMuxOpen = { readonly refused: "too-many" | "size" } | { readonly stream: number };

/** Why a frame is not an acceptable chunk of an open stream. */
export type BlobMuxViolation = BlobDecodeReason | "unknown-stream" | "gap" | "past-size";

export type BlobMuxAccept =
  | {
      /** The next bytes of the stream, in order: `have` advanced. */
      readonly kind: "chunk";
      readonly stream: number;
      readonly offset: number;
      /** A view of the frame; copy it to keep it. */
      readonly payload: Uint8Array;
    }
  /** Bytes the receiver already has (an idempotent resend): ignored. */
  | { readonly kind: "duplicate" }
  /** A frame for a stream this mux allocated and already closed: dropped, counted. */
  | { readonly kind: "late" }
  | { readonly kind: "violation"; readonly reason: BlobMuxViolation };

interface StreamState {
  readonly size: number;
  have: number;
}

export class BlobMux {
  private nextId = 1;
  private readonly streams = new Map<number, StreamState>();
  private readonly retired = new Set<number>();
  private late = 0;

  /**
   * Reserve a stream for a transfer of `size` bytes (`0 < size ≤ cap`) that
   * resumes at `have` (`0 ≤ have < size`): the first chunk must start there.
   */
  open(size: number, cap: number, have = 0): BlobMuxOpen {
    if (this.streams.size >= MAX_OPEN_STREAMS) return { refused: "too-many" };
    if (!Number.isSafeInteger(size) || size <= 0 || size > cap) return { refused: "size" };
    if (!Number.isSafeInteger(have) || have < 0 || have >= size) return { refused: "size" };
    const stream = this.nextId;
    this.nextId += 1;
    this.streams.set(stream, { size, have });
    return { stream };
  }

  /** Classify one inbound byte frame against the stream it names. Never throws. */
  accept(frame: Uint8Array): BlobMuxAccept {
    const decoded = decodeBlobFrame(frame);
    if (!decoded.ok) return { kind: "violation", reason: decoded.reason };
    const { stream, offset, payload } = decoded;
    const state = this.streams.get(stream);
    if (state === undefined) {
      if (this.retired.has(stream)) {
        this.late += 1;
        return { kind: "late" };
      }
      return { kind: "violation", reason: "unknown-stream" };
    }
    if (offset + payload.length <= state.have) return { kind: "duplicate" };
    // Anything but the exact next byte is a lie about what we hold (a gap, or
    // a partial overlap that would rewrite bytes we already have).
    if (offset !== state.have) return { kind: "violation", reason: "gap" };
    if (offset + payload.length > state.size) return { kind: "violation", reason: "past-size" };
    state.have = offset + payload.length;
    return { kind: "chunk", stream, offset, payload };
  }

  /** The contiguous bytes held from 0 for `stream` (0 once it is closed or unknown). */
  have(stream: number): number {
    return this.streams.get(stream)?.have ?? 0;
  }

  /** Retire a stream: later frames for it are `late`, its id is never reused. */
  close(stream: number): void {
    if (this.streams.delete(stream)) {
      this.retired.add(stream);
    }
  }

  /** Retire every open stream (a channel closing). */
  closeAll(): void {
    for (const stream of this.streams.keys()) {
      this.retired.add(stream);
    }
    this.streams.clear();
  }

  /** Frames dropped for retired streams (a diagnostic, never a delivery). */
  get lateFrames(): number {
    return this.late;
  }
}
