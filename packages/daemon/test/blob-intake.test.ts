/**
 * `BlobIntake` — the daemon's side of a blob upload, as a pure table over an
 * `AttachmentStore` (docs/feat/blob-upload.md T2).
 *
 * The property: a broken sender (forged id, gap, past-size, resend, bad header)
 * is exactly one `violation` and nothing is stored; a refusal is a `blob/have`
 * error that retires the stream; the durable last chunk is acked only once the
 * disk landed it; and a session the connection left takes no more bytes.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { type BlobHaveParams, DomainErrorCode, encodeBlobChunk } from "@tentacle/protocol";
import { RpcError } from "@tentacle/transport";
import { type AttachmentDisk, AttachmentStore, UploadBudget } from "../src/attachment-store.ts";
import { BlobIntake } from "../src/blob-intake.ts";

const SIZE = 8;
const BYTES = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
const ID = sha(BYTES);

const frame = (stream: number, offset: number, payload: Uint8Array): Uint8Array =>
  encodeBlobChunk({ stream, offset, payload });

function rig(options: { disk?: AttachmentDisk; expose?: boolean } = {}) {
  const budget = new UploadBudget();
  const stores = new Map<string, AttachmentStore>([
    ["S", new AttachmentStore(budget, options.disk ? { disk: options.disk } : {})],
    ["T", new AttachmentStore(budget)],
  ]);
  const haves: BlobHaveParams[] = [];
  const violations: string[] = [];
  const errors: Error[] = [];
  const intake = new BlobIntake({
    store: (sessionId) => {
      const store = stores.get(sessionId);
      if (store === undefined) {
        throw new RpcError(DomainErrorCode.UnknownSession, `unknown session: ${sessionId}`);
      }
      return store;
    },
    notify: (have) => haves.push(have),
    violation: (reason) => violations.push(reason),
    onError: (error) => errors.push(error),
    ...(options.expose ? { exposeInternalErrors: true } : {}),
  });
  /** Open a stream that must be given. */
  const opened = async (sessionId = "S", id = ID, size = SIZE): Promise<number> => {
    const result = await intake.open({ sessionId, id, size });
    if (result.stream === undefined) throw new Error("no stream");
    return result.stream;
  };
  return { intake, stores, haves, violations, errors, opened, budget };
}

const held = (store: AttachmentStore | undefined): Promise<Uint8Array | null> =>
  store?.read({ id: ID, mimeType: "image/png", size: SIZE }) ?? Promise.resolve(null);

describe("open", () => {
  test("a new blob: `have` 0 and a stream; each chunk is acked at its offset", async () => {
    const r = rig();
    expect(await r.intake.open({ sessionId: "S", id: ID, size: SIZE })).toEqual({
      have: 0,
      complete: false,
      stream: 1,
    });
    r.intake.accept(frame(1, 0, BYTES.subarray(0, 4)));
    r.intake.accept(frame(1, 4, BYTES.subarray(4)));
    expect(r.haves).toEqual([
      { stream: 1, offset: 0, have: 4, complete: false },
      { stream: 1, offset: 4, have: 8, complete: true },
    ]);
    expect(await held(r.stores.get("S"))).toEqual(BYTES);
    // Re-opened: deduped, no stream.
    expect(await r.intake.open({ sessionId: "S", id: ID, size: SIZE })).toEqual({
      have: SIZE,
      complete: true,
    });
  });

  test("a partial resumes: the new stream starts at the store's `have`", async () => {
    const r = rig();
    const first = await r.opened();
    r.intake.accept(frame(first, 0, BYTES.subarray(0, 3)));
    r.intake.close(first);
    expect(await r.intake.open({ sessionId: "S", id: ID, size: SIZE })).toEqual({
      have: 3,
      complete: false,
      stream: 2,
    });
    r.intake.accept(frame(2, 3, BYTES.subarray(3)));
    expect(r.violations).toEqual([]);
    expect(r.haves.at(-1)).toEqual({ stream: 2, offset: 3, have: 8, complete: true });
  });

  test("the 5th open is refused `busy`; closing one frees a slot", async () => {
    const r = rig();
    for (let i = 0; i < 4; i += 1) await r.opened("S", String(i).repeat(64));
    let thrown: unknown;
    try {
      await r.intake.open({ sessionId: "S", id: ID, size: SIZE });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(RpcError);
    expect((thrown as RpcError).code).toBe(DomainErrorCode.AttachmentRefused);
    expect((thrown as RpcError).data).toEqual({ reason: "busy" });
    r.intake.close(1);
    expect(await r.opened()).toBe(5);
  });

  test("an unknown session and a full store are refused as `put` refuses them", () => {
    const r = rig();
    expect(() => r.intake.open({ sessionId: "nope", id: ID, size: SIZE })).toThrow(RpcError);
    r.budget.reserve(r.budget.maxBytes);
    expect(() => r.intake.open({ sessionId: "S", id: ID, size: SIZE })).toThrow("no room");
  });
});

describe("a broken sender is one violation, and nothing is stored", () => {
  const cases: readonly [string, (stream: number) => Uint8Array, string][] = [
    ["a forged stream id", () => frame(99, 0, BYTES), "unknown-stream"],
    ["a gap", (s) => frame(s, 4, BYTES.subarray(4)), "gap"],
    ["past the size", (s) => frame(s, 0, new Uint8Array(SIZE + 1)), "past-size"],
    ["a short header", () => new Uint8Array(8), "short"],
    ["an empty payload", (s) => frame(s, 0, new Uint8Array(0)), "empty"],
  ];
  for (const [name, bad, reason] of cases) {
    test(name, async () => {
      const r = rig();
      const stream = await r.opened();
      r.intake.accept(bad(stream));
      expect(r.violations).toEqual([reason]);
      expect(r.haves).toEqual([]);
      expect(await r.intake.open({ sessionId: "S", id: ID, size: SIZE })).toMatchObject({
        have: 0,
      });
    });
  }

  test("a resend on a stream is a violation (an honest client never resends)", async () => {
    const r = rig();
    const stream = await r.opened();
    r.intake.accept(frame(stream, 0, BYTES.subarray(0, 4)));
    r.intake.accept(frame(stream, 0, BYTES.subarray(0, 4)));
    expect(r.violations).toEqual(["duplicate"]);
    expect(r.haves).toHaveLength(1);
  });

  test("a frame for a closed stream is late: no notify, no violation", async () => {
    const r = rig();
    const stream = await r.opened();
    r.intake.close(stream);
    r.intake.close(stream); // idempotent
    r.intake.close(1234); // unknown: ignored
    r.intake.accept(frame(stream, 0, BYTES));
    expect(r.haves).toEqual([]);
    expect(r.violations).toEqual([]);
  });
});

describe("refusals and the session", () => {
  test("a refusal is a `blob/have` error, and the stream is retired", async () => {
    const r = rig();
    const wrong = sha(new Uint8Array([9]));
    const stream = await r.opened("S", wrong);
    r.intake.accept(frame(stream, 0, BYTES));
    expect(r.haves).toHaveLength(1);
    expect(r.haves[0]).toMatchObject({
      stream,
      offset: 0,
      complete: false,
      error: { code: DomainErrorCode.AttachmentRefused, reason: "hash_mismatch" },
    });
    r.intake.accept(frame(stream, 0, BYTES));
    expect(r.haves).toHaveLength(1);
    expect(r.violations).toEqual([]);
  });

  test("a session gone under a stream → its `error`, and no byte reaches the store", async () => {
    const r = rig();
    const stream = await r.opened();
    const store = r.stores.get("S");
    r.stores.delete("S");
    r.intake.accept(frame(stream, 0, BYTES));
    expect(r.haves).toHaveLength(1);
    expect(r.haves[0]?.error?.code).toBe(DomainErrorCode.UnknownSession);
    expect(await held(store)).toBeNull();
  });

  test("a non-RpcError is opaque unless exposed, and is reported", async () => {
    for (const expose of [false, true]) {
      const r = rig({ expose });
      const stream = await r.opened();
      const store = r.stores.get("S");
      if (store === undefined) throw new Error("no store");
      store.put = () => {
        throw new Error("kaboom");
      };
      r.intake.accept(frame(stream, 0, BYTES));
      expect(r.haves[0]?.error?.message).toBe(expose ? "kaboom" : "internal error");
      expect(r.errors.map((e) => e.message)).toEqual(["kaboom"]);
    }
  });

  test("closeSession retires only that session's streams and says why", async () => {
    const r = rig();
    const mine = await r.opened("S");
    const other = await r.opened("T");
    r.intake.closeSession("S");
    expect(r.haves).toHaveLength(1);
    expect(r.haves[0]).toMatchObject({
      stream: mine,
      error: { code: DomainErrorCode.UnknownSession },
    });
    r.intake.accept(frame(mine, 0, BYTES));
    r.intake.accept(frame(other, 0, BYTES));
    expect(r.haves.at(-1)).toMatchObject({ stream: other, complete: true });
    expect(await held(r.stores.get("S"))).toBeNull();
  });

  test("closeAll retires every stream silently", async () => {
    const r = rig();
    const stream = await r.opened();
    r.intake.closeAll();
    r.intake.accept(frame(stream, 0, BYTES));
    expect(r.haves).toEqual([]);
    expect(r.violations).toEqual([]);
  });
});

describe("a durable store", () => {
  const disk = () => {
    const land = Promise.withResolvers<void>();
    const value: AttachmentDisk = {
      index: new Map(),
      write: () => land.promise,
      read: async () => null,
    };
    return { value, land };
  };

  test("the last chunk is acked only once the disk landed it", async () => {
    const d = disk();
    const r = rig({ disk: d.value });
    const stream = await r.opened();
    r.intake.accept(frame(stream, 0, BYTES));
    await Bun.sleep(0);
    expect(r.haves).toEqual([]);
    // A probe of a landing blob waits for the same landing.
    const probe = r.intake.open({ sessionId: "S", id: ID, size: SIZE });
    d.land.resolve();
    expect(await probe).toEqual({ have: SIZE, complete: true });
    expect(r.haves).toEqual([{ stream, offset: 0, have: SIZE, complete: true }]);
  });

  test("a failed landing is a `store_failed` error", async () => {
    const d = disk();
    const r = rig({ disk: d.value });
    const stream = await r.opened();
    r.intake.accept(frame(stream, 0, BYTES));
    d.land.reject(new Error("disk full"));
    await Bun.sleep(0);
    expect(r.haves).toHaveLength(1);
    expect(r.haves[0]?.error?.reason).toBe("store_failed");
  });

  test("a stream retired before the landing gets no late ack", async () => {
    const d = disk();
    const r = rig({ disk: d.value });
    const stream = await r.opened();
    r.intake.accept(frame(stream, 0, BYTES));
    r.intake.close(stream);
    d.land.resolve();
    await Bun.sleep(0);
    expect(r.haves).toEqual([]);
  });
});
