/**
 * Blob uploads through a real `Connection` (docs/feat/blob-upload.md T3, T6).
 *
 * The properties: the authorization boundary is "open on THIS connection", per
 * chunk; the store lives with the SESSION (a re-attach resumes); two writers of
 * one blob both finish and neither link closes; a broken frame closes the link;
 * and the daemon stays unserialized — control requests are answered while an
 * upload is still going.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Agent } from "@tentacle/agent";
import { type ModelProvider, PermissionBroker } from "@tentacle/core";
import {
  type BlobHaveParams,
  type BlobOpenResult,
  DomainErrorCode,
  Method,
  Notification,
  PROTOCOL_VERSION,
  encodeBlobChunk,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, RpcPeer, createChannelPair } from "@tentacle/transport";
import { RemoteClient } from "../../client/src/index.ts";
import type { AttachmentDisk, PutChunk } from "../src/attachment-store.ts";
import { Connection, SessionHost } from "../src/index.ts";

const CHUNK = 256 * 1024;

const env = {
  id: "e",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

/** A turn this test holds open, so an upload runs against a RUNNING session. */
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

function host(model: ModelProvider = new Gated()): SessionHost {
  return new SessionHost({
    defaultCwd: "/tmp/blob-upload",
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

/** A raw client peer on a fresh connection: it sees every `blob/have` and the link closing. */
async function raw(h: SessionHost) {
  const [d, c] = createChannelPair();
  const errors: string[] = [];
  new Connection(d, h, (error) => errors.push(error.message));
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

const codeOf = async (p: Promise<unknown>): Promise<number | undefined> => {
  try {
    await p;
  } catch (error) {
    return (error as { code?: number }).code;
  }
  return undefined;
};

const stored = async (h: SessionHost, bytes: Uint8Array): Promise<string> => {
  const ref = { id: sha(bytes), mimeType: "image/png" as const, size: bytes.length };
  const read = await (h.get("S")?.uploads.read(ref) ?? null);
  return read === null ? "" : sha(read);
};

describe("the authorization boundary", () => {
  test("an open for a session not opened on this connection is `UnknownSession`", async () => {
    const h = host();
    const a = await raw(h);
    await a.client.request(Method.Open, { sessionId: "S", create: true });
    const b = await raw(h);
    expect(await codeOf(b.open("S", "a".repeat(64), 10))).toBe(DomainErrorCode.UnknownSession);
    expect(await a.open("S", "a".repeat(64), 10)).toEqual({
      have: 0,
      complete: false,
      stream: 1,
    });
  });

  test("a chunk after `session/close` or `session/delete` is an error and reaches no store", async () => {
    for (const method of [Method.Close, Method.SessionDelete]) {
      const h = host();
      const a = await raw(h);
      await a.client.request(Method.Open, { sessionId: "S", create: true });
      const bytes = blob(100);
      const { stream = 0 } = await a.open("S", sha(bytes), bytes.length);
      expect(h.uploadBytesUsed).toBe(100);
      await a.client.request(method, { sessionId: "S" });
      expect(h.uploadBytesUsed).toBe(0);
      a.send(stream, 0, bytes);
      await until(() => a.haves.length === 1, "the refusal");
      expect(a.haves[0]?.error?.code).toBe(DomainErrorCode.UnknownSession);
      expect(h.uploadBytesUsed).toBe(0);
      expect(a.link.closed).toBe(false);
    }
  });

  test("`session/detach` ends its streams with an error, unasked", async () => {
    const h = host();
    const a = await raw(h);
    await a.client.request(Method.Open, { sessionId: "S", create: true });
    const { stream } = await a.open("S", "a".repeat(64), 10);
    await a.client.request(Method.Detach, { sessionId: "S" });
    await until(() => a.haves.length === 1, "the error");
    expect(a.haves[0]).toMatchObject({
      stream,
      error: { code: DomainErrorCode.UnknownSession },
    });
    expect(a.link.closed).toBe(false);
  });

  test("a frame on a stream this connection never opened closes the link", async () => {
    const h = host();
    const a = await raw(h);
    await a.client.request(Method.Open, { sessionId: "S", create: true });
    await a.open("S", sha(blob(10)), 10);
    const b = await raw(h);
    await b.client.request(Method.Open, { sessionId: "S" });
    b.send(1, 0, blob(10)); // `a`'s stream id means nothing on `b`
    await until(() => b.link.closed, "the close");
    expect(b.errors.join()).toContain("unknown-stream");
    expect(await stored(h, blob(10))).toBe("");
    expect(a.link.closed).toBe(false);
  });

  test("`blob/close` retires the stream: a later frame is dropped, the link stays", async () => {
    const h = host();
    const a = await raw(h);
    await a.client.request(Method.Open, { sessionId: "S", create: true });
    const bytes = blob(10);
    const { stream = 0 } = await a.open("S", sha(bytes), bytes.length);
    a.client.notify(Notification.BlobClose, { stream });
    a.send(stream, 0, bytes);
    // A request after the frame: its answer proves the frame was processed.
    await a.client.request(Method.Log, { sessionId: "S" });
    expect(a.haves).toEqual([]);
    expect(a.link.closed).toBe(false);
    expect(await stored(h, bytes)).toBe("");
  });
});

describe("the store belongs to the session, not the connection", () => {
  test("a dropped link, then a second connection's open returns the earlier `have`", async () => {
    const h = host();
    const bytes = blob(2 * CHUNK);
    const first = await raw(h);
    await first.client.request(Method.Open, { sessionId: "S", create: true });
    const one = await first.open("S", sha(bytes), bytes.length);
    first.send(one.stream ?? 0, 0, bytes.subarray(0, CHUNK));
    await until(() => first.haves.length === 1, "the ack");
    first.client.close();

    const second = await raw(h);
    await second.client.request(Method.Open, { sessionId: "S" });
    const two = await second.open("S", sha(bytes), bytes.length);
    expect(two).toMatchObject({ have: CHUNK, complete: false });
    second.send(two.stream ?? 0, CHUNK, bytes.subarray(CHUNK));
    await until(() => second.haves.length === 1, "the last ack");
    expect(second.haves[0]).toMatchObject({ complete: true, have: bytes.length });
    expect(await stored(h, bytes)).toBe(sha(bytes));
  });
});

/** A real `RemoteClient` on its own connection, session "S" open. */
async function clientOn(h: SessionHost): Promise<RemoteClient> {
  const [d, c] = createChannelPair();
  new Connection(d, h);
  const client = new RemoteClient(c, new PermissionBroker());
  await client.initialize();
  await client.openSession(undefined, undefined, "S"); // creates it, or attaches
  return client;
}

describe("two writers of one blob (T3)", () => {
  test("both resolve, neither link closes, and the store holds it once", async () => {
    const h = host();
    const a = await clientOn(h);
    const b = await clientOn(h);
    const bytes = blob(4 * CHUNK + 7);
    const [ra, rb] = await Promise.all([a.upload("S", bytes), b.upload("S", bytes)]);
    expect(ra).toEqual({ id: sha(bytes), size: bytes.length });
    expect(rb).toEqual(ra);
    expect(h.uploadBytesUsed).toBe(bytes.length);
    expect(await stored(h, bytes)).toBe(sha(bytes));
    // Both links are alive: each can still upload.
    await a.upload("S", blob(10, 1));
    await b.upload("S", blob(10, 2));
  });

  test("a store that holds LESS than the stream expects: re-open, never a rewind", async () => {
    // What another writer's bad bytes (or an eviction) does to a partial: gone
    // mid-upload. A client that rewound its stream would resend offset 0 on it,
    // which the daemon answers by closing the link.
    const h = host();
    const a = await clientOn(h);
    const store = h.get("S")?.uploads;
    if (store === undefined) throw new Error("no store");
    const put = store.put.bind(store);
    let dropped = false;
    store.put = (chunk: PutChunk) => {
      if (!dropped && chunk.bytes !== undefined && chunk.offset === 2 * CHUNK) {
        dropped = true;
        (store as unknown as { drop(id: string): void }).drop(chunk.id);
      }
      return put(chunk);
    };
    const bytes = blob(4 * CHUNK);
    expect(await a.upload("S", bytes)).toEqual({ id: sha(bytes), size: bytes.length });
    expect(dropped).toBe(true);
    expect(await stored(h, bytes)).toBe(sha(bytes));
    await a.upload("S", blob(10, 1));
  });
});

/**
 * A slow client→daemon link: frames cross one at a time, in order, each on its
 * own macrotask. `crossed` counts the chunk frames the daemon has received.
 */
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

/** The request settles within 2 s, or the assertion reads "blocked". */
const soon = <T>(p: Promise<T>): Promise<T | "blocked"> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const blocked = new Promise<"blocked">((r) => {
    timer = setTimeout(() => r("blocked"), 2000);
  });
  return Promise.race([p, blocked]).finally(() => clearTimeout(timer));
};

describe("the daemon is never serialized by an upload (T6, AGENTS §7)", () => {
  test("enqueue and resolve_permission are answered within one window, and while a landing is held", async () => {
    // A disk whose landing this test holds: the last ack waits for it, and
    // nothing else may.
    const land = Promise.withResolvers<void>();
    let writing = false;
    const disk: AttachmentDisk = {
      index: new Map(),
      write: () => {
        writing = true;
        return land.promise;
      },
      read: async () => null,
    };
    const model = new Gated();
    const h = host(model);
    const [d, c] = createChannelPair();
    new Connection(d, h);
    const link = paced(c);
    const uploader = new RemoteClient(link.channel, new PermissionBroker());
    await uploader.initialize();
    await uploader.openSession(undefined, undefined, "S");
    // This session's store lands on the held disk.
    (h.get("S")?.uploads as unknown as { disk: AttachmentDisk }).disk = disk;
    // The SAME connection the upload runs on.
    const peer = (uploader as unknown as { peer: RpcPeer }).peer;
    await peer.request(Method.Prompt, {
      sessionId: "S",
      turnId: "t1",
      content: [{ type: "text", text: "go" }],
    });
    await model.started;

    const enqueue = (id: string) =>
      peer
        .request(Method.Enqueue, { sessionId: "S", id, turnId: "t1", text: "more" })
        .then(() => "answered");
    const resolve = () =>
      codeOf(
        peer.request(Method.ResolvePermission, {
          sessionId: "S",
          requestId: "nope",
          optionId: "allow_once",
        }),
      );

    let done = false;
    const upload = uploader.upload("S", blob(16 * CHUNK)).then(() => {
      done = true;
    });
    await until(() => link.crossed.chunks >= 3, "the upload to be under way");
    for (const [send, answer] of [
      [() => enqueue("q1"), "answered"],
      [resolve, DomainErrorCode.PermissionNotPending],
    ] as const) {
      const before = link.crossed.chunks;
      expect(await soon<unknown>(send())).toBe(answer);
      // Only the window already on the wire was ahead of it.
      expect(link.crossed.chunks - before).toBeLessThanOrEqual(3);
      expect(done).toBe(false);
    }

    await until(() => writing, "the landing");
    expect(await soon<unknown>(enqueue("q2"))).toBe("answered");
    expect(await soon<unknown>(resolve())).toBe(DomainErrorCode.PermissionNotPending);
    expect(done).toBe(false);
    land.resolve();
    await upload;
    model.letThrough();
  });
});
