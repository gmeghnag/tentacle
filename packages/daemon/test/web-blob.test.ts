/**
 * Browser uploads through a real `Connection` with a `web` principal
 * (docs/feat/web-attachments.md, Tests 2–6) — the red team of OD1.
 *
 * The properties: a Read-only grant has no byte path at all; a Chat grant's
 * bytes land in its granted session's store and nowhere else; the caps are the
 * daemon's, whatever the page checks; `blob/close` retires a browser's stream;
 * and an upload never serializes the browser's other requests (AGENTS §7).
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Agent } from "@tentacle/agent";
import { type ModelProvider, PermissionBroker } from "@tentacle/core";
import {
  type BlobHaveParams,
  type BlobOpenResult,
  DomainErrorCode,
  JsonRpcErrorCode,
  MAX_IMAGE_BYTES,
  Method,
  Notification,
  PROTOCOL_VERSION,
  encodeBlobChunk,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, RpcPeer, createChannelPair } from "@tentacle/transport";
import { RemoteClient } from "../../client/src/index.ts";
import { Connection, SessionHost } from "../src/index.ts";
import type { WebPrincipal } from "../src/web-allowlist.ts";

const CHUNK = 256 * 1024;

const env = {
  id: "e",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

/** A turn this test holds open (the serialization test needs a RUNNING session). */
class Gated implements ModelProvider {
  readonly id = "gated";
  private release: () => void = () => {};
  private markStarted: () => void = () => {};
  readonly started = new Promise<void>((started) => {
    this.markStarted = started;
  });
  async *stream(): AsyncIterable<never> {
    this.markStarted();
    await new Promise<void>((r) => {
      this.release = r;
    });
    yield* [];
  }
  letThrough(): void {
    this.release();
  }
}

function host(opts: { model?: ModelProvider; uploadBytes?: number } = {}): SessionHost {
  const model = opts.model ?? new Gated();
  return new SessionHost({
    defaultCwd: "/tmp/web-blob",
    images: { source: "store", maxBytes: MAX_IMAGE_BYTES },
    ...(opts.uploadBytes !== undefined ? { uploadBytes: opts.uploadBytes } : {}),
    createAgent: () => ({
      agent: new Agent({ model, tools: new ToolRegistry(), env: env as never }),
      permissions: new PermissionBroker(),
    }),
  });
}

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function blob(size: number, seed = 3): Uint8Array {
  const out = new Uint8Array(size);
  let x = seed;
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out[i] = (x >> 8) & 0xff;
  }
  return out;
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

const web = (scope: "chat" | "read"): WebPrincipal => ({
  kind: "web",
  grantId: "g1",
  sessionId: "S",
  scope,
});

/** A raw client peer on a fresh connection (a `web` one when `principal` is given). */
async function raw(h: SessionHost, principal?: WebPrincipal) {
  const [d, c] = createChannelPair();
  const errors: string[] = [];
  new Connection(d, h, (error) => errors.push(error.message), principal ? { principal } : {});
  const haves: BlobHaveParams[] = [];
  const link = { closed: false };
  const client = new RpcPeer(c, {
    onNotification: (method, params) => {
      if (method === Notification.BlobHave) haves.push(params as BlobHaveParams);
    },
    onRequest: async () => ({ trusted: false }),
    onClose: () => {
      link.closed = true;
    },
  });
  await client.request(Method.Initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true },
  });
  const open = (sessionId: string, id: string, size: number) =>
    client.request(Method.BlobOpen, { sessionId, id, size }) as Promise<BlobOpenResult>;
  const send = (stream: number, offset: number, payload: Uint8Array): void =>
    c.sendBytes(encodeBlobChunk({ stream, offset, payload }));
  return { client, channel: c, haves, link, errors, open, send };
}

/** The phone (a token client) creates `S` and `S2`; the browser then attaches to `S`. */
async function withSessions(h: SessionHost) {
  const phone = await raw(h);
  await phone.client.request(Method.Open, { sessionId: "S", create: true });
  await phone.client.request(Method.Open, { sessionId: "S2", create: true });
  return phone;
}

const errorOf = async (
  p: Promise<unknown>,
): Promise<{ code?: number; data?: { reason?: string } } | undefined> => {
  try {
    await p;
  } catch (error) {
    return error as { code?: number; data?: { reason?: string } };
  }
  return undefined;
};

const held = (h: SessionHost, id: string): number => h.get(id)?.uploads.held ?? -1;

/** The page's stream listener: this test reads the daemon, not the transcript. */
const quiet = { output: () => {}, recovered: () => {}, linkClosed: () => {} };

const imagePrompt = (sessionId: string, turnId: string, bytes: Uint8Array) => ({
  sessionId,
  turnId,
  content: [
    { type: "text", text: "look" },
    { type: "attachment", ref: { id: sha(bytes), mimeType: "image/png", size: bytes.length } },
  ],
});

describe("a Read-only grant has no byte path (Test 2)", () => {
  test("blob/open is Unauthorized and reserves nothing", async () => {
    const h = host();
    await withSessions(h);
    const page = await raw(h, web("read"));
    await page.client.request(Method.Open, { sessionId: "S" });
    const error = await errorOf(page.open("S", sha(blob(10)), 10));
    expect(error?.code).toBe(DomainErrorCode.Unauthorized);
    expect(held(h, "S")).toBe(0);
    expect(h.uploadBytesUsed).toBe(0);
  });

  test("a forged chunk frame closes the link; the store is untouched", async () => {
    const h = host();
    await withSessions(h);
    const page = await raw(h, web("read"));
    await page.client.request(Method.Open, { sessionId: "S" });
    page.send(1, 0, blob(10));
    await until(() => page.link.closed, "the close");
    expect(page.errors.join()).toContain("unknown-stream");
    expect(held(h, "S")).toBe(0);
    expect(h.uploadBytesUsed).toBe(0);
  });

  test("blob/close from a Read-only grant is dropped (no stream is retired)", async () => {
    const h = host();
    await withSessions(h);
    const page = await raw(h, web("read"));
    await page.client.request(Method.Open, { sessionId: "S" });
    page.client.notify(Notification.BlobClose, { stream: 1 });
    await page.client.request(Method.Log, { sessionId: "S" });
    expect(page.link.closed).toBe(false);
  });
});

describe("a Chat grant's upload lands in its granted session only (Test 3)", () => {
  test("blob/open naming another session is Unauthorized", async () => {
    const h = host();
    await withSessions(h);
    const page = await raw(h, web("chat"));
    await page.client.request(Method.Open, { sessionId: "S" });
    const error = await errorOf(page.open("S2", sha(blob(10)), 10));
    expect(error?.code).toBe(DomainErrorCode.Unauthorized);
    expect(held(h, "S2")).toBe(0);
  });

  test("the ref is held by S, refused not_uploaded in S2, accepted in S", async () => {
    const h = host();
    const phone = await withSessions(h);
    const [d, c] = createChannelPair();
    new Connection(d, h, undefined, { principal: web("chat") });
    const page = new RemoteClient(c, new PermissionBroker());
    await page.initialize();
    await page.attachSession("S", quiet);
    const bytes = blob(CHUNK + 5);
    expect(await page.upload("S", bytes)).toEqual({ id: sha(bytes), size: bytes.length });
    expect(held(h, "S")).toBe(bytes.length);
    expect(held(h, "S2")).toBe(0);

    const other = await errorOf(
      phone.client.request(Method.Prompt, imagePrompt("S2", "t2", bytes)),
    );
    expect(other?.code).toBe(DomainErrorCode.AttachmentRefused);
    expect(other?.data?.reason).toBe("not_uploaded");

    const peer = (page as unknown as { peer: RpcPeer }).peer;
    expect(await peer.request(Method.Prompt, imagePrompt("S", "t1", bytes))).toMatchObject({
      turnId: "t1",
    });
  });
});

describe("the caps are the daemon's (Test 4)", () => {
  test("a declared size over MAX_IMAGE_BYTES is InvalidParams from the web peer", async () => {
    const h = host();
    await withSessions(h);
    const page = await raw(h, web("chat"));
    await page.client.request(Method.Open, { sessionId: "S" });
    const error = await errorOf(page.open("S", "a".repeat(64), MAX_IMAGE_BYTES + 1));
    expect(error?.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(h.uploadBytesUsed).toBe(0);
  });

  test("a full budget refuses store_full before a byte arrives", async () => {
    const h = host({ uploadBytes: 1000 });
    await withSessions(h);
    const page = await raw(h, web("chat"));
    await page.client.request(Method.Open, { sessionId: "S" });
    const error = await errorOf(page.open("S", "a".repeat(64), 2000));
    expect(error?.code).toBe(DomainErrorCode.AttachmentRefused);
    expect(error?.data?.reason).toBe("store_full");
    expect(h.uploadBytesUsed).toBe(0);
  });
});

describe("blob/close from a browser (Test 5)", () => {
  test("retires the stream: a later frame is dropped, the link stays", async () => {
    const h = host();
    await withSessions(h);
    const page = await raw(h, web("chat"));
    await page.client.request(Method.Open, { sessionId: "S" });
    const bytes = blob(10);
    const { stream = 0 } = await page.open("S", sha(bytes), bytes.length);
    page.client.notify(Notification.BlobClose, { stream });
    page.send(stream, 0, bytes);
    // A request after the frame: its answer proves the frame was processed.
    await page.client.request(Method.Log, { sessionId: "S" });
    expect(page.haves).toEqual([]);
    expect(page.link.closed).toBe(false);
    expect(h.get("S")?.uploads.holds({ id: sha(bytes), mimeType: "image/png", size: 10 })).toBe(
      false,
    );
  });
});

/** A slow page→daemon link: frames cross one at a time, each on its own macrotask. */
function paced(inner: DuplexChannel) {
  const queue: (() => void)[] = [];
  const crossed = { chunks: 0 };
  let running = false;
  const step = (): void => {
    const next = queue.shift();
    if (next === undefined) {
      running = false;
      return;
    }
    next();
    setTimeout(step, 1);
  };
  const push = (deliver: () => void): void => {
    queue.push(deliver);
    if (!running) {
      running = true;
      setTimeout(step, 1);
    }
  };
  const channel: DuplexChannel = {
    send: (data) => push(() => inner.send(data)),
    sendBytes: (data) => {
      const copy = data.slice();
      push(() => {
        crossed.chunks += 1;
        inner.sendBytes(copy);
      });
    },
    close: () => inner.close(),
    setOnMessage: (handler) => inner.setOnMessage(handler),
    setOnBytes: (handler) => inner.setOnBytes(handler),
    setOnClose: (handler) => inner.setOnClose(handler),
  };
  return { channel, crossed };
}

const soon = <T>(p: Promise<T>): Promise<T | "blocked"> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const blocked = new Promise<"blocked">((r) => {
    timer = setTimeout(() => r("blocked"), 2000);
  });
  return Promise.race([p, blocked]).finally(() => clearTimeout(timer));
};

describe("a browser's upload never serializes it (Test 6, AGENTS §7)", () => {
  test("a web session/enqueue is answered while an upload is mid-flight", async () => {
    const model = new Gated();
    const h = host({ model });
    await withSessions(h);
    const [d, c] = createChannelPair();
    new Connection(d, h, undefined, { principal: web("chat") });
    const link = paced(c);
    const page = new RemoteClient(link.channel, new PermissionBroker());
    await page.initialize();
    await page.attachSession("S", quiet);
    const peer = (page as unknown as { peer: RpcPeer }).peer;
    await peer.request(Method.Prompt, {
      sessionId: "S",
      turnId: "t1",
      content: [{ type: "text", text: "go" }],
    });
    await model.started;

    let done = false;
    const upload = page.upload("S", blob(16 * CHUNK)).then(() => {
      done = true;
    });
    await until(() => link.crossed.chunks >= 3, "the upload to be under way");
    const before = link.crossed.chunks;
    const answer = peer
      .request(Method.Enqueue, { sessionId: "S", id: "q1", turnId: "t1", text: "more" })
      .then(() => "answered");
    expect(await soon<unknown>(answer)).toBe("answered");
    expect(link.crossed.chunks - before).toBeLessThanOrEqual(3);
    expect(done).toBe(false);
    await upload;
    model.letThrough();
  });
});
