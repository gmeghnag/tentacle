/**
 * A `DuplexChannel` over a `MessagePort`-shaped endpoint — the transport for an
 * in-process **worker** daemon. Both ends of a `MessageChannel`, and a `Worker`
 * with its `self`, satisfy `MessageEndpoint`, so the same `RpcPeer` that rides a
 * WebSocket (remote) or an in-memory pipe (tests) also rides a worker boundary.
 *
 * This is what lets the local daemon run off the render thread: the TUI keeps a
 * `RemoteClient` on the main-thread port; the agent loop + tool execution run in
 * the worker, draining into the worker-thread port. Frames are JSON strings, as
 * everywhere else in the transport.
 */
import { type DuplexChannel, MAX_BYTES_FRAME, checkBytesFrame } from "./channel.ts";

/** The slice of a `MessagePort` / `Worker` / `self` this channel needs. */
export interface MessageEndpoint {
  postMessage(data: string | ArrayBuffer, transfer?: ArrayBuffer[]): void;
  addEventListener(type: "message", handler: (event: { data: unknown }) => void): void;
  removeEventListener?(type: "message", handler: (event: { data: unknown }) => void): void;
  /** Ports expose `start()`; `Worker`/`self` do not — called when present. */
  start?(): void;
  /** Ports expose `close()`; `Worker`/`self` do not. */
  close?(): void;
}

/** Wrap a message endpoint as a `DuplexChannel`. */
export function messagePortChannel(endpoint: MessageEndpoint): DuplexChannel {
  let onMessage: ((data: string) => void) | undefined;
  let onBytes: ((data: Uint8Array) => void) | undefined;
  let onClose: (() => void) | undefined;
  let closed = false;

  const handler = (event: { data: unknown }): void => {
    const data = event.data;
    // String frames are what `RpcPeer` sends; a structured-cloned status object
    // from the worker is ignored, as before.
    if (typeof data === "string") {
      onMessage?.(data);
      return;
    }
    if (!(data instanceof ArrayBuffer)) {
      return;
    }
    const bytes = new Uint8Array(data);
    if (bytes.length === 0 || bytes.length > MAX_BYTES_FRAME || !onBytes) {
      // Over the cap, empty, or nobody owns bytes: close, never a silent drop.
      fireClose();
      return;
    }
    onBytes(bytes);
  };
  endpoint.addEventListener("message", handler);
  endpoint.start?.();

  const fireClose = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    endpoint.removeEventListener?.("message", handler);
    onClose?.();
  };

  return {
    send(data: string): void {
      if (!closed) {
        endpoint.postMessage(data);
      }
    },
    sendBytes(data: Uint8Array): void {
      checkBytesFrame(data);
      if (closed) {
        return;
      }
      // Our own copy, transferred: the caller's buffer neither stays ours nor
      // detaches under the caller (a transfer detaches the posted buffer).
      const copy = data.slice();
      const buffer = copy.buffer as ArrayBuffer;
      endpoint.postMessage(buffer, [buffer]);
    },
    close(): void {
      // Best-effort close of the underlying port (no-op on Worker/self), then
      // signal our own close exactly once.
      try {
        endpoint.close?.();
      } catch {
        // already closed / not closable
      }
      fireClose();
    },
    setOnMessage(h: (data: string) => void): void {
      onMessage = h;
    },
    setOnBytes(h: (data: Uint8Array) => void): void {
      onBytes = h;
    },
    setOnClose(h: () => void): void {
      onClose = h;
    },
  };
}
