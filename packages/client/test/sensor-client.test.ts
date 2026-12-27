/**
 * `sensor/push` / `sensor/state` from the app (docs/feat/mobile-sensors.md,
 * Implementation — S5, Design 2): shaped exactly like `pushRegister` — they
 * reject while the link is down, an older daemon rejects with
 * `MethodNotFound`, and the params go verbatim (the uploader owns retry).
 */
import { describe, expect, test } from "bun:test";
import { PermissionBroker } from "@tentacle/core";
import { JsonRpcErrorCode, PROTOCOL_VERSION } from "@tentacle/protocol";
import { type DuplexChannel, createChannelPair } from "@tentacle/transport";
import { RemoteClient } from "../src/remote-client.ts";

function rawDaemon(reply: (method: string) => Record<string, unknown>): {
  readonly channel: DuplexChannel;
  readonly seen: { method: string; params: unknown }[];
} {
  const [d, c] = createChannelPair();
  const seen: { method: string; params: unknown }[] = [];
  d.setOnMessage((data) => {
    const frame = JSON.parse(data) as { id?: number; method?: string; params?: unknown };
    if (frame.id === undefined || frame.method === undefined) return;
    seen.push({ method: frame.method, params: frame.params });
    const body =
      frame.method === "initialize"
        ? {
            result: {
              protocolVersion: PROTOCOL_VERSION,
              agentCapabilities: { tools: true, permissions: true },
            },
          }
        : reply(frame.method);
    d.send(JSON.stringify({ jsonrpc: "2.0", id: frame.id, ...body }));
  });
  d.setOnClose(() => {});
  return { channel: c, seen };
}

const PUSH = {
  sentAt: 1_000,
  sources: [{ sensor: "hrs:abc", driver: "hrs", name: "Strap", channels: ["hr"] }],
  batches: [{ sensor: "hrs:abc", channel: "hr", seq: 0, t0: 900, hz: 1, v: [72] }],
};

describe("sensor/* from the app", () => {
  test("sensorPush sends the params verbatim and resolves acks + rejected", async () => {
    const daemon = rawDaemon(() => ({
      result: { acks: [{ sensor: "hrs:abc", channel: "hr", seq: 0 }], rejected: [] },
    }));
    const client = new RemoteClient(daemon.channel, new PermissionBroker());
    const result = await client.sensorPush(PUSH);
    expect(result).toEqual({ acks: [{ sensor: "hrs:abc", channel: "hr", seq: 0 }], rejected: [] });
    expect(daemon.seen.find((f) => f.method === "sensor/push")?.params).toEqual(PUSH);
  });

  test("sensorState sends `sensor/state {}` and resolves the high-water acks", async () => {
    const daemon = rawDaemon(() => ({ result: { acks: [] } }));
    const client = new RemoteClient(daemon.channel, new PermissionBroker());
    expect(await client.sensorState()).toEqual({ acks: [] });
    expect(daemon.seen.find((f) => f.method === "sensor/state")?.params).toEqual({});
  });

  test("an older daemon's MethodNotFound rejects with that code", async () => {
    const daemon = rawDaemon(() => ({
      error: { code: JsonRpcErrorCode.MethodNotFound, message: "no such method" },
    }));
    const client = new RemoteClient(daemon.channel, new PermissionBroker());
    const code = await client.sensorState().then(
      () => 0,
      (error: unknown) => (error as { code?: number }).code,
    );
    expect(code).toBe(JsonRpcErrorCode.MethodNotFound);
  });
});
