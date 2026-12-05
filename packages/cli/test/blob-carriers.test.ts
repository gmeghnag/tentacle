/**
 * One upload, every carrier (docs/feat/blob-upload.md T7): the in-process
 * worker's MessagePort, the `connect` WebSocket's plain route, and the phone's
 * Noise channel over a byte carrier. The property: the same `RemoteClient.upload`
 * sends the blob as byte frames (never inside a text frame) on each of them, and
 * a worker link dropped mid-upload resumes from the daemon's `have`.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Agent } from "@tentacle/agent";
import { RemoteClient, connectWebSocket } from "@tentacle/client";
import { type ModelProvider, PermissionBroker } from "@tentacle/core";
import { Connection, SessionHost, startWsServer } from "@tentacle/daemon";
import { ToolRegistry } from "@tentacle/tools";
import { type DuplexChannel, createByteCarrierPair, messagePortChannel } from "@tentacle/transport";
import {
  generateStaticKeypair,
  noiseInitiator,
  noiseResponder,
  systemRandom,
} from "@tentacle/transport/noise";
import { bunPq } from "@tentacle/transport/pq-bun";
import { TEST_PQ } from "../../transport/test/support/pq-test-identity.ts";

const CHUNK = 256 * 1024;
type Endpoint = Parameters<typeof messagePortChannel>[0];

class Idle implements ModelProvider {
  readonly id = "idle";
  // biome-ignore lint/correctness/useYield: never streams here
  async *stream(): AsyncIterable<never> {
    throw new Error("must not generate");
  }
}

const host = (): SessionHost =>
  new SessionHost({
    defaultCwd: "/tmp/blob-carriers",
    createAgent: () => ({
      agent: new Agent({
        model: new Idle(),
        tools: new ToolRegistry(),
        env: {
          id: "e",
          exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
          readFile: async () => "",
          writeFile: async () => {},
        } as never,
      }),
      permissions: new PermissionBroker(),
    }),
  });

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const BYTES = Uint8Array.from({ length: 5 * CHUNK + 3 }, (_, i) => (i * 31 + (i >> 11)) & 0xff);

/** The client end, counting what crossed it; `onChunk` runs after the n-th chunk is sent. */
function spy(channel: DuplexChannel, onChunk?: (n: number) => void) {
  const seen = { text: 0, bytes: 0, chunks: 0 };
  const spied: DuplexChannel = {
    send: (data) => {
      seen.text = Math.max(seen.text, data.length);
      channel.send(data);
    },
    sendBytes: (data) => {
      seen.bytes += data.length;
      seen.chunks += 1;
      channel.sendBytes(data);
      onChunk?.(seen.chunks);
    },
    close: () => channel.close(),
    setOnMessage: (handler) => channel.setOnMessage(handler),
    setOnBytes: (handler) => channel.setOnBytes(handler),
    setOnClose: (handler) => channel.setOnClose(handler),
  };
  return { channel: spied, seen };
}

/** Upload `BYTES` over `channel` and check both the wire and the store. */
async function uploadOver(h: SessionHost, channel: DuplexChannel): Promise<void> {
  const wire = spy(channel);
  const client = new RemoteClient(wire.channel, new PermissionBroker());
  await client.initialize();
  await client.openSession(undefined, undefined, "S");
  expect(await client.upload("S", BYTES)).toEqual({ id: sha(BYTES), size: BYTES.length });
  expect(wire.seen.text).toBeLessThan(4096);
  expect(wire.seen.bytes).toBe(BYTES.length + 16 * 6);
  await expectStored(h);
  client.close();
}

async function expectStored(h: SessionHost): Promise<void> {
  const ref = { id: sha(BYTES), mimeType: "image/png" as const, size: BYTES.length };
  const read = await (h.get("S")?.uploads.read(ref) ?? null);
  expect(read === null ? "" : sha(read)).toBe(sha(BYTES));
}

/** The worker's carrier: a real MessageChannel (chunk buffers are transferred). */
function workerLink(h: SessionHost): DuplexChannel {
  const { port1, port2 } = new MessageChannel();
  new Connection(messagePortChannel(port1 as unknown as Endpoint), h);
  return messagePortChannel(port2 as unknown as Endpoint);
}

describe("a blob upload crosses every carrier as byte frames (T7)", () => {
  test("the worker's MessagePort", async () => {
    const h = host();
    const channel = workerLink(h);
    await uploadOver(h, channel);
    channel.close();
  });

  test("the worker: a link dropped mid-upload resumes from `have`, from the caller's intact bytes", async () => {
    const h = host();
    const dials: ReturnType<typeof spy>[] = [];
    const dial = (): DuplexChannel => {
      const first = dials.length === 0;
      const link = spy(workerLink(h), (n) => {
        // After the daemon has stored something, the first link dies.
        if (first && n === 3) link.channel.close();
      });
      dials.push(link);
      return link.channel;
    };
    const client = new RemoteClient(dial(), new PermissionBroker(), undefined, {
      channelFactory: async () => dial(),
      random: () => 0,
    });
    await client.initialize();
    await client.openSession(undefined, undefined, "S");
    const before = sha(BYTES);
    expect(await client.upload("S", BYTES)).toEqual({ id: before, size: BYTES.length });
    expect(sha(BYTES)).toBe(before); // transfer never detached the caller's buffer
    await expectStored(h);
    expect(dials.length).toBe(2);
    // The second link sent the REST, not the whole blob again.
    const resent = dials[1]?.seen.bytes ?? 0;
    expect(resent).toBeGreaterThan(0);
    expect(resent).toBeLessThanOrEqual(BYTES.length - CHUNK + 16 * 5);
    client.close();
  });

  test("the `connect` WebSocket, plain route, on loopback", async () => {
    const h = host();
    const server = startWsServer({ host: "127.0.0.1", port: 0, sessionHost: h });
    try {
      const channel = await connectWebSocket(`ws://127.0.0.1:${server.port}`);
      await uploadOver(h, channel);
      channel.close();
    } finally {
      server.stop();
    }
  });

  test("the phone's path: Noise `Secured` over a byte carrier", async () => {
    const h = host();
    const device = generateStaticKeypair(systemRandom);
    const daemon = generateStaticKeypair(systemRandom);
    const [c, d] = createByteCarrierPair();
    const [client, secured] = await Promise.all([
      noiseInitiator(c, {
        ...TEST_PQ,
        kem: bunPq,
        staticKey: device.privateKey,
        remoteStatic: daemon.publicKey,
        random: systemRandom,
        onViolation: (e) => {
          throw e;
        },
      }),
      noiseResponder(d, {
        ...TEST_PQ,
        kem: bunPq,
        staticKey: daemon.privateKey,
        authorize: () => true,
        random: systemRandom,
        onViolation: (e) => {
          throw e;
        },
      }),
    ]);
    new Connection(secured, h);
    await uploadOver(h, client);
    client.close();
  });
});
