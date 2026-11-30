/**
 * The ONE line/byte framer for every byte stream that carries newline-delimited
 * RPC frames (stdio / unix socket `streamChannel`, k8s exec stdout, docker
 * exec stdout) — pure, no I/O (docs/fix/byte-stream-frame-cap.md, slice BF1 of
 * docs/eval/binary-frames.md).
 *
 * It splits RAW bytes on `0x0A` and decodes each whole line once. That is exact
 * for UTF-8: `0x0A` never occurs inside a multi-byte sequence, so a character
 * split across chunks is reassembled before it is decoded. Counting bytes as
 * they arrive lets it refuse a line BEFORE the line is held or concatenated: a
 * peer that is not trusted (a pod, AGENTS §7) cannot grow our memory past
 * `maxLineBytes` by never sending a newline.
 *
 * A stream also carries BINARY frames (BF3): at a line start — nothing of a
 * line held — `0x00` begins `[0x00][u32 BE length][body]`, delivered whole to
 * `onBytes` with no trailing newline (the length IS the delimiter, so EOF and
 * k8s v4's missing stdin half-close are irrelevant). A `0x00` that is not at a
 * line start is line content (as today: `JSON.parse` refuses it). The header
 * and the body may arrive split; the length is checked against
 * `maxFrameBytes` BEFORE the one allocation, so a huge `u32` costs nothing.
 *
 * A violation (a line or a frame over its cap, a zero-length frame) drops what
 * is held, is reported once, and leaves the framer DEAD: every later byte is
 * ignored, so nothing after a violation is ever parsed as a frame. The owner
 * then closes the channel.
 */
import { MAX_BYTES_FRAME } from "@tentacle/protocol";

/**
 * The cap on one line (the `\n` excluded), laptop-side by default: the Noise
 * initiator's cap (`INITIATOR_MAX_MESSAGE_BYTES`, equal by test — not imported,
 * so a byte stream does not load the Noise stack), since the laptop receives
 * whole-conversation replies whose size is not bounded (`session/log`,
 * `session/open`).
 */
export const MAX_STREAM_LINE_BYTES = 256 * 1024 * 1024;

const NEWLINE = 0x0a;
/** Starts a `[0x00][u32 BE length][body]` byte frame, at a line start only. */
const FRAME_TAG = 0x00;
/** The four length bytes after the tag. */
const LENGTH_BYTES = 4;

export type FramerViolation =
  | { readonly kind: "line-too-long"; readonly limit: number }
  | { readonly kind: "frame-too-large"; readonly limit: number }
  | { readonly kind: "empty-frame" };

export interface ByteFramerHandlers {
  /** A complete, non-empty line (blank lines are keepalives, skipped). */
  onLine(line: string): void;
  /** A complete byte frame's body. The view is valid only during the call. */
  onBytes(body: Uint8Array): void;
  /** Called once, on the first violation; the framer is dead after it. */
  onViolation(violation: FramerViolation): void;
}

/** One byte frame as bytes: `[0x00][u32 BE length][body]`, in one fresh buffer. */
export function encodeByteFrame(body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 1 + LENGTH_BYTES);
  out[0] = FRAME_TAG;
  out[1] = (body.length >>> 24) & 0xff;
  out[2] = (body.length >>> 16) & 0xff;
  out[3] = (body.length >>> 8) & 0xff;
  out[4] = body.length & 0xff;
  out.set(body, 1 + LENGTH_BYTES);
  return out;
}

/** The user-facing reason for `violation`, naming the stream it came from. */
export function describeViolation(violation: FramerViolation, source: string): string {
  switch (violation.kind) {
    case "line-too-long":
      return `${source} line exceeds ${violation.limit} bytes with no newline (frame cap); channel closed`;
    case "frame-too-large":
      return `${source} sent a byte frame over ${violation.limit} bytes; channel closed`;
    case "empty-frame":
      return `${source} sent an empty byte frame; channel closed`;
  }
}

export class ByteFramer {
  private held: Uint8Array[] = [];
  private heldBytes = 0;
  private isDead = false;
  // Byte-frame state: the length bytes collected so far, then the body.
  private inFrame = false;
  private headBytes = 0;
  private readonly head = new Uint8Array(LENGTH_BYTES);
  private body: Uint8Array | null = null;
  private bodyBytes = 0;
  private readonly decoder = new TextDecoder();

  constructor(
    private readonly handlers: ByteFramerHandlers,
    private readonly maxLineBytes: number = MAX_STREAM_LINE_BYTES,
    private readonly maxFrameBytes: number = MAX_BYTES_FRAME,
  ) {}

  /** True once a violation was reported: every later `push` is ignored. */
  get dead(): boolean {
    return this.isDead;
  }

  push(chunk: Uint8Array): void {
    let start = 0;
    while (!this.isDead && start < chunk.length) {
      if (this.inFrame) {
        start = this.pushFrame(chunk, start);
        continue;
      }
      if (this.heldBytes === 0 && chunk[start] === FRAME_TAG) {
        this.beginFrame();
        start += 1;
        continue;
      }
      const newline = chunk.indexOf(NEWLINE, start);
      const end = newline === -1 ? chunk.length : newline;
      // Checked before anything is stored or joined.
      if (this.heldBytes + (end - start) > this.maxLineBytes) {
        this.violate({ kind: "line-too-long", limit: this.maxLineBytes });
        return;
      }
      if (newline === -1) {
        // Copied: a producer may reuse its buffer after this call.
        this.held.push(chunk.slice(start));
        this.heldBytes += chunk.length - start;
        return;
      }
      this.emit(chunk.subarray(start, end));
      start = newline + 1;
    }
  }

  private beginFrame(): void {
    this.inFrame = true;
    this.headBytes = 0;
    this.body = null;
    this.bodyBytes = 0;
  }

  /** Feed one frame's bytes from `start`; returns where the frame ends (or the chunk's end). */
  private pushFrame(chunk: Uint8Array, start: number): number {
    let at = start;
    if (this.headBytes < LENGTH_BYTES) {
      const take = Math.min(LENGTH_BYTES - this.headBytes, chunk.length - at);
      for (let i = 0; i < take; i += 1) {
        this.head[this.headBytes + i] = chunk[at + i] ?? 0;
      }
      this.headBytes += take;
      at += take;
      if (this.headBytes < LENGTH_BYTES) return at;
      const length =
        ((this.head[0] ?? 0) * 0x1000000 +
          ((this.head[1] ?? 0) << 16) +
          ((this.head[2] ?? 0) << 8) +
          (this.head[3] ?? 0)) >>>
        0;
      if (length === 0) {
        this.violate({ kind: "empty-frame" });
        return at;
      }
      // Before the one allocation: a huge length costs nothing.
      if (length > this.maxFrameBytes) {
        this.violate({ kind: "frame-too-large", limit: this.maxFrameBytes });
        return at;
      }
      this.body = new Uint8Array(length);
    }
    const body = this.body;
    if (body === null) return at;
    const take = Math.min(body.length - this.bodyBytes, chunk.length - at);
    body.set(chunk.subarray(at, at + take), this.bodyBytes);
    this.bodyBytes += take;
    at += take;
    if (this.bodyBytes < body.length) return at;
    this.inFrame = false;
    this.body = null;
    this.bodyBytes = 0;
    this.handlers.onBytes(body);
    return at;
  }

  private emit(tail: Uint8Array): void {
    let line = tail;
    if (this.heldBytes > 0) {
      line = new Uint8Array(this.heldBytes + tail.length);
      let at = 0;
      for (const part of this.held) {
        line.set(part, at);
        at += part.length;
      }
      line.set(tail, at);
      this.held = [];
      this.heldBytes = 0;
    }
    if (line.length > 0) {
      this.handlers.onLine(this.decoder.decode(line));
    }
  }

  private violate(violation: FramerViolation): void {
    this.isDead = true;
    this.held = [];
    this.heldBytes = 0;
    this.inFrame = false;
    this.body = null;
    this.bodyBytes = 0;
    this.headBytes = 0;
    this.handlers.onViolation(violation);
  }
}
