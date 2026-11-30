import { describe, expect, test } from "bun:test";
/**
 * `RemoteClient.upload()` over a real daemon `Connection`, as blob frames
 * (docs/feat/attachments-upload.md T5, docs/feat/blob-upload.md T1/T4).
 *
 * The property: a blob reaches the daemon store complete and byte-identical in
 * a bounded number of frames, at most 2 chunks at a time; a drop
 * mid-upload resumes from what the store kept; and a daemon that lies or
 * refuses cannot make the laptop send forever, read a file, or report success.
 */
import { createHash } from "node:crypto";
import { Agent } from "@tentacle/agent";
import { type ExecutionEnvironment, type ModelProvider, PermissionBroker } from "@tentacle/core";
import { Connection, SessionHost, type SessionHost as SessionHostType } from "@tentacle/daemon";
import {
  ATTACHMENT_CHUNK_BYTES,
  DomainErrorCode,
  MAX_IMAGE_BYTES,
  Method,
  Notification,
  PROTOCOL_VERSION,
  decodeBlobFrame,
} from "@tentacle/protocol";
import { type DuplexChannel, RpcError, RpcPeer, createChannelPair } from "@tentacle/transport";
import { type Clock, RemoteClient, UploadAbortedError } from "../src/index.ts";
import { UploadLinkLostError, UploadProtocolError } from "../src/upload-window.ts";

const CHUNK = ATTACHMENT_CHUNK_BYTES;

const env = {
  id: "e",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
} as unknown as ExecutionEnvironment;

class Idle implements ModelProvider {
  readonly id = "idle";
  // biome-ignore lint/correctness/useYield: never streams here
  async *stream(): AsyncIterable<never> {
    throw new Error("must not generate");
  }
}

function host(): SessionHostType {
  return new SessionHost({
    defaultCwd: "/tmp/upload",
    createAgent: () => ({
      agent: new Agent({ model: new Idle(), tools: {} as never, env }),
      permissions: new PermissionBroker(),
    }),
  });
}

function blob(size: number, seed = 5): Uint8Array {
  const out = new Uint8Array(size);
  let x = seed;
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out[i] = x & 0xffff;
  }
  return out;
}

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** The bytes a store holds for `id`, hex, or null. */
async function storedHex(
  h: SessionHostType,
  sessionId: string,
  id: string,
  size: number,
): Promise<string | null> {
  const read = await (h.get(sessionId)?.uploads.read({ id, mimeType: "image/png", size }) ?? null);
  return read === null ? null : Buffer.from(read).toString("hex");
}

/** A dial target: fresh in-memory links to ONE host, and every outbound client frame. */
class Dialer {
  /** Per generation, what the client wrote: text frames parsed, chunk frames decoded. */
  readonly frames: Sent[][] = [];
  last: DuplexChannel | null = null;
  calls = 0;
  /** Called after the n-th chunk frame is written, before it is answered. */
  onDataPut: ((n: number) => void) | null = null;
  /** Peak chunk frames written and not yet answered (the real concurrency). */
  readonly peak: { value: number } = { value: 0 };
  private chunks = 0;
  private outstanding = 0;
  constructor(readonly host: SessionHostType) {}
  connect(): DuplexChannel {
    const [d, c] = createChannelPair();
    new Connection(d, this.host);
    const log: Sent[] = [];
    this.frames.push(log);
    const tapped: DuplexChannel = {
      send: (data) => {
        log.push(JSON.parse(data) as Sent);
        c.send(data);
      },
      close: () => c.close(),
      sendBytes: (data) => {
        const decoded = decodeBlobFrame(data);
        if (!decoded.ok) throw new Error(`a bad frame left the client: ${decoded.reason}`);
        log.push({ chunk: { offset: decoded.offset, length: decoded.payload.length } });
        this.outstanding += 1;
        this.peak.value = Math.max(this.peak.value, this.outstanding);
        c.sendBytes(data);
        this.chunks += 1;
        this.onDataPut?.(this.chunks);
      },
      setOnBytes: (h) => c.setOnBytes(h),
      setOnMessage: (handler) =>
        c.setOnMessage((data) => {
          // A failed generation's answers never arrive: the link is gone.
          if ((JSON.parse(data) as Sent).method === Notification.BlobHave) {
            this.outstanding = Math.max(0, this.outstanding - 1);
          }
          handler(data);
        }),
      setOnClose: (handler) => c.setOnClose(handler),
    };
    this.last = tapped;
    return tapped;
  }
  factory = async (): Promise<DuplexChannel> => {
    this.calls += 1;
    return this.connect();
  };
  /** Every outbound `blob/open` (length 0) and chunk, across all generations. */
  puts(): { offset: number; length: number }[] {
    return this.frames.flatMap((log) =>
      log.flatMap((f) => {
        if (f.chunk) return [f.chunk];
        return f.method === Method.BlobOpen ? [{ offset: 0, length: 0 }] : [];
      }),
    );
  }
}

interface Sent {
  readonly method?: string;
  readonly chunk?: { offset: number; length: number };
}

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Timers a test fires by hand, so a bounded wait is provable without real time. */
function manualClock(): { clock: Clock; advance: (ms: number) => void } {
  let now = 0;
  let next = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: Clock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      next += 1;
      timers.set(next, { at: now + ms, fn });
      return next;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
  };
  const advance = (ms: number): void => {
    now += ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= now)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) return;
      timers.delete(due[0]);
      due[1].fn();
    }
  };
  return { clock, advance };
}

/**
 * A circuit breaker for a client that would otherwise retry with no I/O at all
 * (review finding 1: a synchronous microtask spin). Past `limit`
 * `blob/open` attempts it trips — `upload()` re-reads the caller's signal
 * synchronously at the top of each iteration, so a spinning loop ENDS and the
 * test fails on its assertion instead of hanging the runner. (Bun's per-test
 * timeout cannot fire while microtasks never yield: measured, it does not.)
 */
function breaker(limit: number, trip: () => void): { restore: () => void; count: () => number } {
  const proto = RpcPeer.prototype;
  const real = proto.request;
  let attempts = 0;
  proto.request = function (this: RpcPeer, ...args: Parameters<typeof real>) {
    if (args[0] === Method.BlobOpen) {
      attempts += 1;
      if (attempts > limit) trip();
    }
    return real.apply(this, args);
  };
  return {
    restore: () => {
      proto.request = real;
    },
    count: () => attempts,
  };
}

/**
 * A hand-written daemon: `initialize` / `open` with no session bookkeeping (so a
 * client can upload to a session id it never opened), and `blob/*` answered by
 * the test. `open` returns the `blob/open` result; `chunk` reacts to a frame.
 */
interface Chunk {
  readonly stream: number;
  readonly offset: number;
  readonly length: number;
}

function scriptedDaemon(
  link: DuplexChannel,
  script: {
    open?: (n: number, size: number) => Record<string, unknown>;
    chunk?: (chunk: Chunk, peer: RpcPeer, size: number) => void;
  } = {},
): void {
  let opens = 0;
  let size = 0;
  const peer: RpcPeer = new RpcPeer(link, {
    onRequest: async (method, params) => {
      if (method === Method.Initialize) {
        return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: {}, daemonKind: "serve" };
      }
      if (method === Method.Open) {
        return {
          sessionId: String((params as { sessionId?: string }).sessionId),
          epoch: "e0",
          created: true,
          resync: false,
          messages: [],
          title: { source: "auto" },
        };
      }
      if (method === Method.BlobOpen) {
        opens += 1;
        size = (params as { size: number }).size;
        return script.open?.(opens, size) ?? { have: 0, complete: false, stream: opens };
      }
      return {};
    },
  });
  link.setOnBytes((frame) => {
    const decoded = decodeBlobFrame(frame);
    if (!decoded.ok) throw new Error(decoded.reason);
    const { stream, offset, payload } = decoded;
    script.chunk?.({ stream, offset, length: payload.length }, peer, size);
  });
}

/** An honest ack of one chunk. */
const ackAll = (chunk: Chunk, peer: RpcPeer, size: number): void => {
  const have = chunk.offset + chunk.length;
  peer.notify(Notification.BlobHave, {
    stream: chunk.stream,
    offset: chunk.offset,
    have,
    complete: have === size,
  });
};

function fakeUploadDaemon(link: DuplexChannel, onDataPut?: (n: number) => void): void {
  let dataPuts = 0;
  scriptedDaemon(link, {
    chunk: (chunk, peer, size) => {
      dataPuts += 1;
      onDataPut?.(dataPuts);
      ackAll(chunk, peer, size);
    },
  });
}

/** A client on a plain (non-factory) link, handshaken, with a session open. */
async function connected(h: SessionHostType): Promise<{
  client: RemoteClient;
  sessionId: string;
}> {
  const [d, c] = createChannelPair();
  new Connection(d, h);
  const client = new RemoteClient(c, new PermissionBroker());
  await client.initialize();
  const sessionId = await client.openSession(undefined, undefined, "S");
  return { client, sessionId };
}

describe("a blob reaches the daemon store", () => {
  test("the bytes cross as byte frames: no big text frame, `size + 16 × chunks` bytes (T1)", async () => {
    const h = host();
    const dial = new Dialer(h);
    const wire = dial.connect();
    const text: number[] = [];
    let binary = 0;
    const spy: DuplexChannel = {
      send: (data) => {
        text.push(data.length);
        wire.send(data);
      },
      sendBytes: (data) => {
        binary += data.length;
        wire.sendBytes(data);
      },
      close: () => wire.close(),
      setOnMessage: (handler) => wire.setOnMessage(handler),
      setOnBytes: (handler) => wire.setOnBytes(handler),
      setOnClose: (handler) => wire.setOnClose(handler),
    };
    const client = new RemoteClient(spy, new PermissionBroker());
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const bytes = blob(1024 * 1024 + 1);
    await client.upload(sessionId, bytes);
    expect(Math.max(...text)).toBeLessThan(4096);
    expect(binary).toBe(bytes.length + 16 * Math.ceil(bytes.length / CHUNK));
    expect(await storedHex(h, sessionId, sha(bytes), bytes.length)).toBe(
      Buffer.from(bytes).toString("hex"),
    );
    client.close();
  });

  test("6 uploads at once all land: the client never opens a 5th stream (`busy`)", async () => {
    const h = host();
    const { client, sessionId } = await connected(h);
    const blobs = [1, 2, 3, 4, 5, 6].map((seed) => blob(2 * CHUNK + seed, seed));
    const results = await Promise.all(blobs.map((bytes) => client.upload(sessionId, bytes)));
    expect(results.map((r) => r.id)).toEqual(blobs.map(sha));
    client.close();
  });

  test("1 MiB + 1 byte: `{id: sha256, size}`, and the store holds the same bytes", async () => {
    const h = host();
    const { client, sessionId } = await connected(h);
    const bytes = blob(1024 * 1024 + 1);
    const result = await client.upload(sessionId, bytes);
    expect(result).toEqual({ id: sha(bytes), size: bytes.length });
    expect(await storedHex(h, sessionId, sha(bytes), bytes.length)).toBe(
      Buffer.from(bytes).toString("hex"),
    );
    client.close();
  });

  test("the id is the laptop's own digest, whatever the daemon says about `have`", async () => {
    const h = host();
    const { client, sessionId } = await connected(h);
    const bytes = blob(10);
    const result = await client.upload(sessionId, bytes);
    expect(result.id).toBe(createHash("sha256").update(bytes).digest("hex"));
    client.close();
  });

  test("`onProgress` counts up to the whole blob", async () => {
    const h = host();
    const { client, sessionId } = await connected(h);
    const bytes = blob(3 * CHUNK);
    const seen: number[] = [];
    await client.upload(sessionId, bytes, { onProgress: (have) => seen.push(have) });
    expect(seen.at(-1)).toBe(bytes.length);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1] ?? 0);
    client.close();
  });
});

describe("the window bounds what is on the wire", () => {
  test("never more than 2 puts in flight, and one put per chunk (plus the probe)", async () => {
    const h = host();
    const dial = new Dialer(h);
    const client = new RemoteClient(dial.connect(), new PermissionBroker(), undefined, {
      channelFactory: dial.factory,
    });
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const bytes = blob(5 * CHUNK);
    await client.upload(sessionId, bytes);

    // 5 data chunks + 1 probe: the dedupe probe comes first, always.
    const puts = dial.puts();
    expect(puts.filter((p) => p.length === 0).length).toBe(1);
    expect(puts.filter((p) => p.length > 0).length).toBe(5);
    // The real concurrency, measured on the wire: at most TWO puts written and
    // unanswered at any moment, and never more than one per chunk (nothing was
    // resent). The literal 2 is deliberate — comparing against the imported
    // `UPLOAD_WINDOW` moved with the code under test (review finding 2: it
    // stayed green with the window set to 4).
    expect(dial.peak.value).toBeLessThanOrEqual(2);
    // …and the window is really TWO, not one: 5 chunks would still be 1-deep
    // serial. A vacuous `<= 2` would also pass on a window of 1.
    expect(dial.peak.value).toBe(2);
    // Never more than one put per chunk: the five data offsets are distinct
    // (nothing was resent), plus the single probe at 0.
    const data = puts.filter((p) => p.length > 0);
    expect(new Set(data.map((p) => p.offset)).size).toBe(5);
    expect(data.map((p) => p.offset).sort((a, b) => a - b)).toEqual([
      0,
      CHUNK,
      2 * CHUNK,
      3 * CHUNK,
      4 * CHUNK,
    ]);
    client.close();
  });

  test("a re-attached image (already stored) sends only the probe", async () => {
    const h = host();
    const dial = new Dialer(h);
    const client = new RemoteClient(dial.connect(), new PermissionBroker(), undefined, {
      channelFactory: dial.factory,
    });
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const bytes = blob(3 * CHUNK);
    await client.upload(sessionId, bytes);
    const before = dial.puts().length;
    expect(await client.upload(sessionId, bytes)).toEqual({ id: sha(bytes), size: bytes.length });
    // Exactly ONE more frame: the probe.
    expect(dial.puts().length - before).toBe(1);
    client.close();
  });
});

describe("reconnect mid-upload resumes", () => {
  test("a channel dropped after the first chunk re-probes and sends only the rest", async () => {
    const h = host();
    const dial = new Dialer(h);
    const client = new RemoteClient(dial.connect(), new PermissionBroker(), undefined, {
      channelFactory: dial.factory,
      random: () => 0,
    });
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const bytes = blob(6 * CHUNK);

    // Drop the link as soon as the FIRST data chunk has gone out.
    const before = dial.puts().length;
    dial.onDataPut = (n) => {
      if (n === 1) dial.last?.close();
    };
    const result = await client.upload(sessionId, bytes);
    dial.onDataPut = null;

    expect(result).toEqual({ id: sha(bytes), size: bytes.length });
    expect(dial.calls).toBeGreaterThan(0); // it really reconnected
    expect(await storedHex(h, sessionId, sha(bytes), bytes.length)).toBe(
      Buffer.from(bytes).toString("hex"),
    );
    // Bounded: the blob's own size plus a couple of chunks of slack.
    const dataBytes = dial
      .puts()
      .filter((p) => p.length > 0)
      .reduce((n, p) => n + p.length, 0);
    expect(dataBytes).toBeLessThan(bytes.length + 3 * CHUNK);
    // The first put after the drop is a probe.
    const gen1 = dial.frames[1] ?? [];
    const firstPut = gen1.find((f) => f.method === Method.BlobOpen || f.chunk !== undefined);
    expect(firstPut?.method).toBe(Method.BlobOpen);
    expect(dial.puts().length).toBeGreaterThan(before);
    client.close();
  });
});

describe("refusals and hostile daemons (T4)", () => {
  /** A client on a scripted daemon; `chunks` / `opens` count what it sent. */
  async function against(script: Parameters<typeof scriptedDaemon>[1]) {
    const [a, b] = createChannelPair();
    const counts = { opens: 0, chunks: 0, bytes: 0 };
    scriptedDaemon(b, {
      open: (n, size) => {
        counts.opens += 1;
        // The test's own bound: a client that never stops must fail, not hang.
        if (counts.opens > 50) throw new Error("the client opened streams for ever");
        return script?.open?.(n, size) ?? { have: 0, complete: false, stream: n };
      },
      chunk: (chunk, peer, size) => {
        counts.chunks += 1;
        counts.bytes += chunk.length;
        (script?.chunk ?? ackAll)(chunk, peer, size);
      },
    });
    const client = new RemoteClient(a, new PermissionBroker());
    await client.initialize();
    return { client, counts, daemonEnd: b };
  }
  const outcomeOf = (p: Promise<unknown>): Promise<unknown> =>
    p.then(
      () => "resolved" as const,
      (error: unknown) => error,
    );

  test("a daemon that answers `have: 0` forever → `UploadProtocolError`, in bounded bytes", async () => {
    const t = await against({
      chunk: (chunk, peer) =>
        peer.notify(Notification.BlobHave, {
          stream: chunk.stream,
          offset: chunk.offset,
          have: 0,
          complete: false,
        }),
    });
    expect(await outcomeOf(t.client.upload("S", blob(2 * CHUNK)))).toBeInstanceOf(
      UploadProtocolError,
    );
    // 3 passes over the blob + one window, never unbounded.
    expect(t.counts.bytes).toBeLessThanOrEqual(3 * 2 * CHUNK + 2 * CHUNK);
    t.client.close();
  });

  test("a lying `blob/have` (`have` past the blob, early `complete`) → `UploadProtocolError`", async () => {
    for (const lie of [
      { have: 10 * CHUNK, complete: false },
      { have: CHUNK, complete: true },
      { have: -1, complete: false },
    ]) {
      const t = await against({
        chunk: (chunk, peer) =>
          peer.notify(Notification.BlobHave, {
            stream: chunk.stream,
            offset: chunk.offset,
            ...lie,
          }),
      });
      expect(await outcomeOf(t.client.upload("S", blob(3 * CHUNK)))).toBeInstanceOf(
        UploadProtocolError,
      );
      expect(t.counts.bytes).toBe(2 * CHUNK);
      t.client.close();
    }
  });

  test("an open that claims `complete` early, or gives no stream → `UploadProtocolError`", async () => {
    for (const open of [
      { have: 0, complete: true },
      { have: 0, complete: false },
    ]) {
      const t = await against({ open: () => open });
      expect(await outcomeOf(t.client.upload("S", blob(CHUNK + 1)))).toBeInstanceOf(
        UploadProtocolError,
      );
      expect(t.counts.chunks).toBe(0);
      t.client.close();
    }
  });

  test("a `blob/have` for a stream the client does not run is ignored", async () => {
    const t = await against({
      chunk: (chunk, peer, size) => {
        peer.notify(Notification.BlobHave, {
          stream: chunk.stream + 99,
          offset: 0,
          have: 0,
          complete: false,
          error: { code: DomainErrorCode.AttachmentRefused, message: "not yours" },
        });
        ackAll(chunk, peer, size);
      },
    });
    const bytes = blob(2 * CHUNK);
    expect(await t.client.upload("S", bytes)).toEqual({ id: sha(bytes), size: bytes.length });
    t.client.close();
  });

  test("a `blob/have` error rejects with that `RpcError`, and is not retried", async () => {
    const t = await against({
      chunk: (chunk, peer) =>
        peer.notify(Notification.BlobHave, {
          stream: chunk.stream,
          offset: chunk.offset,
          have: 0,
          complete: false,
          error: {
            code: DomainErrorCode.AttachmentRefused,
            message: "the bytes do not hash",
            reason: "hash_mismatch",
          },
        }),
    });
    const error = await outcomeOf(t.client.upload("S", blob(CHUNK)));
    expect(error).toBeInstanceOf(RpcError);
    expect(error).toMatchObject({
      code: DomainErrorCode.AttachmentRefused,
      message: "the bytes do not hash",
      data: { reason: "hash_mismatch" },
    });
    expect(t.counts.opens).toBe(1);
    t.client.close();
  });

  test("a byte frame from the daemon closes the link", async () => {
    const t = await against({ chunk: () => t.daemonEnd.sendBytes(new Uint8Array([1])) });
    expect(await outcomeOf(t.client.upload("S", blob(CHUNK)))).toBeInstanceOf(UploadLinkLostError);
    t.client.close();
  });

  test("a `store_full` refusal reaches the caller as that error, not a retry", async () => {
    const h = new SessionHost({
      defaultCwd: "/tmp/upload",
      uploadBytes: 8,
      createAgent: () => ({
        agent: new Agent({ model: new Idle(), tools: {} as never, env }),
        permissions: new PermissionBroker(),
      }),
    });
    const { client, sessionId } = await connected(h);
    let code: number | undefined;
    try {
      await client.upload(sessionId, blob(4 * CHUNK));
    } catch (error) {
      code = (error as { code?: number }).code;
    }
    expect(code).toBe(DomainErrorCode.AttachmentRefused);
    client.close();
  });
});

describe("local refusals: no frame goes out", () => {
  test("an empty blob is a `RangeError`", async () => {
    const h = host();
    const dial = new Dialer(h);
    const client = new RemoteClient(dial.connect(), new PermissionBroker(), undefined, {
      channelFactory: dial.factory,
    });
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const before = dial.frames.flat().length;
    await expect(client.upload(sessionId, new Uint8Array(0))).rejects.toBeInstanceOf(RangeError);
    expect(dial.frames.flat().length).toBe(before);
    client.close();
  });

  test("MAX_IMAGE_BYTES + 1 is a `RangeError`, with zero frames", async () => {
    const h = host();
    const dial = new Dialer(h);
    const client = new RemoteClient(dial.connect(), new PermissionBroker(), undefined, {
      channelFactory: dial.factory,
    });
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const before = dial.puts().length;
    await expect(
      client.upload(sessionId, new Uint8Array(MAX_IMAGE_BYTES + 1)),
    ).rejects.toBeInstanceOf(RangeError);
    expect(dial.puts().length).toBe(before);
    client.close();
  });
});

describe("abort", () => {
  test("an abort mid-upload rejects; a later upload resumes from what the store kept", async () => {
    const h = host();
    const dial = new Dialer(h);
    const client = new RemoteClient(dial.connect(), new PermissionBroker(), undefined, {
      channelFactory: dial.factory,
    });
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const bytes = blob(6 * CHUNK);
    const controller = new AbortController();
    // Abort once a couple of data chunks have gone out.
    dial.onDataPut = (n) => {
      if (n === 2) controller.abort();
    };
    await expect(
      client.upload(sessionId, bytes, { signal: controller.signal }),
    ).rejects.toBeInstanceOf(UploadAbortedError);
    dial.onDataPut = null;
    // The daemon's partial survived: the next upload resumes, never restarts.
    const resumed = dial.puts().length;
    await client.upload(sessionId, bytes);
    const after = dial.puts().slice(resumed);
    const firstDataOffset = after.find((p) => p.length > 0)?.offset;
    expect(firstDataOffset).toBeGreaterThan(0);
    expect(await storedHex(h, sessionId, sha(bytes), bytes.length)).toBe(
      Buffer.from(bytes).toString("hex"),
    );
    client.close();
  });

  test("an already-aborted signal sends nothing", async () => {
    const h = host();
    const dial = new Dialer(h);
    const client = new RemoteClient(dial.connect(), new PermissionBroker(), undefined, {
      channelFactory: dial.factory,
    });
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const controller = new AbortController();
    controller.abort();
    const before = dial.puts().length;
    await expect(
      client.upload(sessionId, blob(CHUNK), { signal: controller.signal }),
    ).rejects.toBeInstanceOf(UploadAbortedError);
    expect(dial.puts().length).toBe(before);
    client.close();
  });
});

describe("a dead link ends the upload — it never spins", () => {
  // Review finding 1. On a client with no `channelFactory` the link is gone for
  // good: `stop()` sets `up = false` permanently, so a retry can only re-run a
  // closed peer's `Promise.reject("peer is closed")` — a pure microtask loop
  // that starves timers and never settles. Each test below is bounded: the
  // breaker trips the caller's signal, which `upload()` reads synchronously, so
  // the WRONG behaviour fails an assertion here instead of hanging.
  test("no `channelFactory`: a link dropped mid-upload rejects, promptly", async () => {
    const [d, c] = createChannelPair();
    fakeUploadDaemon(d, (n) => {
      if (n === 1) c.close(); // drop before the 2nd data chunk leaves
    });
    const client = new RemoteClient(c, new PermissionBroker());
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const controller = new AbortController();
    const guard = breaker(200, () => controller.abort());
    const started = Date.now();
    let outcome: unknown;
    try {
      outcome = await client.upload(sessionId, blob(4 * CHUNK), { signal: controller.signal }).then(
        () => "resolved" as const,
        (error: unknown) => error,
      );
    } finally {
      guard.restore();
    }
    // Assertions first, breaker second: on the buggy code the loop ends via the
    // trip, and the failure names the property.
    expect(guard.count()).toBeLessThan(200);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(outcome).toBeInstanceOf(UploadLinkLostError);
    expect(String(outcome)).toMatch(/connection closed|link is gone|reconnect/);
    expect(controller.signal.aborted).toBe(false); // it settled on its own
    client.close();
  });

  test("no `channelFactory`, no session of ours either: rejects at once, zero puts", async () => {
    const [d, c] = createChannelPair();
    fakeUploadDaemon(d);
    const client = new RemoteClient(c, new PermissionBroker());
    await client.initialize();
    // A session id this client never opened: `entry` is undefined, so no
    // `session/open` could ever be replayed for it — there is nothing to wait
    // for, and the call must fail on the first closed-peer rejection.
    const controller = new AbortController();
    const guard = breaker(200, () => controller.abort());
    c.close();
    await tick(5); // let the close reach the client
    let outcome: unknown;
    try {
      outcome = await client
        .upload("never-opened", blob(CHUNK), {
          signal: controller.signal,
        })
        .then(
          () => "resolved" as const,
          (error: unknown) => error,
        );
    } finally {
      guard.restore();
    }
    // No open on a link known to be gone, and no retry loop.
    expect(guard.count()).toBe(0);
    expect(outcome).toBeInstanceOf(UploadLinkLostError);
    expect(controller.signal.aborted).toBe(false);
    client.close();
  });

  test("a factory that cannot reconnect at all: rejects, bounded, never spins", async () => {
    const h = host();
    const dial = new Dialer(h);
    const { clock, advance } = manualClock();
    let opens = 0;
    const client = new RemoteClient(dial.connect(), new PermissionBroker(), undefined, {
      channelFactory: async () => {
        opens += 1;
        throw new Error("no route to the daemon");
      },
      clock,
      // A real backoff (not 0): the redial timer must not be able to fire in a
      // tight loop, or the test's own clock would never reach the deadline.
      random: () => 0.5,
    });
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const controller = new AbortController();
    // Two independent bounds, because a wrong implementation HANGS rather
    // than fails (a hang is not a red test, AGENTS §9): the breaker trips on
    // a spin, this real timer trips on a wait that never ends.
    const guard = breaker(500, () => controller.abort());
    const backstop = setTimeout(() => controller.abort(), 2_000);
    dial.onDataPut = (n) => {
      if (n === 1) dial.last?.close();
    };
    let outcome: unknown;
    try {
      const upload = client
        .upload(sessionId, blob(4 * CHUNK), {
          signal: controller.signal,
        })
        .then(
          (value) => value,
          (error: unknown) => error,
        );
      // Drive the injected clock past the bound, letting each failed redial run.
      for (let i = 0; i < 40; i++) {
        advance(2_000);
        await tick(0);
      }
      outcome = await upload;
    } finally {
      clearTimeout(backstop);
      dial.onDataPut = null;
      guard.restore();
    }
    expect(guard.count()).toBeLessThan(500);
    expect(controller.signal.aborted).toBe(false); // it settled on its own deadline
    expect(outcome).toBeInstanceOf(UploadLinkLostError);
    expect(String(outcome)).toMatch(/did not come back|30s/);
    expect(opens).toBeGreaterThan(0); // it really tried to reconnect
    client.close();
  }, 20_000);

  test("an abort while the link is down ends the upload at once", async () => {
    // The wait for a reconnect must not swallow the caller's abort: the user
    // cancels, so nothing more is sent and the partial stays for a later retry.
    const h = host();
    const dial = new Dialer(h);
    const { clock, advance } = manualClock();
    const client = new RemoteClient(dial.connect(), new PermissionBroker(), undefined, {
      channelFactory: async () => {
        throw new Error("no route to the daemon");
      },
      clock,
      random: () => 0.5,
    });
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const controller = new AbortController();
    dial.onDataPut = (n) => {
      if (n === 1) dial.last?.close(); // the link drops mid-upload
    };
    const upload = client.upload(sessionId, blob(4 * CHUNK), { signal: controller.signal }).then(
      (value) => value,
      (error: unknown) => error,
    );
    // Let the drop and a failed redial land (the fake clock, so no real wait).
    for (let i = 0; i < 5; i++) {
      advance(600);
      await tick(0);
    }
    dial.onDataPut = null;
    // The link is down and the redial keeps failing: now the caller aborts.
    controller.abort();
    // A fake clock hides real time: give the abort a couple of turns to land.
    for (let i = 0; i < 5; i++) {
      advance(1);
      await tick(0);
    }
    const outcome = await Promise.race([upload, tick(1_000).then(() => "still waiting" as const)]);
    expect(outcome).toBeInstanceOf(UploadAbortedError);
    client.close();
  });

  test("a factory, but a session this client never opened: rejects, bounded", async () => {
    // Review finding 1's second half: with a factory but no `entry`, nothing can
    // replay a `session/open`, so `liveGeneration` returns the current
    // generation at once and a retry re-runs a closing peer — the same spin,
    // this time starving the redial timer so the link never comes back.
    const [d, c] = createChannelPair();
    let links = 0;
    let chunks = 0;
    const daemon = (link: DuplexChannel): void => {
      scriptedDaemon(link, {
        chunk: (chunk, peer) => {
          chunks += 1;
          if (chunk.offset > 0) {
            c.close(); // drop on the 2nd chunk
            return;
          }
          peer.notify(Notification.BlobHave, {
            stream: chunk.stream,
            offset: chunk.offset,
            have: chunk.length,
            complete: false,
          });
        },
      });
    };
    daemon(d);
    const client = new RemoteClient(c, new PermissionBroker(), undefined, {
      channelFactory: async () => {
        links += 1;
        const [nd, nc] = createChannelPair();
        daemon(nd);
        return nc;
      },
      random: () => 0.5,
    });
    await client.initialize();
    // A session id this client holds no entry for (`entry === undefined`): it
    // never opened it, so nothing could replay an open for it on a new link.
    await client.openSession(undefined, undefined, "S");
    const controller = new AbortController();
    const guard = breaker(300, () => controller.abort());
    let outcome: unknown;
    try {
      outcome = await client
        .upload("other", blob(4 * CHUNK), {
          signal: controller.signal,
        })
        .then(
          () => "resolved" as const,
          (error: unknown) => error,
        );
    } finally {
      guard.restore();
    }
    // Bounded and never a loop: one open and one window of chunks is the whole
    // attempt (no retry — nothing to replay).
    expect(outcome).toBeInstanceOf(UploadLinkLostError);
    expect(guard.count()).toBe(1);
    expect(chunks).toBe(2);
    expect(controller.signal.aborted).toBe(false);
    expect(links).toBe(0); // no redial was needed, let alone a spin
    client.close();
  });

  test("with a reconnect that works, a drop is resumed, not failed", async () => {
    // The complement: the fix must not turn a recoverable drop into a rejection.
    const h = host();
    const dial = new Dialer(h);
    const client = new RemoteClient(dial.connect(), new PermissionBroker(), undefined, {
      channelFactory: dial.factory,
      random: () => 0,
    });
    await client.initialize();
    const sessionId = await client.openSession(undefined, undefined, "S");
    const bytes = blob(4 * CHUNK);
    dial.onDataPut = (n) => {
      if (n === 1) dial.last?.close();
    };
    expect(await client.upload(sessionId, bytes)).toEqual({ id: sha(bytes), size: bytes.length });
    dial.onDataPut = null;
    expect(await storedHex(h, sessionId, sha(bytes), bytes.length)).toBe(
      Buffer.from(bytes).toString("hex"),
    );
    client.close();
  });
});
