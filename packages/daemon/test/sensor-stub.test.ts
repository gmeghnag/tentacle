/**
 * The S1 stub for `sensor/*` (docs/feat/mobile-sensors-protocol.md, decision
 * O2): a `serve` built from S1 KNOWS the two method names, so its peer parses
 * the params and calls the connection handler — which must answer
 * `MethodNotFound` (-32601), exactly like a pre-S1 daemon's peer does.
 *
 * Mutation: drop the stub → the `default` branch answers `NotInitialized`
 * (`DomainErrorCode.NotInitialized`, -32005), so asserting the CODE (not merely
 * "it throws") is what makes this red. S2 replaces the stub with the gated
 * handler; this file then becomes S2's to replace.
 */
import { describe, expect, test } from "bun:test";
import { JsonRpcErrorCode, Method, PROTOCOL_VERSION } from "@tentacle/protocol";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { SessionHost } from "../src/session-host.ts";

const host = () =>
  new SessionHost({
    defaultCwd: "/tmp/sensors",
    createAgent: () => {
      throw new Error("no session in these tests");
    },
  });

/** A connected `device`-principal client (the phone) with nothing else. */
async function connected(principal: ConnectionPrincipal = { kind: "device", id: "d1" }) {
  const [d, c] = createChannelPair();
  const connection = new Connection(d, host(), undefined, { principal });
  const client = new RpcPeer(c, {
    onNotification: () => {},
    onRequest: async (method) => {
      throw new Error(`unexpected request ${method}`);
    },
  });
  await client.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { streaming: true },
  });
  return { client, close: () => connection.close() };
}

/** The error code a request rejects with. */
async function codeOf(
  client: RpcPeer,
  method: string,
  params: unknown,
): Promise<number | undefined> {
  try {
    await client.request(method, params);
    return undefined;
  } catch (error) {
    return (error as { code?: number }).code;
  }
}

describe("sensor/* on this build", () => {
  test("sensor/push from a device → MethodNotFound, not NotInitialized", async () => {
    const r = await connected();
    expect(await codeOf(r.client, Method.SensorPush, { sentAt: 0, sources: [], batches: [] })).toBe(
      JsonRpcErrorCode.MethodNotFound,
    );
    r.close();
  });

  test("sensor/state from a device → MethodNotFound", async () => {
    const r = await connected();
    expect(await codeOf(r.client, Method.SensorState, {})).toBe(JsonRpcErrorCode.MethodNotFound);
    r.close();
  });
});
