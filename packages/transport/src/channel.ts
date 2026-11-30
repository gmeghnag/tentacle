import { MAX_BYTES_FRAME } from "@tentacle/protocol";

export { MAX_BYTES_FRAME } from "@tentacle/protocol";

/**
 * The duplex byte(/text) channel an `RpcPeer` rides on.
 *
 * Deliberately tiny and transport-agnostic: the same `RpcPeer` runs over a real
 * WebSocket in production and over an in-memory pipe in tests. A channel only
 * moves opaque text frames and opaque byte frames, and signals close; all
 * JSON-RPC framing, validation and correlation live in `RpcPeer`.
 *
 * Two kinds of frame, one ordered stream (docs/eval/binary-frames.md slice
 * BF3): a TEXT frame is an `RpcPeer` frame (always one `JSON.stringify`d
 * object, so it starts with `{`); a BYTE frame (`sendBytes`/`setOnBytes`) is an
 * opaque application payload — a blob chunk (BF4/BF5), never RPC. The two are
 * told apart below `RpcPeer` (JS type, WS opcode, a reserved NUL tag at a line
 * start, a plaintext type byte under Noise), so the peer is untouched and bytes
 * never ride a request.
 */
export interface DuplexChannel {
  /** Send one text frame. A no-op once the channel is closed. */
  send(data: string): void;
  /**
   * Send one opaque byte frame, 1..`MAX_BYTES_FRAME` bytes. A no-op once the
   * channel is closed. Throws `RangeError` on an empty or over-cap frame (a
   * programming error, not a peer's). The caller may reuse `data` as soon as
   * this returns: every channel copies or encodes it before returning.
   */
  sendBytes(data: Uint8Array): void;
  /** Close the channel (idempotent); both ends observe `onClose`. */
  close(): void;
  /** Register the single inbound text-frame handler (replaces any previous). */
  setOnMessage(handler: (data: string) => void): void;
  /**
   * Register the single inbound byte-frame handler (replaces any previous).
   * The view is valid only during the call: copy to keep it. A byte frame that
   * arrives while no byte handler is set CLOSES the channel — never a silent
   * drop.
   */
  setOnBytes(handler: (data: Uint8Array) => void): void;
  /** Register the single close handler (replaces any previous). */
  setOnClose(handler: () => void): void;
}

/**
 * The one sender check (D5): a byte frame is 1..`MAX_BYTES_FRAME` bytes.
 * Throws `RangeError` — a caller's bug, loud, never a peer's frame.
 */
export function checkBytesFrame(data: Uint8Array): void {
  if (data.length === 0) {
    throw new RangeError("a byte frame must carry at least one byte");
  }
  if (data.length > MAX_BYTES_FRAME) {
    throw new RangeError(
      `a byte frame carries at most ${MAX_BYTES_FRAME} bytes (got ${data.length})`,
    );
  }
}

/** Why a channel closed because a byte frame arrived with nobody to own it (D4). */
export function unownedBytesReason(source: string): string {
  return `${source} sent a byte frame with no bytes handler; channel closed`;
}

/**
 * One frame off a byte carrier: a BINARY frame as its bytes; a TEXT frame as
 * the string it was. A text frame is never valid on the e2e channel — it is
 * passed up as-is so the Noise layer can name why (a v1 peer, or garbage).
 */
export type CarrierFrame = Uint8Array | string;

/**
 * The raw channel a Noise endpoint runs on: one binary WebSocket message per
 * frame (docs/feat/noise-binary-carrier.md). Adapters stay dumb — every
 * decision about what a frame means lives in the pure Noise module.
 */
export interface ByteCarrier {
  /** Send one binary frame. A no-op once the carrier is closed. */
  send(data: Uint8Array): void;
  /** Close the carrier (idempotent); both ends observe `onClose`. */
  close(): void;
  /** Register the single inbound-frame handler (replaces any previous). */
  setOnMessage(handler: (frame: CarrierFrame) => void): void;
  /** Register the single close handler (replaces any previous). */
  setOnClose(handler: () => void): void;
}

/**
 * What a socket handed over, as a `CarrierFrame`: an `ArrayBuffer` or a view
 * becomes a `Uint8Array` over exactly its bytes (`byteOffset`/`byteLength`
 * respected: a Bun `Buffer` may sit inside a pooled slab), a string stays a
 * string, anything else (a `Blob`, …) is `null` — the adapter closes, never
 * `String(x)`.
 */
export function carrierFrameOf(data: unknown): CarrierFrame | null {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

interface EndState<T> {
  onMessage?: (data: T) => void;
  onClose?: () => void;
  closed: boolean;
}

interface LinkedEnd<In, Out> {
  send(data: Out): void;
  close(): void;
  setOnMessage(handler: (data: In) => void): void;
  setOnClose(handler: () => void): void;
}

/**
 * A linked pair of in-memory channels: whatever one end sends arrives at the
 * other's `onMessage` (or `onBytes`) on a microtask, in the order it was sent
 * (so delivery is async, like a socket, but deterministic). Closing either end
 * closes both. Bytes are copied on send, so the sender may reuse its buffer at
 * once. For tests and benches.
 */
export function createChannelPair(): [DuplexChannel, DuplexChannel] {
  const left: ChannelEnd = { closed: false };
  const right: ChannelEnd = { closed: false };

  const make = (self: ChannelEnd, other: ChannelEnd): DuplexChannel => ({
    send(data) {
      if (self.closed || other.closed) {
        return;
      }
      queueMicrotask(() => {
        if (!other.closed) {
          other.onMessage?.(data);
        }
      });
    },
    sendBytes(data) {
      if (self.closed || other.closed) {
        return;
      }
      checkBytesFrame(data);
      const copy = data.slice(); // never keep (or detach) the caller's bytes
      queueMicrotask(() => {
        if (other.closed) {
          return;
        }
        const handler = other.onBytes;
        if (!handler) {
          closeBoth(self, other); // D4: unowned bytes close, never drop
          return;
        }
        handler(copy);
      });
    },
    close() {
      closeBoth(self, other);
    },
    setOnMessage(handler) {
      self.onMessage = handler;
    },
    setOnBytes(handler) {
      self.onBytes = handler;
    },
    setOnClose(handler) {
      self.onClose = handler;
    },
  });

  return [make(left, right), make(right, left)];
}

interface ChannelEnd {
  onMessage?: (data: string) => void;
  onBytes?: (data: Uint8Array) => void;
  onClose?: () => void;
  closed: boolean;
}

/** Close both ends exactly once, each on its own microtask (as a socket would). */
function closeBoth(self: ChannelEnd, other: ChannelEnd): void {
  if (self.closed) {
    return;
  }
  self.closed = true;
  queueMicrotask(() => self.onClose?.());
  if (!other.closed) {
    other.closed = true;
    queueMicrotask(() => other.onClose?.());
  }
}

/** As `createChannelPair`, for the byte carrier under Noise. */
export function createByteCarrierPair(): [ByteCarrier, ByteCarrier] {
  return linkedPair<CarrierFrame, Uint8Array>();
}

function linkedPair<In, Out extends In>(): [LinkedEnd<In, Out>, LinkedEnd<In, Out>] {
  const left: EndState<In> = { closed: false };
  const right: EndState<In> = { closed: false };

  const make = (self: EndState<In>, other: EndState<In>): LinkedEnd<In, Out> => ({
    send(data) {
      if (self.closed || other.closed) {
        return;
      }
      queueMicrotask(() => {
        if (!other.closed) {
          other.onMessage?.(data);
        }
      });
    },
    close() {
      if (self.closed) {
        return;
      }
      self.closed = true;
      queueMicrotask(() => self.onClose?.());
      if (!other.closed) {
        other.closed = true;
        queueMicrotask(() => other.onClose?.());
      }
    },
    setOnMessage(handler) {
      self.onMessage = handler;
    },
    setOnClose(handler) {
      self.onClose = handler;
    },
  });

  return [make(left, right), make(right, left)];
}
