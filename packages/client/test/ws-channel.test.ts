/**
 * BF3 T1 for the laptop's `WebSocketChannel`: a binary frame is a byte frame
 * (never `String(data)`), bytes and text keep one arrival order, and D4/D5 hold
 * on this channel exactly as on the pair (`docs/feat/channel-bytes.md`).
 */
import { describe, expect, test } from "bun:test";
import { MAX_BYTES_FRAME } from "@tentacle/transport";
import { WebSocketChannel } from "../src/ws-channel.ts";

type Listener = (event: { data?: unknown; code?: number }) => void;

class FakeSocket {
  binaryType = "nodebuffer";
  binaryTypeAtFirstMessage: string | undefined;
  readonly sent: (string | Uint8Array)[] = [];
  closed = 0;
  private readonly listeners = new Map<string, Listener[]>();
  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed += 1;
  }
  emit(type: string, event: { data?: unknown; code?: number } = {}): void {
    if (type === "message" && this.binaryTypeAtFirstMessage === undefined) {
      this.binaryTypeAtFirstMessage = this.binaryType;
    }
    for (const l of this.listeners.get(type) ?? []) l(event);
  }
}

function channel() {
  const ws = new FakeSocket();
  const ch = new WebSocketChannel(ws);
  const got: string[] = [];
  let closes = 0;
  ch.setOnMessage((m) => got.push(`t:${m}`));
  ch.setOnClose(() => {
    closes += 1;
  });
  return { ws, ch, got, closes: () => closes };
}

describe("WebSocketChannel byte frames (T1)", () => {
  test("binaryType is `arraybuffer` before the first message", () => {
    const { ws } = channel();
    ws.emit("message", { data: new ArrayBuffer(1) });
    expect(ws.binaryTypeAtFirstMessage).toBe("arraybuffer");
  });

  test("bytes and text arrive in order, byte-exact over a view's own window", () => {
    const { ws, ch, got } = channel();
    ch.setOnBytes((b) => got.push(`b:${[...b].join(",")}`));
    ws.emit("message", { data: "one" });
    ws.emit("message", { data: Uint8Array.of(1, 2, 3).buffer });
    // A Bun `Buffer` may sit inside a pooled slab: only its window is a frame.
    const slab = new Uint8Array(12).map((_, i) => i * 10);
    ws.emit("message", { data: new Uint8Array(slab.buffer, 3, 4) });
    ws.emit("message", { data: "two" });
    expect(got).toEqual(["t:one", "b:1,2,3", "b:30,40,50,60", "t:two"]);
  });

  test("sendBytes sends the bytes as bytes; empty and over-cap throw (D5), unnoticed by the socket", () => {
    const { ws, ch } = channel();
    ch.sendBytes(Uint8Array.of(9, 8, 7));
    expect(ws.sent).toHaveLength(1);
    expect([...(ws.sent[0] as Uint8Array)]).toEqual([9, 8, 7]);
    expect(() => ch.sendBytes(new Uint8Array(0))).toThrow(RangeError);
    expect(() => ch.sendBytes(new Uint8Array(MAX_BYTES_FRAME + 1))).toThrow(RangeError);
    expect(ws.sent).toHaveLength(1);
    // A byte frame at the cap is legal, not off-by-one.
    ch.sendBytes(new Uint8Array(MAX_BYTES_FRAME));
    expect(ws.sent).toHaveLength(2);
  });

  test("a binary frame with no byte handler closes the socket (D4), delivering nothing", () => {
    const { ws, got, closes } = channel();
    ws.emit("message", { data: Uint8Array.of(1, 2, 3).buffer });
    expect(got).toEqual([]);
    expect(ws.closed).toBe(1);
    expect(closes()).toBe(1);
  });

  test("an empty or over-cap inbound binary frame closes the socket", () => {
    const { ws, ch, closes } = channel();
    const got: number[] = [];
    ch.setOnBytes((b) => got.push(b.length));
    ws.emit("message", { data: new ArrayBuffer(0) });
    expect(got).toEqual([]);
    expect(closes()).toBe(1);

    const second = channel();
    second.ch.setOnBytes((b) => got.push(b.length));
    second.ws.emit("message", { data: new ArrayBuffer(MAX_BYTES_FRAME + 1) });
    expect(got).toEqual([]);
    expect(second.closes()).toBe(1);
    expect(second.ws.closed).toBe(1);
  });
});
