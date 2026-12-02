/**
 * The relay's outbound buffers are BOUNDED in total, not only per leg
 * (fix/relay-resource-bounds): a stream whose reader stops reading has its legs
 * closed `4429` once a budget is crossed, and a stream whose reader keeps up is
 * never the one closed.
 *
 * The bound is measured through real sockets: the phone leg is an ordinary
 * WebSocket that pushes frames at the relay, and the accept leg is a raw
 * `node:net` socket that HANDSHAKES and then stops reading, so what the relay
 * forwards to it fills the kernel's buffers FIRST (MBs on Linux loopback) and
 * only then queues in the relay's own memory: a test pumps until the relay acts,
 * never a small fixed total. `trustProxy` + `X-Forwarded-For` give each leg a
 * distinct limiter key on one machine.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { type Socket, connect } from "node:net";
import { encodeBase64Url } from "@tentacle/protocol";
import { relayIdOf } from "@tentacle/transport/relay-id";
import { RELAY_CLOSE_REFUSED, RELAY_LIMITS } from "../src/relay-core.ts";
import { type RunningRelay, startRelay } from "../src/server.ts";

const SECRET = encodeBase64Url(new Uint8Array(32).fill(7));
const ID = relayIdOf(new Uint8Array(32).fill(7));
/** One 64 KiB frame: under `maxPayloadLength` (96 Ki chars), so the relay forwards it. */
const FRAME = 64 * 1024;

const running: RunningRelay[] = [];
const openSockets: Socket[] = [];

function relay(options: Parameters<typeof startRelay>[0] = {}): {
  server: RunningRelay;
  lines: string[];
} {
  const lines: string[] = [];
  const server = startRelay({
    host: "127.0.0.1",
    port: 0,
    trustProxy: true,
    sweepMs: 10,
    onLog: (line) => lines.push(line),
    ...options,
  });
  running.push(server);
  return { server, lines };
}

afterEach(() => {
  for (const socket of openSockets.splice(0)) {
    socket.destroy();
  }
  for (const server of running.splice(0)) {
    server.stop();
  }
});

/** Poll until `check()` is true, or THROW (never a fixed sleep as a sync point, AGENTS §9). */
async function until(check: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await Bun.sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Poll an ASYNC condition until it holds, or THROW (never a fixed sleep as a sync point). */
async function untilAsync(
  check: () => Promise<boolean>,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** The status listener's live gauges (it binds 127.0.0.1 only). */
async function bufferedBytes(server: RunningRelay): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${server.statusPort}/__status`);
  const body = (await response.json()) as { now: { bufferedBytes: number } };
  return body.now.bufferedBytes;
}

/** A WebSocket with the frame/close bookkeeping these tests need. */
interface Leg {
  readonly ws: WebSocket;
  readonly received: number;
  send(frame: string | Uint8Array): void;
  closed(timeoutMs?: number): Promise<{ code: number; reason: string }>;
}

function client(
  url: string,
  forwardedFor: string,
  onBytes?: (bytes: number) => void,
): Promise<Leg> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { "X-Forwarded-For": forwardedFor } } as never);
    ws.binaryType = "arraybuffer";
    const closes: { code: number; reason: string }[] = [];
    const waiters: ((close: { code: number; reason: string }) => void)[] = [];
    const leg: Leg = {
      ws,
      received: 0,
      send(frame) {
        try {
          ws.send(frame);
        } catch {
          // The relay may have just closed this leg: that is what the test asserts.
        }
      },
      closed(timeoutMs = 10_000) {
        const buffered = closes.shift();
        if (buffered !== undefined) {
          return Promise.resolve(buffered);
        }
        return new Promise<{ code: number; reason: string }>((res, rej) => {
          const timer = setTimeout(
            () => rej(new Error("timed out waiting for a close")),
            timeoutMs,
          );
          waiters.push((close) => {
            clearTimeout(timer);
            res(close);
          });
        });
      },
    };
    ws.onmessage = (event) => {
      const data = event.data as string | ArrayBuffer;
      const bytes = typeof data === "string" ? data.length : data.byteLength;
      (leg as { received: number }).received += bytes;
      onBytes?.(bytes);
    };
    ws.onclose = (event) => {
      const close = { code: event.code, reason: event.reason };
      const waiter = waiters.shift();
      if (waiter) {
        waiter(close);
      } else {
        closes.push(close);
      }
    };
    ws.onerror = () => reject(new Error(`socket error: ${url}`));
    ws.onopen = () => resolve(leg);
  });
}

/** A daemon control socket, registered. */
async function control(server: RunningRelay, ip = "203.0.113.9"): Promise<Leg> {
  const leg = await client(`${server.url}/v1/daemon`, ip);
  leg.send(JSON.stringify({ t: "hello", v: 1, secret: SECRET }));
  await until(() => leg.received > 0, "the ready frame");
  return leg;
}

/** Dial a phone and return it with the `open` frame's stream token. */
async function phone(
  server: RunningRelay,
  daemon: Leg,
  ip: string,
): Promise<{ phone: Leg; stream: string }> {
  // Arm the waiter BEFORE the dial, so the `open` frame cannot be missed.
  const opened = nextControlFrame(daemon);
  const dial = await client(`${server.url}/d/${ID}/e2e`, ip);
  const frame = await opened;
  if (frame.t !== "open") {
    throw new Error(`expected an open frame, got ${frame.t}`);
  }
  return { phone: dial, stream: frame.stream };
}

/**
 * The control leg's next frame as JSON. `client()` only counts bytes, so the
 * control leg keeps its own text queue here.
 */
const controlFrames = new WeakMap<Leg, { queue: string[]; waiters: ((frame: string) => void)[] }>();

function trackControl(leg: Leg): void {
  const entry = { queue: [] as string[], waiters: [] as ((frame: string) => void)[] };
  controlFrames.set(leg, entry);
  leg.ws.addEventListener("message", (event) => {
    const text = typeof event.data === "string" ? event.data : "";
    const waiter = entry.waiters.shift();
    if (waiter) {
      waiter(text);
    } else {
      entry.queue.push(text);
    }
  });
}

function nextControlFrame(leg: Leg): Promise<{ t: string; stream: string }> {
  const entry = controlFrames.get(leg);
  if (entry === undefined) {
    throw new Error("control leg is not tracked");
  }
  const parse = (text: string) => JSON.parse(text) as { t: string; stream: string };
  const buffered = entry.queue.shift();
  if (buffered !== undefined) {
    return Promise.resolve(parse(buffered));
  }
  return new Promise((resolve) => {
    entry.waiters.push((text) => resolve(parse(text)));
  });
}

/** A masked client text frame (RFC 6455 §5.3): a server rejects an unmasked frame. */
function maskedText(text: string): Uint8Array {
  return maskedFrame(new TextEncoder().encode(text), 0x81);
}

/** A masked client frame (`0x81` text, `0x82` binary) of up to 64 KiB - 1. */
function maskedFrame(payload: Uint8Array, opcodeByte: number): Uint8Array {
  if (payload.length > 65_535) {
    throw new Error("test frame too long");
  }
  const mask = new Uint8Array([0x12, 0x34, 0x56, 0x78]);
  const wide = payload.length > 125;
  const header = new Uint8Array(wide ? 8 : 6);
  header[0] = opcodeByte;
  if (wide) {
    header[1] = 0x80 | 126;
    header[2] = payload.length >> 8;
    header[3] = payload.length & 0xff;
  } else {
    header[1] = 0x80 | payload.length;
  }
  const maskAt = header.length - 4;
  header.set(mask, maskAt);
  const framed = new Uint8Array(header.length + payload.length);
  framed.set(header, 0);
  for (let i = 0; i < payload.length; i++) {
    framed[header.length + i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
  }
  return framed;
}

/**
 * An accept leg that handshakes, splices and then STOPS READING: what the relay
 * forwards to it fills the kernel's buffers, then the relay's own outbound one.
 */
async function stuckAccept(server: RunningRelay, stream: string, ip: string): Promise<Socket> {
  return stuckLeg(server, "/v1/accept", ip, JSON.stringify({ t: "accept", v: 1, stream }));
}

/** A phone leg that handshakes and then STOPS READING (the other end of a doubly stuck stream). */
async function stuckPhone(server: RunningRelay, ip: string): Promise<Socket> {
  return stuckLeg(server, `/d/${ID}/e2e`, ip);
}

async function stuckLeg(
  server: RunningRelay,
  path: string,
  ip: string,
  firstFrame?: string,
): Promise<Socket> {
  const socket = connect({ host: "127.0.0.1", port: server.port });
  openSockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });
  const key = Buffer.from([...Array(16).keys()]).toString("base64");
  socket.write(
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nX-Forwarded-For: ${ip}\r\n\r\n`,
  );
  // Read the handshake response ONLY, then pause: from here the leg reads nothing.
  let headers = "";
  await new Promise<void>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      headers += chunk.toString("latin1");
      if (headers.includes("\r\n\r\n")) {
        socket.off("data", onData);
        resolve();
      }
    };
    socket.on("data", onData);
    socket.once("error", reject);
  });
  expect(headers).toContain("101");
  if (firstFrame !== undefined) {
    socket.write(maskedText(firstFrame));
  }
  // The splice is live: nothing below this point ever reads this socket again.
  setImmediate(() => socket.pause());
  return socket;
}

/**
 * Read a leg the relay closed out to its END and report what still arrived: the
 * WebSocket close frame (a graceful close FLUSHES the queue before it), and the
 * byte count (the flushed queue is the memory the close was supposed to free).
 */
async function drainClosedLeg(socket: Socket): Promise<{
  bytes: number;
  closeFrame: number[] | undefined;
}> {
  if (socket.destroyed) {
    // Already cut (a terminate resets the socket): no 'close' will fire again, and
    // a reset leg carries no close frame — `bytesRead` is what it ever received.
    return { bytes: socket.bytesRead, closeFrame: undefined };
  }
  let bytes = 0;
  let tail: Buffer = Buffer.alloc(0);
  let closeFrame: number[] | undefined;
  let finish: () => void = () => {};
  socket.on("error", () => {});
  socket.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    tail = Buffer.concat([tail, chunk] as unknown as Uint8Array[]);
    for (;;) {
      if (tail.length < 2) {
        return;
      }
      const opcode = (tail[0] ?? 0) & 0x0f;
      let length = tail[1] ?? 0;
      let offset = 2;
      if (length === 126) {
        if (tail.length < 4) {
          return;
        }
        length = tail.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (tail.length < 10) {
          return;
        }
        length = Number(tail.readBigUInt64BE(2));
        offset = 10;
      }
      if (tail.length < offset + length) {
        return;
      }
      if (opcode === 8) {
        closeFrame = [...tail.subarray(offset, offset + length)];
        // A graceful close waits for OUR close reply, which never comes: the
        // frame is the end of what the relay flushed.
        finish();
      }
      tail = tail.subarray(offset + length) as Buffer;
    }
  });
  const ended = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the closed leg never ended")), 15_000);
    finish = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.once("close", () => finish());
  });
  socket.resume();
  await ended;
  return { bytes, closeFrame };
}

/** The most one leg pushes while waiting for a budget: past any kernel's buffers. */
const PUMP_MAX = 32 * 1024 * 1024;

/** Push 64 KiB frames at the relay until `stop` is true (or `total` is spent). */
async function pump(leg: Leg, total: number, stop?: () => boolean): Promise<void> {
  const frame = "x".repeat(FRAME);
  for (let sent = 0; sent < total; sent += FRAME) {
    if (leg.ws.readyState !== WebSocket.OPEN || stop?.() === true) {
      return;
    }
    leg.send(frame);
    // Let the relay's own turns run: a blocking write loop would starve them.
    await Bun.sleep(1);
  }
}

describe("the relay bounds what it buffers (fix/relay-resource-bounds)", () => {
  test("a reader that stops reading is closed `4429` at the per-leg cap (default limits)", async () => {
    const { server, lines } = relay();
    const daemon = await control(server);
    trackControl(daemon);
    const { phone: dial, stream } = await phone(server, daemon, "198.51.100.1");
    await stuckAccept(server, stream, "198.51.100.1");
    await until(() => lines.some((line) => line.startsWith("accept ")), "the splice");
    // The per-leg cap is 8 MiB and the peer reads nothing: the relay must close it.
    await pump(dial, 40 * 1024 * 1024);
    const close = await dial.closed();
    expect(close.code).toBe(RELAY_CLOSE_REFUSED);
    expect(lines.some((line) => line.startsWith("buffer-close leg"))).toBe(true);
  }, 30_000);

  test("one client's legs are bounded together: the share closes the stream", async () => {
    // A share (400 KiB) below ONE leg's cap (512 KiB): two stuck legs of the same
    // key cross the share while neither is past its own cap.
    const { server, lines } = relay({
      limits: {
        legBufferBytes: 512 * 1024,
        clientBufferBytes: 400 * 1024,
        globalBufferBytes: 8 * 1024 * 1024,
      },
    });
    const daemon = await control(server);
    trackControl(daemon);
    const KEY = "198.51.100.2";
    const first = await phone(server, daemon, KEY);
    const second = await phone(server, daemon, KEY);
    await stuckAccept(server, first.stream, KEY);
    await stuckAccept(server, second.stream, KEY);
    // One frame to each in turn, so both legs hold bytes when the sum crosses.
    const cut = () => lines.some((line) => line.startsWith("buffer-close"));
    for (let sent = 0; sent < PUMP_MAX && !cut(); sent += FRAME) {
      await pump(first.phone, FRAME, cut);
      await pump(second.phone, FRAME, cut);
    }
    await until(cut, "a budget close");
    expect(lines.find((line) => line.startsWith("buffer-close"))).toStartWith(
      "buffer-close client",
    );
    // The stream closed is the one whose frame crossed the share: either of them.
    const close = await Promise.race([first.phone.closed(), second.phone.closed()]);
    expect(close.code).toBe(RELAY_CLOSE_REFUSED);
  }, 30_000);

  test("a budget close CUTS the stuck leg: its queued buffer is dropped, not flushed", async () => {
    // A graceful `close()` flushes the leg's queue before the close frame, so the
    // bytes the budget just released stay held (up to `idleTimeout`) and an
    // attacker who keeps its own leg from reading turns them into RSS. The leg the
    // budget picked is therefore terminated; its live peer is closed `4429`.
    const { server, lines } = relay();
    const daemon = await control(server);
    trackControl(daemon);
    const { phone: dial, stream } = await phone(server, daemon, "198.51.100.4");
    const stuck = await stuckAccept(server, stream, "198.51.100.4");
    await until(() => lines.some((line) => line.startsWith("accept ")), "the splice");
    // The peer reads nothing: past the per-leg cap the budget drops this stream.
    await pump(dial, 40 * 1024 * 1024);
    expect(lines.some((line) => line.startsWith("buffer-close leg"))).toBe(true);
    // The live leg still gets the flush-and-detach close the phone resyncs on.
    expect((await dial.closed()).code).toBe(RELAY_CLOSE_REFUSED);
    // Now let the stuck leg read. A graceful close would hand it the whole queued
    // buffer (≥ the leg cap) and a `4429` close frame first.
    const after = await drainClosedLeg(stuck);
    expect(after.closeFrame).toBeUndefined();
    expect(after.bytes).toBeLessThan(RELAY_LIMITS.legBufferBytes);
  }, 60_000);

  test("a doubly stuck stream is cut on BOTH legs: the peer's queue is dropped too", async () => {
    // An attacker owning both ends makes both legs stop reading. The budget picks
    // one; the other holds a queue as large and, closed gracefully, would pin it
    // past the accounting. A small per-leg cap makes both cross together.
    const CAP = 1024 * 1024;
    const { server, lines } = relay({
      limits: {
        legBufferBytes: CAP,
        clientBufferBytes: 64 * 1024 * 1024,
        globalBufferBytes: 64 * 1024 * 1024,
      },
    });
    const daemon = await control(server);
    trackControl(daemon);
    const opened = nextControlFrame(daemon);
    const phoneLeg = await stuckPhone(server, "198.51.100.5");
    const frame = await opened;
    const acceptLeg = await stuckAccept(server, frame.stream, "198.51.100.6");
    await until(() => lines.some((line) => line.startsWith("accept ")), "the splice");
    // Each side pushes 64 KiB frames at the other, alternately, until the relay cuts.
    const payload = maskedFrame(new Uint8Array(FRAME - 1).fill(7), 0x82);
    for (let i = 0; i < 600 && !lines.some((line) => line.startsWith("buffer-close")); i++) {
      phoneLeg.write(payload);
      acceptLeg.write(payload);
      await Bun.sleep(1);
    }
    expect(lines.some((line) => line.startsWith("buffer-close leg"))).toBe(true);
    // What each side had handed to the kernel at the cut, read before any drain.
    const handed = (leg: Socket) => leg.bytesWritten - leg.writableLength;
    const legs = [
      { leg: acceptLeg, sentByPeer: handed(phoneLeg) },
      { leg: phoneLeg, sentByPeer: handed(acceptLeg) },
    ];
    // Neither stuck reader may be handed a flushed queue or a close frame. A
    // graceful close delivers about everything its peer sent; a cut withholds the
    // queue (≥ the cap), whatever the kernel's own buffers had already taken.
    for (const { leg, sentByPeer } of legs) {
      const after = await drainClosedLeg(leg);
      expect(after.closeFrame).toBeUndefined();
      expect(after.bytes).toBeLessThan(sentByPeer - CAP / 2);
    }
  }, 60_000);

  test("the total stays within the global budget while a healthy stream completes", async () => {
    const GLOBAL = 2 * 1024 * 1024;
    const { server, lines } = relay({
      statusPort: 0,
      limits: {
        legBufferBytes: 1 * 1024 * 1024,
        clientBufferBytes: 1 * 1024 * 1024,
        globalBufferBytes: GLOBAL,
      },
    });
    const daemon = await control(server);
    trackControl(daemon);

    // A healthy stream first: its reader keeps up, so it must survive the pressure.
    const healthy = await phone(server, daemon, "198.51.100.3");
    const reader = await client(`${server.url}/v1/accept`, "198.51.100.3");
    reader.send(JSON.stringify({ t: "accept", v: 1, stream: healthy.stream }));
    // Six stuck streams, each from its OWN key: the global budget picks the biggest.
    const stuck: Leg[] = [];
    for (let i = 0; i < 6; i++) {
      const key = `203.0.113.${10 + i}`;
      const leg = await phone(server, daemon, key);
      await stuckAccept(server, leg.stream, key);
      stuck.push(leg.phone);
    }
    await until(
      () => lines.filter((line) => line.startsWith("accept ")).length === 7,
      "the splices",
    );

    // Push the healthy transfer (2 MiB, reader keeping up) alongside the pressure.
    const healthyBytes = 2 * 1024 * 1024;
    const payload = new Uint8Array(FRAME).fill(9);
    const pushing = (async () => {
      for (let sent = 0; sent < healthyBytes; sent += FRAME) {
        healthy.phone.send(payload);
        await Bun.sleep(1);
      }
    })();
    const cut = () => lines.some((line) => line.startsWith("buffer-close global"));
    await Promise.all(stuck.map((leg) => pump(leg, PUMP_MAX, cut)));
    await pushing;

    await until(cut, "a global-budget close");
    // The healthy transfer is intact: every byte queued on it arrived.
    await until(() => reader.received >= healthyBytes, "the healthy transfer");
    expect(reader.received).toBe(healthyBytes);
    // And the reported total falls back within the budget it enforces.
    await untilAsync(
      async () => (await bufferedBytes(server)) <= GLOBAL,
      "the total within budget",
    );
  }, 60_000);
});
