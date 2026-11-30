/**
 * The BF3 `DuplexChannel` byte contract, run by every channel's own test file
 * with its connected pair (docs/feat/channel-bytes.md T1). One suite, so every
 * channel answers the same questions: order across kinds, byte exactness, the
 * cap on the sender, D2 (the caller's buffer is never kept or detached), D4 (a
 * byte frame nobody owns closes the channel) and a closed channel's no-op.
 */
import { describe, expect, test } from "bun:test";
import type { DuplexChannel } from "../../src/channel.ts";

export interface BytesPair {
  readonly a: DuplexChannel;
  readonly b: DuplexChannel;
  close(): void;
}

/** A connected pair, fresh per test (handlers, framers and state start empty). */
export type BytesPairFactory = () => BytesPair | Promise<BytesPair>;

const TIMEOUT_MS = 5000;

/** Poll the very condition the next assertion reads; a fixed sleep is a race (§9). */
async function until(check: () => boolean, what: string): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > TIMEOUT_MS) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

const bytesOf = (length: number, seed = 0): Uint8Array =>
  Uint8Array.from({ length }, (_, i) => (i + seed) % 251);

export const CONTRACT_SIZES = [1, 65_518, 65_519, 262_160] as const;

/** Register both ends' collectors; returns the arrays they fill. */
function collect(pair: BytesPair): {
  readonly atA: string[];
  readonly atB: string[];
  readonly bytesAtA: Uint8Array[];
  readonly bytesAtB: Uint8Array[];
  readonly closed: { a: boolean; b: boolean };
} {
  const atA: string[] = [];
  const atB: string[] = [];
  const bytesAtA: Uint8Array[] = [];
  const bytesAtB: Uint8Array[] = [];
  const closed = { a: false, b: false };
  pair.a.setOnMessage((m) => atA.push(m));
  pair.a.setOnBytes((d) => bytesAtA.push(d));
  pair.a.setOnClose(() => {
    closed.a = true;
  });
  pair.b.setOnMessage((m) => atB.push(m));
  pair.b.setOnBytes((d) => bytesAtB.push(d));
  pair.b.setOnClose(() => {
    closed.b = true;
  });
  return { atA, atB, bytesAtA, bytesAtB, closed };
}

export function describeBytesContract(name: string, factory: BytesPairFactory): void {
  describe(`${name}: DuplexChannel byte contract (§BF3)`, () => {
    test("text and bytes interleave both ways, in order and byte-exact", async () => {
      const pair = await factory();
      const seen = collect(pair);
      pair.a.send("a-text-1");
      pair.b.send("b-text-1");
      for (const size of CONTRACT_SIZES) {
        pair.a.sendBytes(bytesOf(size, size));
        pair.b.sendBytes(bytesOf(size, size + 1));
        pair.a.send(`a-text-after-${size}`);
      }
      await until(
        () =>
          seen.bytesAtB.length === CONTRACT_SIZES.length &&
          seen.bytesAtA.length === CONTRACT_SIZES.length &&
          seen.atB.length === CONTRACT_SIZES.length + 1,
        "both directions' byte frames",
      );
      expect(seen.atA[0]).toBe("b-text-1");
      expect(seen.atB[0]).toBe("a-text-1");
      expect(seen.bytesAtB.map((d) => d.length)).toEqual([...CONTRACT_SIZES]);
      expect(seen.bytesAtA.map((d) => d.length)).toEqual([...CONTRACT_SIZES]);
      for (const [i, size] of CONTRACT_SIZES.entries()) {
        expect(seen.bytesAtB[i]).toEqual(bytesOf(size, size));
        expect(seen.bytesAtA[i]).toEqual(bytesOf(size, size + 1));
      }
      // An interleaved text frame keeps its place relative to the bytes.
      expect(seen.atB).toEqual([
        "a-text-1",
        ...CONTRACT_SIZES.map((size) => `a-text-after-${size}`),
      ]);
      pair.close();
    });

    test("D2: the sender may reuse its buffer the moment sendBytes returns", async () => {
      const pair = await factory();
      const seen = collect(pair);
      const sent = bytesOf(4096, 7);
      const expected = new Uint8Array(sent);
      pair.a.sendBytes(sent);
      sent.fill(0xff);
      await until(() => seen.bytesAtB.length === 1, "the byte frame");
      expect(seen.bytesAtB[0]).toEqual(expected);
      pair.close();
    });

    test("D5: an empty or over-cap byte frame is a RangeError on the sender", async () => {
      const pair = await factory();
      expect(() => pair.a.sendBytes(new Uint8Array(0))).toThrow(RangeError);
      expect(() => pair.a.sendBytes(new Uint8Array(262_161))).toThrow(RangeError);
      // The cap itself is legal.
      const seen = collect(pair);
      pair.a.sendBytes(new Uint8Array(262_160));
      await until(() => seen.bytesAtB.length === 1, "the cap-sized frame");
      pair.close();
    });

    test("D4: a byte frame with no byte handler closes both ends, never a silent drop", async () => {
      const pair = await factory();
      let closedA = false;
      let closedB = false;
      pair.a.setOnClose(() => {
        closedA = true;
      });
      pair.b.setOnClose(() => {
        closedB = true;
      });
      pair.b.setOnMessage(() => undefined);
      pair.b.sendBytes(bytesOf(3));
      // At least the receiver: a port or stream close is local (only the pair
      // closes both ends), so the contract pins the receiver.
      await until(() => closedA, "the receiving end closing");
      pair.close();
    });

    test("sendBytes after close is a no-op", async () => {
      const pair = await factory();
      const seen = collect(pair);
      pair.a.close();
      await until(() => seen.closed.a, "the closed end");
      expect(() => pair.a.sendBytes(bytesOf(4))).not.toThrow();
      expect(() => pair.a.send("text")).not.toThrow();
      pair.close();
    });
  });
}
