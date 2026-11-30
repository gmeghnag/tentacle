/**
 * T1 on the in-process channels: the shared byte contract
 * (`support/bytes-contract.ts`) over `createChannelPair` (the in-memory pair,
 * the single-agent worker's transport), `messagePortChannel` (a
 * `MessageChannel`/`MessagePort`, the real worker boundary) and `streamChannel`
 * (two `PassThrough`s, what `serve --stdio` and the resident bridge use).
 */
import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { createChannelPair } from "../src/channel.ts";
import { type MessageEndpoint, messagePortChannel } from "../src/port-channel.ts";
// Bun's MessagePort type omits addEventListener; the runtime object has it.
const ep = (port: unknown): MessageEndpoint => port as MessageEndpoint;
import {
  type NodeReadableLike,
  type NodeWritableLike,
  streamChannel,
} from "../src/stream-channel.ts";
import { describeBytesContract } from "./support/bytes-contract.ts";

describeBytesContract("in-memory pair", () => {
  const [a, b] = createChannelPair();
  return { a, b, close: () => a.close() };
});

describeBytesContract("MessagePort", () => {
  const channel = new MessageChannel();
  const a = messagePortChannel(ep(channel.port1));
  const b = messagePortChannel(ep(channel.port2));
  return {
    a,
    b,
    close: () => {
      channel.port1.close();
      channel.port2.close();
    },
  };
});

describeBytesContract("byte stream (PassThrough)", () => {
  const a2b = new PassThrough();
  const b2a = new PassThrough();
  const a = streamChannel(b2a as unknown as NodeReadableLike, a2b as unknown as NodeWritableLike);
  const b = streamChannel(a2b as unknown as NodeReadableLike, b2a as unknown as NodeWritableLike);
  return {
    a,
    b,
    close: () => {
      a2b.end();
      b2a.end();
    },
  };
});

/** The pair's own edge cases, beyond the shared contract. */
describe("in-memory pair specifics", () => {
  test("a closed pair delivers neither kind", async () => {
    const [a, b] = createChannelPair();
    const got: string[] = [];
    b.setOnMessage((m) => got.push(m));
    a.close();
    await new Promise((r) => setTimeout(r, 5));
    expect(got).toEqual([]);
    expect(() => a.sendBytes(Uint8Array.of(1))).not.toThrow();
  });

  test("a byte frame delivered to a handler set AFTER the send still arrives (one microtask)", async () => {
    const [a, b] = createChannelPair();
    const seen: Uint8Array[] = [];
    a.sendBytes(Uint8Array.of(9, 8, 7));
    b.setOnBytes((d) => seen.push(d));
    await new Promise((r) => setTimeout(r, 5));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(Uint8Array.of(9, 8, 7));
  });

  test("the pair does not hand out the caller's buffer", async () => {
    const [a, b] = createChannelPair();
    const sent = Uint8Array.of(1, 2, 3);
    const seen: Uint8Array[] = [];
    a.sendBytes(sent);
    sent[0] = 0xff;
    b.setOnBytes((d) => seen.push(d));
    await new Promise((r) => setTimeout(r, 5));
    expect(seen[0]).toEqual(Uint8Array.of(1, 2, 3));
  });
});
