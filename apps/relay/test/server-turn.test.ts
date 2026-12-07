// The relay's `turn` path over a real WebSocket (docs/feat/live-lv4.md tests §3):
// the feature is announced only when TURN is configured, a registered id gets a
// `turn-result` with the same `n`, and a refusal is a result — never a close.
import { afterEach, describe, expect, test } from "bun:test";
import { encodeBase64Url } from "@tentacle/protocol";
import { relayIdOf } from "@tentacle/transport/relay-id";
import { type RunningRelay, startRelay } from "../src/server.ts";
import type { TurnConfig } from "../src/turn-credentials.ts";

const SECRET_BYTE = 21;
const SECRET = encodeBase64Url(new Uint8Array(32).fill(SECRET_BYTE));
const ID = relayIdOf(new Uint8Array(32).fill(SECRET_BYTE));
const NOW = 1_700_000_000_000;

const TURN: TurnConfig = {
  host: "turn.example.test",
  secret: "test-turn-secret-0123456789abcdef",
  ttlSeconds: 600,
  maxAllocateLifetimeSeconds: 300,
  maxBps: 1_000,
  userQuota: 1,
};

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanup.splice(0)) stop();
});

function relay(options: Parameters<typeof startRelay>[0] = {}): {
  server: RunningRelay;
  lines: string[];
} {
  const lines: string[] = [];
  const server = startRelay({
    host: "127.0.0.1",
    port: 0,
    sweepMs: 10,
    now: () => NOW,
    onLog: (line) => lines.push(line),
    ...options,
  });
  cleanup.push(() => server.stop());
  return { server, lines };
}

interface Sock {
  send(frame: unknown): void;
  next(timeoutMs?: number): Promise<Record<string, unknown>>;
  isOpen(): boolean;
  close(): void;
}

function open(url: string): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const pending: string[] = [];
    const waiters: ((text: string) => void)[] = [];
    let closed = false;
    ws.onmessage = (event) => {
      const text = String(event.data);
      const waiter = waiters.shift();
      if (waiter) waiter(text);
      else pending.push(text);
    };
    ws.onclose = () => {
      closed = true;
    };
    ws.onerror = () => reject(new Error("socket error"));
    ws.onopen = () =>
      resolve({
        send: (frame) => ws.send(JSON.stringify(frame)),
        next(timeoutMs = 2_000) {
          const buffered = pending.shift();
          if (buffered !== undefined) return Promise.resolve(JSON.parse(buffered));
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error("no frame")), timeoutMs);
            waiters.push((text) => {
              clearTimeout(timer);
              res(JSON.parse(text));
            });
          });
        },
        isOpen: () => !closed,
        close: () => ws.close(),
      });
  });
}

async function control(
  server: RunningRelay,
): Promise<{ sock: Sock; ready: Record<string, unknown> }> {
  const sock = await open(`${server.url}/v1/daemon`);
  sock.send({ t: "hello", v: 1, secret: SECRET });
  const ready = await sock.next();
  expect(ready.t).toBe("ready");
  return { sock, ready };
}

describe("relay turn", () => {
  test("ready announces `turn` only when TURN is configured", async () => {
    const off = await control(relay().server);
    expect(off.ready.features).toEqual([]);
    off.sock.close();
    const on = await control(relay({ turn: TURN }).server);
    expect(on.ready.features).toEqual(["turn"]);
    on.sock.close();
  });

  test("a `turn` frame gets `turn-result` ok with the same n and the configured host's urls", async () => {
    const { server, lines } = relay({ turn: TURN });
    const { sock } = await control(server);
    sock.send({ t: "turn", n: 7 });
    const result = await sock.next();
    expect(result).toEqual({
      t: "turn-result",
      n: 7,
      status: "ok",
      username: `1700000600:${ID}`,
      credential: expect.any(String),
      ttl: 600,
      urls: [
        "stun:turn.example.test:3478",
        "turn:turn.example.test:3478?transport=udp",
        "turns:turn.example.test:443?transport=tcp",
      ],
    });
    // The log carries an id prefix, never the username, credential or secret.
    const joined = lines.join("\n");
    expect(joined).toContain("turn-minted");
    expect(joined).not.toContain(String(result.credential));
    expect(joined).not.toContain(TURN.secret);
    sock.close();
  });

  test("a budget refusal is a result and the socket stays open for the next mint", async () => {
    // One reservation = 900 s × 1000 B/s × 1 = 900 kB; a 1 GB budget fits many,
    // so shrink it below one reservation through the limits.
    const { server } = relay({ turn: TURN, limits: { turnBytesPerDayPerId: 1 } });
    const { sock } = await control(server);
    sock.send({ t: "turn", n: 1 });
    expect(await sock.next()).toEqual({ t: "turn-result", n: 1, status: "budget" });
    sock.send({ t: "ping" });
    expect((await sock.next()).t).toBe("pong");
    expect(sock.isOpen()).toBe(true);
    sock.close();
  });

  test("without TURN configured a `turn` frame is answered `unavailable`, never a close", async () => {
    const { server } = relay();
    const { sock } = await control(server);
    sock.send({ t: "turn", n: 3 });
    expect(await sock.next()).toEqual({ t: "turn-result", n: 3, status: "unavailable" });
    sock.send({ t: "ping" });
    expect((await sock.next()).t).toBe("pong");
    sock.close();
  });
});
