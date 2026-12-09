/**
 * The relay mailbox end to end on a real relay (docs/feat/web-relay-mailbox.md
 * §3 + Tests): routing; a REAL sealed deposit forwarded byte for byte, with a
 * plaintext marker that is in no frame, log line or core snapshot, yet opens
 * with the browser's key + the QR secret (non-vacuity); single use; the size
 * gate; expiry; a receiver that talks; methods.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  WEB_MAILBOX_CLOSE_EXPIRED,
  WEB_MAILBOX_CLOSE_TAKEN,
  WEB_MAILBOX_MAX_DEPOSITS,
  WEB_MAILBOX_SEALED_CHARS,
  type WebMailboxMessage,
  encodeBase64Url,
  webMailboxUrls,
} from "@tentacle/protocol";
import { openWebMailbox, sealWebMailbox } from "@tentacle/transport/noise";
import { publicKeyOf } from "@tentacle/transport/push";
import { RELAY_CLOSE_REFUSED } from "../src/relay-core.ts";
import { type RunningRelay, relayRoute, startRelay } from "../src/server.ts";

const running: RunningRelay[] = [];
afterEach(() => {
  for (const server of running.splice(0)) {
    server.stop();
  }
});

function relay(options: Parameters<typeof startRelay>[0] = {}) {
  const lines: string[] = [];
  const server = startRelay({
    host: "127.0.0.1",
    port: 0,
    sweepMs: 10,
    onLog: (line) => lines.push(line),
    ...options,
  });
  running.push(server);
  return { server, lines };
}

/** Poll until `check()` holds, or THROW (never a fixed sleep as a sync point, AGENTS §9). */
async function until(check: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await Bun.sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

interface Receiver {
  readonly frames: string[];
  readonly close: { code: number } | undefined;
  readonly ws: WebSocket;
}

/** A receiver leg; resolves once it is open OR closed (a refused one closes at once). */
function receiver(url: string): Promise<Receiver> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    const state: { frames: string[]; close: { code: number } | undefined; ws: WebSocket } = {
      frames: [],
      close: undefined,
      ws,
    };
    ws.onmessage = (event) => state.frames.push(String(event.data));
    ws.onopen = () => resolve(state);
    ws.onclose = (event) => {
      state.close = { code: event.code };
      resolve(state);
    };
  });
}

const rng = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
const KEY = encodeBase64Url(new Uint8Array(32).fill(9));
const MARKER = "MARKERxyzzy";

function browser() {
  const browserPrivate = rng(32);
  const rvBytes = rng(16);
  return {
    browserPrivate,
    browserKey: publicKeyOf(browserPrivate),
    secret: rng(32),
    rvBytes,
    rv: encodeBase64Url(rvBytes),
  };
}

const grantedMessage: WebMailboxMessage = {
  t: "granted",
  computerKey: KEY,
  computerPqId: KEY,
  relays: [`wss://relay.example.com/d/${"I".repeat(22)}/e2e`],
  sessionId: "session-1",
  scope: "chat",
  expiresAt: 1,
  computerName: `Mac ${MARKER}`,
};

function sealFor(b: ReturnType<typeof browser>, message: WebMailboxMessage = grantedMessage) {
  return sealWebMailbox(
    message,
    { browserKey: b.browserKey, secret: b.secret, rv: b.rvBytes },
    rng,
  );
}

function post(url: string, body: string | ReadableStream, method = "POST"): Promise<Response> {
  return fetch(url, { method, body, headers: { "content-type": "text/plain" } } as RequestInit);
}

describe("mailbox route", () => {
  test("exactly /w/<22 base64url>", () => {
    const rv = "A".repeat(22);
    expect(relayRoute(`/w/${rv}`)).toEqual({ kind: "mailbox", rv });
    for (const path of [`/w/${"A".repeat(21)}`, `/w/${"A".repeat(23)}`, `/w/${rv}/x`, "/w/"]) {
      expect(relayRoute(path)).toEqual({ kind: "notfound" });
    }
  });
});

describe("mailbox on a real relay", () => {
  test("a sealed deposit reaches the receiver byte for byte; the relay never holds the plaintext", async () => {
    const { server, lines } = relay();
    const b = browser();
    const urls = webMailboxUrls(server.url, b.rv);
    const rx = await receiver(urls.receive);
    expect(rx.close).toBeUndefined();
    const sealed = sealFor(b);
    expect(sealed.length).toBe(WEB_MAILBOX_SEALED_CHARS);
    const response = await post(urls.deposit, sealed);
    expect(response.status).toBe(204);
    await until(() => rx.frames.length === 1, "the forwarded frame");
    expect(rx.frames[0]).toBe(sealed);
    // The relay saw only the sealed text: the marker is in no frame, line or state.
    expect(rx.frames[0]?.includes(MARKER)).toBe(false);
    expect(lines.some((line) => line.includes(MARKER))).toBe(false);
    expect(lines.some((line) => line.includes(b.rv))).toBe(false);
    expect(JSON.stringify(server.mailbox.snapshot()).includes(MARKER)).toBe(false);
    expect(lines).toContain("mailbox-open");
    expect(lines).toContain("mailbox-deposit");
    // Non-vacuity: the marker IS in there, for whoever holds Bx's key + s.
    const opened = openWebMailbox(rx.frames[0] ?? "", {
      browserPrivate: b.browserPrivate,
      secret: b.secret,
      rv: b.rvBytes,
    });
    expect(opened.ok && opened.message.t === "granted" && opened.message.computerName).toBe(
      `Mac ${MARKER}`,
    );
    rx.ws.close();
  });

  test("a second receiver on a live rv is closed 4409; the first still receives", async () => {
    const { server } = relay();
    const b = browser();
    const urls = webMailboxUrls(server.url, b.rv);
    const first = await receiver(urls.receive);
    const second = await receiver(urls.receive);
    await until(() => second.close !== undefined, "the second receiver's close");
    expect(second.close?.code).toBe(WEB_MAILBOX_CLOSE_TAKEN);
    expect((await post(urls.deposit, sealFor(b))).status).toBe(204);
    await until(() => first.frames.length === 1, "the first receiver's frame");
    first.ws.close();
  });

  test("after the receiver closed: deposit 410, a new receiver 4409; never opened: 404", async () => {
    const { server } = relay();
    const b = browser();
    const urls = webMailboxUrls(server.url, b.rv);
    expect((await post(urls.deposit, sealFor(b))).status).toBe(404);
    const rx = await receiver(urls.receive);
    rx.ws.close();
    await until(() => server.mailbox.snapshot().live === 0, "the receiver's close");
    expect((await post(urls.deposit, sealFor(b))).status).toBe(410);
    const again = await receiver(urls.receive);
    await until(() => again.close !== undefined, "the refused receiver's close");
    expect(again.close?.code).toBe(WEB_MAILBOX_CLOSE_TAKEN);
  });

  test("the MAX-th deposit is delivered then the receiver is closed 1000; the next is 410", async () => {
    const { server } = relay();
    const b = browser();
    const urls = webMailboxUrls(server.url, b.rv);
    const rx = await receiver(urls.receive);
    for (let i = 0; i < WEB_MAILBOX_MAX_DEPOSITS; i++) {
      expect((await post(urls.deposit, sealFor(b))).status).toBe(204);
    }
    await until(() => rx.close !== undefined, "the receiver's close");
    expect(rx.frames.length).toBe(WEB_MAILBOX_MAX_DEPOSITS);
    expect(rx.close?.code).toBe(1000);
    expect((await post(urls.deposit, sealFor(b))).status).toBe(410);
  });

  test("size gate: oversize/undersize 413, chunked 411, non-base64url 400 — nothing forwarded", async () => {
    const { server } = relay();
    const b = browser();
    const urls = webMailboxUrls(server.url, b.rv);
    const rx = await receiver(urls.receive);
    const sealed = sealFor(b);
    expect((await post(urls.deposit, `${sealed}A`)).status).toBe(413);
    expect((await post(urls.deposit, sealed.slice(1))).status).toBe(413);
    const chunked = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sealed));
        controller.close();
      },
    });
    expect((await post(urls.deposit, chunked)).status).toBe(411);
    expect((await post(urls.deposit, `${sealed.slice(1)}=`)).status).toBe(400);
    expect((await post(urls.deposit, "x".repeat(64 * 1024))).status).toBe(413);
    // Then a real one still lands, and it is the ONLY frame the receiver saw.
    expect((await post(urls.deposit, sealed)).status).toBe(204);
    await until(() => rx.frames.length === 1, "the one real frame");
    expect(rx.frames).toEqual([sealed]);
    rx.ws.close();
  });

  test("expiry: the sweep closes the receiver 4410; a deposit is then 404", async () => {
    const { server, lines } = relay({ limits: { mailboxTtlMs: 200 } });
    const b = browser();
    const urls = webMailboxUrls(server.url, b.rv);
    const rx = await receiver(urls.receive);
    await until(() => rx.close !== undefined, "the expiry close");
    expect(rx.close?.code).toBe(WEB_MAILBOX_CLOSE_EXPIRED);
    expect(lines).toContain("mailbox-expired");
    expect((await post(urls.deposit, sealFor(b))).status).toBe(404);
  });

  test("a receiver that sends a frame is closed 1003 and its mailbox spent", async () => {
    const { server } = relay();
    const b = browser();
    const urls = webMailboxUrls(server.url, b.rv);
    const rx = await receiver(urls.receive);
    rx.ws.send("hello");
    await until(() => rx.close !== undefined, "the receiver's close");
    expect(rx.close?.code).toBe(1003);
    expect((await post(urls.deposit, sealFor(b))).status).toBe(410);
  });

  test("methods: PUT 405, GET without upgrade 426", async () => {
    const { server } = relay();
    const urls = webMailboxUrls(server.url, browser().rv);
    expect((await post(urls.deposit, "x", "PUT")).status).toBe(405);
    expect((await fetch(urls.deposit)).status).toBe(426);
  });

  test("rate: opens past the per-IP minute are closed 4429; deposits past it are 429", async () => {
    const { server } = relay({
      limits: { mailboxOpensPerMinutePerIp: 1, mailboxDepositsPerMinutePerIp: 1 },
    });
    const b = browser();
    const urls = webMailboxUrls(server.url, b.rv);
    const rx = await receiver(urls.receive);
    const other = await receiver(webMailboxUrls(server.url, browser().rv).receive);
    await until(() => other.close !== undefined, "the rate-refused close");
    expect(other.close?.code).toBe(RELAY_CLOSE_REFUSED);
    expect((await post(urls.deposit, sealFor(b))).status).toBe(204);
    expect((await post(urls.deposit, sealFor(b))).status).toBe(429);
    rx.ws.close();
  });
});
