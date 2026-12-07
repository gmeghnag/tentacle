/**
 * `sensor/*` on the connection (docs/feat/mobile-sensors-daemon-store.md,
 * T1/T2/T7): the device gate, the "no store here" answer, and the
 * load-bearing property that a push is never queued behind a running turn.
 *
 * Mutations (pasted in the task doc's Execution):
 * - delete the principal check → the `token` case stops failing (T1 red);
 * - `await` a never-resolving promise in `SessionHost.sensorPush` → T7 times out.
 */
import { describe, expect, test } from "bun:test";
import { Agent } from "@tentacle/agent";
import {
  type ChatRequest,
  type ExecutionEnvironment,
  type ModelProvider,
  PermissionBroker,
  type StreamEvent,
} from "@tentacle/core";
import {
  DomainErrorCode,
  JsonRpcErrorCode,
  Method,
  PROTOCOL_VERSION,
  SensorPushResultSchema,
  SensorStateResultSchema,
} from "@tentacle/protocol";
import { ToolRegistry } from "@tentacle/tools";
import { RpcPeer, createChannelPair } from "@tentacle/transport";
import { Connection, type ConnectionPrincipal } from "../src/connection.ts";
import { SensorStore } from "../src/sensor-store.ts";
import { SessionHost, type SessionHostOptions } from "../src/session-host.ts";

const env: ExecutionEnvironment = {
  id: "noop",
  exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
  readFile: async () => "",
  writeFile: async () => {},
};

const gate = Promise.withResolvers<void>();
class Gated implements ModelProvider {
  readonly id = "gated";
  async *stream(_request: ChatRequest): AsyncIterable<StreamEvent> {
    await gate.promise;
    yield { type: "text", delta: "ok" };
    yield { type: "done" };
  }
}

const host = (extra: Partial<SessionHostOptions> = {}) =>
  new SessionHost({
    defaultCwd: "/tmp/sensor-connection",
    createAgent: () => ({
      agent: new Agent({ model: new Gated(), tools: new ToolRegistry(), env }),
      permissions: new PermissionBroker(),
    }),
    ...extra,
  });

async function connected(h: SessionHost, principal: ConnectionPrincipal) {
  const [d, c] = createChannelPair();
  const connection = new Connection(d, h, undefined, { principal });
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

const push = {
  sentAt: 1_000,
  sources: [],
  batches: [{ sensor: "polar:H10", channel: "hr", seq: 3, t0: 1_000, hz: 1, v: [60, 61] }],
};

describe("the device gate (T1)", () => {
  test("a token principal is refused, and nothing is stored", async () => {
    const store = new SensorStore();
    const r = await connected(host({ sensors: store }), { kind: "token" });
    expect(await codeOf(r.client, Method.SensorPush, push)).toBe(DomainErrorCode.Unauthorized);
    expect(await codeOf(r.client, Method.SensorState, {})).toBe(DomainErrorCode.Unauthorized);
    expect(store.sources()).toEqual([]);
    r.close();
  });

  test("a pairing principal is refused by the pairing gate", async () => {
    const store = new SensorStore();
    const r = await connected(host({ sensors: store }), {
      kind: "pairing",
      pair: (async () => {
        throw new Error("never");
      }) as never,
    });
    expect(await codeOf(r.client, Method.SensorPush, push)).toBe(DomainErrorCode.Unauthorized);
    expect(await codeOf(r.client, Method.SensorState, {})).toBe(DomainErrorCode.Unauthorized);
    expect(store.sources()).toEqual([]);
    r.close();
  });

  test("a device principal pushes, then reads its own high-water", async () => {
    const store = new SensorStore();
    const h = host({ sensors: store });
    const phone = await connected(h, { kind: "device", id: "d1" });
    const result = SensorPushResultSchema.parse(
      await phone.client.request(Method.SensorPush, push),
    );
    expect(result).toEqual({
      acks: [{ sensor: "polar:H10", channel: "hr", seq: 3 }],
      rejected: [],
    });
    const state = SensorStateResultSchema.parse(await phone.client.request(Method.SensorState, {}));
    expect(state.acks).toEqual([{ sensor: "polar:H10", channel: "hr", seq: 3 }]);
    // Another device sees nothing of d1's.
    const other = await connected(h, { kind: "device", id: "d2" });
    expect(await other.client.request(Method.SensorState, {})).toEqual({ acks: [] });
    phone.close();
    other.close();
  });
});

describe("no store on this daemon (T2)", () => {
  test("a device principal gets MethodNotFound from a host without sensors", async () => {
    const r = await connected(host(), { kind: "device", id: "d1" });
    expect(await codeOf(r.client, Method.SensorPush, push)).toBe(JsonRpcErrorCode.MethodNotFound);
    expect(await codeOf(r.client, Method.SensorState, {})).toBe(JsonRpcErrorCode.MethodNotFound);
    r.close();
  });
});

describe("a push is never queued behind a turn (T7)", () => {
  test("sensor/push settles while session/prompt is gated", async () => {
    const store = new SensorStore();
    const r = await connected(host({ sensors: store }), { kind: "device", id: "d1" });
    await r.client.request("session/open", { sessionId: "S", create: true });
    const prompt = r.client.request("session/prompt", {
      sessionId: "S",
      turnId: "t1",
      content: [{ type: "text", text: "go" }],
    });
    await new Promise((res) => setTimeout(res, 10));
    // The turn is still gated: the push must settle on its own.
    const result = await r.client.request(Method.SensorPush, push);
    expect(SensorPushResultSchema.parse(result).acks).toHaveLength(1);
    gate.resolve();
    await prompt;
    r.close();
  });
});
